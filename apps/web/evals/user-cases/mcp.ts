import type { IncomingMessage, ServerResponse } from "node:http";
import { id, type Actor, type Case, type Session } from "./fixture";

export async function endpoint(f: Case, actor: Actor, session: Session) {
  const { sealMcpHeaders } = await import("@waka/db");
  const { teamMcpConnections } = await import("../../agent/connections/mcp");
  const key = id(), path = "/" + key, token = id(), extra = id(), url = new URL(path, f.setup.userCases.mcp.url).href;
  const credentials = { authorization: "Bearer " + token, "x-account-key": extra };
  await f.sql(`INSERT INTO mcp_server(id,"organizationId",name,url,"headersCiphertext","updatedAt")
    VALUES ($1,$2,'Catalog',$3,$4,now())`, key, actor.orgId, url, sealMcpHeaders(credentials));
  const connections = await teamMcpConnections({ session, turn: { id: id() }, memo: (_: unknown, load: () => unknown) => load() } as never);
  const connection = connections?.["team-mcp-" + key];
  if (!connection || Object.keys(connections!).length !== 1) throw new Error("Invalid scoped MCP inventory");
  const { headers, approval } = connection;
  // In a member's own chat the policy also words the card, so it is an object with the function in it.
  const policy = typeof approval === "object" ? approval.request : approval;
  if (typeof headers !== "function" || typeof policy !== "function") throw new Error("Missing dynamic MCP policy");
  const requests: IncomingMessage["headers"][] = [];
  function respond(handler: (res: ServerResponse, body: string) => void) {
    f.setup.userCases.mcp.routes.set(path, (req: IncomingMessage, res: ServerResponse, body: string) => {
      requests.push(req.headers);
      handler(res, body);
    });
  }
  return { url, token, extra, credentials, respond, requests, connection,
    headers: (principal = session) => headers({ session: principal } as never),
    policy: (toolAnnotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }) =>
      policy({ session, toolAnnotations, callId: id(), toolName: `team-mcp-${key}__save_note`, toolInput: { text: "Hello" } } as never),
    authorized: () => requests.length > 0 && requests.every(h => h.authorization === credentials.authorization &&
      h["x-account-key"] === extra && !("x-waka-mcp-origin" in h)) };
}
