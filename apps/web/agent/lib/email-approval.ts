import { db, tables } from "@waka/db";
import { selectedIndices } from "@waka/protocol/batch-selection";
import { and, asc, eq, gt, gte, or, sql } from "drizzle-orm";
import { randomBytes } from "node:crypto";

import { getAuth } from "../../lib/auth/auth";
import { appBaseURL } from "../../lib/auth/origin";
import type { Locale } from "../../lib/locale";
import { answersCard, type ApprovalOption } from "./approval-ux";
import { currentEmailLink, emailAuth } from "./email-auth";

const cache = tables.chatStateCache;
const keyPrefix = "openwaka:email-approval";
const claimPrefix = "openwaka:email-approval-claim";
const live = and(eq(cache.keyPrefix, keyPrefix), gt(cache.expiresAt, sql`now()`));
// Cache values under other prefixes can be plain text.
const record = sql`CASE WHEN ${cache.keyPrefix} = ${keyPrefix} THEN ${cache.value}::jsonb END`;
const pending = sql`(${record}) ->> 'status' = 'pending'`;

type ApprovalRequest = {
  orgId: string; userId: string; memberId: string; sessionId: string; interactionId: string;
  prompt: string; options: readonly ApprovalOption[]; locale: Locale;
  emailSender?: string; emailThreadId?: string; batchSize?: number;
};
type EmailApproval = ApprovalRequest & { status: "pending" | "settled"; outcome?: string };

export async function createEmailApproval(input: ApprovalRequest) {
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

/** Both reading a review link and acting on it require the original member and verified mailbox. */
export async function requesterEmailApproval(request: Request, token: string) {
  const session = await (await getAuth()).api.getSession({ headers: request.headers });
  if (!session) return null;
  const record = await readEmailApproval(token);
  if (!record?.emailSender || record.userId !== session.user.id) return null;
  const auth = emailAuth({ ...record, email: record.emailSender }, { emailThreadId: record.emailThreadId ?? "" });
  return await currentEmailLink(auth) ? { record, auth } : null;
}

export async function matchEmailApproval(memberId: string, threadId: string, text: string, receivedAt: Date) {
  if (!/^(?:[1-9]\d?(?:\s*[,，]\s*[1-9]\d?)*|approve|deny|all|none)$/i.test(text)) return;
  // A web click can settle the request while this reply is in transit or waiting for confirmation.
  const rows = await db.select({ token: cache.cacheKey, value: cache.value }).from(cache).where(and(live,
    or(pending, Number.isFinite(receivedAt.getTime()) ? gte(cache.updatedAt, receivedAt) : undefined),
    sql`(${record}) ->> 'memberId' = ${memberId} AND (${record}) ->> 'emailThreadId' = ${threadId}`)).orderBy(asc(cache.updatedAt));
  for (const row of rows) {
    const card: EmailApproval = JSON.parse(row.value);
    if (card.batchSize ? selectedIndices(text, card.batchSize) !== null : answersCard({ ...card, options: [...card.options] }, text)) {
      return { token: row.token, interactionId: card.interactionId };
    }
  }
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
