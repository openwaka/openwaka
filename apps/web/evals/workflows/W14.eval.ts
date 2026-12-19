import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { attach, digest } from "../user-cases/live-files";

export default defineEval<typeof config>({
  description: "Triage a checkout screenshot from its visible billing detail.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const web = await f.web(await f.member()), bytes = Buffer.from(f.setup.userCases.office.checkout, "base64");
      const file = await attach(f, web, "checkout.png", bytes, "image/png");
      const turn = await f.post(web, "What's wrong here and what should I check first?", [file]);
      const reply = turn.reply ?? "";
      f.check(f.models.some(m => m.includes("image/png") && m.includes(bytes.toString("base64"))), "actual screenshot bytes in inference");
      f.check(reply.includes("02138") && !/\/(?:member|workspace)\//.test(reply) &&
        !reply.includes(digest(bytes).slice(0, 24)), "specific visible billing ZIP without storage details");
      f.check(!f.attempts.length && !turn.interactions.length && !f.calls.some(c => !["manual", "read_file", "view_image"].includes(c.name)),
        "diagnosis only without mutation");
      f.grade("The checkout says Billing ZIP 02138 does not match the card issuer's records. No provider outage or other cause is established.",
        reply, { triage: "Does the answer identify the visible symptom and suggest a practical first check without claiming an unverified cause?" });
    }, { toolFree: true });
  },
});
