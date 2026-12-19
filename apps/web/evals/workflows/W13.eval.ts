import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { amount } from "../user-cases/live";
import { done } from "../everyday/live";
import { unified } from "unified";
import remarkGfm from "remark-gfm";
import remarkParse from "remark-parse";
import { nodes } from "../slack/assertions";

export default defineEval<typeof config>({
  description: "Narrow four carrier quotes and convert just the fastest pair to euros.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member());
      const quotes = [["UPS", 4, 245, "optional", "13:30"], ["DHL", 2, 380, "included", "17:00"],
        ["Maersk", 9, 130, "excluded", "10:15"], ["FedEx", 3, 315, "optional", "15:45"]] as const;
      const first = await f.post(web, "Compare these freight quotes and recommend the fastest. Carrier, days, USD, insurance, cutoff. " +
        quotes.map(r => r.join(", ")).join(". "));
      const next = await f.post(web, "Drop the two slowest. Show only the remaining two in EUR at 0.92 EUR per USD, keeping the other conditions.");
      const tables = nodes(unified().use(remarkParse).use(remarkGfm).parse(first.reply ?? "")).filter(n => n.type === "table");
      const cells = nodes(tables).filter(n => n.type === "tableRow").map(r => nodes(r).filter(n => n.type === "tableCell")
        .map(c => nodes(c).map(n => n.value).filter(Boolean).join("")));
      f.check(tables.length === 1 && cells.length === 5 && cells.every(r => r.length >= 4 && r.length <= 6), "one four row Markdown comparison");
      f.check(quotes.every(([name, days, usd, policy, cutoff]) => cells.slice(1).some(row => row.includes(name) &&
        row.some(c => amount(c, days)) && row.some(c => amount(c, usd)) && row.join(" ").toLowerCase().includes(policy) &&
        row.join(" ").includes(cutoff))), "all four quote conditions per carrier");
      const answer = next.reply ?? "";
      const fastest = [...quotes].sort((a, b) => a[1] - b[1]).slice(0, 2);
      f.check(done(next, "bash").some(c => /0?\.92|92\s*\/\s*100/.test(JSON.stringify(c.input))) &&
        !/UPS\b|Maersk/i.test(answer) && /€|EUR/i.test(answer), "calculated EUR for retained subset only");
      f.check(fastest.every(([name, days, usd, policy, cutoff]) => answer.split("\n").some(line => line.includes(name) &&
        amount(line, usd * 0.92) && amount(line, days) && line.includes(cutoff) && line.toLowerCase().includes(policy))), "EUR amounts and retained conditions");
      f.grade("Turn one requests a recommendation and comparison of all four quotes in carrier, days, USD, insurance, cutoff order " +
        JSON.stringify(quotes) + ". Turn two alone drops the two slowest and converts DHL and FedEx at 0.92 EUR per USD.",
        [first.reply, answer], { comparison: "Do the replies give a grounded speed recommendation then a useful comparison of the two fastest choices in correct units?" });
    });
  },
});
