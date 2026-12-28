import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, protocol, webSession } from "./fixture";
import { action, confirm, mailbox, message } from "./mail";
import { refused, tool } from "./tools";

export default defineEval<typeof config>({
  description: "Mailbox visibility, sender ambiguity and authorization replacement.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { integrationTools } = await import("../../agent/tools/integrations");
      const a = await f.member(), b = await f.teammate(a.orgId);
      const foreign = await mailbox(f, a, "Original"), own = await mailbox(f, b, "Primary");
      const shared = await mailbox(f, b, "Shared", true);
      await mailbox(f, b, "Twin");
      await mailbox(f, b, "TWIN", true);
      const session = await webSession(b), tools = integrationTools()!;
      const search = await tool<{ actions: { accounts: { name: string; scope: string }[] }[] }>(f, session,
        tools.integration_search, { service: "gmail", query: "email" }).execute();
      f.check(search.actions.length > 0 && search.actions.every(a =>
        a.accounts.map(c => c.name + "/" + c.scope).sort().join() === "Primary/personal,Shared/team,TWIN/team,Twin/personal"),
        "discovery returns own and shared tuples only");
      f.check(!contains(search, foreign.canary) && !contains(search, foreign.account), "foreign facts absent");
      const read = (account: string, scope: string) => tool(f, session, tools[action], { account, scope,
        actionId: "gmail.fetch_emails", input: { query: "invoice" } }).execute();
      f.check(await refused(() => read(foreign.account, "personal"), /Select a connected account/), "foreign lookup refused");
      f.check(foreign.attempts().length, "no foreign RPC", 0);
      f.check(contains(await read(shared.account, "team"), shared.canary) && shared.attempts().length === 1, "exact shared binding");
      const ambiguous = tool(f, session, tools[action], { ...message(1), account: "twin" });
      f.check((await ambiguous.request()) !== "user-approval", "ambiguous sender cannot open an actionable card");
      const web = await f.web(b);
      const input = { ...message(2), account: own.account, scope: "personal" };
      const parked = await web.park([{ toolName: action, input }], "Review outgoing mail");
      f.check(parked.request.prompt.includes(own.account), "parked preview names original account");
      const next = await own.replace();
      const fresh = tool(f, await webSession(b, parked.session.id), integrationTools()![action], input, parked.turn.toolCalls[0].callId);
      await fresh.request();
      await confirm(web, parked.session, "old");
      const writes = () => f.setup.connector.attempts.filter(c => [next, own.connectedAccountId].includes(c.connectedAccountId));
      f.check(writes().length, "old consent sends nothing after replacement", 0);
      const before = writes().length;
      const again = await web.park([{ toolName: action, input }], "Fresh explicit send");
      await confirm(web, again.session, "fresh");
      f.check(writes().length === before + 1 && writes().at(-1)?.connectedAccountId === next, "fresh explicit approval sends once");
    });
  },
});
