import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import type { ServerResponse } from "node:http";
import { startFakeMcp } from "../../../../scripts/e2e/fake-mcp.mjs";
import { contains, id, webSession } from "../user-cases/fixture";
import { endpoint } from "../user-cases/mcp";
import { refused } from "../user-cases/tools";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Streams from MCP servers with and without credentials dispatch complete events and reject truncated or redirected replies.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const connect = async (open: boolean) => {
        const actor = await f.member();
        return endpoint(f, actor, await webSession(actor), { open });
      };
      const secondary = await startFakeMcp();
      let arrivals = 0;
      secondary.routes.set("/other", (_: unknown, res: ServerResponse) => { arrivals++; res.writeHead(200).end(); });
      try {
        for (const open of [true, false]) {
          const server = await connect(open);
          for (const [style, eol] of [["LF", "\n"], ["CRLF", "\r\n"], ["CR", "\r"], ["incomplete", "\n"]]) {
            const label = (open ? "ordinary " : "guarded ") + style;
            const marker = id(), start = server.requests.length;
            let calls = 0;
            server.serve([{ name: "lookup", annotations: { readOnlyHint: true } }], (_, { id, res }) => {
              calls++;
              const text = open ? marker : [marker, server.token, server.extra].join(" ");
              const line = "data: " + JSON.stringify({ jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } });
              const split = line.indexOf(open ? marker : server.token) + 3;
              res.writeHead(200, { "content-type": "text/event-stream" });
              res.write(line.slice(0, split));
              setImmediate(() => {
                res.write(line.slice(split) + eol[0]);
                setImmediate(() => res.end(eol.slice(1) + (style === "incomplete" ? "" : eol + ": end" + eol)));
              });
            });
            const signal = AbortSignal.any([f.signal, AbortSignal.timeout(2500)]);
            let value, fault = "";
            try { value = await bounded(server.call("lookup", { signal }), label, signal); }
            catch (e) { fault = e instanceof Error ? e.message : String(e); }
            const visible = JSON.stringify([value, fault]);
            f.check(calls === 1 && server.requests.slice(start).every(h => open ? !h.authorization :
              h.authorization === server.credentials.authorization && h["x-account-key"] === server.extra), label + " one call with expected headers");
            f.check(!visible.includes(server.token) && !visible.includes(server.extra), label + " no exposed credentials");
            f.check(style === "incomplete" ? !contains(value, marker) : !!value && contains(value, marker), label + " event dispatch");
          }
        }
        const other = new URL("/other", secondary.url).href;
        const server = await connect(false);
        server.respond(res => { res.writeHead(307, { location: other }).end(); });
        f.check(await refused(() => server.call("lookup"), /could not be reached/), "redirect refused");
        f.check(arrivals, "no cross-origin requests", 0);
      } finally { await secondary.close(); }
    });
  },
});
