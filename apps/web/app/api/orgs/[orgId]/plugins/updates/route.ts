import { z } from "zod";

import { json } from "@/lib/api/org-context";
import { pluginAdmin, pluginForm, type PluginParams } from "@/lib/api/plugin-source";
import { checkPluginUpdate } from "@/lib/api/plugin-update";

/** Check one installation. The only possible write is the admin's explicit branch choice on a legacy install. */
export async function POST(request: Request, params: PluginParams) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const input = await pluginForm(request);
  if ("response" in input) return input.response;
  const { form } = input;
  const id = z.uuid().safeParse(form.get("id")).data;
  if (!id || [...form.keys()].some(key => !["id", "zip", "branch"].includes(key) || form.getAll(key).length !== 1)) {
    return json({ error: "invalid_input" }, 400);
  }
  const result = await checkPluginUpdate(actor, id, form.get("zip"), form.get("branch"));
  const response = result.ok ? json(result.diff) : json({ error: result.error }, result.status);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
