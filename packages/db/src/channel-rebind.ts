import { eq, sql } from "drizzle-orm";
import type { Database } from "./client";
import { canLinkChat } from "./placeholder-email";
import { telegramBinding, verification, whatsappBinding } from "./schema";

type Channel = "whatsapp" | "telegram";
export type MoveAction = "confirm" | "cancel";
export type BindingRequest = { codeHash: string } | { action: MoveAction };

type BindingRow = {
  memberId: string;
  userId: string;
  organizationId: string;
  organizationName: string;
  email: string;
  emailVerified: boolean;
  sender: string | null;
  codeHash: string | null;
  valid: boolean;
};

type PendingMove = { previousMemberId: string; targetMemberId: string; codeHash: string; teamNumber: string | null };

type Decision =
  | { status: "ready"; target: BindingRow; previous?: BindingRow; codeHash: string }
  | { status: "confirmation_required"; currentTeam: string; targetTeam: string; targetEmail: string }
  | { status: "move_pending" | "no_pending_move" | "cancelled" | "invalid" | "email_verification_required" };

/** Called under the sender's transaction lock. Recheck both ends and the live code before writing a confirmed move. */
export async function resolveBinding(
  tx: Database, channel: Channel, sender: string, request: BindingRequest, teamNumber: string | null = null,
): Promise<Decision> {
  const namespace = `rebind:${channel}`;
  const id = `${namespace}:${sender}`;
  let codeHash: string;
  let pending: PendingMove | undefined;
  if ("action" in request) {
    const [entry] = await tx.delete(verification).where(eq(verification.id, id)).returning();
    if (!entry) return { status: "no_pending_move" };
    if (entry.expiresAt.getTime() <= Date.now()) return { status: "invalid" };
    if (request.action === "cancel") return { status: "cancelled" };
    pending = JSON.parse(entry.value) as PendingMove;
    if (pending.teamNumber !== teamNumber) return { status: "invalid" };
    codeHash = pending.codeHash;
  } else {
    codeHash = request.codeHash;
    await tx.execute(sql`DELETE FROM verification WHERE identifier = ${namespace} AND "expiresAt" <= (clock_timestamp() AT TIME ZONE 'UTC')`);
  }
  const table = channel === "whatsapp" ? whatsappBinding : telegramBinding;
  const senderColumn = channel === "whatsapp" ? sql`b."waUserId"` : sql`b."telegramUserId"`;
  const rows = await tx.execute<BindingRow>(sql`
    SELECT b."memberId", m."userId", m."organizationId", o.name AS "organizationName", u.email, u."emailVerified",
      ${senderColumn} AS sender, b."codeHash", b."codeExpiresAt" > (clock_timestamp() AT TIME ZONE 'UTC') AS valid
    FROM ${table} b JOIN member m ON m.id = b."memberId" JOIN "user" u ON u.id = m."userId"
    JOIN organization o ON o.id = m."organizationId"
    WHERE b."codeHash" = ${codeHash} OR ${senderColumn} = ${sender}
    ORDER BY b."memberId" FOR UPDATE OF b
  `, "objects");
  const target = rows.find(row => row.codeHash === codeHash && row.valid);
  if (!target) return { status: "invalid" };
  if (!canLinkChat(target)) return { status: "email_verification_required" };
  const previous = rows.find(row => row.sender === sender && row.memberId !== target.memberId);
  if (pending && (previous?.memberId !== pending.previousMemberId || target.memberId !== pending.targetMemberId)) {
    return { status: "invalid" };
  }
  if (previous && !pending) {
    const move: PendingMove = { codeHash, teamNumber, previousMemberId: previous.memberId, targetMemberId: target.memberId };
    // A later code cannot change the destination of an outstanding confirmation.
    const saved = await tx.insert(verification).values({
      id, identifier: namespace, value: JSON.stringify(move), expiresAt: new Date(Date.now() + 5 * 60_000),
    }).onConflictDoNothing().returning({ id: verification.id });
    if (!saved.length) return { status: "move_pending" };
    return { status: "confirmation_required", currentTeam: previous.organizationName, targetTeam: target.organizationName, targetEmail: target.email };
  }
  if (!pending) await tx.delete(verification).where(eq(verification.id, id));
  return { status: "ready", target, previous, codeHash };
}
