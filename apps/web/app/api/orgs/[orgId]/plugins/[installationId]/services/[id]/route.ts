import { json } from "@/lib/api/org-context";
import { managePluginService } from "@/lib/api/plugin-service-admin";
import { pluginAdmin } from "@/lib/api/plugin-source";

type Params = { params: Promise<{ orgId: string; installationId: string; id: string }> };

/** A connection belongs to this installation. Neither the URL nor a tool list is accepted from the package or the page. */
export async function POST(request: Request, params: Params) {
  const actor = await pluginAdmin(request, params);
  if (actor instanceof Response) return actor;
  const { installationId, id } = await params.params;
  const body = await request.json().catch(() => null);
  if (!body) return json({ error: "invalid_input" }, 400);
  const response = await managePluginService(actor, installationId, id, body, request.signal);
  response.headers.set("cache-control", "no-store");
  return response;
}
