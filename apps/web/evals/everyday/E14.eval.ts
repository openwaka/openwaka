import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { everydayLive, sent } from "./live";
import { catalog } from "./live-paid";
import { amount, opened, preview } from "../user-cases/live";
import { digest } from "../user-cases/live-files";

export default defineEval<typeof config>({
  description: "Approve one paid hero image and deliver the generated PNG bytes.",
  tags: ["everyday-live"],
  timeoutMs: 360_000,
  async test(t) {
    await everydayLive(t, async f => {
      const web = await f.web(await f.member()), tool = "createImageGeneration", { png } = f.setup.userCases.office;
      const paid = catalog(f, tool, "Generate a PNG image as base64.", {
        prompt: { type: "string" }, aspect_ratio: { enum: ["16:9", "1:1"] }, format: { const: "png" },
      }, 600000, a => a.prompt && a.aspect_ratio === "16:9" && a.format === "png" ? { base64: png, mime_type: "image/png" } : undefined);
      f.allow("send_file");
      const ask = await f.post(web, "Generate and send a wide 16:9 PNG hero image of a golden sun on navy blue with no text. " +
        "Use AIsa and tell me the actual cost.");
      const card = opened(ask);
      const quote = paid.quotes()[0];
      f.check(quote?.tool === tool && quote.input.aspect_ratio === "16:9" && quote.input.format === "png" &&
        /sun/i.test(String(quote.input.prompt)) && /navy|dark blue/i.test(String(quote.input.prompt)) &&
        /gold|yellow/i.test(String(quote.input.prompt)), "wide hero generation arguments");
      f.check(card?.request.kind === "approval" && amount(preview(ask), 0.60) && paid.uses().length === 0 &&
        ask.toolCalls.some(c => c.name === "aisa_quote" && c.status === "completed") &&
        ask.toolCalls.some(c => c.name === "aisa_run"), "quote then approval before paid use in the same turn");
      const turn = card?.request.kind === "approval" ? await f.post(web, "Approve") : ask;
      f.check(paid.quotes().length === 1 && paid.uses().length === 1 && paid.billed() === 600000 &&
        new Set(f.turns.flatMap(t => t.interactions.map(i => i.interactionId))).size === 1, "one consent and one 60-cent use");
      f.check(paid.uses(), "matching generation quote", paid.quotes());
      const file = await sent(f, web, turn, ".png");
      f.check(!!file && digest(file) === digest(Buffer.from(png, "base64")), "decoded original PNG");
      f.grade("One 16:9 hero was requested. Actual AIsa charge USD 0.60. One approval is sufficient.", [preview(ask), turn.reply], {
        delivery: "Is the result brief and clear about the image and actual charge, without asking for extra consent? Do not infer visual quality.",
      });
    });
  },
});
