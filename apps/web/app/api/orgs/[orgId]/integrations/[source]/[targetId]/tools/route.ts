import { json } from "@/lib/api/org-context";
import { patchServiceTools, readServiceTools } from "@/lib/api/service-tool-routes";

type Context = { params: Promise<{ orgId: string; source: string; targetId: string }> };

// An MCP server has a route of its own.
const handle = (run: typeof readServiceTools) => async (request: Request, { params }: Context) => {
  const target = await params;
  return target.source === "mcp" ? json({ error: "not_found" }, 404) : run(request, target);
};

export const GET = handle(readServiceTools);
export const PATCH = handle(patchServiceTools);
