import { db } from "@waka/db";

import { pluginPreviewEnabled } from "../feature-flags";
import { mcpReady } from "../mcp-oauth-lock";
import { workspaceBlobStore } from "./blob-runtime";
import { installedPlugins, type Installed } from "./plugin-store";

export type PluginServiceStatus = "missing" | "pending" | "paused" | "off" | "signIn" | "enabled";

/** Join on the installation and manifest key, never on a possibly renamed display name. */
export async function pluginServiceDetails(orgId: string, items: Installed[], admin: boolean) {
  const ids = items.filter(p => p.connections.length).map(p => p.id);
  const rows = ids.length ? await db.query.mcpServer.findMany({
    where: { organizationId: orgId, ownerMemberId: { isNull: true }, pluginInstallationId: { in: ids } },
    columns: { pluginInstallationId: true, pluginServerName: true, name: true, url: true, enabled: true, oauthCiphertext: true },
  }) : [];
  const byKey = new Map(rows.map(row => [row.pluginInstallationId + ":" + row.pluginServerName, row]));
  return (item: Installed) => item.connections.map(({ name, domain }) => {
    const row = byKey.get(item.id + ":" + name);
    const status: PluginServiceStatus = item.removing || item.servicesPending ? "pending"
      : !row || URL.parse(row.url)?.host !== domain ? "missing"
      : !item.enabled ? "paused"
      : !row.enabled ? "off"
      : !mcpReady(row) ? "signIn" : "enabled";
    return { name, domain, status, ...(admin && row && status !== "missing" && status !== "pending" && { teamName: row.name }) };
  });
}

/** Only enrich an admin's team-name conflict. The ordinary error still works without the package index. */
export async function pluginUsingName(orgId: string, name: string) {
  const row = await db.query.mcpServer.findFirst({
    where: { organizationId: orgId, ownerMemberId: { isNull: true }, name, pluginInstallationId: { isNotNull: true } },
    columns: { pluginInstallationId: true },
  });
  if (!row || !await pluginPreviewEnabled(orgId)) return;
  const item = (await installedPlugins(workspaceBlobStore().objects(), orgId)).find(p => p.id === row.pluginInstallationId);
  return item?.displayName?.trim() || item?.name;
}
