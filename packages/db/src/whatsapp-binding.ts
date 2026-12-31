import { randomUUID } from "node:crypto";
import { resolveBinding, type BindingRequest, type MoveAction } from "./channel-rebind";
import * as tables from "./schema";
import { transaction, db as database, hasDatabaseError, requireRow, type Database } from "./client";
import { and, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { WHATSAPP_BIND_CODE_TTL_MS, hashWhatsappBindCode, newWhatsappBindCode, whatsappSenderAiChatAvailable, whatsappSenderCountry } from "./whatsapp";

/**
 * Members' WhatsApp links (whatsapp_binding). A member asks the web app for a one-time code and sends it
 * from their own WhatsApp to the deployment's number; the Eve WhatsApp channel consumes it and links that WhatsApp account.
 * One WhatsApp account maps to one member: linking it as another member moves it.
 */

export type WhatsappMember = { memberId: string; organizationId: string; userId: string };
/** The member a WhatsApp account is linked to, with the team number the link was made through (whatsapp_binding.teamNumber). */
export type WhatsappLinkedMember = WhatsappMember & { teamNumber: string | null };

/** The member a WhatsApp account is linked to, or null. */
export async function whatsappMemberOf(waUserId: string): Promise<WhatsappMember | null> {
  const row = await whatsappLinkedMemberOf(waUserId);
  return row ? { memberId: row.memberId, organizationId: row.organizationId, userId: row.userId } : null;
}

/** whatsappMemberOf with the link's team number. */
export async function whatsappLinkedMemberOf(waUserId: string, db: Database = database): Promise<WhatsappLinkedMember | null> {
  if (!waUserId) return null;
  const [row] = await db.execute<WhatsappLinkedMember>(sql`
    SELECT m.id AS "memberId", m."organizationId", m."userId", b."teamNumber"
    FROM whatsapp_binding b JOIN member m ON m.id = b."memberId"
    WHERE b."waUserId" = ${waUserId}
  `, "objects");
  return row ?? null;
}

/** An already linked member who writes to the current number is connected through it: no new code needed. */
export async function confirmWhatsappTeamNumber(memberId: string, teamNumber: string): Promise<void> {
  await database
    .update(tables.whatsappBinding)
    .set({ teamNumber })
    .where(
      and(
        eq(tables.whatsappBinding.memberId, memberId),
        isNotNull(tables.whatsappBinding.waUserId),
        or(isNull(tables.whatsappBinding.teamNumber), ne(tables.whatsappBinding.teamNumber, teamNumber)),
      ),
    );
}

/**
 * Issues a new link code for this member and replaces any pending one. An account the member already linked
 * stays linked until a code arrives from a WhatsApp account.
 */
export async function startWhatsappBinding(memberId: string, now = new Date()): Promise<{ code: string; expiresAt: Date }> {
  const expiresAt = new Date(now.getTime() + WHATSAPP_BIND_CODE_TTL_MS);
  for (let attempt = 0; ; attempt += 1) {
    const code = newWhatsappBindCode();
    const codeHash = hashWhatsappBindCode(code);
    try {
      await database
        .insert(tables.whatsappBinding)
        .values({ memberId, codeHash, codeExpiresAt: expiresAt })
        .onConflictDoUpdate({
          target: tables.whatsappBinding.memberId,
          set: { codeHash, codeExpiresAt: expiresAt },
        });
      return { code, expiresAt };
    } catch (error) {
      // Another row holds the same code hash: draw again.
      if (attempt < 2 && isUniqueConflict(error)) continue;
      throw error;
    }
  }
}

export type WhatsappBindingView = {
  linked: boolean;
  /** Null while no identity is linked. */
  aiChatAvailable: boolean | null;
  /** ISO code of the linked number's country, if known. */
  country: string | null;
  linkedAt: Date | null;
  /** A code that has not been used yet and has not expired. */
  pendingUntil: Date | null;
};

/** Whether the member linked a WhatsApp account through the deployment's currently configured number. */
export function isCurrentWhatsappLink(
  row: { waUserId: string | null; teamNumber: string | null } | null | undefined,
  currentNumber: string | null,
): boolean {
  return Boolean(row?.waUserId) && currentNumber !== null && row?.teamNumber === currentNumber;
}

/**
 * The member's link as the workbench shows it. `currentNumber` is the team number members link to now (the paired
 * device's, or the Cloud display number): a link made through another number, or through none known, is not linked
 * (the member links again, or writes to the current number). Without a current number there is nothing to compare.
 */
export async function whatsappBindingView(memberId: string, currentNumber: string | null, now = new Date()): Promise<WhatsappBindingView> {
  const row = await database.query.whatsappBinding
    .findFirst({
      where: { memberId },
      columns: { waUserId: true, boundAt: true, codeExpiresAt: true, teamNumber: true },
      with: { member: { columns: { organizationId: true } } },
    })
    .then((row) => row ?? null);
  const pendingUntil = row?.codeExpiresAt && row.codeExpiresAt > now ? row.codeExpiresAt : null;
  const linked = currentNumber === null ? Boolean(row?.waUserId) : isCurrentWhatsappLink(row, currentNumber);
  return {
    linked,
    aiChatAvailable: linked && row?.waUserId ? whatsappSenderAiChatAvailable(row.waUserId, { organizationId: row.member.organizationId }) : null,
    country: linked && row?.waUserId ? whatsappSenderCountry(row.waUserId) : null,
    linkedAt: linked ? (row?.boundAt ?? null) : null,
    pendingUntil,
  };
}

/** Unlinks this member's WhatsApp account and drops any pending code. Returns whether a row was deleted. */
export async function deleteWhatsappBinding(memberId: string): Promise<boolean> {
  const deleted = await database.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberId)).then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  return deleted.count > 0;
}

const FAILURE_BUCKET = "whatsapp-bind-failure";

export function consumeWhatsappBindCode(input: { codeHash: string; waUserId: string; teamNumber: string | null }) {
  return bindWhatsapp(input.waUserId, input.teamNumber, { codeHash: input.codeHash });
}

export function resolveWhatsappMove(waUserId: string, teamNumber: string | null, action: MoveAction) {
  return bindWhatsapp(waUserId, teamNumber, { action });
}

function bindWhatsapp(waUserId: string, teamNumber: string | null, request: BindingRequest) {
  return transaction(async (tx) => {
    await lockWhatsappBindingAccount(tx, waUserId);
    if ("codeHash" in request) {
      // Serialize admission and accounting so concurrent senders cannot exceed the shared rolling window.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${FAILURE_BUCKET}, 0))`);
      await tx.execute(sql`DELETE FROM verification WHERE identifier = ${FAILURE_BUCKET} AND "expiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC')`);
      const [attempts] = await tx.execute<{ limited: boolean }>(sql`
        SELECT count(*) >= 100 OR count(*) FILTER (WHERE value = ${waUserId}) >= 5 AS limited
        FROM verification WHERE identifier = ${FAILURE_BUCKET}
      `, "objects");
      if (attempts.limited) return { status: "rate_limited" as const };
    }
    const decision = await resolveBinding(tx, "whatsapp", waUserId, request, teamNumber);
    if (decision.status !== "ready") {
      if ("codeHash" in request && (decision.status === "invalid" || decision.status === "email_verification_required")) {
        await tx.insert(tables.verification).values({
          id: randomUUID(), identifier: FAILURE_BUCKET, value: waUserId, expiresAt: new Date(Date.now() + 15 * 60_000),
        });
      }
      return decision;
    }
    const { memberId, userId, organizationId, organizationName } = decision.target;
    await writeWhatsappBinding(tx, { memberId, waUserId, teamNumber });
    const relinked = decision.previous || (decision.target.sender && decision.target.sender !== waUserId);
    return { status: "linked" as const, memberId, userId, organizationId, organizationName, ...(relinked ? { relinked: true as const } : {}) };
  });
}

/** Serialize binding writes for the same WhatsApp account. */
function lockWhatsappBindingAccount(db: Database, waUserId: string) {
  return db.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"waka:whatsapp-binding:" + waUserId}, 0))`);
}

/** Requires the account lock. Moves a link while preserving any pending code on the previous member. */
async function writeWhatsappBinding(
  db: Database,
  { memberId, waUserId, teamNumber }: { memberId: string; waUserId: string; teamNumber: string | null },
): Promise<void> {
  const previous = await db.query.whatsappBinding.findMany({
    where: { waUserId, NOT: { memberId } },
    columns: { memberId: true, codeHash: true },
    with: { member: { columns: { userId: true } } },
  });
  for (const row of previous) {
    if (row.codeHash) await db
      .update(tables.whatsappBinding)
      .set({ waUserId: null, boundAt: null, teamNumber: null })
      .where(eq(tables.whatsappBinding.memberId, row.memberId))
      .returning()
      .then(([row]) => requireRow(row));
    else await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, row.memberId)).returning().then(([row]) => requireRow(row));
  }
  const data = { waUserId, boundAt: new Date(), teamNumber, codeHash: null, codeExpiresAt: null };
  await db.insert(tables.whatsappBinding).values({ memberId, ...data }).onConflictDoUpdate({ target: tables.whatsappBinding.memberId, set: data });

  if (!previous.length) return;
  const target = await db.query.member.findFirst({ where: { id: memberId }, columns: { userId: true } });
  const displacedUserIds = [...new Set(previous.map((row) => row.member.userId).filter((userId) => userId !== target?.userId))];
  for (const userId of displacedUserIds) {
    // Sign out orphaned WhatsApp-only placeholder accounts with no remaining sign-in method or active subscription
    // so an older browser session cannot keep using or paying into a displaced shadow account.
    await db.execute(sql`
      DELETE FROM session s
      USING "user" u
      WHERE s."userId" = u.id
        AND u.id = ${userId}
        AND lower(u.email) LIKE '%@whatsapp.invalid'
        AND NOT EXISTS (SELECT 1 FROM account a WHERE a."userId" = u.id)
        AND NOT EXISTS (
          SELECT 1 FROM member m JOIN whatsapp_binding wb ON wb."memberId" = m.id
          WHERE m."userId" = u.id AND wb."waUserId" IS NOT NULL
        )
        AND NOT EXISTS (
          SELECT 1 FROM member m JOIN subscription sub ON sub."referenceId" = m."organizationId"
          WHERE m."userId" = u.id
            AND sub."stripeSubscriptionId" IS NOT NULL
            AND sub.status NOT IN ('canceled', 'incomplete_expired')
        )
    `);
  }
}

function isUniqueConflict(error: unknown): boolean {
  return hasDatabaseError(error, "23505");
}
