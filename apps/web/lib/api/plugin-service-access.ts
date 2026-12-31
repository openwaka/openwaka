import { pluginPreviewEnabled } from "../feature-flags";
import { workspaceBlobStore } from "./blob-runtime";
import { installedPlugins } from "./plugin-store";

type Binding = { pluginInstallationId: string | null; pluginServerName: string | null; url: string };

/** One fresh index per group of checks. An unavailable plugin index must never take standalone connections down. */
export async function activeMcpServices<T extends Binding>(orgId: string, rows: T[]): Promise<T[]> {
  if (!rows.some(row => row.pluginInstallationId !== null)) return rows;
  const standalone = () => rows.filter(row => row.pluginInstallationId === null);
  try {
    if (!await pluginPreviewEnabled(orgId)) return standalone();
    const items = await installedPlugins(workspaceBlobStore().objects(), orgId);
    const enabled = new Map(items.filter(item => item.enabled && !item.removing && !item.servicesPending)
      .map(item => [item.id, item.connections]));
    return rows.filter(row => row.pluginInstallationId === null ||
      enabled.get(row.pluginInstallationId)?.some(connection =>
        connection.name === row.pluginServerName && connection.domain === new URL(row.url).host));
  } catch {
    return standalone();
  }
}

export async function activeMcpService(orgId: string, row: Binding) {
  return row.pluginInstallationId === null || (await activeMcpServices(orgId, [row])).length === 1;
}
