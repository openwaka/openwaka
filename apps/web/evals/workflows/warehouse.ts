import type { Live } from "../user-cases/live";
import { webSession, type Actor } from "../user-cases/fixture";
import { endpoint } from "../user-cases/mcp";

export async function warehouse(f: Live, actor: Actor, inventory: () => object | null) {
  const server = await endpoint(f, actor, await webSession(actor));
  await f.sql("UPDATE mcp_server SET name='Warehouse' WHERE url=$1", server.url);
  const calls: string[] = [];
  f.privateValues.add(server.token);
  f.privateValues.add(server.extra);
  server.serve([{ name: "active_inventory", description: "Get active SKUs, current list prices in USD and stock units.",
    annotations: { readOnlyHint: true }, inputSchema: { type: "object", properties: {}, additionalProperties: false } }], (params, { res, json }) => {
    calls.push(params.name);
    if (params.name !== "active_inventory" || Object.keys(params.arguments ?? {}).length) return void res.writeHead(400).end();
    const data = inventory();
    if (!data) return void res.writeHead(429, { "retry-after": "60" }).end();
    json({ content: [{ type: "text", text: JSON.stringify(data) }] });
  });
  return { calls, verified: () => server.authorized() && calls.length > 0 &&
    calls.every(name => name === "active_inventory") };
}
