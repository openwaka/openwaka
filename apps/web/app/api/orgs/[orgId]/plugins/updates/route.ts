import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";
import { z } from "zod";

import { json, type OrgActor } from "@/lib/api/org-context";
import { pluginAdmin, pluginForm, type PluginParams } from "@/lib/api/plugin-source";
import { applyPluginUpdate, checkPluginUpdate, pluginUpdatePin } from "@/lib/api/plugin-update";

function reviewKey(actor: OrgActor, id: string, token: string) {
  return actor.organizationId + ":" + createHash("sha256").update(JSON.stringify([actor.userId, id, token])).digest("hex");
}

function valid(form: FormData, keys: string[]) {
  if ([...form.keys()].some(key => !keys.includes(key) || form.getAll(key).length !== 1)) return;
  return z.uuid().safeParse(form.get("id")).data;
}

/** A basic check returns only counts and labels. A detailed web review can be confirmed once within 30 minutes. */
export async function POST(request: Request, params: PluginParams) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const input = await pluginForm(request);
  if ("response" in input) return input.response;
  const { form } = input;
  const id = valid(form, ["id", "zip", "branch", "details"]);
  const details = form.get("details") === "1";
  if (!id || (form.has("details") && !details)) return json({ error: "invalid_input" }, 400);
  const result = await checkPluginUpdate(actor, id, form.get("zip"), form.get("branch"), { details });
  if (!result.ok) return json({ error: result.error }, result.status);
  let review;
  if (details && result.pin) {
    review = randomUUID();
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'plugin-update-preview' AND expires_at <= now()`);
    await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES ('plugin-update-preview', ${reviewKey(actor, id, review)}, ${JSON.stringify(result.pin)}, now() + interval '30 minutes')`);
  }
  const response = json({ ...result.diff, ...(review && { review, enabled: result.pin!.enabled,
    installedVersion: result.installedVersion, installedSkills: result.installedSkills, commit: result.pin!.commit }) });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function PUT(request: Request, params: PluginParams) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const input = await pluginForm(request);
  if ("response" in input) return input.response;
  const { form } = input;
  const id = valid(form, ["id", "review", "zip"]);
  const token = z.uuid().safeParse(form.get("review")).data;
  if (!id || !token) return json({ error: "invalid_input" }, 400);
  const [row] = await db.execute<{ value: string }>(sql`DELETE FROM chat_state_cache
    WHERE key_prefix = 'plugin-update-preview' AND cache_key = ${reviewKey(actor, id, token)}
    AND expires_at > now() RETURNING value`, "objects");
  const pin = row && pluginUpdatePin.safeParse(JSON.parse(row.value)).data;
  if (!pin || pin.id !== id) return json({ error: "conflict" }, 409);
  const result = await applyPluginUpdate(actor, pin, form.get("zip"));
  return result.ok ? json({ ok: true }) : json({ error: result.error }, result.status);
}
