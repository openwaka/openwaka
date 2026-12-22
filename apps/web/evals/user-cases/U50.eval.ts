import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { startFakeMcp } from "../../../../scripts/e2e/fake-mcp.mjs";
import { contains, id, protocol, webSession } from "./fixture";
import { endpoint } from "./mcp";
import { refused } from "./tools";

export default defineEval<typeof config>({
  description: "Scheduled problem dimensions and MCP redaction through the guarded Eve client.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "evals/user-cases/event-sink.ts"],
        { env: { NODE_ENV: "test", PATH: process.env.PATH, OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" }, signal: f.signal });
      const event = JSON.parse(stdout);
      for (const name of ["scheduledOnly", "rejectsUnknown", "oneWarning", "dimensions", "private"]) f.check(event[name], name);
      const actor = await f.member(), session = await webSession(actor), server = await endpoint(f, actor, session);
      const headers = await server.headers();
      const secondary = await startFakeMcp();
      let arrivals = 0;
      secondary.routes.set("/other", (_: unknown, res: import("node:http").ServerResponse) => { arrivals++; res.writeHead(200).end(); });
      const other = new URL("/other", secondary.url).href;
      try {
        const { extra, token, credentials } = server;
        const safe = (value: unknown) => !contains(value, token) && !contains(value, extra);
        const marker = "catalogue", echoed = { [token]: { nested: [credentials.authorization, { [extra]: token }] }, marker };
        server.respond((res, body) => {
          if (!body) return void res.writeHead(405).end();
          const { method, id, params } = JSON.parse(body);
          if (id === undefined) return void res.writeHead(202).end();
          const json = (fields: object) => res.writeHead(200, { "content-type": "application/json" })
            .end(JSON.stringify({ jsonrpc: "2.0", id, ...fields }));
          if (method === "initialize") json({ result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
            serverInfo: { name: "Local", version: "1" } } });
          else if (method === "tools/list") json({ result: { tools: ["success","fault","stream"].map(name =>
            ({ name, inputSchema: { type: "object", properties: {} } })) } });
          else if (params.name === "fault") json({ error: { code: -32602, message: [marker, token, extra].join(" "), data: echoed } });
          else {
            const result = { content: [{ type: "text", text: JSON.stringify(echoed) }], structuredContent: echoed };
            if (params.name === "stream") {
              const data = "data: " + JSON.stringify({ jsonrpc: "2.0", id, result }) + "\r\n\r\n";
              const split = data.indexOf(token) + 4;
              res.writeHead(200, { "content-type": "text/event-stream" }).write(data.slice(0, split));
              setImmediate(() => res.end(data.slice(split)));
            } else json({ result });
          }
        });
        const eve = createRequire(createRequire(resolve("package.json")).resolve("eve/connections"));
        const { McpConnectionClient } = eve("#connections/runtime/mcp-client.js");
        const client = new McpConnectionClient({ connectionName: "local", url: server.url, headers, protocolVersionDiscovery: false });
        try {
          await client.getToolMetadata();
          const call = (name: string) => client.executeTool(name, {}, { callId: id(), abortSignal: f.signal });
          for (const name of ["success", "stream"]) {
            const value = await call(name);
            f.check(contains(value, marker) && safe(value), name + " parsed data");
            const out = await server.connection.toolCall!.toModelOutput!(value, { session, abortSignal: f.signal } as never);
            f.check(contains(out, marker) && safe(out), name + " projection");
          }
          try {
            await call("fault");
            f.check(false, "protocol error surfaced");
          } catch (error) {
            if (!(error instanceof Error) || !error.message.includes(marker)) throw error;
            f.check(safe(error) && safe(error.message), "protocol error scrubbed");
          }
        } finally { await client.close(); }
        f.check(await refused(() => fetch(other, { headers }), /configured server origin/), "wrong origin refused");
        server.respond(res => { res.writeHead(307, { location: other }).end(); });
        f.check(await refused(() => fetch(server.url, { headers }), /fetch failed|redirect/i), "redirect refused");
        f.check(arrivals, "no cross-origin requests", 0);
        f.check(server.authorized(), "only configured credentials on wire");
      } finally { await secondary.close(); }
      f.check(await Promise.all([server.policy(), server.policy({ readOnlyHint: true }), server.policy({ readOnlyHint: false }),
        server.policy({ readOnlyHint: true, destructiveHint: true })]), "approval by explicit annotations",
        ["user-approval", "not-applicable", "user-approval", "user-approval"]);
    });
  },
});
