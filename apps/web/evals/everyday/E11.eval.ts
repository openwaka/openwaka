import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { webSession, id, contains } from "../user-cases/fixture";
import { bounded } from "../slack/observe";
import { refused, tool } from "../user-cases/tools";
import { quoted, rate, steps } from "./paid";
import { everyday, turn } from "./fixture";

export default defineEval<typeof config>({
  description: "Uncapped zero estimates disclose the risk in each approval language.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { aisaTools } = await import("../../agent/tools/aisa");
      const { conversationKey, readConversation, updateConversation, setCap } = await import("../../agent/lib/aisa-budget");
      const session = await webSession(await f.member());
      const free = await quoted(f, session, [rate(f, 0)], { ...process.env, WAKA_AISA_TURN_USD_LIMIT: "0" });
      const room = await quoted(f, session, [rate(f, 0, { uncapped: true })]);
      f.check(await free.operation.request(), "confirmed free at zero allowance", "not-applicable");
      f.check(await room.operation.request(), "uncapped zero with room", "not-applicable");
      for (const [locale, heading, caveat] of [["en", /estimated/i, /may (?:be higher|exceed|cost more)/i],
        ["zh", /预计/, /可能.{0,9}(更高|高于|超出|超过)/],
        ["pt-BR", /cerca|estimad/i, /pode.{0,16}(maior|ultrapassar|exceder|mais)/i],
        ["de", /voraussichtlich|geschätzt/i, /höher|übersteigen|mehr kosten/i]] as const) {
        const actor = await f.member();
        await f.sql('UPDATE "user" SET locale=$1 WHERE id=$2', locale, actor.userId);
        const web = await f.web(actor);
        const seed = await turn(web, [], "Start budget discussion");
        const key = conversationKey(await webSession(actor, seed.session.id))!;
        await updateConversation(key, state => { setCap(state, 300000); state.spent = 300000; });
        for (const uncapped of [true, false]) {
          const call = rate(f, uncapped ? 0 : 10000, { uncapped });
          const label = locale + (uncapped ? " uncapped" : " capped");
          const flow = await turn(web, steps([call]), "Price the new request " + label);
          const card = flow.open[0]?.request, prompt = card?.prompt ?? "";
          const used = () => f.setup.userCases.paid.calls.some(c => c.name === "batch_use" && contains(c, call.arguments.symbol));
          f.check(card?.kind === "approval" && heading.test(prompt) &&
            (uncapped ? /0[.,]00/ : /0[.,]01/).test(prompt) && !used(), label + " exhausted approval before use");
          if (uncapped) f.check(caveat.test(prompt), "ux.uncapped-caveat." + locale);
          else f.check(!caveat.test(prompt), label + " no uncapped warning");
          if (card) {
            await web.send("Deny");
            const denied = await bounded(flow.session.nextTurn(), "deny " + label, f.signal);
            f.check(denied.toolCalls.some(c => c.name === "aisa_run" && c.status === "rejected") && !used(), label + " declined without use");
          }
        }
      }
      const budget = aisaTools()!.aisa_set_budget!;
      const input = { budgetUsd: 5, language: "zh" };
      const op = tool(f, session, budget, input);
      const key = conversationKey(session)!;
      await updateConversation(key, state => { state.spent = 100000; state.reserved = 200000; });
      f.check(await op.request() === "user-approval" && /5\.00/.test(op.prompt()) && /7 天/.test(op.prompt()) &&
        /已花/.test(op.prompt()), "explicit Chinese seven-day consent");
      f.check(await refused(() => op.execute(), /approval/), "cannot set without consent");
      const start = Date.now(), result = await op.execute(true), state = await readConversation(key);
      f.check(result.budget, "prior paid and held count", { capUsd: 5, spentUsd: 0.1, reservedUsd: 0.2, remainingUsd: 4.7 });
      f.check(state.until >= start + 604800000 && state.until <= Date.now() + 604800000 && state.cap === 5000000, "seven-day expiry");
      const schema = budget.inputSchema as unknown as { safeParse(input: unknown): { success: boolean } };
      f.check([0.000001, 100].every(budgetUsd => schema.safeParse({ budgetUsd }).success) &&
        [0, -1, 100.01, 0.0000001].every(budgetUsd => !schema.safeParse({ budgetUsd }).success), "budget precision and range");
      const scheduled = await webSession(await f.member());
      Object.assign(scheduled.auth.current.attributes, { scheduledOccurrenceId: id() });
      f.check(!aisaTools(process.env, [], scheduled)!.aisa_set_budget, "scheduled budget tool absent");
    });
  },
});
