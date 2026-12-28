import { createHash } from "node:crypto";
import { db, tables, type Database } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { earlyAccessSince } from "./early-access-config";
import { earlyAccessExpired } from "./auth/early-access";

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
