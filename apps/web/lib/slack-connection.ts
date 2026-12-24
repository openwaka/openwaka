import { db, openChannelSecret, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";

import { captureProductEvent } from "./analytics/product-server";
import { captureConversion } from "./analytics/server";
import type { OrgActor } from "./api/org-context";
import { forgetSlackWorkspace } from "./slack-purge";

export function slackOpenUrl(connection: { slackTeamId: string; appId: string } | null) {
  if (!connection) return null;
  const app = connection.appId.trim();
  const team = connection.slackTeamId.trim();
  if (!app || !team) return null;
  return `https://slack.com/app_redirect?${new URLSearchParams({ app, team })}`;
}

const TTL_MS = 60_000;
const MAX_CONNECTIONS = 256;

async function decryptSlackConnection(slackTeamId: string) {
  const row = await db.query.slackConnection.findFirst({ where: { slackTeamId } }).then((row) => row ?? null);
  return row && {
    ...row,
    botToken: openChannelSecret(row.botTokenSealed),
  };
}

type Connection = NonNullable<Awaited<ReturnType<typeof decryptSlackConnection>>>;
type Entry = { connection: Connection; expiresAt: number };

// Next.js may bundle the console route and Eve handlers separately in one process.
const globals = globalThis as typeof globalThis & {
  wakaSlackConnections?: { entries: Map<string, Entry>; generation: number };
};
const cache = globals.wakaSlackConnections ??= { entries: new Map(), generation: 0 };

export function invalidateSlackConnections() {
  cache.generation++;
  cache.entries.clear();
}

export async function slackConnectionForTeam(teamId: string | undefined, fresh = false): Promise<Connection | null> {
  if (!teamId) return null;
  const entry = cache.entries.get(teamId);
  if (!fresh && entry && entry.expiresAt > Date.now()) return entry.connection;

  const generation = cache.generation;
  const connection = await decryptSlackConnection(teamId);
  if (generation !== cache.generation) return slackConnectionForTeam(teamId);

  cache.entries.delete(teamId);
  if (connection) {
    if (cache.entries.size >= MAX_CONNECTIONS) cache.entries.delete(cache.entries.keys().next().value!);
    cache.entries.set(teamId, { connection, expiresAt: Date.now() + TTL_MS });
  }
  return connection;
}

/** Whether Waka uses team accounts in Slack channels. The caller has checked that the actor is an admin. Undefined when Slack is not connected. */
export async function saveSlackTeamAccounts({ organizationId, userId, source }: OrgActor, allowTeamAccountsInChannels: boolean, connectionId?: string) {
  const connection = tables.slackConnection;
  // updatedAt is the installation timestamp used to reject stale uninstall events.
  const [row] = await db.update(connection).set({ allowTeamAccountsInChannels, updatedAt: connection.updatedAt })
    .where(and(eq(connection.organizationId, organizationId), connectionId ? eq(connection.id, connectionId) : undefined)).returning();
  if (!row) return;
  captureProductEvent("waka_channel_policy_changed", { userId, orgId: organizationId, source }, {
    channel: "slack", policy_kind: "team_accounts", enabled: row.allowTeamAccountsInChannels,
  });
  invalidateSlackConnections();
  return row;
}

export async function resolveSlackBotToken({ teamId }: { teamId?: string }) {
  const connection = await slackConnectionForTeam(teamId);
  if (!connection) throw new Error("slack_not_configured");
  return connection.botToken;
}

export function cachedSlackConnectionForToken(botToken: string) {
  for (const { connection } of cache.entries.values()) {
    if (connection.botToken === botToken) return connection;
  }
}

export function slackTokenRevoked(error: unknown) {
  return error === "invalid_auth" || error === "account_inactive" || error === "token_revoked";
}

export async function removeRevokedSlackConnection(connection: Connection) {
  // An old credential can fail while an administrator is saving its replacement.
  const count = await db.transaction(async tx => {
    const result = await tx.delete(tables.slackConnection)
      .where(and(
        eq(tables.slackConnection.id, connection.id),
        eq(tables.slackConnection.botTokenSealed, connection.botTokenSealed),
      ));
    if (result.rowCount) await forgetSlackWorkspace(connection, tx);
    return result.rowCount;
  });
  if (count) {
    invalidateSlackConnections();
    // Loaded on demand: the review module reads connections from this one.
    await import("../agent/lib/slack-external-review").then(reviews => reviews.clearOrgSlackReviews(connection.organizationId)).catch(() => {});
    if (connection.createdById) {
      captureConversion("waka_channel_disconnected", connection.createdById, undefined, { org_id: connection.organizationId, channel: "slack", source: "slack" });
    }
  }
}
