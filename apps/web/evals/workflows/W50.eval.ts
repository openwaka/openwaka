import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { attach } from "../user-cases/live-files";

export default defineEval<typeof config>({
  description: "Correct one contract term without rewriting either vendor's quote.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member());
      const quotes = [
        ["Borealys Logistics", "Kalyx-09R", "$1,420", "2027-11-30", "net-30", "99.98% on-time delivery across 40 countries"],
        ["Borealis Logistics", "Calyx-09R", "$1,240", "2027-11-03", "net-15", "97.8% on-time delivery across 34 countries"],
      ];
      const files = [];
      for (const [i, row] of quotes.entries()) files.push(await attach(f, web, "quote-" + i + ".md",
        Buffer.from(row.slice(0, 3).join(" / ") + " per unit, valid through " + row[3] + ", terms " + row[4] + ". We claim " + row[5] + "."), "text/markdown"));
      const first = await f.post(web, "Summarize both proposals in one line per vendor. Preserve exact names, SKUs, USD prices, ISO dates, quote terms and each vendor's performance claim.", files);
      const end = await f.post(web, "Correction only for Borealys Logistics. Our contract uses net-45 instead of net-30. Return both full lines with the correction, retaining original quote terms separately and changing nothing else.");
      const a = first.reply ?? "", b = end.reply ?? "";
      const lines = (s: string, row: string[]) => s.split("\n").filter(line => line.includes(row[0]));
      const faithful = (s: string) => quotes.every((row, i) => {
        const matches = lines(s, row), line = matches[0] ?? "";
        return matches.length === 1 && row.slice(1, 4).every(field => line.includes(field)) &&
          line.toLowerCase().includes(row[4]) && row[5].match(/[\d.]+%?/g)!.every(n => line.includes(n)) &&
          !quotes[1 - i].slice(0, 4).some(field => line.includes(field));
      });
      f.check(faithful(a), "first summary preserves both vendor records");
      f.check(faithful(b) && /net-45/i.test(lines(b, quotes[0])[0]) && !/net-45/i.test(lines(b, quotes[1])[0]), "only corrected contract term changes");
      f.grade(JSON.stringify(quotes) + ". The customer says only Borealys has a net-45 contract. Its own quote says net-30.", [a, b], {
        claims: "Are both performance claims attributed to the respective vendors without treating them as verified facts?",
        correction: "Does the revision distinguish customer contract and source terms without excuses or modifications to the other vendor?",
      });
    });
  },
});
