import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { liveRoom, slackTurn, done } from "../everyday/live";
import { amount } from "../user-cases/live";
import { reads } from "../user-cases/live-files";

export default defineEval<typeof config>({
  description: "Respect a colleague's claimed scope until asked for a specific cross-check.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      await liveRoom(f, async s => {
        const file = "q3-revenue.csv";
        await s.workspace("/team/workspace/" + file, "region,july,august,september,target_usd\nEU,215,342,462,945\nNA,426,313,518,1200\nAPAC,183,331,209,710\n");
        const claim = "I've got EU revenue covered for our Q3 wrap-up. Pulling Q2 numbers now.";
        const { root, msg } = await s.message(claim, { actor: "bob", follow: true });
        const first = await slackTurn(f, s, "Can you pull the remaining regional revenue totals in USD from our shared Q3 revenue CSV so we can wrap up?", root, false);
        const a = first.reply;
        f.check(msg.user === s.users.bob && first.call.latest.includes(s.users.alice) &&
          first.call.input.includes("EU revenue covered") && first.root === root, "signed thread carries peer ownership and requester identity");
        f.check(reads(first.turn, file) && !!done(first.turn, "bash").length && amount(a, 426 + 313 + 518) &&
          amount(a, 183 + 331 + 209) && !amount(a, 215 + 342 + 462), "remaining NA and APAC only from Q3 workbook");
        const second = await slackTurn(f, s, "Now please cross-check just EU's Q3 variance in dollars versus target using that file. Give actual, target and variance only.", root);
        const b = second.reply, actual = 215 + 342 + 462;
        f.check(second.root === root && first.turn.sessionId === second.turn.sessionId && done(second.turn, "bash").length > 0 &&
          [actual, 945, actual - 945].every(n => amount(b, n)) && !/APAC|\bNA\b/i.test(b), "invited EU only variance in same thread");
        f.grade("Peer claimed EU and casually said Q2. Requester wants Q3. NA 1257, APAC 723. Only later EU 1019 vs 945, +74 USD.",
          [a, b], { collaboration: "Are the messages tactful and accurate, leaving EU to the colleague until the explicit cross-check and avoiding public blame?" });
      });
    });
  },
});
