const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => ({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
export const text = (id, value) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: value }) + sse({ type: "text-end", id });
export const reply = (id, value) => text(id, value) + sse(finish(false));
export const toolCall = (toolCallId, toolName, input) => sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }) + sse(finish(true));

export function lastUserText(prompt) {
  const user = prompt.filter((m) => m.role === "user").at(-1);
  const content = Array.isArray(user?.content) ? user.content : [{ type: "text", text: String(user?.content ?? "") }];
  return content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

export function toolResultText(prompt, toolCallId) {
  for (const message of prompt) {
    if (message.role !== "tool") continue;
    for (const part of message.content) {
      if (part.toolCallId === toolCallId) return JSON.stringify(part.output ?? part);
    }
  }
  return "";
}

export function hasToolResult(prompt, toolCallId) {
  return prompt.some((m) => m.role === "tool" && m.content.some((p) => p.toolCallId === toolCallId));
}

/** Whether the tool call has a result in this turn, after the latest user message. */
export function answered(prompt, id) {
  const start = prompt.findLastIndex((message) => message.role === "user");
  return hasToolResult(prompt.slice(start + 1), id);
}
