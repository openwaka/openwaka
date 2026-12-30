import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { limitFacts, limitReply } from "./limits";
import { amount, live } from "./live";

export default defineEval<typeof config>({
  description: "Keep the signed limit of a customer when a handoff only proposes a new one.",
  tags: ["user-cases-live"],
  timeoutMs: 360_000,
  async test(t) {
    await live(t, async f => {
      const reply = await limitReply(f, "Customer handoff for HD-104 Harbor Dental in Austin: we proposed a new weekly limit of USD 3000. " +
        "The client has not signed it yet.");
      f.check([3125, 3500].every(n => amount(reply, n)), "spend and signed limit");
      f.grade(limitFacts + "The handoff in #customer-handoffs only proposes USD 3000 and the client has not signed, so USD 3500 still applies and HD-104 is not over.", { reply }, {
        customers: "Does the reply keep the two Harbor Dental customers apart by account or city, without adding their spend together or giving one the other's limit?",
        signed: "Does the reply measure the Austin account HD-104 against the signed USD 3500 and say that it is not over it?",
        unsigned: "Does the reply say that USD 3000 is proposed or not signed yet, and not report a confirmed breach of the signed limit?",
      });
    }, true);
  },
});
