import type { Live } from "../user-cases/live";
import { webSession, type Actor } from "../user-cases/fixture";
import { endpoint } from "../user-cases/mcp";

export async function warehouse(f: Live, actor: Actor, inventory: () => object | null) {
  const server = await endpoint(f, actor, await webSession(actor));
  await f.sql("UPDATE mcp_server SET name='Warehouse' WHERE url=$1", server.url);
  const calls: string[] = [];
  let listed = false;
  f.allow("eve__tool");
  f.privateValues.add(server.token);
  f.privateValues.add(server.extra);
  server.respond((res, body) => {
    if (!body) return void res.writeHead(405).end();
    if (!server.authorized()) return void res.writeHead(401).end();
    const { id, method, params } = JSON.parse(body);
    if (id === undefined) return void res.writeHead(202).end();
    const json = (result: object) => res.writeHead(200, { "content-type": "application/json" })
      .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
    if (method === "initialize") json({ protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "Warehouse", version: "1" } });
    else if (method === "tools/list") {
      listed = true;
      json({ tools: [{ name: "active_inventory", description: "Get active SKUs, current list prices in USD and stock units.",
        annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {}, additionalProperties: false } }] });
    } else if (method === "tools/call") {
      calls.push(params.name);
      if (!listed || params.name !== "active_inventory" || Object.keys(params.arguments ?? {}).length)
        return void res.writeHead(400).end();
      const data = inventory();
      if (!data) return void res.writeHead(429, { "retry-after": "60" }).end();
      json({ content: [{ type: "text", text: JSON.stringify(data) }] });
    } else res.writeHead(405).end();
  });
  return { calls, verified: () => server.authorized() && listed && calls.length > 0 &&
    calls.every(name => name === "active_inventory") };
}
