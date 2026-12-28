import { createHash } from "node:crypto";
import { db, tables, type Database } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { earlyAccessSince } from "./early-access-config";
import { earlyAccessExpired } from "./auth/early-access";
import { APIError } from "better-auth/api";

/** A link identifies an approval, never a session or a credit claim. */
export async function earlyAccessWelcome(token: string, database: Database = db, lock = false) {
  if (!earlyAccessSince() || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const query = database.select().from(tables.earlyAccessApplication).where(and(
    eq(tables.earlyAccessApplication.tokenHash, createHash("sha256").update(token).digest("hex")),
    eq(tables.earlyAccessApplication.status, "approved"),
  ));
  const [row] = await (lock ? query.for("update") : query);
  if (!row) return null;
  return { ...row, expired: earlyAccessExpired(row) };
}

export function maskedApprovalEmail(email: string): string {
  const [local, domain] = email.split("@");
  return `${Array.from(local)[0] ?? ""}•••@${domain}`;
}

/** Before hooks each see the original body; every address-based check must resolve the same recipient. */
export async function signInApproval(ctx: { path?: string; headers?: Headers }) {
  const token = ctx.headers?.get("x-waka-approval-token");
  if (!token || !["/email-otp/send-verification-otp", "/sign-in/email-otp"].includes(ctx.path ?? "")) return null;
  const approval = await earlyAccessWelcome(token);
  if (!approval || approval.claimedAt || approval.expired) {
    throw new APIError("BAD_REQUEST", { code: "APPROVAL_INVALID", message: "This approval is no longer available" });
  }
  return approval;
}
