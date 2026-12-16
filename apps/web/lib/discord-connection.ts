import { db, tables, type Database } from "@waka/db";
import { and, eq, sql } from "drizzle-orm";

type Connection = typeof tables.discordConnection.$inferSelect;
type Entry = { connection: Connection; expiresAt: number };

// Share invalidation across separately bundled routes in the same process.
const globals = globalThis as typeof globalThis & {
  wakaDiscordConnections?: { entries: Map<string, Entry>; generation: number };
};
const cache = globals.wakaDiscordConnections ??= { entries: new Map(), generation: 0 };

export function invalidateDiscordConnections() {
  cache.generation++;
  cache.entries.clear();
}

export async function discordConnectionForGuild(guildId: string | undefined, fresh = false): Promise<Connection | null> {
  if (!guildId) return null;
  const entry = cache.entries.get(guildId);
  if (!fresh && entry && entry.expiresAt > Date.now()) return entry.connection;

  const generation = cache.generation;
  const connection = await db.query.discordConnection.findFirst({ where: { guildId } });
  if (generation !== cache.generation) return discordConnectionForGuild(guildId);
  cache.entries.delete(guildId);
  if (connection) {
    if (cache.entries.size >= 256) cache.entries.delete(cache.entries.keys().next().value!);
    cache.entries.set(guildId, { connection, expiresAt: Date.now() + 60_000 });
  }
  return connection ?? null;
}

export async function discordConnectionForOrg(organizationId: string) {
  return await db.query.discordConnection.findFirst({ where: { organizationId } }) ?? null;
}

export function clearDiscordReviews(organizationId: string, userId?: string, client: Database = db) {
  const { keyPrefix, value } = tables.chatStateCache;
  return client.delete(tables.chatStateCache).where(and(
    sql`${keyPrefix} LIKE 'openwaka:discord-review%:%' AND split_part(${keyPrefix}, ':', 3) = ${organizationId}`,
    userId ? sql`CASE WHEN ${value} IS JSON THEN coalesce(${value}::jsonb ->> 'userId', ${value}::jsonb -> 0 ->> 'userId') END = ${userId}` : undefined,
  ));
}

export async function clearDiscordGuildState(tx: Database, organizationId: string) {
  await tx.delete(tables.discordChannelPolicy).where(eq(tables.discordChannelPolicy.organizationId, organizationId));
  await clearDiscordReviews(organizationId, undefined, tx);
}

export async function removeDiscordConnection(organizationId: string, guildId: string) {
  const connection = tables.discordConnection;
  const removed = await db.transaction(async tx => {
    const result = await tx.delete(connection).where(and(
      eq(connection.organizationId, organizationId), eq(connection.guildId, guildId),
    ));
    if (!result.rowCount) return false;
    await clearDiscordGuildState(tx, organizationId);
    return true;
  });
  if (removed) invalidateDiscordConnections();
  return removed;
}

export async function discordBindingForGuildUser(guildId: string, discordUserId: string) {
  return await db.query.discordBinding.findFirst({
    where: { organization: { discordConnection: { guildId } }, discordUserId },
  }) ?? null;
}

export async function discordBindingForMember(memberId: string) {
  return await db.query.discordBinding.findFirst({ where: { memberId } }) ?? null;
}

export function discordBindingsForUser(discordUserId: string) {
  return db.query.discordBinding.findMany({ where: { discordUserId }, orderBy: { boundAt: "desc", memberId: "asc" } });
}
