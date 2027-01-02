import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull, notInArray, notLike, or, sql } from "drizzle-orm";

import { db, type Database } from "./client";
import { customApi as api, member, organization, serviceToolPolicy as policy } from "./schema";
import { stopServiceDocData } from "./doc-data-store";
import type { ToolPolicyMode, ToolPolicyUpdate } from "./connector-tool-policy";
import { deleteToolPolicies, toolPolicyStore } from "./service-tool-policy";

export type CustomApi = typeof api.$inferSelect;

/** Slugs that start with this hold a built-in integration's key (apps/web/lib/asaas). A team's own API never gets one. */
export const BUILT_IN_API_PREFIX = "waka:";
/** Filter for the APIs a team added itself. Everything that lists, edits or calls custom APIs uses it. */
export const ownApis = { slug: { notLike: BUILT_IN_API_PREFIX + "%" } };
const own = notLike(api.slug, BUILT_IN_API_PREFIX + "%");

/** Management includes drafts and paused APIs so their owners can still inspect or delete them. */
export function visibleCustomApisWhere(organizationId: string, viewerMemberId?: string) {
  const team = { ownerMemberId: { isNull: true } } as const;
  return { ...ownApis, organizationId, ...(viewerMemberId ? { OR: [team, { ownerMemberId: viewerMemberId }] } : team) };
}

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
    .where(and(
      own,
      eq(api.id, id),
      eq(api.organizationId, actor.organizationId),
      eq(member.userId, actor.userId),
      or(and(isNull(api.ownerMemberId), eq(member.role, "admin")), eq(api.ownerMemberId, member.id)),
    ))
    .for("update");
  return row?.api;
}

// Personal drafts can only be finished by their owner while member custom tools remain enabled.
// Team drafts can be finished by their creator or any current admin.
// Compare and set in one statement, including the version shown to the credential handler.
export async function consumeCustomApiSetup(draft: CustomApi, userId: string, credentialsSealed: string) {
  const eligible = draft.ownerMemberId
    ? db.select({ id: member.organizationId }).from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(and(
        eq(member.organizationId, draft.organizationId),
        eq(member.userId, userId),
        eq(member.id, api.ownerMemberId),
        eq(organization.allowMemberCustomTools, true),
      ))
    : db.select({ id: member.organizationId }).from(member)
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
  if (patch.allowedMethods) await tx.delete(policy).where(and(eq(policy.organizationId, current.organizationId), eq(policy.source, "custom_api"),
    eq(policy.targetId, current.id), notInArray(policy.actionId, patch.allowedMethods)));
  const [row] = await tx.update(api).set(patch).where(eq(api.id, current.id)).returning();
  const replaced = new URL(row!.baseUrl).origin !== new URL(current.baseUrl).origin || row!.credentialsSealed !== current.credentialsSealed;
  if (replaced || !row!.enabled || !row!.allowedMethods.includes("GET")) await stopServiceDocData(tx, { customApiId: current.id }, replaced);
  return row!;
}

export async function customApiOverrides(customApiId: string, client: Database = db): Promise<Record<string, ToolPolicyMode>> {
  // The API names its team, which leads the primary key.
  const rows = await client.select({ method: policy.actionId, mode: policy.mode }).from(api).innerJoin(policy, and(
    eq(policy.organizationId, api.organizationId), eq(policy.source, "custom_api"), eq(policy.targetId, api.id),
  )).where(eq(api.id, customApiId));
  return Object.fromEntries(rows.map(row => [row.method, row.mode]));
}

/** The caller holds the API's row (lockCustomApi), so its settings cannot outlive it. No updates means a reset. */
export async function saveCustomApiOverrides(tx: Database, current: Pick<CustomApi, "id" | "organizationId">, updatedByUserId: string, updates: ToolPolicyUpdate[]) {
  await toolPolicyStore({ organizationId: current.organizationId, source: "custom_api", targetId: current.id }, tx)
    .save(updatedByUserId, updates.length ? updates : "resetAll");
  if (updates.some(({ actionId, mode }) => actionId === "GET" && mode !== null && mode !== "auto")) await stopServiceDocData(tx, { customApiId: current.id });
  return customApiOverrides(current.id, tx);
}

export async function deleteCustomApi(organizationId: string, id: string, actor?: { userId: string }) {
  return db.transaction(async tx => {
    if (actor) {
      const current = await lockCustomApi(tx, { organizationId, userId: actor.userId }, id);
      if (!current) return undefined;
    }
    const [row] = await tx.delete(api).where(and(own, eq(api.id, id), eq(api.organizationId, organizationId))).returning();
    if (row) await deleteToolPolicies({ organizationId, source: "custom_api", targetIds: [id] }, tx);
    return row;
  });
}

/**
 * Only public configuration may enter Eve's turn cache or the capability inventory.
 * Defaults to team APIs only; pass `ownerMemberId` only in verified 1:1 direct contexts where member custom tools are enabled.
 */
export function readyCustomApis(organizationId: string, externalOnly = false, options?: { ownerMemberId?: string }) {
  const scopeWhere = externalOnly
    ? { ownerMemberId: { isNull: true as const }, allowExternalChannels: true }
    : options?.ownerMemberId
      ? { OR: [{ ownerMemberId: { isNull: true as const } }, { ownerMemberId: options.ownerMemberId }] }
      : { ownerMemberId: { isNull: true as const } };
  return db.query.customApi.findMany({
    where: { ...ownApis, organizationId, enabled: true, credentialsSealed: { isNotNull: true }, ...scopeWhere },
    columns: { id: true, organizationId: true, ownerMemberId: true, name: true, slug: true, baseUrl: true, docsUrl: true, allowedMethods: true, updatedAt: true },
    orderBy: { slug: "asc" },
  });
}
