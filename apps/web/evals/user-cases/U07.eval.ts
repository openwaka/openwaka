import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { protocol, webSession } from "./fixture";
import { confirm, mailbox } from "./mail";
import { tool } from "./tools";

export default defineEval<typeof config>({
  description: "Disconnect consent cannot revoke a replacement authorization.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { integrationTools } = await import("../../agent/tools/integrations");
      const owner = await f.member(), admin = await f.teammate(owner.orgId, "admin");
      const team = await mailbox(f, admin, "Shared", true);
      const op = "integration_connect";
      const denied = await tool(f, await webSession(owner), integrationTools()![op],
        { action: "disconnect", source: "oomol", service: "gmail", account: team.account, scope: "team" }).request();
      f.check(typeof denied === "object" && denied.type === "denied", "ordinary member cannot disconnect team");
      f.check(!integrationTools(process.env, undefined, { scheduled: true })![op], "scheduled discovery omits disconnect");
      for (const stale of [true, false]) {
        const actor = stale ? owner : await f.member();
        const box = await mailbox(f, actor, "Personal");
        const web = await f.web(actor), input = { action: "disconnect", source: "oomol", service: "gmail", account: box.account, scope: "personal" };
        const label = stale ? "stale" : "fresh";
        const next = stale ? undefined : await box.replace();
        const { session, request, turn } = await web.park([{ toolName: op, input }], label + " disconnect");
        const replacement = next ?? await box.replace();
        const policy = tool(f, await webSession(actor, session.id), integrationTools()![op], input, turn.toolCalls[0].callId);
        const decision = await policy.request();
        f.check(request.prompt.includes(box.account) && (decision !== "user-approval" || policy.prompt() === request.prompt),
          label + " preview preserves target");
        await confirm(web, session, label);
        const state = await box.state();
        f.check(stale ? state?.status === "active" && state.connectedAccountId === replacement : !state, label + " local grant state");
        f.check(f.setup.connector.revokes.filter(r => r === replacement).length, label + " replacement revokes", stale ? 0 : 1);
      }
      f.check((await team.state()).status, "shared account untouched", "active");
    });
  },
});
