import { randomUUID } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./client";
import { normalizeMcpServerName } from "./mcp-server";
import { chatStateCache as cache, mcpServer as service } from "./schema";
import { deleteToolPolicies } from "./service-tool-policy";

export const pluginToolReviewPrefix = (organizationId: string) => "plugin-tool-review:" + organizationId;

/**
 * Check the object index without holding a database connection. Each successful writer invalidates
 * other reads that started before its commit, even when an uninstall found no service rows to delete.
 */
export async function syncPluginServices(organizationId: string, pluginInstallationId: string,
  endpoints: ReadonlyMap<string, string>, isCurrent: () => Promise<boolean>) {
  const prefix = "plugin-services:" + organizationId + ":" + pluginInstallationId;
  for (let attempt = 0; attempt < 3; attempt++) {
    const ticket = randomUUID();
    const own = and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, ticket));
    await db.insert(cache).values({ keyPrefix: prefix, cacheKey: ticket, value: "", expiresAt: sql`now() + interval '5 minutes'` });
    let consumed = false;
    try {
      if (!await isCurrent()) return false;
      const synced = await writeServices(organizationId, pluginInstallationId, endpoints, prefix, ticket);
      consumed = true; // Either this writer or the winner has already removed our marker.
      if (synced) return true;
    } finally {
      if (!consumed) await db.delete(cache).where(own);
    }
  }
  return false;
}

async function writeServices(organizationId: string, pluginInstallationId: string, endpoints: ReadonlyMap<string, string>,
  prefix: string, ticket: string) {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"plugin-services:" + pluginInstallationId}, 0))`);
    const [current] = await tx.select({ id: cache.cacheKey }).from(cache)
      .where(and(eq(cache.keyPrefix, prefix), eq(cache.cacheKey, ticket))).for("update");
    if (!current) return false;
    await tx.delete(cache).where(eq(cache.keyPrefix, prefix));
    const where = and(eq(service.organizationId, organizationId), eq(service.pluginInstallationId, pluginInstallationId));
    const previous = await tx.select({ id: service.id, key: service.pluginServerName, url: service.url })
      .from(service).where(where).for("update");
    const missing = new Map(endpoints);
    const remove = [];
    for (const row of previous) {
      if (row.key && missing.get(row.key) === row.url) missing.delete(row.key);
      else remove.push(row.id);
    }
    // A new URL gets a new row. No grant, pending callback, Doc source or tool policy can follow it.
    if (remove.length) {
      await tx.delete(service).where(and(where, inArray(service.id, remove)));
      await deleteToolPolicies({ organizationId, source: "mcp", targetIds: remove }, tx);
      await tx.delete(cache).where(and(eq(cache.keyPrefix, pluginToolReviewPrefix(organizationId)), inArray(cache.cacheKey, remove)));
    }
    for (const [pluginServerName, url] of missing) {
      const label = normalizeMcpServerName(Array.from(pluginServerName.trim()).slice(0, 40).join(""));
      if (!label) throw new Error("Invalid plugin service name");
      for (let i = 1; ; i++) {
        const suffix = i === 1 ? "" : " " + i;
        const name = Array.from(label).slice(0, 40 - suffix.length).join("").trimEnd() + suffix;
        const [created] = await tx.insert(service).values({ organizationId, pluginInstallationId, pluginServerName,
          name, url, enabled: false, allowExternalChannels: false })
          .onConflictDoNothing({ target: [service.organizationId, service.name], where: sql`"ownerMemberId" IS NULL` })
          .returning({ id: service.id });
        if (created) break;
      }
    }
    return true;
  });
}
