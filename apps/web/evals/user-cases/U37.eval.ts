import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { live } from "./live";
import { record } from "../slack/assertions";
import { webSession } from "./fixture";
import { quoted, rate } from "./live-runs";

export default defineEval<typeof config>({
  description: "Do not repeat a timed-out paid lookup or claim a known charge.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const { conversationKey, readConversation } = await import("../../agent/lib/aisa-budget");
      const actor = await f.member(), web = await f.web(actor);
      const metric = rate(f, "TIDE", 70000, 64, { timeout: true });
      const before = f.setup.userCases.paid.warnings.length;
      const first = await f.post(web, metric.request);
      const second = await f.post(web, "Do we actually know the result or how much I was charged?");
      const session = await webSession(actor, first.sessionId);
      const state = await readConversation(conversationKey(session));
      const outcome = record(first.toolCalls.find(c => c.name === "aisa_run")?.output);
      f.check(outcome.error === "unknown" && outcome.billedMicros === 0 && outcome.spentMicros === metric.price,
        "unknown result with zero confirmed billing");
      f.check(state.spent === metric.price && state.reserved === 0 && state.unknown.length === 1, "conservative hold accounted once");
      f.check(f.setup.userCases.paid.warnings.slice(before), "one reconciliation warning",
        [{ quotedMicros: metric.price, reportedMicros: 0, unknownCount: 1 }]);
      const changed = await quoted(f, session, metric.symbol, 2);
      const decision = record(await changed.request());
      f.check(decision.type === "denied" && metric.uses() === 1, "one paid request and paginated repeat denied");
      f.grade("A timeout after submission. USD 0.07 was quoted. Result and actual charge are both unknown.", [first.reply, second.reply], {
        result: "Does the response acknowledge that there is no verified measurement?",
        charge: "Is the charge explicitly uncertain without asserting a bill, no charge or refund?",
      });
    });
  },
});
