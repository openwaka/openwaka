import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { startFakeMcp } from "../../../../scripts/e2e/fake-mcp.mjs";
import { contains, protocol, webSession } from "./fixture";
import { endpoint } from "./mcp";

export default defineEval<typeof config>({
  description: "Scheduled problem dimensions and MCP redaction through the integration tools.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", "evals/user-cases/event-sink.ts"],
        { env: { NODE_ENV: "test", PATH: process.env.PATH, OTEL_EXPORTER_OTLP_ENDPOINT: "http://127.0.0.1:1" }, signal: f.signal });
      const event = JSON.parse(stdout);
      for (const name of ["scheduledOnly", "rejectsUnknown", "oneWarning", "dimensions", "private"]) f.check(event[name], name);
      const actor = await f.member(), session = await webSession(actor), server = await endpoint(f, actor, session);
      const secondary = await startFakeMcp();
      let arrivals = 0;
      secondary.routes.set("/other", (_: unknown, res: import("node:http").ServerResponse) => { arrivals++; res.writeHead(200).end(); });
      const other = new URL("/other", secondary.url).href;
      try {
        const { extra, token, credentials } = server;
        const safe = (value: unknown) => !contains(value, token) && !contains(value, extra);
        const marker = "catalogue", echoed = { [token]: { nested: [credentials.authorization, { [extra]: token }] }, marker };
        server.serve(["success", "fault", "stream"].map(name => ({ name, annotations: { readOnlyHint: true } })), ({ name }, { id, res, json, fail }) => {
          if (name === "fault") return fail({ code: -32602, message: [marker, token, extra].join(" "), data: echoed });
          const result = { content: [{ type: "text", text: JSON.stringify(echoed) }], structuredContent: echoed };
          if (name === "success") return json(result);
          const data = "data: " + JSON.stringify({ jsonrpc: "2.0", id, result }) + "\r\n\r\n";
          const split = data.indexOf(token) + 4;
          res.writeHead(200, { "content-type": "text/event-stream" }).write(data.slice(0, split));
          setImmediate(() => res.end(data.slice(split)));
        });
        for (const name of ["success", "stream"]) {
          const value = await server.call(name);
          f.check(contains(value, marker) && safe(value), name + " parsed data");
          const out = await server.project(value);
          f.check(contains(out, marker) && safe(out), name + " projection");
        }
        try {
          await server.call("fault");
          f.check(false, "protocol error surfaced");
        } catch (error) {
          if (!(error instanceof Error) || !error.message.includes(marker)) throw error;
          f.check(safe(error) && safe(error.message), "protocol error scrubbed");
        }
        server.respond(res => { res.writeHead(307, { location: other }).end(); });
        const fault = await server.call("success").then(() => "", (error: Error) => error.message);
        f.check(/could not be reached/.test(fault), "redirect refused");
        f.check(safe(fault) && !fault.includes(other), "redirect refusal names no credentials or address");
        f.check(arrivals, "no cross-origin requests", 0);
        f.check(server.authorized(), "only configured credentials on wire");
      } finally { await secondary.close(); }
      const policies = [];
      for (const annotations of [undefined, { readOnlyHint: true }, { readOnlyHint: false }, { readOnlyHint: true, destructiveHint: true }])
        policies.push(await server.policy(annotations));
      f.check(policies, "approval by explicit annotations",
        ["user-approval", "not-applicable", "user-approval", "user-approval"]);
    });
  },
});
