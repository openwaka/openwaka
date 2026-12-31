import { z } from "zod";

import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json } from "@/lib/api/org-context";
import { forgetPluginChecks, registerPluginChecks } from "@/lib/api/plugin-checks";
import { selectPlugin } from "@/lib/api/plugin-preview";
import { setPluginEnabled } from "@/lib/api/plugin-settings";
import { pluginAdmin, pluginSource, type PluginParams } from "@/lib/api/plugin-source";
import { changePlugin, installedPlugins, installPlugin, pluginSkillName } from "@/lib/api/plugin-store";
import { recentlyReadSkills } from "@/lib/api/skills-api";

export async function GET(request: Request, params: PluginParams) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const blobs = workspaceBlobStore();
  const plugins = (await installedPlugins(blobs.objects(), actor.organizationId)).map(plugin => ({
    ...plugin, skills: plugin.skills.map(skill => ({ ...skill, command: pluginSkillName(plugin.name, skill.name) })),
  }));
  const recent = await recentlyReadSkills(actor, blobs, plugins.flatMap(p => p.skills.map(s => ({ name: s.command }))));
  const response = json({ plugins, recent });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function POST(request: Request, params: PluginParams) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const source = await pluginSource(request);
  if (source.response) return source.response;
  const { form } = source;
  const directory = form.get("directory"), fingerprint = form.get("fingerprint");
  if (typeof directory !== "string" || typeof fingerprint !== "string" ||
      form.getAll("directory").length !== 1 || form.getAll("fingerprint").length !== 1 ||
      (source.kind === "github" && !form.get("commit"))) return json({ error: "preview_required" }, 400);
  if (source.fingerprint(directory) !== fingerprint) return json({ error: "preview_changed" }, 409);
  const selection = await selectPlugin(source.files, directory).catch(() => null);
  if (!selection) return json({ error: "invalid_package" }, 400);
  const result = await installPlugin(workspaceBlobStore().objects(), actor.organizationId, selection, source.origin, fingerprint);
  if (!result.ok) return json({ error: result.error }, result.status);
  await registerPluginChecks(actor.organizationId, [result.plugin]);
  captureProductEvent("waka_plugin_changed", { orgId: actor.organizationId, userId: actor.userId }, { action: "install", from_list: form.has("listed") });
  return json({ plugin: result.plugin }, 201);
}

async function change(request: Request, params: PluginParams, remove: boolean) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const schema = remove ? z.strictObject({ id: z.uuid() }) : z.strictObject({ id: z.uuid(), enabled: z.boolean() });
  const body = schema.safeParse(await request.json().catch(() => null)).data;
  if (!body) return json({ error: "invalid_input" }, 400);
  const enabled = "enabled" in body && typeof body.enabled === "boolean" ? body.enabled : null;
  const result = enabled === null
    ? await changePlugin(workspaceBlobStore().objects(), actor.organizationId, body.id, null)
    : await setPluginEnabled(actor, body.id, enabled);
  if (!result.ok) return json({ error: result.error }, result.status);
  if (remove) await forgetPluginChecks(actor.organizationId, body.id);
  if (remove && result.changed) captureProductEvent("waka_plugin_changed", { orgId: actor.organizationId, userId: actor.userId }, { action: "uninstall" });
  return json({ plugin: result.plugin });
}

export const PATCH = (request: Request, params: PluginParams) => change(request, params, false);
export const DELETE = (request: Request, params: PluginParams) => change(request, params, true);
