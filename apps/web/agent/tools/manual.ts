import { defineDynamic, defineTool } from "eve/tools";
import { z } from "zod";

import productManual from "../../lib/generated/product-manual.json";
import { runtimeCapabilities } from "../lib/runtime-capabilities";
import { isExternalSlackSender, memberScope, parseToolInput } from "../lib/tool-support";

const shipped = productManual.topics.filter(topic => topic.status === "shipped");
// List is how the agent chooses an article, and a one-sentence summary says more than a short title.
const catalog = shipped.map(({ id, summary }) => ({ id, summary }));
function manualTelemetry(event: Record<string, unknown>) {
  if (["0", "false"].includes(process.env.WAKA_AGENT_TELEMETRY?.trim().toLowerCase() ?? "")) return;
  try {
    console.info(JSON.stringify(event));
  } catch { /* Telemetry must not interrupt a lookup. */ }
}

const topicId = z.enum(shipped.map(topic => topic.id), {
  error: () => {
    // These failures happen before execute and never produce a tool settlement event.
    manualTelemetry({ event: "waka.manual.invalid_input", errorType: "INVALID_TOOL_INPUT" });
    return "Choose an ID from the shipped manual catalog.";
  },
});
// Providers require an object at the root of a tool's JSON Schema.
const inputSchema = z.object({
  action: z.enum(["list", "get"]),
  topics: z.array(topicId).min(1).max(3).optional(),
}).strict().refine(input => (input.action === "get") === Boolean(input.topics), {
  message: "Supply topics only for get.",
});

export const manualTool = defineTool({
  // No catalog here, so adding articles does not grow the fixed per-turn text; list returns the summaries.
  description: "First call for questions about what Setall can do, including whether this user can use a connection or skill. " +
    "Both actions refresh the live inventory. Use list to discover topic IDs and summaries. For rules, limitations, billing or instructions, use get with one to three relevant IDs for current article text, including on follow-ups and questions that also ask about inventory. Apply the returned settings to that guidance.",
  inputSchema,
  async execute(value, call) {
    const input = parseToolInput(inputSchema, value);
    const liveCapabilities = await runtimeCapabilities(call.session.auth, call.abortSignal);
    const topics = [...new Set(input.topics ?? [])];
    const { channel, audience, accountStatus } = liveCapabilities;
    manualTelemetry({ event: "waka.manual.lookup", action: input.action, topics, channel, audience, accountStatus });
    const validFor = "This reply only. Refresh with manual for the next product or inventory question.";
    if (input.action === "list") return { catalog, liveCapabilities, validFor };
    // The build rejects bodies over its limit, so every article arrives whole.
    return { topics: topics.map(id => ({ id, body: shipped.find(entry => entry.id === id)!.body })), liveCapabilities, validFor };
  },
});

export default defineDynamic(ctx => {
  const auth = ctx.session.auth;
  if ((!memberScope(auth)?.memberId && !isExternalSlackSender(auth)) || auth.current?.attributes.scheduledOccurrenceId) return null;
  return { manual: manualTool };
});
