import { isSkillName, validateSkillFile, writeZip, type ObjectStore, type BlobStore } from "@waka/db";
import { captureProductEvent } from "../analytics/product-server";
import bundle from "../generated/managed-skills.json";
import { importSkillForOrg } from "./skills-api";
import type { OrgActor } from "./org-context";

const packages: Record<string, { files: Record<string, string>; executable: string[] }> = bundle;

export function managedPackage(name: string) {
  if (!Object.hasOwn(packages, name)) return null;
  const { files, executable } = packages[name]!;
  const source = Buffer.from(files["SKILL.md"]!, "base64").toString("utf8");
  const parsed = validateSkillFile(source, name);
  if (!parsed.ok) throw new Error("Invalid managed skill " + name + ": " + parsed.reason);
  return { ...parsed, files, executable, source };
}

export const managedSkillNames = Object.keys(packages);

export async function disabledManagedSkills(objects: ObjectStore, orgId: string) {
  const found = await objects.get(orgId + "/meta/managed-skills.json");
  return found ? JSON.parse(Buffer.from(found.bytes).toString()) as string[] : [];
}

export async function setManagedEnabled(objects: ObjectStore, orgId: string, name: string, enabled: boolean) {
  const key = orgId + "/meta/managed-skills.json";
  for (let attempt = 0; attempt < 6; attempt++) {
    const previous = await objects.get(key);
    const names = new Set<string>(previous ? JSON.parse(Buffer.from(previous.bytes).toString()) : []);
    const changed = names.has(name) === enabled;
    if (enabled) names.delete(name);
    else names.add(name);
    const saved = await objects.put(key, Buffer.from(JSON.stringify([...names].sort())), previous ? { ifMatch: previous.meta.etag } : { ifAbsent: true });
    if (saved.status === "written") return changed ? "changed" : "unchanged";
  }
  return false;
}

/** Turn a managed skill on or off for the whole team. The caller checks that the actor is an admin. */
export async function toggleManagedSkill({ organizationId: orgId, userId, source }: OrgActor, objects: ObjectStore, name: string, enabled: boolean) {
  const saved = await setManagedEnabled(objects, orgId, name, enabled);
  if (saved === "changed") captureProductEvent("waka_skill_state_changed", { userId, orgId, source }, { action: enabled ? "enable" : "disable", source_kind: "managed" });
  return saved !== false;
}

export async function copyManagedSkill(actor: OrgActor, blobs: BlobStore, name: string, target: string) {
  const pkg = managedPackage(name);
  if (!pkg || !isSkillName(target) || target === name) return null;
  const files = Object.entries(pkg.files).map(([path, content]) => {
    let bytes = Buffer.from(content, "base64");
    if (path === "SKILL.md") {
      // Repository-owned manifests use an unquoted name on its own frontmatter line.
      const source = pkg.source.replace(/^name: [a-z0-9-]+$/m, "name: " + target);
      bytes = Buffer.from(source);
    }
    return { path, size: bytes.length, executable: pkg.executable.includes(path), read: async () => bytes };
  });
  return importSkillForOrg(actor, { kind: "folder", files }, { dryRun: false }, blobs);
}

export function managedZip(name: string) {
  const pkg = managedPackage(name);
  return pkg && writeZip(Object.entries(pkg.files).map(([path, raw]) => ({
    path: name + "/" + path, bytes: Buffer.from(raw, "base64"), executable: pkg.executable.includes(path),
  })));
}
