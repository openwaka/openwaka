import * as tables from "./schema";
import { transaction, db } from "./client";
import { eq, sql } from "drizzle-orm";
import { resolveBinding, type BindingRequest, type MoveAction } from "./channel-rebind";
import { createHash, randomBytes } from "node:crypto";

const CODE_TTL_MS = 10 * 60 * 1000;
const hash = (code: string) => createHash("sha256").update(code).digest("hex");

/** In a private Telegram conversation the chat ID is the user's ID. */
export function telegramThreadId(telegramUserId: string) {
  return `telegram:${telegramUserId}`;
}

export async function telegramMemberOf(telegramUserId: string) {
  const link = await db.query.telegramBinding
    .findFirst({
      where: { telegramUserId },
      columns: { boundAt: true },
      with: { member: { columns: { id: true, organizationId: true, userId: true } } },
    })
    .then((row) => row ?? null);
  if (!link?.boundAt) return null;
  const { member, boundAt } = link;
  return { memberId: member.id, orgId: member.organizationId, userId: member.userId, boundAt };
}

/** Replaces the pending code while keeping any current link. */
export async function startTelegramBinding(memberId: string, now = new Date()) {
  const code = randomBytes(24).toString("base64url");
  const expiresAt = new Date(now.getTime() + CODE_TTL_MS);
  const pending = { codeHash: hash(code), codeExpiresAt: expiresAt };
  await db.insert(tables.telegramBinding).values({ memberId, ...pending }).onConflictDoUpdate({ target: tables.telegramBinding.memberId, set: pending });
  return { code, expiresAt };
}

export function consumeTelegramCode(telegramUserId: string, code: string) {
  return bindTelegram(telegramUserId, { codeHash: hash(code) });
}

export function resolveTelegramMove(telegramUserId: string, action: MoveAction) {
  return bindTelegram(telegramUserId, { action });
}

function bindTelegram(telegramUserId: string, request: BindingRequest) {
  return transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:telegram-binding:" + telegramUserId}, 0))`);
    const decision = await resolveBinding(tx, "telegram", telegramUserId, request);
    if (decision.status !== "ready") return decision;
    const { previous, target, codeHash } = decision;
    if (previous?.codeHash) {
      await tx.update(tables.telegramBinding).set({ telegramUserId: null, boundAt: null })
        .where(eq(tables.telegramBinding.memberId, previous.memberId));
    } else if (previous) {
      await tx.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, previous.memberId));
    }
    const boundAt = new Date();
    await tx.update(tables.telegramBinding).set({ telegramUserId, boundAt, codeHash: null, codeExpiresAt: null })
      .where(eq(tables.telegramBinding.memberId, target.memberId));
    return {
      status: "linked" as const, memberId: target.memberId, boundAt, userId: target.userId, organizationId: target.organizationId,
      organizationName: target.organizationName, codeHash,
      ...(previous || (target.sender && target.sender !== telegramUserId) ? { relinked: true as const } : {}),
    };
  });
}
