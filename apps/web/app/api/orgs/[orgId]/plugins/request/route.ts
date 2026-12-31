import { requestPlugin } from "@/lib/api/admin-request";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import type { PluginParams } from "@/lib/api/plugin-source";
import { installedPlugins } from "@/lib/api/plugin-store";
import { pluginPreviewEnabled } from "@/lib/feature-flags";
import { listedPlugins } from "@/lib/plugin-list";

/** A member asks the team's admins to install a plugin from our list. */
export async function POST(request: Request, { params }: PluginParams) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await pluginPreviewEnabled(orgId)) return json({ error: "not_found" }, 404);
  const body = await request.json().catch(() => null);
  const plugin = listedPlugins.find(entry => entry.id === body?.id);
  if (!plugin) return json({ error: "invalid_input" }, 400);
  // The member's page can be older than the installation.
  const items = await installedPlugins(workspaceBlobStore().objects(), orgId);
  if (items.some(item => item.name === plugin.packageName)) return json({ error: "already_installed" }, 409);
  const sent = await requestPlugin(ctx.actor, plugin);
  return sent.ok ? json({ admins: sent.admins }) : json({ error: sent.error }, sent.status);
}
