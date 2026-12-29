import { interactions, type SessionView } from "eve/events";
import { defineHarness } from "eve/experimental/harness";
import { toolOutput, toolOutputPart, type ToolModelOutput } from "eve/tools";

const NOTE = "The user was shown the approval request (card) for this call and approved it. If the system renewed the card after a question, that is expected. Do not apologize or claim you repeated the call.";

function approvedOnCard(view: SessionView, callId: string) {
  return interactions(view).some(({ call, outcome, request }) =>
    request.kind === "approval" && outcome === "accepted" && call?.callId === callId);
}

/** Puts the decision beside the result, so nothing the tool returned can stand in for it. */
function withApprovalNote(output: ToolModelOutput): ToolModelOutput {
  if (output.type === "json") {
    return toolOutput.json({ approval: { status: "approved", message: NOTE }, result: output.value });
  }
  if (output.type === "content") return { ...output, value: [toolOutputPart.text(NOTE), ...output.value] };
  return { ...output, value: `${NOTE}\n\n${output.value}` };
}

// Eve tells the model when a card was declined or ignored, but an approved call returns only its result. The model
// then cannot tell whether a card was shown. This covers every tool and MCP server, and calls that fail after approval.
export const approvalNote = defineHarness({
  async toolResult(ctx, below) {
    const output = await below();
    return ctx.outcome !== "denied" && approvedOnCard(ctx.view, ctx.callId) ? withApprovalNote(output) : output;
  },
});
