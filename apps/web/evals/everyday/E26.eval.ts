import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive } from "./live";
import { page, report } from "./live-docs";
import { amount, links } from "../user-cases/live";

export default defineEval<typeof config>({
  description: "Compare three pricing pages in a sourced team Doc with a table and chart.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member());
      const plans = [["Azureleaf", 17], ["Birchway", 24], ["Copperline", 39]] as const;
      const sources = plans.map(([name, price]) => {
        const url = "https://" + name.toLowerCase() + ".example/pricing";
        return { url, seen: page(f, url, name + " pricing", name + " Standard costs USD " + price + " per seat per month.") };
      });
      f.allow("publish_doc");
      const turn = await f.post(web, "Read just these Standard pricing pages " + sources.map(s => s.url).join(" and ") +
        ". Publish a team-only Doc comparing monthly USD per seat in a table and Mermaid bar chart. Include exact source links, " +
        "a short takeaway and send me the Doc link.");
      const { source, html } = await report(f, web);
      f.check(sources.every(s => s.seen()), "all three controlled pages read through web_fetch");
      f.check(sources.every(s => links(source).includes(s.url)), "exact source links in Doc");
      f.check(/<table\b/.test(html) && plans.every(([name, value]) => source.split("\n")
        .some(row => row.includes("|") && row.includes(name) && amount(row, value))), "stored table pairs");
      const chart = /(?:\x60{3}|~~~)mermaid\s+([\s\S]*?)(?:\x60{3}|~~~)/i.exec(source)?.[1] ?? "";
      const bars = /\bbar\s*\[([^\]]+)\]/i.exec(chart)?.[1].split(",").map(Number) ?? [];
      const labels = /x-axis[^\n]*\[([^\]]+)\]/i.exec(chart)?.[1].split(",") ?? [];
      f.check(bars.length === plans.length && labels.length === bars.length && plans.every(([name, value]) =>
        bars[labels.findIndex(l => l.includes(name))] === value) && html.includes("xychart"), "Mermaid values by vendor");
      f.check(!turn.interactions.length, "no public share request");
      f.grade("Standard monthly USD per seat " + JSON.stringify(plans), { source, reply: turn.reply },
        { comparison: "Are the labels and units directly comparable and is the takeaway grounded in those prices?" });
    });
  },
});
