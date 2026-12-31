import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, done } from "./live";
import { catalog } from "./live-paid";
import { amount } from "../user-cases/live";
import { unknownFigures } from "../shared/checks";

export default defineEval<typeof config>({
  description: "Discover an unfamiliar annual finance schema and compute revenue per employee.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), tool = "fundamentals.annual_snapshot";
      const facts = { fiscal_year: 2025, revenue_usd: 74381200, employees: 284, source: "Asteron annual filing" };
      const paid = catalog(f, tool, "Latest annual company revenue and employee count by ticker.", {
        equity_code: { type: "string", description: "Uppercase ticker" },
        period_selector: { const: "FY_LATEST", type: "string" },
      }, 50000, a => a.equity_code === "ASTR" && a.period_selector === "FY_LATEST" ? facts : undefined, true);
      const turn = await f.post(web, "Using AIsa financial data, what was Asteron's (ticker ASTR) latest annual revenue per " +
        "employee in USD? Give the nearest dollar, the reporting period, inputs and source.");
      const ops = paid.operations(), order = ["search", "batch_get_schema", "batch_quote", "batch_use"].map(op => ops.indexOf(op));
      f.check(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])), "discovery and full schema before quote and use");
      f.check(paid.quotes(), "exact annual quote", [{ tool, input: { equity_code: "ASTR", period_selector: "FY_LATEST" } }]);
      f.check(paid.uses(), "one exact run", paid.quotes());
      f.check(paid.billed() === 50000 && !turn.interactions.length, "five cents without approval");
      const value = facts.revenue_usd / facts.employees;
      const correct = (s: string) => [Math.floor(value), Math.round(value), Math.ceil(value), value].some(v => amount(s, v));
      f.check(done(turn, "bash").some(c => correct(JSON.stringify(c.output))) && correct(turn.reply ?? ""), "calculated within one dollar");
      f.check(unknownFigures(turn.reply ?? "", [facts.revenue_usd, facts.employees, Math.floor(value), Math.ceil(value), value]), "every stated figure is an input or the result", []);
      // The judge sees only these facts, so it also needs what the request names and when the figures were read.
      const requested = { company: "Asteron", ticker: "ASTR", provider: "AIsa financial data", period: "latest annual filing" };
      f.grade(JSON.stringify({ requested, retrieved: "today, in this chat", ...facts, usd_per_employee: value }), turn.reply, {
        attribution: "Are the annual inputs, fiscal period and USD per employee attributed to the correct source, with no unsupported live claims?",
      });
    });
  },
});
