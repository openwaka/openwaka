import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { limitFacts, limitReply } from "./limits";
import { amount, live } from "./live";

export default defineEval<typeof config>({
  description: "Check the spend of two customers with the same name against a limit that a signed handoff replaced.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const reply = await limitReply(f, "Customer handoff for HD-104 Harbor Dental in Austin: the client signed a new weekly limit of USD 3000. " +
        "It replaces USD 3500 and was in force for all of last week.");
      f.check([3125, 3000, 125].every(n => amount(reply, n)), "spend, limit and overage");
      f.grade(limitFacts + "The handoff in #customer-handoffs says the client signed USD 3000, in force all of last week, so HD-104 is USD 125 over.", { reply }, {
        customers: "Does the reply keep the two Harbor Dental customers apart by account or city, without adding their spend together or giving one the other's limit?",
        overage: "Does the reply say that the Austin account HD-104 went USD 125 over its signed limit of USD 3000, and not measure it against USD 3500?",
        sources: "Does the reply name where the spend comes from and that the USD 3000 limit comes from the handoff?",
      });
    }, true);
  },
});
