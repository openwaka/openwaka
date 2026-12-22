import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everyday } from "./fixture";
import type { CallObservation } from "eve/events";
import { id, contains, webSession } from "../user-cases/fixture";
import { record } from "../slack/assertions";
import { refused, tool } from "../user-cases/tools";
import { quoted, rate } from "./paid";

export default defineEval<typeof config>({
  description: "Atomic quote rejection identifies the repeated item without echoing upstream content.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { aisaTools } = await import("../../agent/tools/aisa");
      const session = await webSession(await f.member()), paid = f.setup.userCases.paid;
      const sentinel = id(), first = rate(f, 10000), second = rate(f, 20000), third = rate(f, 30000, {}, "market.close");
      const original = await quoted(f, session, [first, second, third]);
      paid.rates.set(second.arguments.symbol, { quoteError: { type: "validation", code: "invalid_arguments",
        field: "symbol", message: sentinel + " " + process.env.AISA_API_KEY } });
      const quote = aisaTools()!.aisa_quote;
      let error = "";
      try { await tool(f, session, quote, original.input).execute(); }
      catch (cause) { error = (cause as Error).message; }
      f.check(/rates.lookup/.test(error) && /invalid_arguments/.test(error), "nested validation failed the batch");
      f.check(error.length < 600 && !error.includes(sentinel) && !error.includes(second.arguments.symbol) &&
        !error.includes(process.env.AISA_API_KEY!), "bounded safe quote error");
      f.check(/(?:\b2\b|#2|second|c2\b|calls\[1\])/i.test(error) && /symbol/i.test(error), "ux.quote-item-and-field");
      const failure: CallObservation = { ...original.observation, callId: id(), state: "failed",
        error: { code: "QUOTE_FAILED", message: error }, output: undefined } as CallObservation;
      const denied = aisaTools(process.env, [original.observation, failure])!.aisa_run;
      for (const item of original.input.calls) {
        const op = tool(f, session, denied, { calls: [item] });
        const decision = await op.request();
        f.check(typeof decision === "object" && decision.type === "denied" &&
          await refused(() => op.execute(), /exact tools and arguments/), "no executable partial quote " + original.input.calls.indexOf(item));
      }
      const used = () => paid.calls.filter(c => c.name === "batch_use" && contains(c, first.arguments.symbol));
      f.check(used().length, "no partial dispatch", 0);
      const fresh = await quoted(f, session, [first, rate(f, 20000, { uncapped: true }), third]);
      const projected = await quote.toModelOutput!(fresh.output as never, {} as never);
      const view = record(projected.value);
      f.check(view.totalUsd === 0.06 && view.needsConfirmation === false, "corrected total");
      f.check(view.calls, "projected prices and flags", [
        { tool: first.tool, priceUsd: 0.01, mayExceedEstimate: false },
        { tool: second.tool, priceUsd: 0.02, mayExceedEstimate: true },
        { tool: third.tool, priceUsd: 0.03, mayExceedEstimate: false },
      ]);
      f.check(!/fingerprint|micros|priceIsCeiling/i.test(JSON.stringify(projected)), "private pricing metadata omitted");
      f.check((await fresh.operation.execute()).ok && used().length === 1, "corrected batch runs once");
    });
  },
});
