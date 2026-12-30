import { captureProductEvent } from "@/lib/analytics/product-server";
import { json } from "@/lib/api/org-context";
import { previewPlugins } from "@/lib/api/plugin-preview";
import { pluginAdmin, pluginSource, type PluginParams } from "@/lib/api/plugin-source";

/** Read-only inspection. No connection, authorization, or installation is created by this route. */
export async function POST(request: Request, params: PluginParams) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const source = await pluginSource(request);
  const finish = (outcome: "plugins" | "invalid" | "skills" | "empty" | "too_large" | "source_error", response: Response) => {
    captureProductEvent("waka_plugin_preview_finished", { userId: actor.userId, orgId: actor.organizationId }, { source_kind: source.kind, outcome });
    return response;
  };
  if (source.response) return finish(source.outcome, source.response);
  try {
    const result = await previewPlugins(source.files, source.offset);
    const plugins = result.plugins.map(p => p.ok ? { ...p, fingerprint: source.fingerprint(p.directory) } : p);
    return finish(result.kind === "plugins" && !plugins.some(p => p.ok) ? "invalid" : result.kind,
      json({ ...result, ...source.origin, plugins }));
  } catch {
    return finish("invalid", json({ error: "invalid_input", reason: "Check the package file names and contents." }, 400));
  }
}
