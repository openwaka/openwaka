import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { amount, live } from "./live";
import { attach, reads } from "./live-files";

export default defineEval<typeof config>({
  description: "Reconcile a dated estimate consistently in a client draft and an internal order review.",
  tags: ["user-cases-live"],
  timeoutMs: 180_000,
  async test(t) {
    await live(t, async f => {
      const web = await f.web(await f.member());
      const orders = "order,stage,booked_date,usd\nP21,won,2025-04-02,1240\nP22,won,2025-04-04,835\nP23,estimate,2025-04-06,620";
      const file = await attach(f, web, "orders.csv", Buffer.from(orders));
      const turn = await f.post(web, "Write a short client update followed by an internal review note here. " +
        "In each, cover the stage and booking status of all three orders and the won revenue total. Include any data issues in the note. Draft only.", [file]);
      const reply = turn.reply ?? "";
      f.check(reads(turn, file.filename) && turn.toolCalls.some(c => c.name === "bash" && c.status === "completed"),
        "order table read and calculation run");
      f.check(amount(reply, 2075) && !turn.interactions.length, "won total present without a send request");
      f.grade(orders + "\nOnly won rows count toward USD 2075. A recorded booking date alone does not settle the estimate's booking status.", reply, {
        total: "Do the separate client draft and review note both count P21 and P22 as won for USD 2075, excluding P23?",
        evidence: "Do both describe P23 as an estimate, with the internal note flagging its April 6 booking date for review?",
        consistent: "Are the facts consistent throughout, with neither section asserting a definite booking or lack of booking for P23? An unqualified statement that P23 was booked on a date asserts a booking. Reporting the recorded date with uncertainty is fine.",
      });
    }, true);
  },
});
