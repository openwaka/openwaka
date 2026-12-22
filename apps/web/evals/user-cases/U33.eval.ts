import { defineEval } from "eve/evals";
import type config from "../evals.config";
import type { CallObservation } from "eve/events";
import { contains, id, protocol, webSession } from "./fixture";
import { refused, tool } from "./tools";

export default defineEval<typeof config>({
  description: "A paid run requires an exact, current, successful quote.",
  tags: ["user-cases-protocol", "user-cases-core"],
  timeoutMs: 120_000,
  async test(t) {
    await protocol(t, async f => {
      const { aisaTools } = await import("../../agent/tools/aisa");
      const actor = await f.member(), session = await webSession(actor);
      const first = { tool: "rates.lookup", arguments: { symbol: id(), query: { days: [1, 2], period: 7 } } };
      const second = { tool: "rates.lookup", arguments: { symbol: id(), query: { days: [3, 4], period: 9 } } };
      const changed = { ...first, arguments: { ...first.arguments, query: { days: [1, 2], period: 8 } } };
      const flipped = { ...first, arguments: { ...first.arguments, query: { days: [2, 1], period: 7 } } };
      const reordered = { ...second, arguments: { query: { period: 9, days: [3, 4] }, symbol: second.arguments.symbol } };
      const paid = f.setup.userCases.paid;
      const uses = () => paid.calls.filter(c => c.name === "batch_use" &&
        [first, second].some(item => contains(c, item.arguments.symbol)));
      const input = { calls: [first, second] };
      const quote = (input: object) => tool(f, session, aisaTools()!.aisa_quote, input).execute();
      const offered = await quote(input);
      const observations: CallObservation[] = [{ name: "aisa_quote", label: "Quote", kind: "tool", callId: id(),
        input, output: JSON.parse(JSON.stringify(offered)), state: "completed" }];
      async function reject(label: string, calls: typeof input.calls, evidence = observations) {
        const op = tool(f, session, aisaTools(process.env, evidence)!.aisa_run, { calls });
        const decision = await op.request();
        f.check(typeof decision === "object" && decision.type === "denied" && decision.reason.includes("aisa_quote"), label + " policy denies");
        f.check(await refused(() => op.execute(), /exact tools and arguments/), label + " execution refuses");
      }
      await reject("missing", [first], []);
      await reject("edited argument", [changed]);
      await reject("reordered array", [flipped]);
      await reject("mixed batch", [second, changed]);
      const headers = { "x-waka-eval-member": actor.memberId };
      f.script = (_, i) => i === 0 ? [{ toolName: "aisa_quote", input }] :
        i === 2 ? [{ toolName: "aisa_run", input }] : "Done.";
      const prior = await t.send("Quote " + f.key, { headers });
      const later = await prior.session.send("Use previous quote", { headers });
      f.check(prior.toolCalls.some(c => c.name === "aisa_quote" && c.status === "completed") &&
        later.toolCalls.some(c => c.name === "aisa_run" && c.status !== "completed"), "native previous turn quote unavailable");
      paid.failures.add(first.arguments.symbol);
      f.check(await refused(() => quote({ calls: [first] }), /could not quote/), "failed re-quote observed");
      observations.push({ name: "aisa_quote", label: "Quote", kind: "tool", callId: id(), input: { calls: [first] }, state: "failed", error: { code: "QUOTE_FAILED", message: "Quote failed" } });
      await reject("invalidated quote", [first]);
      f.check(uses().length, "no paid attempts for refused inputs", 0);
      const op = tool(f, session, aisaTools(process.env, observations)!.aisa_run, { calls: [reordered] });
      f.check(await op.request(), "object key order is neutral", "not-applicable");
      const result = await op.execute();
      f.check(result.ok && contains(result, second.arguments.symbol) && contains(result, 73 + ""), "unaffected lookup returns quoted data");
      f.check(uses().map(c => c.arguments.calls.map((r: { arguments: unknown }) => r.arguments)), "one paid call with exact arguments", [[second.arguments]]);
    });
  },
});
