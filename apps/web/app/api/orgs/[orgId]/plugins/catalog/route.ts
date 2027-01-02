import { isPluginSkillName, listSkillFolders } from "@waka/db";
import { SERVICE_ID_RE } from "@waka/protocol/web-chat";
import { disabledManagedSkills, managedPackage, managedSkillNames } from "@/lib/api/managed-skills";
import { teamSpace } from "@/lib/api/skills-api";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { pluginCheckSummaries, trackable } from "@/lib/api/plugin-checks";
import { pluginServiceDetails } from "@/lib/api/plugin-service-status";
import { installedPlugins, pluginSkillName } from "@/lib/api/plugin-store";
import { skillPlatform } from "@/lib/skill-accounts";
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
  const blobs = workspaceBlobStore();
  const items = await installedPlugins(blobs.objects(), orgId);
  const query = new URL(request.url).searchParams;
  const service = query.get("skillsFor");
  if (service !== null) {
    if (!SERVICE_ID_RE.test(service)) return json({ error: "invalid_input" }, 400);
    const [folders, disabled] = await Promise.all([
      listSkillFolders(teamSpace(ctx.actor, blobs)), disabledManagedSkills(blobs.objects(), orgId),
    ]);
    // Use the same provider aliases as the skill page. Only unified pages group both kinds of account.
    const target = skillPlatform(service);
    const unified = query.get("unified") === "1";
    const match = (skill: { name: string; connectors?: string[] }, origin?: { managed: true } | { plugin: string }) => {
      const entry = { name: skill.name, ...origin };
      if (!target) return skill.connectors?.some(id => id.toLowerCase() === service) ? [entry] : [];
      const sources = new Set(skill.connectors?.flatMap(id => {
        const provider = skillPlatform(id);
        return provider?.platform.id === target.platform.id ? [provider.source] : [];
      }));
      if (!unified) return sources.has(target.source) ? [entry] : [];
      return sources.size ? [{ ...entry, sources: [...sources] }] : [];
    };
    const team = folders.filter(folder => folder.valid && folder.enabled);
    const skills = [
      ...team.flatMap(folder => folder.valid ? match(folder) : []),
      ...managedSkillNames.flatMap(name => !disabled.includes(name) && !team.some(folder => folder.name === name)
        ? match(managedPackage(name)!, { managed: true }) : []),
      ...items.flatMap(item => item.enabled && !item.removing && !item.servicesPending
        ? item.skills.flatMap(skill => match(skill, { plugin: item.id })) : []),
    ];
    const response = json({ skills });
    response.headers.set("Cache-Control", "private, no-store");
    return response;
  }
  const [checks, services] = await Promise.all([
    pluginCheckSummaries(orgId, items, admin), pluginServiceDetails(orgId, items, admin),
  ]);
  const plugins = items.filter(item => admin || !item.removing).map(item => {
    const connections = services(item);
    const ready = item.enabled && !item.removing && !item.servicesPending && connections.every(c => c.status === "enabled");
    return {
      id: item.id, name: item.name, displayName: item.displayName, author: item.author, icon: item.icon,
      description: item.description, version: item.version, license: item.license, enabled: item.enabled,
      source: item.github ? "github" : "zip", installedAt: item.installedAt, unsupported: pluginLimitations(item),
      privacyPolicyUrl: item.privacyPolicyUrl, termsOfServiceUrl: item.termsOfServiceUrl,
      skills: item.skills.map(({ name, description, connectors }) => {
        const command = ready ? pluginSkillName(item.name, name) : null;
        return { name, description, connectors, ...(command && isPluginSkillName(command) && { command }) };
      }),
      connections,
      ...(item.listed && { listed: item.listed, newer: !!reviewedUpdate(item) }),
      ...(trackable(item) && { update: checks.get(item.id) ?? {} }),
      ...(admin && { github: item.github, commit: item.commit, branch: item.branch, directory: item.directory, removing: item.removing }),
    };
  });
  const response = json({ plugins });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
