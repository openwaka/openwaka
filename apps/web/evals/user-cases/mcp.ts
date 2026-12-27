import type { IncomingMessage, ServerResponse } from "node:http";
import { id, type Actor, type Case, type Session } from "./fixture";
import { tool } from "./tools";

type Annotations = { readOnlyHint?: boolean; destructiveHint?: boolean };
export type Served = { name: string; description?: string; annotations?: Annotations; inputSchema?: object };
/** Answers one tools/call. `json` sends a result, `fail` a JSON-RPC error. */
type Call = (params: { name: string; arguments?: Record<string, unknown> }, reply: {
  id: number; res: ServerResponse; json: (result: object) => void; fail: (error: object) => void;
}) => void;

/** One MCP server of the actor's team, reached only through the shipped integration tools. An `open` one takes no credentials. */
export async function endpoint(f: Case, actor: Actor, session: Session, { open = false } = {}) {
  const { sealMcpHeaders } = await import("@waka/db");
  const { mcpServersForTurn, mcpTools } = await import("../../agent/integrations/mcp");
  const { integrationTools } = await import("../../agent/tools/integrations");
  const key = id(), path = "/" + key, token = id(), extra = id(), url = new URL(path, f.setup.userCases.mcp.url).href;
  const credentials = { authorization: "Bearer " + token, "x-account-key": extra };
  await f.sql(`INSERT INTO mcp_server(id,"organizationId",name,url,"headersCiphertext","updatedAt")
    VALUES ($1,$2,'Catalog',$3,$4,now())`, key, actor.orgId, url, open ? null : sealMcpHeaders(credentials));
  const inventory = async (principal = session) => (await mcpServersForTurn({ session: principal, turn: { id: id() } } as never))?.map(server => server.id);
  const servers = await mcpServersForTurn({ session, turn: { id: id() } } as never);
  if (servers?.length !== 1 || servers[0].id !== key) throw new Error("Invalid scoped MCP inventory");
  const execute = integrationTools(process.env, session as never, { entries: mcpTools(servers, session as never) })!.integration_execute;
  const requests: IncomingMessage["headers"][] = [];
  function respond(handler: (res: ServerResponse, body: string) => void) {
    f.setup.userCases.mcp.routes.set(path, (req: IncomingMessage, res: ServerResponse, body: string) => {
      requests.push(req.headers);
      handler(res, body);
    });
  }
  const run = (name: string, input: object, principal: Session, abortSignal: AbortSignal) =>
    tool(f, principal, execute, { actionId: `mcp:${key}:${name}`, input, language: "en" }, id(), { abortSignal });
  return { url, token, extra, credentials, respond, requests, inventory,
    /** A stateless server with these tools. */
    serve(tools: Served[], call: Call = (_, { json }) => json({ content: [] })) {
      respond((res, body) => {
        if (!body) return void res.writeHead(405).end();
        const { method, id, params } = JSON.parse(body);
        if (id === undefined) return void res.writeHead(202).end();
        const send = (fields: object) => void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id, ...fields }));
        const json = (result: object) => send({ result });
        if (method === "initialize") json({ protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "Local", version: "1" } });
        else if (method === "tools/list") json({ tools: tools.map(item => ({ inputSchema: { type: "object", properties: {} }, ...item })) });
        else call(params, { id, res, json, fail: error => send({ error }) });
      });
    },
    call: (name: string, { input = {}, principal = session, signal = f.signal }: { input?: object; principal?: Session; signal?: AbortSignal } = {}) =>
      run(name, input, principal, signal).execute(),
    /** What the model reads of a result. */
    project: (value: object) => execute.toModelOutput!(value as never, { session, abortSignal: f.signal } as never),
    policy(annotations?: Annotations) {
      this.serve([{ name: "save_note", annotations }]);
      return run("save_note", { text: "Hello" }, session, f.signal).request();
    },
    authorized: () => requests.length > 0 && requests.every(h => h.authorization === credentials.authorization && h["x-account-key"] === extra) };
}
