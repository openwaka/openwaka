import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";

import type { Database } from "./client";
import { TEAMS_EMAIL_DOMAIN } from "./placeholder-email";
import { slackAutoJoinBlock } from "./schema";

export function directoryEmail(tenant: string, directoryId: string) {
  return createHash("sha256").update(JSON.stringify([tenant, directoryId])).digest("hex") + "@" + TEAMS_EMAIL_DOMAIN;
}

/** Keep a team's automatic membership decision tied to the same directory identity as Teams sign-in. */
export async function setTeamsAccountBlock(tx: Database, organizationId: string, userId: string, blocked: boolean) {
  const link = await tx.query.teamsConnection.findFirst({ where: { organizationId }, columns: { teamsTenantId: true } });
  if (!link) return;
  const tenant = link.teamsTenantId.toLowerCase();
  const accounts = await tx.query.account.findMany({ where: { userId, providerId: "microsoft" }, columns: { accountId: true } });
  const addresses = new Set<string>();
  for (const { accountId } of accounts) {
    const [id, oid, extra] = accountId.toLowerCase().split(":");
    if (id === tenant && oid && extra === undefined) addresses.add(directoryEmail(tenant, oid));
  }
  if (!addresses.size) return;
  const block = slackAutoJoinBlock;
  if (blocked) {
    await tx.insert(block).values([...addresses].map(email => ({ organizationId, email })))
      .onConflictDoUpdate({ target: [block.organizationId, block.email], set: { revokedAt: sql`now()` } });
  } else {
    await tx.delete(block).where(and(eq(block.organizationId, organizationId), inArray(block.email, [...addresses])));
  }
}
