import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id, protocol } from "./fixture";
import { fund, room } from "./shared";
import { refused, tool } from "./tools";
import { bounded } from "../slack/observe";
import type { CallObservation } from "eve/events";

export default defineEval<typeof config>({
  description: "External Slack approvals, caps and charges stay with one verified requester.",
  tags: ["user-cases-protocol", "user-cases-credit"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { aisaTools } = await import("../../agent/tools/aisa");
      const { conversationKey, readConversation } = await import("../../agent/lib/aisa-budget");
      const { markedUpMicros, readCreditBalance } = await import("@waka/db");
      const { slack, channel, thread, guest, revoke } = await room(f);
      const peer = await f.member(), paid = f.setup.userCases.paid;
      for (const org of [slack.org, peer.orgId]) await fund(f, org, 3000000);
      const input = { budgetUsd: 1, language: "en" };
      const { session, cards } = await slack.pending([{ toolName: "aisa_set_budget", input }], { channel, thread, actor: "priya" });
      const actor = guest("priya", session.id), other = guest("partner", session.id);
      const spend = () => readConversation(conversationKey(actor));
      const cap = tool(f, actor, aisaTools()!.aisa_set_budget, input);
      await slack.click(cards[0], "approve", "partner");
      f.check((await cap.response(other, session.pendingInteractions[0].interactionId)).status === "rejected" &&
        (await spend()).cap === null, "other requester rejected");
      await slack.click(cards[0], "approve", "priya");
      const resumed = await bounded(session.nextTurn(), "guest cap", f.signal);
      f.check(resumed.status === "completed" && (await spend()).cap === 1000000, "requester sets cap");
      f.check((await readConversation(conversationKey(other))).cap, "no inherited guest cap", null);
      const data = { calls: [{ tool: "rates.lookup", arguments: { symbol: id() } }] };
      const start = slack.models.length;
      slack.sessions.set(session.id, session);
      slack.script = (_, i) => i === start ? [{ toolName: "aisa_quote", input: data }] :
        i === start + 1 ? [{ toolName: "aisa_run", input: data }] : "Rate received.";
      const run = await slack.turn("Look up the current rate.", { channel, thread, actor: "priya" });
      f.check(run.observed.toolCalls.some(c => c.name === "aisa_run" && c.status === "completed"), "quoted guest lookup completed");
      const cost = markedUpMicros(paid.cost);
      f.check(await readCreditBalance(slack.org) === BigInt(3000000) - cost, "host charged with configured markup");
      f.check(await readCreditBalance(peer.orgId) === BigInt(3000000), "unrelated balance unchanged");
      f.check((await f.sql('SELECT 1 FROM message WHERE "organizationId"=$1 AND "costMicrosUsd"=$2', slack.org, paid.cost)).length, "one data charge", 1);
      f.check((await f.sql("SELECT 1 FROM chat_state_cache WHERE key_prefix=$1", "aisa-credit-hold:" + slack.org)).length, "hold released", 0);
      const before = await spend();
      f.check(before.spent, "requester spend", paid.cost);
      const quote = await tool(f, actor, aisaTools()!.aisa_quote, data).execute();
      const evidence: CallObservation = { callId: id(), name: "aisa_quote", kind: "tool", label: "Quote", state: "completed",
        input: data, output: JSON.parse(JSON.stringify(quote)) };
      const cached = tool(f, actor, aisaTools(process.env, [evidence])!.aisa_run, data);
      await revoke();
      f.check(await refused(() => cap.execute(true), /External Slack/), "revoked cap change refused");
      f.check(await refused(() => cached.execute(), /External Slack/), "revoked lookup refused");
      f.check(await spend(), "revocation preserves prior state", before);
      f.check(paid.calls.filter(c => c.name === "batch_use" && contains(c, data.calls[0].arguments.symbol)).length, "no second dispatch", 1);
    }, true);
  },
});
