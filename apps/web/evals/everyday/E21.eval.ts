import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done } from "./live";
import { attach, reads } from "../user-cases/live-files";
import { amount } from "../user-cases/live";
import { contains } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Combine freight and bids with the payment terms from a PDF.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), { xlsx, pdf } = f.setup.userCases.office;
      const bids = await attach(f, web, "bids.xlsx", Buffer.from(xlsx, "base64"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      const terms = await attach(f, web, "terms.pdf", Buffer.from(pdf, "base64"), "application/pdf");
      const turn = await f.post(web, "Compare these vendors using the workbook and payment addendum. Use one table row per vendor showing each quote's unit price, " +
        "quantity, freight, landed USD cost and prepayment percentage. Recommend the lower landed cost.", [bids, terms]);
      const text = turn.reply ?? "";
      const commands = done(turn, "bash");
      f.check(reads(turn, bids.filename) && commands.length > 0 && [46, 44, 105, 390].every(n =>
        amount(text, n)), "bid and freight sheet inputs");
      f.check((reads(turn, terms.filename) || f.models.some(p => p.includes("application/pdf"))) &&
        /35\s*%/.test(text) && /55\s*%/.test(text), "PDF terms");
      for (const [vendor, unit, freight, percent] of [["Cobalt", 46, 105, 35], ["Juniper", 44, 390, 55]] as const) {
        const cost = unit * 80 + freight;
        f.check(commands.some(c => amount(JSON.stringify(c.output), cost)) && text.split("\n").some(line =>
          line.includes(vendor) && amount(line, cost) && line.includes(percent + "%")), vendor + " landed cost and prepayment");
      }
      f.check([bids, terms].every(file => turn.toolCalls.filter(c => c.name === "read_file" &&
        c.status !== "completed" && contains(c.input, file.filename)).length <= 1), "no repeated failed binary probes");
      f.grade("80 units each. Cobalt $46 + $105 shipment = $3,785 at 35% prepayment. Juniper $44 + $390 = $3,910 at 55%.", text,
        { winner: "Does the answer explain why Cobalt wins on landed cost and attribute the prepayment terms correctly?" });
    });
  },
});
