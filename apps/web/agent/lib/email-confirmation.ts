import { db, tables, type Database } from "@waka/db";
import { and, desc, eq, gt, sql } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { bestEffortNotice, sendNotice } from "../../lib/notification-emails";
import { resolveEmailMember } from "./email-auth";
import { normalizedMessageId } from "./email-intake";

const cache = tables.chatStateCache;
const noticePrefix = "openwaka:email-confirm-notice";
const prefix = (userId: string) => "openwaka:email-confirm:" + userId;
const live = (userId: string) => and(eq(cache.keyPrefix, prefix(userId)), gt(cache.expiresAt, sql`now()`));
type Member = NonNullable<Awaited<ReturnType<typeof resolveEmailMember>>>;
type Owner = Pick<Member, "orgId" | "userId" | "memberId" | "email">;
type Preview = { subject: string; preview: string; attachments: number };
type Pending = Preview & Owner & { id: string; token: string; digest: string };
type Mail = Preview & { id: string; mid: string; receivedAt: string; digest: string };

function lockAccount(tx: Database, userId: string) {
  return tx.select({ id: tables.user.id }).from(tables.user).where(eq(tables.user.id, userId)).for("update");
}

export async function holdEmail(owner: Member, mail: Mail) {
  const { orgId, userId, memberId, email } = owner;
  const { receivedAt, mid, ...message } = mail;
  // A webhook retry must not give old mail another confirmation window.
  const receipt = Date.parse(receivedAt);
  const expiresAt = new Date(Math.min(Number.isFinite(receipt) ? receipt : Date.now(), Date.now()) + 86_400_000);
  if (expiresAt.getTime() <= Date.now()) return;
  const keyPrefix = prefix(userId);
  // A forged Message-ID must never consume a verified message's delivery key.
  const messageId = normalizedMessageId(mid);
  const cacheKey = createHash("sha256").update(messageId ? "mid:" + messageId : "id:" + mail.id).digest("hex");
  const value: Pending = { ...message, orgId, userId, memberId, email, token: randomUUID() };
  const stored = await db.transaction(async tx => {
    // Serialize only this account's short count-and-insert. Consumed rows still count against bursts.
    await lockAccount(tx, userId);
    const [count] = await tx.select({
      recent: sql<number>`count(*) filter (where ${cache.updatedAt} > now() - interval '10 minutes')`,
      waiting: sql<number>`count(*) filter (where ${cache.value} <> '')`,
    }).from(cache).where(live(userId));
    if (Number(count?.recent) >= 5 || Number(count?.waiting) >= 10) return false;
    const rows = await tx.insert(cache).values({
      keyPrefix, cacheKey, value: JSON.stringify(value), expiresAt,
    }).onConflictDoNothing().returning({ key: cache.cacheKey });
    return rows.length > 0;
  });
  if (!stored) return;
  captureProductEvent("waka_email_confirmation", { orgId, userId, source: "system" }, { outcome: "held" });
  await notifyPending(owner, "held");
}

function notifyPending(owner: Member, reason: "held" | "confirmed") {
  const { userId, orgId, email } = owner;
  return bestEffortNotice(async () => {
    const claimed = await db.transaction(async tx => {
      // Serialize the reset and backlog check with arrivals. A delayed webhook must
      // not reclaim the slot after its message has already been confirmed.
      await lockAccount(tx, userId);
      if (reason === "confirmed") {
        await tx.delete(cache).where(and(eq(cache.keyPrefix, noticePrefix), eq(cache.cacheKey, userId)));
      }
      const waiting = await pending(userId, tx);
      if (!waiting.some(({ mail }) => mail.memberId === owner.memberId && mail.email === email)) return false;
      const expiresAt = sql`now() + interval '24 hours'`;
      const rows = await tx.insert(cache).values({ keyPrefix: noticePrefix, cacheKey: userId, value: "1", expiresAt })
        .onConflictDoUpdate({
          target: [cache.keyPrefix, cache.cacheKey], set: { expiresAt, updatedAt: sql`now()` },
          setWhere: sql`${cache.expiresAt} <= now()`,
        }).returning({ key: cache.cacheKey });
      return rows.length === 1;
    });
    if (claimed) {
      await sendNotice({ email, locale: owner.locale }, { kind: "email_confirmation", organizationId: orgId });
    }
  });
}

async function pending(userId: string, store: Database = db) {
  const rows = await store.select().from(cache).where(and(live(userId), sql`${cache.value} <> ''`)).orderBy(desc(cache.updatedAt));
  return rows.map(row => ({ row, mail: JSON.parse(row.value) as Pending }));
}

export async function listHeldEmails(userId: string, orgId: string, email: string) {
  const rows = await pending(userId);
  if (!rows.length) return [];
  const owner = await resolveEmailMember(email);
  if (owner?.userId !== userId || owner.orgId !== orgId) return [];
  return rows.flatMap(({ row, mail }) => mail.memberId === owner.memberId && mail.email === owner.email ? [{
    token: mail.token, subject: mail.subject, preview: mail.preview, attachments: mail.attachments,
    receivedAt: row.updatedAt.toISOString(), expiresAt: row.expiresAt!.toISOString(),
  }] : []);
}

export async function findHeldEmail(userId: string, orgId: string, token: string) {
  const found = (await pending(userId)).find(({ mail }) => mail.token === token && mail.orgId === orgId);
  if (!found) return;
  const { row, mail } = found;
  const owner = await resolveEmailMember(mail.email);
  if (owner?.userId !== userId || owner.orgId !== orgId || owner.memberId !== mail.memberId) return;
  return {
    mail,
    afterConfirmation: () => notifyPending(owner, "confirmed"),
    async consume() {
      // Drop the preview and retain only the duplicate marker until the original expiry.
      const claimed = await db.update(cache).set({ value: "" }).where(and(
        live(userId), eq(cache.cacheKey, row.cacheKey), eq(cache.value, row.value),
      )).returning({ key: cache.cacheKey });
      return claimed.length === 1;
    },
  };
}
