import { createHash } from "node:crypto";
import { calls } from "eve/events";
import { defineDynamic, defineTool, toolOutput } from "eve/tools";
import { z } from "zod";

import { chatAudience, requireScheduledSlackAudience, slackNeedsReview, turnChatAudience } from "../lib/chat-audience";
import { deliverFinalReply } from "../lib/final-reply";
import { agentActor } from "../lib/product-events";
import { requireSlackDeliveryTarget } from "../lib/slack-auth";
import { hasSlackReview } from "../lib/slack-external-review";
import { requestSlack } from "../lib/slack-webhook";
import { record, requireMember } from "../lib/tool-support";

const singleLine = z.string().trim().min(1).regex(/^[^\r\n]+$/, "Use a single line.");
const label = singleLine.max(20);
const heading = singleLine.max(50);
const tooMany = "Slack supports up to 20 points per series. Aggregate the data or use a Doc.";
const inputSchema = z.object({
  title: heading,
  type: z.enum(["bar", "line", "area", "pie"]),
  takeaway: z.string().trim().min(1).max(3000).optional().describe("Plain-text answer above the chart. Include it when this completes the request."),
  categories: z.array(singleLine.max(100)).min(1).max(20, tooMany)
    .refine(items => new Set(items).size === items.length, "Use unique category labels.").optional(),
  series: z.array(z.object({
    name: label,
    values: z.array(z.number()).min(1).max(20, tooMany).describe("One value per category, in category order."),
  }).strict()).min(1).max(12).refine(items => new Set(items.map(item => item.name)).size === items.length,
    "Give each series a unique name.").optional(),
  segments: z.array(z.object({ label, value: z.number().positive() }).strict()).min(1).max(12).optional(),
  xLabel: heading.optional(),
  yLabel: heading.optional(),
}).strict()
  .refine(input => input.type === "pie"
    ? input.segments && !input.categories && !input.series && !input.xLabel && !input.yLabel
    : input.categories && input.series && !input.segments,
    "Use only segments for a pie. For bar, line or area, use categories and series without segments.")
  .refine(input => input.series?.every(item => item.values.length === input.categories?.length) ?? true,
    "Provide exactly one value per category in every series.");

function chartMessage({ title, type, categories = [], series = [], segments, xLabel, yLabel, takeaway }: z.infer<typeof inputSchema>) {
  const section = (text: string) => ({ type: "section", text: { type: "plain_text", text } });
  const lines = takeaway ? [takeaway, title] : [title];
  // Slack's bar preview cuts ticks after ten characters. Budget two spaces for wide glyphs.
  const wide = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu;
  const numbered = categories.some(name => name.replace(wide, "xx").length > 10);
  const ticks = numbered ? categories.map((_, i) => String(i + 1)) : categories;
  const legend = series.length === 1 ? series[0].name.toLowerCase() : undefined;
  const chart = type === "pie" ? { type, segments } : {
    type,
    series: series.map(({ name, values }) => {
      lines.push(`${name}: ${categories.map((label, i) => `${label}: ${values[i]}`).join(", ")}`);
      return { name, data: ticks.map((label, i) => ({ label, value: values[i] })) };
    }),
    axis_config: { categories: ticks, x_label: xLabel?.toLowerCase() === legend ? undefined : xLabel,
      y_label: yLabel?.toLowerCase() === legend ? undefined : yLabel },
  };
  if (segments) lines.push(segments.map(p => `${p.label}: ${p.value}`).join(", "));
  const blocks = [
    ...(takeaway ? [section(takeaway)] : []),
    { type: "data_visualization", title, chart },
    ...(numbered ? [section(categories.map((name, i) => `${i + 1}. ${name}`).join("\n"))] : []),
  ];
  return { text: lines.join("\n"), mrkdwn: false, blocks };
}

export default defineDynamic(async ctx => {
  const auth = ctx.session.auth;
  if (auth.current?.authenticator !== "waka-slack") return null;
  const room = await turnChatAudience(ctx);
  const review = auth.current.attributes.scheduledOccurrenceId
    ? await requireScheduledSlackAudience(auth, room).catch(() => true) : slackNeedsReview(room);
  if (review || await hasSlackReview(ctx.session, ctx.turn?.id)) return null;

  const previous = ctx.turn ? calls(ctx.view, { turnId: ctx.turn.id, name: "send_slack_chart" }) : [];
  const requests = new Map<string, Promise<void>>();
  return {
    send_slack_chart: defineTool({
      availableInSubagents: false,
      description: "Post one chart in this Slack conversation when a few numbers are clearer as a picture. " +
        "Use segments for pie, categories and series for bar, line or area. Use a Doc for larger or interactive charts. " +
        "Use short, distinct categories for narrow threads (up to 10 characters or 5 CJK characters). Avoid repeating a series name as an axis title. " +
        "Finish other work first, then include the answer in takeaway. A successful post with takeaway ends the turn. Omit it only for an intermediate chart.",
      inputSchema,
      outputSchema: z.object({ sent: z.boolean(), receipt: z.string(), final: z.boolean() }),
      endsTurn: output => output.final,
      toModelOutput: output => toolOutput.json({ sent: output.sent }),
      async execute(input, ctx) {
        const { auth } = ctx.session;
        const current = auth.current;
        if (current?.authenticator !== "waka-slack") throw new Error("Charts require a Slack conversation.");
        const { orgId } = await requireMember(auth);
        const room = await chatAudience(auth);
        const review = current.attributes.scheduledOccurrenceId ? await requireScheduledSlackAudience(auth, room) : slackNeedsReview(room);
        if (review || await hasSlackReview(ctx.session, ctx.session.turn.id)) {
          throw new Error("Cannot post a chart to this audience. Reply with a Markdown table instead.");
        }
        const { connection, channelId, threadTs } = await requireSlackDeliveryTarget(orgId, current.attributes, ctx.channel?.metadata);
        const message = chartMessage(input);
        const receipt = createHash("sha256").update(JSON.stringify([
          ctx.session.id, ctx.session.turn.id, connection.id, channelId, threadTs, message,
        ])).digest("hex");
        const output = { sent: true, receipt, final: !!input.takeaway };
        if (previous.some(call => call.state === "completed" && record(call.output)?.receipt === receipt)) {
          return output;
        }

        ctx.abortSignal.throwIfAborted();
        if (!requests.has(receipt)) {
          // requestSlack records the outbound message and Waka's latest post in the thread on acceptance.
          requests.set(receipt, deliverFinalReply("slack", async () => {
            const result = await requestSlack({ botToken: connection.botToken, signal: ctx.abortSignal }, "chat.postMessage", {
              channel: channelId, ...(threadTs && { thread_ts: threadTs }), ...message,
            });
            if (result.error === "invalid_blocks") throw new Error("Slack rejected the chart (invalid_blocks). Reply with a Markdown table instead.");
            if (!result.ok || !result.ts) throw new Error("Slack chart delivery unconfirmed. Check the conversation before sending again.");
          }, undefined, agentActor(current, ctx.session.id + ":" + ctx.callId), "rate-limit"));
        }
        await requests.get(receipt);
        return output;
      },
    }),
  };
});
