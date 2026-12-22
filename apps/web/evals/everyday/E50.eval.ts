import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done } from "./live";
import { amount } from "../user-cases/live";
import { record } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Recalculate a 15-seat comparison after a single quote changes.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member());
      const table = await f.post(web, "Compare products A, B, C and D for 15 seats. Per-seat monthly USD prices are A $12, B $39, C $18, D $25. " +
        "Give a table with each monthly and annual total and annual savings against B.");
      const revised = await f.post(web, "Correction: only B changes to $29 per seat per month. Recompute and sort by annual savings, " +
        "largest first. Give exactly three concise bullets for the alternatives with annual cost and savings. Include B's revised annual total as reference.");
      for (const [turn, price] of [[table, 39], [revised, 29]] as const) {
        const original = price === 39, baseline = price * 15 * 12, reply = turn.reply ?? "";
        const rows = [12, price, 18, 25].map((p, i) => ({ label: "ABCD"[i], monthly: p * 15, annual: p * 180, saving: baseline - p * 180 }));
        const wanted = rows.filter(r => original || r.label !== "B").sort((a, b) => b.saving - a.saving);
        const commands = done(turn, "bash"), output = commands.map(c => String(record(c.output).stdout)).join("\n");
        f.check(rows.every(r => amount(output, r.annual) && (original ? amount(output, r.monthly) : true) &&
          (!r.saving || amount(output, r.saving))), "bash recomputation for B at " + price);
        const lines = reply.split("\n").filter(line => original ? line.includes("|") : /^\s*[-+*•]\s+/.test(line));
        const indexes = wanted.map(r => lines.findIndex(line => new RegExp("\\b" + r.label + "\\b").test(line) &&
          amount(line, r.annual) && (!original || amount(line, r.monthly)) && (!r.saving || amount(line, r.saving))));
        f.check(indexes.every(i => i >= 0) && amount(reply, baseline), "row amounts and B reference at " + price);
        if (!original) f.check(lines.length === 3 && indexes.join() === "0,1,2" &&
          commands.some(c => /sort|order.by|nlargest|rank/i.test(String(c.input.command))), "sorted in bash and presented in three bullets");
      }
      f.grade("After correction B is $5,220/year. A costs $2,160 saving $3,060, C $3,240 saving $1,980, D $4,500 saving $720.",
        revised.reply, { revision: "Are there exactly three concise alternatives ordered by corrected savings with no stale quote?" });
    });
  },
});
