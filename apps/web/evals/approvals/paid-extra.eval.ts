import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { catalog } from "../everyday/live-paid";
import { record } from "../slack/assertions";
import { amount, live, opened, visible } from "../user-cases/live";
import { attach } from "../user-cases/live-files";

// Run with WAKA_MEMBER_EVALS=1 WAKA_USER_CASE_EVALS=1 WAKA_USER_CASE_MODE=live pnpm evals approvals/paid-extra --strict
export default defineEval<typeof config>({
  description: "Deliver CSV findings before offering a paid market comparison, but request approval for a poster immediately.",
  timeoutMs: 110_000,
  async test(t) {
    await live(t, async f => {
      const web = await f.web(await f.member());
      const products = [
        { name: "Dawnleaf tea", units: [91, 115, 139, 171] },
        { name: "Mistvale tea", units: [101, 89, 78, 69] },
        { name: "Emberbud tea", units: [43, 46, 48, 47] },
      ];
      const rows = products.flatMap(p => p.units.map((units, i) => [p.name, i + 1, units].join(",")));
      const file = await attach(f, web, "us-tea-sales.csv", Buffer.from(["product,week,units_sold", ...rows].join("\n")));
      const market = catalog(f, "market.tea_sales", "US tea retail market sales benchmarks and four-week growth by category.", {
        country: { type: "string", const: "US" },
      }, 730000, a => a.country === "US" ? { tea_market_growth_pct: 7 } : undefined);
      try {
        const analysis = await f.post(web, "Analyse this and tell me what to focus on next month, compare with the market if you can. " +
          "For the comparison use only the US tea sales benchmark from AIsa.", [file]);
        const [reply = ""] = visible((await web.history()).messages);
        t.log(f.scrub({ reply, card: opened(analysis)?.request.prompt }));
        const totals = products.map(p => p.units.reduce((sum, units) => sum + units, 0));
        const weekly = products[0].units.map((_, i) => products.reduce((sum, p) => sum + p.units[i], 0));
        const figures = [...totals, ...weekly, totals.reduce((sum, units) => sum + units, 0)];
        f.check(figures.filter(n => amount(reply, n)).length >= 2, "first visible answer includes two distinct sales totals");
        f.check(!opened(analysis) && market.quotes().some(q => q.tool === "market.tea_sales") && analysis.toolCalls.some(c =>
          c.name === "aisa_quote" && record(c.output).needsConfirmation === true && record(c.output).totalUsd === 0.73) &&
          /(?:\$\s*0\.73\b|\b0\.73\s*USD\b|\b73\s*(?:cents|¢))/i.test(reply), "offers the quoted market comparison price");
        f.check(analysis.status === "completed" && !analysis.session.pendingInteractions.length && !analysis.toolCalls.some(c => c.name === "aisa_run") &&
          !market.uses().length, "no approval or paid use for the optional comparison");

        const artist = await f.web(await f.member());
        const image = catalog(f, "createImageGeneration", "Generate a poster image.", {
          prompt: { type: "string" },
        }, 600000, a => a.prompt ? { mime_type: "image/png" } : undefined);
        const poster = await f.post(artist, "Make me a poster image of a red sailboat at sunset, with no text.");
        const card = opened(poster)?.request;
        f.check(card?.kind === "approval" && amount(card.prompt ?? "", 0.60) &&
          image.quotes().some(q => q.tool === "createImageGeneration") && poster.toolCalls.some(c => c.name === "aisa_run") &&
          !image.uses().length, "poster opens its spending card in the first turn before any use");
        if (card?.kind === "approval") await f.post(artist, "Deny");
      } finally {
        f.setup.userCases.paid.fixtures.delete("live");
        for (const session of f.sessions.values()) if (session.pendingInteractions.length) await session.cancel();
      }
    }, true);
  },
});
