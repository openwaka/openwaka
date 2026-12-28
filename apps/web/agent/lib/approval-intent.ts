import { billingEnabled } from "@waka/db";
import { experimental_decide as decide } from "ai";

import { usesModelEndpoint } from "../../lib/model-endpoint";
import { type MemberAuth, record } from "./tool-support";
import { costMicros, recordTurnCharge } from "./turn-credits";

import { approvalQuestions, approvalIntent } from "./approval-questions";

export async function judgeApproval(session: { id: string; auth: MemberAuth }, turnId: string,
  interactionId: string, pendingCard: string, requesterMessage: string) {
  if (!requesterMessage || !pendingCard || requesterMessage.length > 4000 || pendingCard.length > 16000 ||
    usesModelEndpoint(process.env) || !(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL)) return "ask";
  const model = "typesafe-ai/jev";
  try {
    const { answers, usage, providerMetadata } = await decide({
      model, questions: approvalQuestions, state: { pendingCard, requesterMessage },
      maxRetries: 0, abortSignal: AbortSignal.timeout(5000), telemetry: { isEnabled: false },
      providerOptions: { gateway: { tags: ["approval-follow-up"], transcripts: false } },
    });
    if (billingEnabled()) await recordTurnCharge({
      auth: session.auth, sessionId: session.id, turnId, chargeId: "approval-follow-up:" + interactionId,
      costMicrosUsd: costMicros(Number(record(providerMetadata?.gateway)?.cost ?? 0), 1_000_000),
      model: { id: model, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, cachedInputTokens: 0 },
    });
    return approvalIntent(answers.consent?.probability, answers.replace?.probability);
  } catch {
    return "ask";
  }
}
