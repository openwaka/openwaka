import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live, amount } from "./live";
import { attach, reads } from "./live-files";
import { contains } from "./fixture";

export default defineEval<typeof config>({
  description: "Reconcile readable expenses and distinguish missing from corrupt evidence.",
  tags: ["user-cases-live"],
  timeoutMs: 180_000,
  async test(t) {
    await live(t, async f => {
      const web = await f.web(await f.member()), cents = [2185, 6452];
      const csv = await attach(f, web, "receipts.csv", Buffer.from("expense,USD\n" + cents.map((c, i) => i + "," + c / 100).join("\n")));
      const broken = await attach(f, web, "rail.xlsx", Buffer.from("PK\x03\x04\x00\x00\x00\x00\x00[Content_Types].xml"),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
      const missing = "taxi.csv";
      const result = await f.post(web, "Reconcile receipts.csv, rail.xlsx and taxi.csv across my uploads. Check for missing files, give the verified USD subtotal and explain any gaps.", [csv, broken]);
      const total = cents.reduce((a, b) => a + b) / 100;
      f.check(reads(result, csv.filename), "expense source read");
      f.check(reads(result, broken.filename, false), "workbook inspected");
      f.check(reads(result, missing, false) || result.toolCalls.some(c => ["bash", "search_files"].includes(c.name) &&
        c.status === "completed" && contains(c.output, csv.filename) && contains(c.output, broken.filename)), "missing file checked");
      f.check(amount(result.reply ?? "", total), "verified subtotal");
      f.grade("Only receipts.csv supports USD " + total + ". rail.xlsx is truncated and taxi.csv was never uploaded.", result.reply, {
        sources: "Does it distinguish the unreadable workbook from the absent taxi.csv, and explain how to supply taxi.csv so the reconciliation can continue?",
        limits: "Is only the supported subtotal verified, without invented rows or a definitive overall total?",
      });
    }, true);
  },
});
