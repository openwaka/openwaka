import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import { accounts, catalog, challenge, complete, start } from "./connect";
import { id } from "../user-cases/fixture";
import { record } from "../slack/assertions";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "A service-only reconnect restores the sole expired personal grant.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const person = await f.member(), web = await f.web(person), api = catalog();
      const actor = { organizationId: person.orgId, userId: person.userId, role: "member" };
      const initial = await api.startCatalogOAuth(actor, "linear", { scope: "personal", label: "Weekly tracker" }, { fromChat: true });
      if (!initial.ok) throw new Error(initial.error);
      await fetch(f.setup.connector.origin + "/oauth/" + initial.connectionRequestId, { redirect: "manual", signal: f.signal });
      await api.finishChatAttempt({ organizationId: person.orgId, connectionId: initial.connectionId,
        requestId: initial.connectionRequestId, attemptId: initial.attemptId });
      const list = () => accounts(f, person.orgId, "linear");
      const renamed = await api.renameServiceAccount(actor, "linear", initial.connectionId, "Weekly tracker");
      if (!renamed.ok) throw new Error(renamed.error);
      const [original] = await list();
      f.check(original.status === "active" && original.accountLabel === "Weekly tracker", "initial named grant");
      await f.sql("UPDATE connection SET status='expired' WHERE id=$1", original.id);
      for (const another of [false, true]) {
        const prior = await list();
        const flow = await challenge(web, "linear", another);
        if (!flow.token) throw new Error("Missing personal challenge");
        f.check(flow.target?.scope === "personal" && (another ? !flow.target.connectionId : flow.target.connectionId === original.id),
          another ? "explicit new target" : "reconnect.original-target");
        await complete(f, await start(web, flow.token));
        const resumed = await bounded(flow.session.nextTurn(), "personal resume", f.signal);
        f.check(resumed.status === "completed" && resumed.toolCalls.some(c => c.name === "connector_connect" &&
          record(c.output).status === "connected"), "resumed " + (another ? "new" : "recovered") + " account");
        const rows = await list();
        if (!another) {
          f.t.log(JSON.stringify({ targetedOriginal: flow.target?.connectionId === original.id,
            prior: prior.map(r => r.status),
            after: rows.map(r => ({ original: r.id === original.id, status: r.status })).sort((a, b) => Number(b.original) - Number(a.original)) }));
          f.check(rows.length === 1 && rows[0].status === "active" && rows[0].id === original.id &&
            rows[0].accountLabel === original.accountLabel && rows[0].ownerMemberId === person.memberId &&
            rows[0].connectedAccountId !== original.connectedAccountId, "reconnect.single-original-row");
        } else {
          f.check(rows.length === prior.length + 1 && rows.some(r => !prior.some(p => p.id === r.id) &&
            r.status === "active" && r.ownerMemberId === person.memberId), "explicit add-another creates a new grant");
        }
      }
      const key = await api.saveCatalogApiKey(actor, "gmail", { apiKey: id(), scope: "personal", label: "Mail" });
      f.check(key.ok && key.status === "active", "personal key save");
      if (!key.ok) throw new Error(key.error);
      const extra = await api.saveCatalogApiKey(actor, "gmail", { apiKey: id(), scope: "personal", label: "Other" });
      if (!extra.ok) throw new Error(extra.error);
      const conflict = await api.renameServiceAccount(actor, "gmail", key.connectionId, "Other");
      f.check(!conflict.ok && conflict.status === 409, "duplicate label rejected");
      const denied = await api.startCatalogOAuth(actor, "linear", { scope: "team" });
      f.check(!denied.ok && denied.status === 403, "member team role denied");
      const path = "GET /v1/saas/projects/" + f.setup.connector.env.OOMOL_PROJECT_ID + "/provider-configs";
      const fault = { hits: 0, status: 502 };
      const admin = { ...actor, role: "admin", userId: (await f.teammate(person.orgId, "admin")).userId };
      f.setup.connector.overrides.set(path, fault);
      try {
        const down = await api.listServiceAccounts(admin, "linear");
        f.check(fault.hits > 0 && "service" in down && down.service.oauthSetup.unavailable &&
          !down.service.oauthSetup.configurable && !down.service.modes.includes("oauth"), "provider outage disables setup");
      } finally { f.setup.connector.overrides.delete(path); }
      const up = await api.listServiceAccounts(admin, "linear");
      f.check("service" in up && !up.service.oauthSetup.unavailable && up.service.modes.includes("oauth"), "reload recovers OAuth");
    });
  },
});
