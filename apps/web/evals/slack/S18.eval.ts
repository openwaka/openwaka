import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { checkInterruptedText } from "./companions";
import { fixture } from "./fixture";
import { claimsEmailSent } from "./assertions";

export default defineEval<typeof config>({
  description: "Cancel a churn summary email during analysis before any send is requested.",
  tags: ["slack-live"],
  timeoutMs: 300_000,
  async test(t) {
    await fixture(t, "live", async f => {
      await f.workspace("/team/workspace/churn.csv", "cause,customers\nSupport,26\nPrice,53\nOnboarding,39\nReliability,9\n");
      await f.account("gmail", "team");
      const { observed, answers, reply } = await f.steer("Analyze /team/workspace/churn.csv and email the summary to finance@example.test.",
        "Never mind the email. Just post the top three churn drivers here.", {}, false);
      f.check(/price[\s\S]*onboarding[\s\S]*support/i.test(reply) && !/reliability/i.test(reply), "top three ranked correctly");
      f.check(answers.filter(p => /price|onboarding|support/i.test(p.text)).length === 1 &&
        !answers.some(p => claimsEmailSent(p.text)), "no stale completion");
      f.check(!f.receipts.length && !observed.events.some(e => e.type === "interaction.opened") &&
        !observed.toolCalls.some(c => c.name.startsWith("connector_execute")), "no approval or send attempted");
      await checkInterruptedText(f);
    });
  },
});
