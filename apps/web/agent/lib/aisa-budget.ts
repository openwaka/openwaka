import { createHash } from "node:crypto";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import type { ApprovalResponseContext } from "eve/tools/approval";

import { isExternalDiscordSender, isExternalSlackSender, memberScope, sameInteractiveRequester, type MemberAuth } from "./tool-support";

const WEEK = 7 * 86_400_000;
const digest = (parts: string[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export function conversationKey(session: { id: string; auth: MemberAuth }) {
  const scope = memberScope(session.auth);
  if (session.id && scope && isExternalDiscordSender(session.auth)) {
    const { discordGuildId, discordUserId, discordThreadId } = session.auth.current!.attributes;
    if (typeof discordGuildId === "string" && typeof discordUserId === "string" && typeof discordThreadId === "string") {
      return digest([scope.orgId, discordGuildId, discordUserId, discordThreadId, session.id]);
    }
  }
  if (session.id && scope && isExternalSlackSender(session.auth)) {
    const { slackTeamId, slackUserId, slackThreadId } = session.auth.current!.attributes;
    if (typeof slackTeamId === "string" && typeof slackUserId === "string" && typeof slackThreadId === "string") {
      return digest([scope.orgId, slackTeamId, slackUserId, slackThreadId, session.id]);
    }
  }
  if (!session.id || !scope?.memberId || !scope.userId || session.auth.current?.attributes.scheduledOccurrenceId) return null;
  return digest([scope.orgId, scope.memberId, scope.userId, session.id]);
}

export function suggestedBudgetMicros(needed: number) {
  const dollars = needed / 1_000_000;
  for (const [threshold, tier] of [[0.35, 1], [1, 2], [2.5, 5], [5, 10], [10, 20], [25, 50]]) {
    if (dollars <= threshold) return tier * 1_000_000;
  }
  // Round larger totals up in tens. Limit extra headroom to $100.
  return Math.max(50, Math.ceil(Math.min(dollars * 1.5, dollars + 100) / 10) * 10) * 1_000_000;
}

export type ConversationSpend = {
  cap: number | null;
  until: number;
  spent: number;
  reserved: number;
  unknown: string[];
  unbounded: number;
};

function decode(value?: string): ConversationSpend {
  if (!value) return { cap: null, until: 0, spent: 0, reserved: 0, unknown: [], unbounded: 0 };
  const state: ConversationSpend = JSON.parse(value);
  if (state.until <= Date.now()) state.cap = null;
  return state;
}

export async function readConversation(key: string | null) {
  if (!key) return decode();
  const rows = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = 'aisa-conversation'
      AND cache_key = ${key} AND expires_at > now()`, "objects");
  return decode(rows[0]?.value);
}

export function setCap(state: ConversationSpend, amount: number) {
  state.cap = amount;
  state.until = Date.now() + WEEK;
}

// The upsert locks even a newly created row. Never hold the transaction over the paid RPC.
export async function updateConversation(key: string, change: (state: ConversationSpend) => void, approval?: { callId: string; expected?: unknown }) {
  return db.transaction(async tx => {
    const [row] = await tx.execute<{ value: string }>(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES ('aisa-conversation', ${key}, '', now() + interval '7 days')
      ON CONFLICT (key_prefix, cache_key) DO UPDATE SET
        value = CASE WHEN chat_state_cache.expires_at > now() THEN chat_state_cache.value ELSE '' END,
        expires_at = excluded.expires_at, updated_at = now()
      RETURNING value`, "objects");
    const state = decode(row!.value);
    if (approval) {
      const [pin] = await tx.execute<{ value: string }>(sql`
        DELETE FROM chat_state_cache WHERE key_prefix = 'aisa-tier'
          AND cache_key = ${digest([key, approval.callId])} AND expires_at > now()
        RETURNING value`, "objects");
      const tier = pin?.value.match(/^approved:([1-9]\d*)$/)?.[1];
      if (approval.expected !== undefined && tier !== approval.expected) throw new Error("This budget approval is no longer available.");
      if (tier) setCap(state, Number(tier));
    }
    change(state);
    await tx.execute(sql`
      UPDATE chat_state_cache SET value = ${JSON.stringify(state)}
      WHERE key_prefix = 'aisa-conversation' AND cache_key = ${key}`);
    return state;
  });
}

export async function pinTier(key: string, callId: string, amount: number) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN ('aisa-tier', 'aisa-conversation') AND expires_at <= now()`);
  // Eve rechecks the request on resume. Preserve the original offer and any verified answer.
  const [row] = await db.execute<{ value: string }>(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES ('aisa-tier', ${digest([key, callId])}, ${String(amount)}, now() + interval '2 hours')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = chat_state_cache.value
    RETURNING value`, "objects");
  return Number(row!.value.replace(/^approved:/, ""));
}

export function sameMember({ request: { principal: requester }, response: { principal: responder } }: ApprovalResponseContext) {
  if (sameInteractiveRequester(requester, responder) &&
      typeof requester?.attributes.orgId === "string" && requester.attributes.orgId === responder.attributes.orgId) {
    return { status: "allowed" as const };
  }
  return { status: "rejected" as const, reason: "Only the requesting member can answer this AIsa approval." };
}

export async function approveAisaBatch(ctx: ApprovalResponseContext) {
  const member = sameMember(ctx);
  if (member.status === "rejected") return member;
  const { budgetInteraction, budgetMicros } = ctx.response.principal.attributes;
  if (budgetInteraction === undefined && budgetMicros === undefined && ctx.response.decision === "approve") return member;
  const key = ctx.session?.id && conversationKey({ id: ctx.session.id, auth: { current: ctx.request.principal } });
  if (ctx.response.decision === "deny") {
    if (key) await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'aisa-tier' AND cache_key = ${digest([key, ctx.request.callId])}`);
    return member;
  }
  if (key && ctx.response.decision === "approve" && typeof budgetMicros === "string" && /^[1-9]\d*$/.test(budgetMicros) &&
      typeof budgetInteraction === "string" && budgetInteraction === ctx.request.interactionId) {
    const rows = await db.execute(sql`
      UPDATE chat_state_cache SET value = 'approved:' || value
      WHERE key_prefix = 'aisa-tier' AND cache_key = ${digest([key, ctx.request.callId])}
        AND expires_at > now() AND value = ${budgetMicros} RETURNING cache_key`, "objects");
    if (rows.length === 1) return member;
  }
  return { status: "rejected" as const, reason: "This conversation budget does not match the current approval." };
}
