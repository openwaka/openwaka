import { db, disconnectTeams, type tables } from "@waka/db";

export type TeamsConnection = typeof tables.teamsConnection.$inferSelect;

type Entry = { connection: TeamsConnection; expires: number };
const globals = globalThis as typeof globalThis & {
  wakaTeamsConnections?: { entries: Map<string, Entry>; generation: number };
};
const cache = globals.wakaTeamsConnections ??= { entries: new Map(), generation: 0 };

export function invalidateTeamsConnections() {
  cache.entries.clear();
  cache.generation++;
}

export async function teamsConnectionForTenant(teamsTenantId?: string, fresh = false): Promise<TeamsConnection | null> {
  if (!teamsTenantId) return null;
  const hit = cache.entries.get(teamsTenantId);
  if (!fresh && hit && hit.expires > Date.now()) return hit.connection;
  const generation = cache.generation;
  const connection = await db.query.teamsConnection.findFirst({ where: { teamsTenantId } });
  if (generation !== cache.generation) return teamsConnectionForTenant(teamsTenantId, true);
  cache.entries.delete(teamsTenantId);
  if (connection) {
    if (cache.entries.size >= 256) cache.entries.delete(cache.entries.keys().next().value!);
    cache.entries.set(teamsTenantId, { connection, expires: Date.now() + 60_000 });
  }
  return connection ?? null;
}

export async function teamsConnectionForOrg(organizationId: string) {
  return await db.query.teamsConnection.findFirst({ where: { organizationId } }) ?? null;
}

export async function disconnectTeamsConnection(organizationId: string) {
  const connection = await disconnectTeams(organizationId);
  invalidateTeamsConnections();
  return connection;
}
