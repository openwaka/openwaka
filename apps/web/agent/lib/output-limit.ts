import { randomUUID } from "node:crypto";
import { parsePartialJson } from "ai";
import { defineState } from "eve/context";
import { defineInternalHarness } from "eve/internal";

import { currentTurnMark } from "./turn-limits";

const MAX_CONSECUTIVE_CUTS = 3;
const PREFIX = "waka.write-prefix";
const interrupted = defineState<{ turnId: string; count: number } | null>("waka.interruptedWrites", () => null);
const WRAP_UP = "The file output was cut off again. Stop writing and summarize what was saved and what remains unfinished.";
const CONTINUE = "The last write_file input was cut off by the output limit. Keep successful writes. " +
  "Continue only unfinished work in small chunks across separate steps.";

// Eve's public harness skips even complete calls on length. Its exported internal
// admission stage receives only validated, unexecuted calls. Keep this opt-in narrow.
export const outputLimit = defineInternalHarness({
  admitLengthCalls(_ctx, calls) {
    return calls.filter(call => call.toolName === "write_file").map(call => call.toolCallId);
  },
  async call(ctx, below) {
    const state = interrupted.get();
    if (ctx.purpose === "turn" && state?.turnId === ctx.turnId && state.count >= MAX_CONSECUTIVE_CUTS &&
        currentTurnMark()?.wrapUpSinceMs === undefined) return below({ toolChoice: "none" });
    return below();
  },
  async next(ctx, below) {
    const action = await below();
    // scheduledWrapUp runs inside this layer. Once it restricts the tools,
    // the run can hand off finished files but cannot create a draft.
    if (!action.model || !ctx.turn || currentTurnMark()?.wrapUpSinceMs !== undefined) return action;
    const draft = ctx.calls.at(-1);
    if (ctx.reason === "call" && draft?.tag === PREFIX) {
      const saved = draft.status === "completed";
      if (interrupted.get()?.count === MAX_CONSECUTIVE_CUTS) return { model: { message: WRAP_UP } };
      return { model: { message: CONTINUE + (saved
        ? " The temporary file just written holds the beginning of that incomplete file. Check its tail, append only the missing content with bash, then move the finished file to its intended path. Do not regenerate the beginning."
        : " Saving the beginning in a temporary file failed. Check the destination before continuing.") } };
    }
    const step = ctx.lastStep;
    if (ctx.reason !== "model" || !step) return action;
    const last = step.toolCalls.at(-1);
    const previous = interrupted.get();
    if (step.finishReason !== "length" || last?.tool !== "write_file" ||
        !step.invalidToolCalls?.some(call => call.callId === last.callId)) {
      if (previous) interrupted.update(() => null);
      return action;
    }

    // Failed tool calls otherwise keep returning to the model without consuming
    // Eve's text-only length continuations.
    const turnId = ctx.turn.id;
    const count = previous?.turnId === turnId ? previous.count + 1 : 1;
    if (count > MAX_CONSECUTIVE_CUTS) return { fail: "Repeated output limit while writing a file." };
    interrupted.update(() => ({ turnId, count }));

    // The path may be absent, incomplete, or an existing file. Never run the
    // broken call or use its destination. Stage only decoded text in the sandbox.
    if (typeof last.input === "string") {
      const { value } = await parsePartialJson(last.input);
      if (value && typeof value === "object" && "content" in value && typeof value.content === "string") {
        const content = value.content.replace(/[\uD800-\uDBFF]$/, "");
        if (content) return { call: [{ tool: "write_file", tag: PREFIX,
          input: { filePath: `/tmp/waka-prefix-${randomUUID()}`, content } }] };
      }
    }
    return { model: { message: count === MAX_CONSECUTIVE_CUTS ? WRAP_UP : CONTINUE } };
  },
});
