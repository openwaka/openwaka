import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import type { ServerResponse } from "node:http";
import { startFakeMcp } from "../../../../scripts/e2e/fake-mcp.mjs";
import { api } from "../everyday/fixture";
import { id } from "../user-cases/fixture";
import { bounded } from "../slack/observe";
import { admin } from "./fixture";
import { blocked, race } from "./locks";
import { collect } from "./collector";

export default defineEval<typeof config>({
  description: "Configured servers, usable grants and simultaneous authorizations remain distinct.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { addMcpServer, editMcpServer, listMcpServerViews } = await import("../../lib/api/mcp-servers");
      const { completeMcpOAuth, startMcpOAuth, mcpOAuthToken } = await import("../../lib/api/mcp-oauth");
      const { activeConnectedSummary } = await import("../../agent/lib/connected-summary");
      const { readMcpServer, sealMcpHeaders, sealMcpOAuth, openMcpOAuth } = await import("@waka/db");
      const first = f.setup.userCases.mcp, second = await startFakeMcp();
      const old = first.oauthUrl, next = second.oauthUrl;
      async function team() {
        const user = await admin(f), web = await f.web(user);
        const actor = { organizationId: user.orgId, userId: user.userId, role: "admin" };
        const jar = new Map<string, string>();
        function apply(cookie: string) {
          const [entry, ...attrs] = cookie.split(/;\s*/);
          const split = entry.indexOf("="), name = entry.slice(0, split), value = entry.slice(split + 1);
          if (!value || attrs.some(a => /^max-age=0$/i.test(a))) jar.delete(name);
          else jar.set(name, value);
        }
        async function add(name: string, type = "oauth") {
          const result = await addMcpServer(actor, { name, url: old, auth: { type } });
          if (!result.ok) throw new Error(result.error);
          return result.server.id;
        }
        const view = async (key: string) => (await listMcpServerViews(actor)).servers.find(s => s.id === key)!;
        const start = (key: string) => startMcpOAuth(actor, key);
        async function popup(key: string, begun = start(key)) {
          const result = await begun;
          if (!result.ok) throw new Error(result.error);
          apply(result.cookie);
          const redirect = await fetch(result.authorizationUrl, { redirect: "manual" });
          return new URL(redirect.headers.get("location")!);
        }
        async function finish(back: URL, who = actor) {
          const cookie = [...jar].map(([k, v]) => k + "=" + v).join("; ");
          const response = await completeMcpOAuth(new Request(back, { headers: { cookie } }), process.env,
            async () => ({ ok: true, actor: who }));
          if (response.status !== 302) throw new Error("Callback did not redirect");
          for (const value of response.headers.getSetCookie()) apply(value);
        }
        const edit = (key: string, url = next) => editMcpServer(actor, key, { url });
        const token = (key: string, rejected?: string) => mcpOAuthToken(user.orgId, key, rejected);
        const stored = async (key: string) => (await readMcpServer(user.orgId, key))!;
        return { actor, user, web, add, view, start, popup, finish, edit, token, stored };
      }
      try {
        await collect(f, async (sink, flush) => {
          const t = await team(), key = await t.add("Catalog");
          const readiness = async (label: string, ready: boolean) => {
            const count = first.requests;
            const progress = await (await api(t.web, "setup")).json();
            const summary = await activeConnectedSummary(t.user);
            f.check(progress.tools === ready, label + " setup readiness");
            f.check(summary.mcpServers.includes("Catalog") === ready, label + " active integration");
            f.check(first.requests === count, label + " does not probe remote");
          };
          f.check(!(await t.view(key)).auth.authorized, "saved without grant");
          await readiness("saved", false);
          const back = await t.popup(key);
          await readiness("pending", false);
          await t.finish(back);
          f.check((await t.view(key)).auth.authorized, "grant accepted");
          await readiness("authorized", true);
          const token = await t.token(key);
          await t.popup(key);
          await readiness("reauthorizing", true);
          first.oauth.refresh.clear();
          for (let i = 0; i < 2; i++) {
            const denied = await t.token(key, token).then(() => false, e => e.code === "not_authorized");
            f.check(denied, "revoked token unusable " + i);
          }
          await flush();
          f.check(sink.events.filter(e => e.event === "waka_connection_reauth_required").length, "grant loss recorded once", 1);
          await readiness("revoked", false);
        });

        const t = await team(), key = await t.add("Movable");
        const registrations = first.oauth.registrations.length;
        const begun = await race(f, "mcp_server", 'UPDATE mcp_server SET url=$2,"oauthCiphertext"=$3 WHERE id=$1',
          [key, next, sealMcpOAuth({})], () => t.start(key));
        f.check(first.oauth.registrations.length === registrations, "queued start avoids old discovery");
        f.check(!begun.ok || new URL(begun.authorizationUrl).origin === new URL(next).origin, "authorization follows committed endpoint");
        if (begun.ok) await t.finish(await t.popup(key, Promise.resolve(begun)));
        const current = await t.stored(key);
        const grant = openMcpOAuth(current.oauthCiphertext!).grant as { resource?: string } | undefined;
        f.check(current.url === next && (!grant || grant.resource === next), "stored grant belongs to current endpoint");
        const reverse = await t.add("Reverse");
        const early = await t.popup(reverse);
        await t.edit(reverse);
        await t.finish(early);
        f.check(!(await t.view(reverse)).auth.authorized, "edit invalidates earlier popup");

        const plain = await t.add("Static", "none");
        const headers = sealMcpHeaders({ Authorization: "Bearer " + id() });
        await race(f, "mcp_server", 'UPDATE mcp_server SET "headersCiphertext"=$2 WHERE id=$1',
          [plain, headers], () => t.edit(plain));
        const saved = await t.stored(plain);
        f.check(saved.url === old || !saved.headersCiphertext, "URL-only edit cannot retain foreign credentials");
        const moved = await t.add("Set credentials later", "none");
        const changed = await t.edit(moved);
        const credentials = await editMcpServer(t.actor, moved, { url: next, auth: { type: "bearer", token: id() } });
        const configured = await t.stored(moved);
        f.check(changed.ok && credentials.ok && configured.url === next && !!configured.headersCiphertext,
          "destination first permits explicit credentials");
        const fixed = await t.add("Already configured", "none");
        await f.sql('UPDATE mcp_server SET "headersCiphertext"=$2 WHERE id=$1', fixed, headers);
        const denied = await t.edit(fixed);
        f.check(!denied.ok && denied.error === "auth_required" && (await t.stored(fixed)).url === old, "existing static credentials require re-entry");

        const refresh = await t.add("Refresh");
        await t.finish(await t.popup(refresh));
        const previous = await t.token(refresh), gate = f.gate();
        first.routes.set("/token", async (_: unknown, res: ServerResponse, body: string) => {
          if (new URLSearchParams(body).get("grant_type") !== "refresh_token") return res.writeHead(400).end();
          await gate.hold(f.signal);
          res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
            access_token: id(), refresh_token: id(), token_type: "Bearer", expires_in: 3600,
          }));
        });
        const refreshed = t.token(refresh, previous);
        try {
          await bounded(gate.entered, "refresh entered", f.signal, 6000);
          const edit = t.edit(refresh);
          try { await blocked(f, "mcp_server"); } finally { gate.release(); }
          f.check(await refreshed !== previous && (await edit).ok && !(await t.view(refresh)).auth.authorized, "edit after refresh clears grant");
        } finally {
          gate.release();
          first.routes.delete("/token");
          await refreshed;
        }
        const before = first.requests;
        f.check(await t.token(refresh).then(() => false, e => e.code === "not_authorized") && before === first.requests,
          "refresh after edit makes no old request");

        for (const order of ["AB", "BA"]) {
          const tabs = await team(), A = await tabs.add("One"), B = await tabs.add("Two");
          const a = await tabs.popup(A), b = await tabs.popup(B);
          for (const tab of order) await tabs.finish(tab === "A" ? a : b);
          f.check((await tabs.view(A)).auth.authorized, order + " first server authorized");
          f.check((await tabs.view(B)).auth.authorized, order + " second server authorized");
        }
        const tabs = await team(), strict = await tabs.add("Strict");
        const invalid = await tabs.popup(strict);
        invalid.searchParams.set("state", id());
        await tabs.finish(invalid);
        f.check(!(await tabs.view(strict)).auth.authorized, "invalid state rejected");
        await tabs.finish(await tabs.popup(strict), { organizationId: tabs.user.orgId, userId: id(), role: "admin" });
        f.check(!(await tabs.view(strict)).auth.authorized, "different admin rejected");
        const stale = await tabs.popup(strict);
        await tabs.popup(strict);
        await tabs.finish(stale);
        f.check(!(await tabs.view(strict)).auth.authorized, "superseded same-server flow rejected");
      } finally { await second.close(); }
    });
  },
});
