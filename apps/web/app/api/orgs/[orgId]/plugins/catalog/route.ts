import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { pluginCheckSummaries, trackable } from "@/lib/api/plugin-checks";
import { pluginServiceDetails } from "@/lib/api/plugin-service-status";
import { installedPlugins } from "@/lib/api/plugin-store";
import { pluginLimitations } from "@/lib/plugin-limitations";
import { reviewedUpdate } from "@/lib/plugin-list";
import { pluginPreviewEnabled } from "@/lib/feature-flags";
import type { PluginParams } from "@/lib/api/plugin-source";

/** A team member can see installed skills and service domains, never the admin package index. */
export async function GET(request: Request, { params }: PluginParams) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await pluginPreviewEnabled(orgId)) return json({ error: "not_found" }, 404);
  const admin = isOrgAdminRole(ctx.actor.role);
  const items = await installedPlugins(workspaceBlobStore().objects(), orgId);
  const [checks, services] = await Promise.all([
    pluginCheckSummaries(orgId, items, admin), pluginServiceDetails(orgId, items, admin),
  ]);
  const plugins = items.filter(item => admin || !item.removing).map(item => ({
    id: item.id, name: item.name, displayName: item.displayName, author: item.author, icon: item.icon,
    description: item.description, version: item.version, license: item.license, enabled: item.enabled,
    source: item.github ? "github" : "zip", installedAt: item.installedAt, unsupported: pluginLimitations(item),
    privacyPolicyUrl: item.privacyPolicyUrl, termsOfServiceUrl: item.termsOfServiceUrl,
    skills: item.skills.map(({ name, description }) => ({ name, description })),
    connections: services(item),
    ...(item.listed && { listed: item.listed, newer: !!reviewedUpdate(item) }),
    ...(trackable(item) && { update: checks.get(item.id) ?? {} }),
    ...(admin && { github: item.github, commit: item.commit, branch: item.branch, directory: item.directory, removing: item.removing }),
  }));
  const response = json({ plugins });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
