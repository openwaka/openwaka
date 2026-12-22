import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { ServerResponse } from "node:http";
import { startFakeMcp } from "../../../../scripts/e2e/fake-mcp.mjs";
import { contains, id, webSession } from "../user-cases/fixture";
import { endpoint } from "../user-cases/mcp";
import { refused } from "../user-cases/tools";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Guarded and ordinary streams dispatch complete events and reject truncated or redirected replies.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const actor = await f.member(), session = await webSession(actor), server = await endpoint(f, actor, session);
      const headers = await server.headers(), eve = createRequire(createRequire(resolve("package.json")).resolve("eve/connections"));
      const { McpConnectionClient } = eve("#connections/runtime/mcp-client.js");
      const secondary = await startFakeMcp();
      let arrivals = 0;
      secondary.routes.set("/other", (_: unknown, res: ServerResponse) => { arrivals++; res.writeHead(200).end(); });
      try {
        for (const guarded of [false, true]) {
          for (const [style, eol] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"], ["incomplete", "\n"]]) {
            const label = (guarded ? "guarded " : "ordinary ") + style;
            const marker = id();
            let calls = 0;
            server.respond((res, body) => {
              if (!body) return void res.writeHead(405).end();
              const { method, id, params } = JSON.parse(body);
              if (id === undefined) return void res.writeHead(202).end();
              const json = (result: object) => res.writeHead(200, { "content-type": "application/json" })
                .end(JSON.stringify({ jsonrpc: "2.0", id, result }));
              if (method === "initialize") json({ protocolVersion: params.protocolVersion, capabilities: { tools: {} },
                serverInfo: { name: "Local", version: "1" } });
              else if (method === "tools/list") json({ tools: [{ name: "lookup", annotations: { readOnlyHint: true },
                inputSchema: { type: "object", properties: {} } }] });
              else {
                calls++;
                const text = guarded ? [marker, server.token, server.extra].join(" ") : marker;
                const line = "data: " + JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
                const split = line.indexOf(guarded ? server.token : marker) + 3;
                res.writeHead(200, { "content-type": "text/event-stream" });
                res.write(line.slice(0, split));
                setImmediate(() => {
                  res.write(line.slice(split) + eol[0]);
                  setImmediate(() => res.end(eol.slice(1) + (style === "incomplete" ? "" : eol + ": end" + eol)));
                });
              }
            });
            const client = new McpConnectionClient({ connectionName: "local", url: server.url, headers: guarded ? headers : {},
              protocolVersionDiscovery: false });
            const start = server.requests.length;
            try {
              await client.getToolMetadata();
              const signal = AbortSignal.any([f.signal, AbortSignal.timeout(2500)]);
              let value, fault = "";
              try { value = await bounded(client.executeTool("lookup", {}, { callId: id(), abortSignal: signal }), label, signal); }
              catch (e) { fault = e instanceof Error ? e.message : String(e); }
              const visible = JSON.stringify([value, fault]);
              f.check(calls === 1 && server.requests.slice(start).every(h => guarded ?
                h.authorization === server.credentials.authorization && h["x-account-key"] === server.extra : !h.authorization),
                label + " one call with expected headers");
              f.check(!visible.includes(server.token) && !visible.includes(server.extra), label + " no exposed credentials");
              f.check(style === "incomplete" ? !contains(value, marker) : !!value && contains(value, marker), label + " event dispatch");
            } finally { await bounded(client.close(), "close stream", f.signal, 5000); }
          }
        }
        const other = new URL("/other", secondary.url).href;
        server.respond(res => { res.writeHead(307, { location: other }).end(); });
        f.check(await refused(() => fetch(server.url, { headers }), /fetch failed|redirect/i), "redirect refused");
        f.check(arrivals, "no cross-origin requests", 0);
      } finally { await secondary.close(); }
    });
  },
});
