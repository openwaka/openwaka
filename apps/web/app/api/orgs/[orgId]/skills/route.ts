import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { managedSkillNames, managedPackage, disabledManagedSkills } from "@/lib/api/managed-skills";
import { readPersonalSkill } from "@/lib/api/personal-skill";
import { listSkillsForOrg, recentlyReadSkills } from "@/lib/api/skills-api";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ orgId: string }> };

/** The team's skills for any member, each with the paths of its files. */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const blobs = workspaceBlobStore();
  const [skills, disabled, personal] = await Promise.all([
    listSkillsForOrg(ctx.actor, blobs), disabledManagedSkills(blobs.objects(), orgId), readPersonalSkill(ctx.actor, blobs),
  ]);
  const recent = await recentlyReadSkills(ctx.actor, blobs, skills);
  const managed = managedSkillNames.map((name) => {
    const pkg = managedPackage(name)!;
    return { name, description: pkg.description, files: Object.keys(pkg.files), enabled: !disabled.includes(name),
      shadowed: skills.some((skill) => skill.name === name && skill.enabled) };
  });
  const response = json({ skills, managed, personal, recent });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
