import { db, tables } from "@waka/db";
import { selectedIndices } from "@waka/protocol/batch-selection";
import { and, eq, gt, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";

import { appBaseURL } from "../../lib/auth/origin";
import type { Locale } from "../../lib/locale";
import { answersCard, type ApprovalOption } from "./approval-ux";

const cache = tables.chatStateCache;
const keyPrefix = "openwaka:email-approval";
const claimPrefix = "openwaka:email-approval-claim";
const live = and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, sql`now()`));
// Cache values under other prefixes can be plain text.
const record = sql`CASE WHEN ${cache.keyPrefix} = ${keyPrefix} THEN ${cache.value}::jsonb END`;
const pending = sql`(${record}) ->> 'status' = 'pending'`;

type Request = {
  orgId: string; userId: string; memberId: string; sessionId: string; interactionId: string;
  prompt: string; options: readonly ApprovalOption[]; locale: Locale;
  emailSender?: string; emailThreadId?: string; batchSize?: number;
};
type EmailApproval = Request & { status: "pending" | "settled"; outcome?: string };

export async function createEmailApproval(input: Request) {
  const token = randomBytes(32).toString("base64url");
  const emailSender = input.emailSender ?? (await db.query.user.findFirst({
    where: { id: input.userId, emailVerified: true }, columns: { email: true },
  }))?.email.toLowerCase();
  const value: EmailApproval = { ...input, emailSender, status: "pending" };
  await db.insert(cache).values({ keyPrefix, cacheKey: token, value: JSON.stringify(value), expiresAt: sql`now() + interval '24 hours'` });
  return { token, url: (appBaseURL()?.replace(/\/$/, "") ?? "") + "/approvals/" + token };
}

export async function readEmailApproval(token: string): Promise<EmailApproval | null> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(and(live, eq(cache.cacheKey, token)));
  return row ? JSON.parse(row.value) : null;
}

export async function answersEmailApproval(memberId: string, threadId: string, text: string) {
  if (!/^(?:[1-9]\d?(?:\s*[,，]\s*[1-9]\d?)*|approve|deny|all|none)$/i.test(text)) return false;
  const rows = await db.select({ value: cache.value }).from(cache).where(and(live, pending,
    sql`(${record}) ->> 'memberId' = ${memberId} AND (${record}) ->> 'emailThreadId' = ${threadId}`));
  return rows.some(row => {
    const card: EmailApproval = JSON.parse(row.value);
    return card.batchSize ? selectedIndices(text, card.batchSize) !== null : answersCard({ ...card, options: [...card.options] }, text);
  });
}

export async function claimEmailApproval(token: string, interactionId: string) {
  await db.delete(cache).where(and(eq(cache.keyPrefix, claimPrefix), eq(cache.cacheKey, interactionId), sql`${cache.expiresAt} <= now()`));
  const claimed = await db.insert(cache).values({
    keyPrefix: claimPrefix, cacheKey: interactionId, value: token, expiresAt: sql`now() + interval '30 seconds'`,
  }).onConflictDoNothing({ target: [cache.keyPrefix, cache.cacheKey] }).returning({ key: cache.cacheKey });
  if (claimed.length === 0) return false;
  const fresh = await readEmailApproval(token);
  if (fresh?.status === "pending") return true;
  await releaseEmailApproval(interactionId);
  return false;
}

export async function releaseEmailApproval(interactionId: string) {
  await db.delete(cache).where(and(eq(cache.keyPrefix, claimPrefix), eq(cache.cacheKey, interactionId)));
}

export async function settleEmailApproval(interactionId: string, outcome: string) {
  await db.update(cache).set({
    value: sql`(${cache.value}::jsonb || ${JSON.stringify({ status: "settled", outcome })}::jsonb)::text`, updatedAt: new Date(),
  }).where(and(live, pending, sql`(${record}) ->> 'interactionId' = ${interactionId}`));
}
