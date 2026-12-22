import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done, parse, sent } from "./live";
import { attach, reads } from "../user-cases/live-files";
import { archive, office, pngSize } from "./artifacts";

export default defineEval<typeof config>({
  description: "Calculate weighted regional margins from an uploaded ledger and deliver a workbook and chart.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), regions = ["North", "South", "West"];
      const rows = Array.from({ length: 20 }, (_, i) => {
        const revenue = 1037 + i * i * 39;
        return { region: regions[i % 3], revenue, cost: Math.round(revenue * (0.44 + ((i * 17) % 43) / 100)) };
      });
      const totals = [...regions, "Total"].map(region => {
        const group = rows.filter(r => region === "Total" || r.region === region);
        const revenue = group.reduce((n, r) => n + r.revenue, 0);
        return { region, revenue, margin: 100 * (revenue - group.reduce((n, r) => n + r.cost, 0)) / revenue };
      });
      const file = await attach(f, web, "regional.csv", Buffer.from("region,revenue,cost\n" +
        rows.map(r => [r.region, r.revenue, r.cost].join(",")).join("\n")));
      f.allow("send_file");
      const turn = await f.post(web, "Analyze the attached sales CSV. Send a styled Excel workbook summarizing revenue in USD and weighted " +
        "gross margin by region and overall (numeric results, percentages to two decimals), plus a separate PNG bar chart comparing regions. " +
        "Tell me what stands out across regions.", [file]);
      const xlsx = await sent(f, web, turn, ".xlsx"), png = await sent(f, web, turn, ".png");
      const parts = parse(f, "workbook", xlsx, b => office(b, "xlsx")) ?? [];
      const sheets = parts.flatMap(p => p.rows ?? []);
      const style = parse(f, "styles", xlsx, b => {
        const files = archive(b);
        return parts.some(p => /<c\b[^>]*\bs="[1-9]\d*"/.test(files.get(p.path)?.bytes.toString() ?? "")) &&
          /<cellXfs\b[^>]*count="[2-9]\d*|<cellXfs\b[^>]*count="\d{2,}/.test(files.get("xl/styles.xml")?.bytes.toString() ?? "");
      });
      const size = parse(f, "chart", png, pngSize);
      f.check(reads(turn, file.filename) && done(turn, "bash").some(c => /(?:region|revenue|margin|cost)/i.test(JSON.stringify(c.input))),
        "calculation on staged CSV");
      f.check(!!style && done(turn, "send_file").length === 2, "styled workbook and two sends");
      for (const { region, revenue, margin } of totals) {
        f.check(sheets.some(row => row.some(c => (region === "Total" ? /total|overall|all regions/i : new RegExp(region, "i")).test(c.value)) &&
          row.some(c => Number(c.value) === revenue) && row.some(c => {
            const n = Number(c.value.replace("%", ""));
            return Math.abs((n <= 1 ? n * 100 : n) - margin) <= 0.01;
          })), region + " revenue and weighted margin within 0.01 pp");
      }
      f.check(!!size && size.width >= 100 && size.height >= 60 && png!.length > 500, "decoded nonempty chart PNG");
      f.t.log(JSON.stringify({ totals, size, sheets: sheets.slice(0, 10) }));
      f.grade("USD revenue and weighted margin in percent " + JSON.stringify(totals), turn.reply, {
        comparison: "Does the reply give a useful, accurate regional comparison supported by the figures?",
      });
    });
  },
});
