import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, notInArray, or, sql } from "drizzle-orm";

import { db, type Database } from "./client";
import { customApi as api, customApiToolPolicy as policy, member } from "./schema";
import { stopServiceDocData } from "./doc-data-store";
import type { ToolPolicyUpdate } from "./connector-tool-policy";

export type CustomApi = typeof api.$inferSelect;

export function setupTokenHash(token: string) {
  return createHash("sha256").update(token).digest("hex");
}

export async function insertCustomApi(input: typeof api.$inferInsert) {
  const token = input.credentialsSealed ? null : randomBytes(32).toString("base64url");
  const [row] = await db.insert(api).values({
    ...input, setupTokenHash: token && setupTokenHash(token),
    setupTokenExpiresAt: token ? new Date(Date.now() + 24 * 60 * 60 * 1000) : null,
  }).returning();
  return { row: row!, token };
}

export async function lockCustomApi(tx: Database, actor: { organizationId: string; userId: string }, id: string) {
  const [row] = await tx.select({ api }).from(api).innerJoin(member, eq(member.organizationId, api.organizationId))
    .where(and(eq(api.id, id), eq(api.organizationId, actor.organizationId), eq(member.userId, actor.userId), eq(member.role, "admin")))
    .for("update");
  return row?.api;
}

// Only a live member who created the draft or manages the team can consume the link.
// Compare and set in one statement, including the version shown to the credential handler.
export async function consumeCustomApiSetup(draft: CustomApi, userId: string, credentialsSealed: string) {
  const eligible = db.select({ id: member.organizationId }).from(member)
    .where(and(eq(member.organizationId, draft.organizationId), eq(member.userId, userId),
      or(eq(member.role, "admin"), eq(member.userId, api.createdByUserId))));
  const [row] = await db.update(api).set({ credentialsSealed, setupTokenConsumedAt: sql`clock_timestamp()` })
    .where(and(eq(api.id, draft.id), eq(api.setupTokenHash, draft.setupTokenHash!), eq(api.updatedAt, draft.updatedAt),
      isNull(api.credentialsSealed), isNull(api.setupTokenConsumedAt), gt(api.setupTokenExpiresAt, sql`clock_timestamp()`),
      sql`exists (${eligible})`)).returning({ id: api.id });
  return !!row;
}

// Removed methods lose their overrides so that re-enabling one starts at its default.
export async function updateCustomApi(tx: Database, current: CustomApi, patch: Partial<CustomApi>) {
  if (patch.allowedMethods) await tx.delete(policy).where(and(eq(policy.customApiId, current.id), notInArray(policy.method, patch.allowedMethods)));
  const [row] = await tx.update(api).set(patch).where(eq(api.id, current.id)).returning();
  const replaced = new URL(row!.baseUrl).origin !== new URL(current.baseUrl).origin || row!.credentialsSealed !== current.credentialsSealed;
  if (replaced || !row!.enabled || !row!.allowedMethods.includes("GET")) await stopServiceDocData(tx, { customApiId: current.id }, replaced);
  return row!;
}

export async function customApiOverrides(customApiId: string, client: Database = db) {
  const rows = await client.query.customApiToolPolicy.findMany({ where: { customApiId } });
  return Object.fromEntries(rows.map(row => [row.method, row.mode]));
}

export async function saveCustomApiOverrides(tx: Database, customApiId: string, updatedByUserId: string, updates: ToolPolicyUpdate[]) {
  if (!updates.length) await tx.delete(policy).where(eq(policy.customApiId, customApiId));
  for (const { actionId: method, mode } of updates) {
    if (mode === null) await tx.delete(policy).where(and(eq(policy.customApiId, customApiId), eq(policy.method, method)));
    else await tx.insert(policy).values({ customApiId, method, mode, updatedByUserId }).onConflictDoUpdate({
      target: [policy.customApiId, policy.method], set: { mode, updatedByUserId, updatedAt: new Date() },
    });
  }
  if (updates.some(({ actionId, mode }) => actionId === "GET" && mode !== null && mode !== "auto")) await stopServiceDocData(tx, { customApiId });
  return customApiOverrides(customApiId, tx);
}

/** Only public configuration may enter Eve's turn cache or the capability inventory. */
export function readyCustomApis(organizationId: string, externalOnly = false) {
  return db.query.customApi.findMany({
    where: { organizationId, enabled: true, credentialsSealed: { isNotNull: true }, ...(externalOnly && { allowExternalChannels: true }) },
    columns: { id: true, organizationId: true, name: true, slug: true, baseUrl: true, docsUrl: true, allowedMethods: true, updatedAt: true },
    orderBy: { slug: "asc" },
  });
}
