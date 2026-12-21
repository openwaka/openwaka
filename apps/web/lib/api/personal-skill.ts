import { ObjectFileSystem, validateSkillFile, type BlobStore } from "@waka/db";
import type { OrgActor } from "./org-context";
import type { PersonalSkill } from "./skill-types";

export const PERSONAL_SKILL_PATH = "/skills/about-you/SKILL.md";
export const PERSONAL_SKILL_LIMIT = 16 * 1024;
const header = "---\nname: about-you\ndescription: Personal preferences, current work and recurring decisions.\n---\n";

export function personalFiles({ organizationId, userId }: OrgActor, blobs: BlobStore) {
  return new ObjectFileSystem({ scope: { kind: "user", organizationId, userId }, blobs });
}

export async function readPersonalSkill(actor: OrgActor, blobs: BlobStore): Promise<PersonalSkill> {
  const fs = personalFiles(actor, blobs);
  const node = await fs.describeFile(PERSONAL_SKILL_PATH);
  if (node?.kind !== "file" || node.size > PERSONAL_SKILL_LIMIT) return { exists: false };
  const bytes = await fs.readListedFile(PERSONAL_SKILL_PATH, node.id ?? undefined);
  if (!bytes) return { exists: false };
  const skill = validateSkillFile(Buffer.from(bytes).toString("utf8"), "about-you");
  if (!skill.ok || !skill.body.trim()) return { exists: false };
  return { exists: true, updatedAt: node.mtime?.toISOString(), instructions: skill.body.trim() };
}

/** Append just the new preference. Existing private notes never pass through tool arguments or results. */
export async function rememberPreference(actor: OrgActor, blobs: BlobStore, preference: string) {
  const fs = personalFiles(actor, blobs);
  const node = await fs.describeFile(PERSONAL_SKILL_PATH);
  if (node && (node.kind !== "file" || node.size > PERSONAL_SKILL_LIMIT)) throw new Error("Cannot update About you.");
  const raw = node ? await fs.readListedFile(PERSONAL_SKILL_PATH, node.id ?? undefined) : Buffer.from(header);
  if (!raw) throw new Error("About you changed. Try again later.");
  const previous = Buffer.from(raw).toString("utf8");
  const checked = validateSkillFile(previous, "about-you");
  if (!checked.ok) throw new Error("Invalid About you file.");
  const line = "- " + preference.replace(/\s+/g, " ").trim();
  if (checked.body.split(/\r?\n/).includes(line)) return false;
  const next = Buffer.from(previous.trimEnd() + "\n" + line + "\n");
  if (next.length > PERSONAL_SKILL_LIMIT) throw new Error("About you is full.");
  if (!node) await fs.mkdir("/skills/about-you", { recursive: true });
  const result = await fs.putBytes(PERSONAL_SKILL_PATH, next, {
    expected: node ?? { id: null, sha256: null }, contentType: "text/markdown",
  });
  if (result.status === "stale") throw new Error("About you changed. Try again later.");
  return true;
}
