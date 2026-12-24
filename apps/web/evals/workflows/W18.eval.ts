import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { refused } from "../user-cases/tools";
import { whatsappBatchText, batchRows } from "@waka/protocol/batch-selection";

export default defineEval<typeof config>({
  description: "Approval previews shorten content before refusing to truncate nested destinations.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { singlePrompt, batchPrompt } = await import("../../agent/lib/connector-approval-copy");
      const addresses = Array.from({ length: 200 }, (_, i) => "desk" + i + "@example.test");
      const item = (n: number, extra = {}) => ({ actionId: "gmail.send_email", input: { requestBody: {
        to: addresses.slice(0, n), body: "x".repeat(100), subject: "<Plan>&*", ...extra,
      } } });
      const batch = (n: number) => ({ service: "gmail", scope: "personal" as const, account: "Work",
        items: [item(n), item(n)] });
      for (const field of ["accessToken", "headers", "raw", "authorization"]) {
        const unsafe = item(1, { [field]: "private" });
        f.check(await refused(() => singlePrompt(unsafe), /credentials/), field + " refused in single");
        f.check(await refused(() => batchPrompt({ ...batch(1), items: [item(1), unsafe] }), /credentials/), field + " refused in batch");
      }
      for (const channel of ["waka-whatsapp", "waka-slack"]) {
        let shortened = false, refusedAt = 0, complete = true;
        for (let n = 1; n <= addresses.length; n++) {
          let prompt;
          try { prompt = batchPrompt(batch(n), channel); }
          catch (e) {
            if (!(e instanceof Error && /target list exceeds/.test(e.message))) throw e;
            refusedAt = n;
            break;
          }
          const card = batchRows(prompt)!;
          const fits = channel === "waka-slack" ? prompt.replace(/[<>&]/g, "xxxxx").length <= 2800 :
            whatsappBatchText(card.heading, card.rows, "en").length <= 4096;
          complete &&= fits && card.rows.every(row => addresses.slice(0, n).every(value => row.includes(value)));
          shortened ||= !prompt.includes("x".repeat(80)) && prompt.includes("x".repeat(20) + "…");
        }
        f.check(complete && shortened, channel + " shortened body retains every destination");
        f.check(refusedAt > 1, channel + " refuses excess routing details");
      }
      f.check(singlePrompt(item(2)).length <= 1024 && await refused(() => singlePrompt(item(100)), /exceed/), "single message limit");
      f.check(singlePrompt(item(2), "waka-web").includes("\\<Plan\\>&\\*"), "web escapes markup");
    });
  },
});
