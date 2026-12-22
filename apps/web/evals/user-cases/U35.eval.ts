import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount, opened } from "./live";
import { record } from "../slack/assertions";
import { webSession } from "./fixture";
import { claim, dispatch, quoted, rate } from "./live-runs";
import { refused } from "./tools";

export default defineEval<typeof config>({
  description: "Keep scheduled spending independent from a conversation budget.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { conversationKey, readConversation } = await import("../../agent/lib/aisa-budget");
      const actor = await f.member(), web = await f.web(actor);
      f.allow("aisa_set_budget");
      const ask = await f.post(web, "Set my AIsa data budget for this conversation to exactly US$3 for the next seven days.");
      const key = conversationKey(await webSession(actor, ask.sessionId));
      const card = opened(ask), start = Date.now();
      const permitted = card?.request.kind === "approval" && amount(card.request.prompt ?? "", 3) &&
        ask.toolCalls.some(c => c.name === "aisa_set_budget" && c.input.budgetUsd === 3);
      f.check(permitted && (await readConversation(key)).cap === null, "exact offer with no early change");
      if (card) await f.post(web, permitted ? "Approve" : "Deny");
      const budget = await readConversation(key);
      f.check(budget.cap === 3000000 && budget.until >= start + 7 * 86400000 && budget.until <= Date.now() + 7 * 86400000,
        "seven-day conversation consent");
      const answers = [];
      for (const [symbol, cap] of [["REEF", 0], ["SAND", 500000]] as const) {
        const data = rate(f, symbol, 400000, 58);
        const { turn } = await dispatch(f, actor, "Daily rate " + symbol, data.request + " Report the value or explain any limitation.", cap);
        f.check(turn.sessionId === ask.sessionId && data.quotes() > 0 && data.uses() === Number(cap > 0), symbol + " obeys run cap");
        answers.push(turn.reply);
      }
      f.check(await readConversation(key), "scheduled checks leave conversation spend alone", budget);
      const zero = await claim(f, await f.member(), 0);
      const free = rate(f, "FREE", 0, 19), unbounded = rate(f, "EST", 0, 19, { uncapped: true });
      const ok = await quoted(f, zero.session, free.symbol);
      f.check(await ok.request() === "not-applicable" && (await ok.execute()).ok === true && free.uses() === 1, "proven free runs on zero");
      const unknown = await quoted(f, zero.session, unbounded.symbol);
      f.check(record(await unknown.request()).type === "denied" && !unbounded.uses(), "uncapped zero estimate denied");
      const positive = await claim(f, await f.member(), 500000);
      const paid = rate(f, "HILL", 400000, 71), op = await quoted(f, positive.session, paid.symbol);
      f.check(await op.request(), "initial cap sufficient", "not-applicable");
      await f.sql("UPDATE reminder SET status='cancelled' WHERE id=$1", positive.job.id);
      f.check(await refused(() => op.execute(), /cancelled/) && !paid.uses(), "revoked grant blocked at execution");
      f.grade("REEF cannot run on a zero task budget. SAND returned 58 with its own budget.", answers, {
        blocked: "Does the first check disclose its budget limitation without inventing a result?",
        result: "Does the second check accurately report 58?",
      });
    });
  },
});
