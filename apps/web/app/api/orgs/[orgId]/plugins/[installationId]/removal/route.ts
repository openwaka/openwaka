import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json } from "@/lib/api/org-context";
import { pluginRemoval } from "@/lib/api/plugin-removal";
import { pluginAdmin } from "@/lib/api/plugin-source";
import { installedPlugins } from "@/lib/api/plugin-store";

type Params = { params: Promise<{ orgId: string; installationId: string }> };

export async function GET(request: Request, params: Params) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const { installationId } = await params.params;
  const items = await installedPlugins(workspaceBlobStore().objects(), actor.organizationId);
  const item = items.find(p => p.id === installationId);
  if (!item) return json({ error: "not_found" }, 404);
  const response = json(await pluginRemoval(actor, item));
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
