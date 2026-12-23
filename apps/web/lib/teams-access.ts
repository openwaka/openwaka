import { db, tables, transaction, type Database } from "@waka/db";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "./analytics/product-server";
import { teamsAdmin } from "./api/teams-connection";
import type { OrgActor } from "./api/org-context";
import { teamsEnabled } from "./teams-config";

const entry = tables.teamsAccessEntry;
const connection = tables.teamsConnection;

export const teamsAccessPatch = z.strictObject({
  connectionId: z.string().min(1),
  emails: z.array(z.string().trim().toLowerCase().pipe(z.email().max(254))).min(1).max(500),
  access: z.enum(["allow", "block"]).nullable(),
});

export type TeamsAccess = { allowed: string[]; blocked: string[] };

export async function readTeamsAccess(connectionId: string, database: Pick<Database, "select"> = db): Promise<TeamsAccess> {
  const rows = await database.select({ email: entry.email, access: entry.access }).from(entry)
    .where(eq(entry.connectionId, connectionId)).orderBy(entry.email);
  const emails = (access: string) => rows.filter(row => row.access === access).map(row => row.email);
  return { allowed: emails("allow"), blocked: emails("block") };
}

/**
 * "listed" is an administrator's explicit choice, so it also admits a person who has not joined the team yet.
 * Callers pass the email and user principal name from a verified directory profile. `unverified` addresses only block.
 */
export async function teamsAccess(
  connectionId: string, person: { email?: string | null; userPrincipalName?: string | null },
  { unverified = [], database = db }: { unverified?: string[]; database?: Pick<Database, "select"> } = {},
) {
  const names = [person.email, person.userPrincipalName].flatMap(value => value?.trim().toLowerCase() || []);
  const { allowed, blocked } = await readTeamsAccess(connectionId, database);
  if ([...names, ...unverified].some(name => blocked.includes(name))) return "blocked";
  if (names.some(name => allowed.includes(name))) return "listed";
  return allowed.length ? "not_listed" : "open";
}

/** A null access removes the people from both lists. */
export async function saveTeamsAccess(actor: OrgActor, { connectionId, emails, access }: z.output<typeof teamsAccessPatch>) {
  if (!await teamsEnabled(actor.organizationId)) return "forbidden";
  const values = [...new Set(emails)].map(email => ({ connectionId, email, access: access ?? "" }));
  const result = await transaction(async tx => {
    if (!await teamsAdmin(tx, actor)) return "forbidden";
    // Serialize with disconnect, which removes these rows with the connection.
    const [link] = await tx.select({ id: connection.id }).from(connection)
      .where(and(eq(connection.id, connectionId), eq(connection.organizationId, actor.organizationId))).for("update");
    if (!link) return "stale";
    if (access) await tx.insert(entry).values(values).onConflictDoUpdate({ target: [entry.connectionId, entry.email], set: { access } });
    else await tx.delete(entry).where(and(eq(entry.connectionId, connectionId), inArray(entry.email, emails)));
    const allowed = await tx.$count(entry, and(eq(entry.connectionId, connectionId), eq(entry.access, "allow")));
    return { restricted: allowed > 0 };
  });
  if (typeof result === "object") captureProductEvent("waka_channel_policy_changed", { orgId: actor.organizationId, userId: actor.userId, source: actor.source },
    { channel: "teams", policy_kind: "access_list", enabled: result.restricted });
  return result;
}

/** Names people can turn to. Longest-standing administrators first. */
export async function teamAdminNames(organizationId: string) {
  const rows = await db.query.member.findMany({
    where: { organizationId, role: "admin" }, columns: {}, with: { user: { columns: { name: true } } },
    orderBy: { createdAt: "asc" }, limit: 3,
  });
  return rows.map(row => row.user.name.trim()).filter(Boolean);
}
