import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { billingEnabled, db } from "@waka/db";
import { experimental_decide as decide } from "ai";

import { usesModelEndpoint } from "../../lib/model-endpoint";
import { type MemberAuth, record } from "./tool-support";
import { costMicros, recordTurnCharge } from "./turn-credits";

import { approvalQuestions, approvalIntent } from "./approval-questions";

export function hasApprovalJudge() {
  return !usesModelEndpoint(process.env) && !!(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);
}

type Session = { id: string; auth: MemberAuth };

// A channel may render the next card in a different process. Share only a short-lived
// fingerprint of positive consent, never the contents of the message or the card.
function consentKey(session: Session, turn: string, card: string, prompt: string, words: string) {
  const auth = session.auth.current;
  return createHash("sha256").update(JSON.stringify([session.id, turn, card, auth?.principalId,
    auth?.attributes.orgId, auth?.attributes.memberId, prompt, words])).digest("hex");
}

export async function takeConsent(session: Session, turn: string, card: string, prompt: string, words: string) {
  if (!hasApprovalJudge()) return "approve";
  const rows = await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'approval-consent'
    AND cache_key = ${consentKey(session, turn, card, prompt, words)} AND expires_at > now() RETURNING value`, "objects");
  return rows.length ? "approve" : "ask";
}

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
    const intent = approvalIntent(answers.consent?.probability, answers.cancel?.probability, answers.unrelated?.probability);
    if (intent === "approve") {
      await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'approval-consent' AND expires_at <= now()`);
      await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
        VALUES ('approval-consent', ${consentKey(session, turnId, interactionId, pendingCard, requesterMessage)}, 'true', now() + interval '5 minutes')
        ON CONFLICT DO NOTHING`);
    }
    return intent;
  } catch {
    return "ask";
  }
}
