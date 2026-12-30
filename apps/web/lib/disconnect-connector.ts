import {
  db,
  deleteConnections,
  transaction,
  nullable,
  tables,
  visibleConnectionWhere,
  whereSql,
} from "@waka/db";
import type { OomolProjectClient } from "@waka/connector-client";

import { eq } from "drizzle-orm";
import { detachAppSources } from "./app-subscriptions";
import type { OrgActor } from "./api/org-context";
import { canManageAccount } from "./api/org-role";

const SERVICE_ID_RE = /^[a-z0-9][a-z0-9_-]{0,79}$/;
export type DisconnectProjectClient = Pick<OomolProjectClient, "disconnect">;

export type DisconnectConnectorResult =
  | { ok: true }
  | { ok: false; status: number; error: string };

/**
 * Pure Node/DB connector disconnect shared between Next.js API routes (`catalog-connection.ts`)
 * and Eve's agent runtime (`agent/integrations/connectors.ts`). Kept free of `next/*` imports so Eve
 * can load it directly.
 *
 * Enforces the exact same authorization rules as the Integrations page:
 * - Personal connections can only be disconnected by their owner, including while they are shared with teammates.
 * - Team connections can only be disconnected by an organization admin or the member who connected them.
 * - Atomically deletes the local connection row via CAS and revokes remote third-party auth
 *   (falling back to the DB delete trigger's retry queue on transient network errors).
 */
export async function disconnectConnectorAccount(
  actor: OrgActor,
  service: string,
  id: string,
  project: DisconnectProjectClient | null,
  approvedAccountId?: string | null,
): Promise<DisconnectConnectorResult> {
  const normalizedService = service.trim();
  if (!SERVICE_ID_RE.test(normalizedService)) return { ok: false, status: 400, error: "invalid_input" };

  const row = await db.query.connection
    .findFirst({
      where: {
        id,
        ...visibleConnectionWhere(actor.organizationId, actor.userId),
        provider: normalizedService,
        accountLabel: { isNotNull: true },
      },
      with: { owner: { columns: { userId: true } } },
    })
    .then((found) => found ?? null);
  if (!row) return { ok: false, status: 404, error: "not_found" };

  // Seeing an account a teammate shares does not allow disconnecting it.
  if (!canManageAccount(actor, row)) return { ok: false, status: 403, error: "forbidden_role" };
  if (!project) return { ok: false, status: 503, error: "connector_runtime_unconfigured" };

  const snapshot = {
    id: row.id,
    ownerMemberId: row.ownerMemberId,
    status: row.status,
    startAttemptId: row.startAttemptId,
    connectedAccountId: row.connectedAccountId,
    connectionRequestId: row.connectionRequestId,
    providerConfigId: row.providerConfigId,
    remoteProjectId: row.remoteProjectId,
  };
  if (approvedAccountId !== undefined && approvedAccountId !== snapshot.connectedAccountId) {
    return { ok: false, status: 409, error: "connection_changed" };
  }
  const removed = await transaction(async tx => {
    const match = whereSql("connection", {
      ...snapshot,
      ownerMemberId: nullable(snapshot.ownerMemberId),
      startAttemptId: nullable(snapshot.startAttemptId),
      connectedAccountId: nullable(snapshot.connectedAccountId),
      connectionRequestId: nullable(snapshot.connectionRequestId),
      providerConfigId: nullable(snapshot.providerConfigId),
      remoteProjectId: nullable(snapshot.remoteProjectId),
    });
    const [current] = await tx.select({ id: tables.connection.id }).from(tables.connection).where(match).for("update");
    if (!current) return false;
    const [slack, teams] = await Promise.all([
      tx.query.slackConnection.findFirst({ where: { organizationId: actor.organizationId }, columns: { id: true } }),
      tx.query.teamsConnection.findFirst({ where: { organizationId: actor.organizationId }, columns: { id: true } }),
    ]);
    if (slack || teams) {
      await tx.insert(tables.chatStateCache).values({
        keyPrefix: "openwaka:setup-completed",
        cacheKey: actor.organizationId,
        value: "1",
        expiresAt: new Date("2100-01-01T00:00:00.000Z"),
      }).onConflictDoNothing({ target: [tables.chatStateCache.keyPrefix, tables.chatStateCache.cacheKey] });
    }
    await detachAppSources(eq(tables.eventSource.connectionId, id), tx);
    await deleteConnections(match, tx);
    return true;
  });
  if (!removed) return { ok: false, status: 409, error: "connection_changed" };

  if (snapshot.providerConfigId && snapshot.remoteProjectId && snapshot.connectedAccountId) {
    try {
      await project.disconnect({
        userId: row.remoteUserId,
        providerConfigId: snapshot.providerConfigId,
        connectedAccountId: snapshot.connectedAccountId,
      });
    } catch {
      // The delete trigger atomically saved the remote identity. The worker retries network failures after the local disconnect succeeds.
    }
  }
  return { ok: true };
}
