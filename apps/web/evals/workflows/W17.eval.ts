import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { action, mailbox, confirm } from "../user-cases/mail";
import { contains, webSession } from "../user-cases/fixture";
import { tool } from "../user-cases/tools";
import { bounded } from "../slack/observe";

export default defineEval<typeof config>({
  description: "A delayed disconnect revokes only the approved account after reconnection.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { integrationTools } = await import("../../agent/tools/integrations");
      const owner = await f.member(), web = await f.web(owner), session = await webSession(owner);
      const personal = await mailbox(f, owner, "Work"), team = await mailbox(f, owner, "Support", true);
      const name = "integration_connect", tools = integrationTools()!;
      const missing = await tool(f, session, tools[name], { action: "disconnect", source: "oomol", service: "gmail" }).request();
      f.check(typeof missing === "object" && missing.type === "denied" && missing.reason.includes("Work") &&
        missing.reason.includes("Support"), "scope required with choices");
      const input = { action: "disconnect", source: "oomol", service: "gmail", account: "Work", scope: "personal" };
      const opened = await web.park([{ toolName: name, input }], "Disconnect personal mail");
      f.check(opened.request.prompt.includes("Work") && !!await personal.state(), "explicit personal preview");
      const gate = f.gate(), connector = f.setup.connector;
      const remote = "/v1/saas/connected-accounts/" + personal.connectedAccountId;
      connector.revocationHolds.set(remote, () => gate.hold(f.signal));
      const approved = confirm(web, opened.session, "disconnect");
      let replacement;
      try {
        await bounded(gate.entered, "queued disconnect", f.signal);
        const queued = await f.sql('SELECT id FROM connector_revocation WHERE "connectedAccountId"=$1', personal.connectedAccountId);
        f.check(!await personal.state() && queued.length === 1, "local removal and durable revocation precede remote");
        replacement = await mailbox(f, owner, "Work");
      } finally {
        gate.release();
        connector.revocationHolds.delete(remote);
        await approved;
      }
      f.check(connector.revokes.filter(id => [personal.connectedAccountId, replacement.connectedAccountId, team.connectedAccountId].includes(id)),
        "remote targets only old grant", [personal.connectedAccountId]);
      for (const [box, scope] of [[replacement, "personal"], [team, "team"]] as const) {
        const result = await tool(f, session, tools[action], { actionId: "gmail.fetch_emails", scope, account: box.account,
          input: { query: "review" } }).execute();
        f.check(contains(result, box.canary) && box.attempts().length === 1, scope + " active after drain");
      }
    });
  },
});
