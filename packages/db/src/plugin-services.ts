import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "./client";
import { normalizeMcpServerName } from "./mcp-server";
import { mcpServer as service } from "./schema";
import { deleteToolPolicies } from "./service-tool-policy";

/**
 * The package index owns the installation. Serialize publication and teardown, including an initially empty set.
 * Check the published revision after taking the lock so a delayed installer cannot resurrect a removed service.
 */
export async function syncPluginServices(organizationId: string, pluginInstallationId: string,
  endpoints: ReadonlyMap<string, string>, isCurrent: () => Promise<boolean>) {
  return db.transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"plugin-services:" + pluginInstallationId}, 0))`);
    if (!await isCurrent()) return false;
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
