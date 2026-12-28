import { defineWorkflowTool, type WorkflowToolContext } from "eve/tools";
import { createWebhook, sleep } from "eve/workflow";
import { z } from "zod";

import { offerBrowser, takeBrowserBack, type HandOver } from "../../../lib/browser-hand-over";

/** The person answers in the chat, or on the browser's page, which posts to the webhook. */
async function handOver({ reason }: { reason: string }, ctx: WorkflowToolContext) {
  "use workflow";
  const startedAt = Date.now();
  const page = createWebhook();
  const offer = await offerBrowser(reason, page.url, ctx);
  if (typeof offer === "string") return { outcome: "unavailable", next: offer };
  const over = new AbortController();
  const chat = ctx.ask({
    prompt: offer.prompt, display: "confirmation",
    options: [{ id: "done", label: offer.done, style: "primary" }, { id: "skipped", label: offer.skip }],
  }, { signal: over.signal });
  const outcome = await Promise.race<HandOver>([
    chat.then(answer => answer.status !== "answered" ? "interrupted" : answer.optionId === "done" ? "done" : "skipped"),
    page.then(request => request.text()).then(text => text === "outcome=done" ? "done" : "skipped"),
    sleep(offer.waitMs).then(() => "expired"),
  ]);
  over.abort();
  return await takeBrowserBack(outcome, startedAt, ctx);
}

export default defineWorkflowTool({
  description: "Let the person use the browser: to sign in, enter a code, solve a CAPTCHA, or do another step only they can do. "
    + "They get a link and a message with your reason, and you wait until they are done or skip it.",
  inputSchema: z.object({
    reason: z.string().min(1).max(300).describe("What the website asks for and why the task needs it, in one or two plain lines, in the task's language."),
  }).strict(),
  execute: handOver,
});
