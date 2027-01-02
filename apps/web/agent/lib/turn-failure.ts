import { usesModelEndpoint } from "../../lib/model-endpoint";
import { aiReadinessError, recordAiReadiness } from "../../lib/ai-readiness";

export type TurnFailure = { outcome: string; error?: { code: string; message: string; hint?: string; id?: string } };

// Eve's messages for a model that declines a request or whose reply its provider filters. The code is MODEL_CALL_FAILED.
const REFUSED = /^The model provider(?:'s content filter)? (?:filtered this response|blocked this request|refused this request)/;

/**
 * The notice a chat shows for a failed turn, or null when the turn did not fail. A provider that requires billing
 * setup or rejects the model is recorded for Chat apps and gets a setup notice instead of the generic one. Microsoft
 * does not allow Teams apps to point to a need to pay, so `inTeams` leaves out the payment method and the plan.
 * A request that the model declines gets its own notice, because sending it again usually fails again.
 */
export async function turnFailureNotice({ outcome, error }: TurnFailure, sessionEnded = false, inTeams = false): Promise<string | null> {
  if (outcome !== "failed") return null;
  const readiness = aiReadinessError(error);
  if (readiness) {
    await recordAiReadiness(readiness).catch(() => console.warn("Could not record AI Gateway readiness"));
    if (readiness === "payment_required") return inTeams
      ? "Setall’s AI is unavailable right now. Ask your deployment admin to check Vercel AI Gateway."
      : "Setall’s AI needs a payment method before it can reply. Ask your deployment admin to add one in Vercel AI Gateway.";
    return usesModelEndpoint(process.env)
      ? "Setall’s current AI model is unavailable at the configured model endpoint. Ask your deployment admin to choose an available model."
      : `Setall’s current AI model is unavailable${inTeams ? "" : " on this plan"}. Ask your deployment admin to choose an available model.`;
  }
  const message = error && REFUSED.test(error.message)
    ? "The AI model declined this request, so I could not finish it. Sending the same message again will probably not help. Please rephrase it or ask in a new conversation."
    : sessionEnded ? "This session could not recover from an error. Send a new message to continue."
    : "I hit an error while handling your request. Please try again.";
  return error?.id ? `${message}\n\nError id: ${error.id}` : message;
}
