import { patchServiceTools, readServiceTools } from "@/lib/api/service-tool-routes";

export const dynamic = "force-dynamic";

type Context = { params: Promise<{ orgId: string; id: string }> };

const handle = (run: typeof readServiceTools) => async (request: Request, { params }: Context) => {
  const { orgId, id } = await params;
  return run(request, { orgId, source: "mcp", targetId: id });
};

/** A server's tools and what each may do. A server that does not answer still lists the tools someone set. */
export const GET = handle(readServiceTools);
/** Admins only. */
export const PATCH = handle(patchServiceTools);
