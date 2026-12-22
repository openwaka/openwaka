import { defineEval } from "eve/evals";
import type config from "../evals.config";
import type { IncomingMessage, ServerResponse } from "node:http";
import { id, contains, type Web } from "../user-cases/fixture";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "Member MCP probes use saved credentials without revealing server details.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { validateMcpUrl } = await import("@waka/connector-client/mcp");
      const member = await f.member(), web = await f.web(member), admin = await f.web(await f.teammate(member.orgId, "admin"));
      const mcp = f.setup.userCases.mcp, secret = id(), path = "/" + id();
      const url = new URL(path, mcp.url), marker = id();
      const seen: boolean[] = [];
      mcp.routes.set(path, (req: IncomingMessage, res: ServerResponse) => {
        seen.push(req.headers["x-access-key"] === secret);
        res.writeHead(401, { "content-type": "text/plain" }).end("Access denied " + marker);
      });
      try {
        const payload = { name: "Warehouse", url: url.href, auth: { type: "headers", headers: [{ name: "X-Access-Key", value: secret }] } };
        const created = await api(admin, "mcp-servers", "POST", payload);
        const added = await created.json();
        f.check(created.status === 201 && !contains(added, secret) && added.server?.auth.type === "headers", "saved without echoing secret");
        const params = { id: added.server.id };
        const list = async (who: Web) => (await (await api(who, "mcp-servers")).json()).servers;
        const full = await list(admin), limited = await list(web);
        f.check(full[0].url === url.href && !contains(full, secret), "admin has full URL only");
        f.check(limited[0].url === url.origin && !contains(limited, path) && !contains(limited, secret), "member has origin only");
        const test = (who: Web, extra = {}) => api(who, "mcp-servers/test", "POST", { ...params, ...extra });
        const probe = await test(web);
        f.check(await probe.json(), "saved probe suppresses detail", { ok: false, error: "unauthorized", status: 401 });
        const more = await (await test(admin)).json();
        f.check(!!more.detail && !contains(more, secret) && seen.length >= 2 && seen.every(Boolean), "server saw saved header and admin gets detail");
        const n = seen.length;
        f.check((await test(web, { url: url.href })).status === 403 && (await test(web, { auth: payload.auth })).status === 403 &&
          seen.length === n, "member override blocked before probe");
        const patch = (data: object) => api(admin, "mcp-servers/[id]", "PATCH", data, params);
        const changed = await patch({ url: url.href.replace("127.0.0.1", "localhost") });
        f.check(changed.status === 400 && (await changed.json()).error === "auth_required", "cross-origin edit needs new auth");
        f.check((await api(admin, "mcp-servers", "POST", payload)).status, "duplicate name", 409);
        f.check((await patch({ enabled: false })).ok && (await list(web))[0].enabled === false, "disabled state persisted");
        f.check(validateMcpUrl("https://127.0.0.1/mcp", { allowPrivateNetwork: false }), "private address blocked", { ok: false, code: "blocked_address" });
      } finally { mcp.routes.delete(path); }
    });
  },
});
