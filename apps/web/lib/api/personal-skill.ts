import { db, ObjectFileSystem, validateSkillFile, type BlobStore } from "@waka/db";
import type { OrgActor } from "./org-context";
import { CONTEXT_LIMIT, type PersonalContext } from "./skill-types";

export const PERSONAL_SKILL_PATH = "/skills/about-you/SKILL.md";
export const PERSONAL_SKILL_LIMIT = 16 * 1024;
const header = "---\nname: about-you\ndescription: Personal preferences, current work and recurring decisions.\n---\n";

export function personalFiles({ organizationId, userId }: OrgActor, blobs: BlobStore) {
  return new ObjectFileSystem({ scope: { kind: "user", organizationId, userId }, blobs });
}

export function personalRefineKey({ organizationId, userId }: OrgActor) {
  return `${organizationId}:user:${userId}:${PERSONAL_SKILL_PATH}`;
}

export async function readPersonalContext(actor: OrgActor, blobs: BlobStore, includeRefinement = true): Promise<PersonalContext> {
  const fs = personalFiles(actor, blobs);
  const node = await fs.describeFile(PERSONAL_SKILL_PATH);
  if (!node) return { instructions: "", revision: null };
  if (node.kind !== "file" || node.size > PERSONAL_SKILL_LIMIT) throw new Error("Cannot read personal context.");
  const bytes = await fs.readListedFile(PERSONAL_SKILL_PATH, node.id ?? undefined);
  if (!bytes) throw new Error("Personal context changed.");
  const skill = validateSkillFile(Buffer.from(bytes).toString("utf8"), "about-you");
  if (!skill.ok) throw new Error("Invalid personal context.");
  // A skipped or rejected refinement also caches the digest, but only a committed rewrite has this prefix.
  const refined = includeRefinement ? await db.query.chatStateCache.findFirst({
    where: { keyPrefix: "skill-refine-file:", cacheKey: personalRefineKey(actor), value: "written:" + node.sha256 },
    columns: { updatedAt: true },
  }) : null;
  return { instructions: skill.body, revision: node.id, refinedAt: refined?.updatedAt.toISOString() };
}

export async function savePersonalContext(actor: OrgActor, blobs: BlobStore, input: PersonalContext) {
  const fs = personalFiles(actor, blobs);
  const instructions = input.instructions.trim();
  const bytes = Buffer.from(header + instructions + "\n");
  if (bytes.length > PERSONAL_SKILL_LIMIT) return "full";
  if (input.revision === null) await fs.mkdir("/skills/about-you", { recursive: true });
  const saved = await fs.putBytes(PERSONAL_SKILL_PATH, bytes, {
    expected: { id: input.revision, sha256: null }, contentType: "text/markdown",
  });
  if (saved.status === "stale") return "stale";
  return { instructions, revision: saved.etag };
}

/** Append just the new preference. Existing private notes never pass through tool arguments or results. */
export async function rememberPreference(actor: OrgActor, blobs: BlobStore, preference: string) {
  const fs = personalFiles(actor, blobs);
  const node = await fs.describeFile(PERSONAL_SKILL_PATH);
  if (node && (node.kind !== "file" || node.size > PERSONAL_SKILL_LIMIT)) throw new Error("Cannot update personal context.");
  const raw = node ? await fs.readListedFile(PERSONAL_SKILL_PATH, node.id ?? undefined) : Buffer.from(header);
  if (!raw) throw new Error("Personal context changed. Try again later.");
  const previous = Buffer.from(raw).toString("utf8");
  const checked = validateSkillFile(previous, "about-you");
  if (!checked.ok) throw new Error("Invalid personal context file.");
  const line = "- " + preference.replace(/\s+/g, " ").trim();
  if (checked.body.split(/\r?\n/).includes(line)) return false;
  const next = Buffer.from(previous.trimEnd() + "\n" + line + "\n");
  if (checked.body.length + line.length + (checked.body ? 1 : 0) > CONTEXT_LIMIT || next.length > PERSONAL_SKILL_LIMIT) throw new Error("Personal context is full.");
  if (!node) await fs.mkdir("/skills/about-you", { recursive: true });
  const result = await fs.putBytes(PERSONAL_SKILL_PATH, next, {
    expected: node ?? { id: null, sha256: null }, contentType: "text/markdown",
  });
  if (result.status === "stale") throw new Error("Personal context changed. Try again later.");
  return true;
}
