import { createHash } from "node:crypto";
import { db } from "@waka/db";
import { earlyAccessSince } from "./early-access-config";
import { earlyAccessExpired } from "./auth/early-access";

/** A link identifies an approval, never a session or a credit claim. */
export async function earlyAccessWelcome(token: string) {
  if (!earlyAccessSince() || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const row = await db.query.earlyAccessApplication.findFirst({
    where: { tokenHash: createHash("sha256").update(token).digest("hex"), status: "approved" },
  });
  if (!row) return null;
  return { email: row.email, locale: row.locale, expired: earlyAccessExpired(row) };
}
