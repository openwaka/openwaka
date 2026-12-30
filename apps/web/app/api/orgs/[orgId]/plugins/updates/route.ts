import { z } from "zod";

import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json } from "@/lib/api/org-context";
import { selectPlugin } from "@/lib/api/plugin-preview";
import { pluginAdmin, pluginForm, type PluginParams } from "@/lib/api/plugin-source";
import { installedPlugins, packageKey, rememberPluginBranch } from "@/lib/api/plugin-store";
import { comparePlugin } from "@/lib/api/plugin-update";
import { pluginBranchFiles, validBranch } from "@/lib/api/skill-github";
import { SKILL_UPLOAD_LIMITS, zipUploadFiles } from "@/lib/api/skill-upload";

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
  const orgId = actor.organizationId;
  const objects = workspaceBlobStore().objects();
  const item = (await installedPlugins(objects, orgId)).find(p => p.id === id && !p.removing);
  if (!item) return json({ error: "not_found" }, 404);
  const finish = (outcome: "changed" | "same" | "unavailable" | "invalid" | "conflict", response: Response) => {
    captureProductEvent("waka_plugin_update_checked", { orgId, userId: actor.userId },
      { source_kind: item.github ? "github" : "zip", outcome });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  };
  const zip = form.get("zip"), choice = form.get("branch");
  const invalid = () => finish("invalid", json({ error: "invalid_package" }, 400));
  const unavailable = () => finish("unavailable", json({ error: "source" }, 400));
  let candidate;
  if (item.github) {
    const branch = item.branch === undefined ? choice : item.branch;
    if (zip !== null || (choice !== null && item.branch !== undefined) || !validBranch(branch)) return invalid();
    try {
      const repo = await pluginBranchFiles(item.github, branch);
      const files = item.directory ? repo.files.filter(f => f.path.normalize("NFC").startsWith(item.directory + "/")) : repo.files;
      candidate = await selectPlugin(files, item.directory);
    } catch { return unavailable(); }
  } else {
    if (!(zip instanceof File) || choice !== null) return invalid();
    if (zip.size > SKILL_UPLOAD_LIMITS.zipBytes) return finish("invalid", json({ error: "too_large" }, 413));
    try { candidate = await selectPlugin(zipUploadFiles(new Uint8Array(await zip.arrayBuffer())), item.directory, true); }
    catch { return invalid(); }
  }
  if (!candidate || candidate.plugin.name !== item.name) return item.github ? unavailable() : invalid();
  const archive = await objects.get(packageKey(orgId, item));
  if (!archive) return unavailable();
  const diff = await comparePlugin(item, archive.bytes, candidate).catch(() => null);
  if (!diff) return unavailable();
  if (typeof choice === "string" && !await rememberPluginBranch(objects, orgId, id, choice)) {
    return finish("conflict", json({ error: "conflict" }, 409));
  }
  return finish(diff.changed ? "changed" : "same", json(diff));
}
