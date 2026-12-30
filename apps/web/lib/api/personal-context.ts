import { createHash } from "node:crypto";
import { db, ObjectFileSystem, type BlobStore } from "@waka/db";
import type { OrgActor } from "./org-context";
import { PERSONAL_CONTEXT_LIMIT, type PersonalContext } from "./personal-context-types";

export const PERSONAL_CONTEXT_PATH = "/profile/context.md";

export function personalFiles({ organizationId, userId }: OrgActor, blobs: BlobStore) {
  return new ObjectFileSystem({ scope: { kind: "user", organizationId, userId }, blobs });
}

export function personalRefineKey({ organizationId, userId }: OrgActor) {
  return `${organizationId}:user:${userId}:${PERSONAL_CONTEXT_PATH}`;
}

export async function readPersonalContext(actor: OrgActor, blobs: BlobStore, includeRefinement = true): Promise<PersonalContext> {
  const fs = personalFiles(actor, blobs);
  const node = await fs.describeFile(PERSONAL_CONTEXT_PATH);
  if (!node) return { instructions: "", revision: null };
  if (node.kind !== "file" || node.size > PERSONAL_CONTEXT_LIMIT) throw new Error("Cannot read personal context.");
  const bytes = await fs.readListedFile(PERSONAL_CONTEXT_PATH, node.id ?? undefined);
  if (!bytes) throw new Error("Personal context changed.");
  const instructions = Buffer.from(bytes).toString("utf8");
  // A skipped or rejected refinement also caches the digest, but only a committed rewrite has this prefix.
  const refined = includeRefinement ? await db.query.chatStateCache.findFirst({
    where: { keyPrefix: "skill-refine-file:", cacheKey: personalRefineKey(actor), value: "written:" + node.sha256 },
    columns: { updatedAt: true },
  }) : null;
  return { instructions, revision: node.sha256, refinedAt: refined?.updatedAt.toISOString() };
}

export async function savePersonalContext(actor: OrgActor, blobs: BlobStore, input: PersonalContext) {
  const fs = personalFiles(actor, blobs);
  const { instructions, revision } = input;
  const bytes = Buffer.from(instructions);
  if (bytes.length > PERSONAL_CONTEXT_LIMIT) return "full";
  // Compare the editor's digest, then pin the same object's ETag through the conditional write.
  const node = await fs.describeFile(PERSONAL_CONTEXT_PATH);
  if ((node?.sha256 ?? null) !== revision || node?.kind === "dir") return "stale";
  if (!node) await fs.mkdir("/profile", { recursive: true });
  const saved = await fs.putBytes(PERSONAL_CONTEXT_PATH, bytes, {
    expected: node ?? { id: null, sha256: null }, contentType: "text/markdown",
  });
  if (saved.status === "stale") return "stale";
  return { instructions, revision: saved.sha256 };
}

// The selector describes this speaker's current file, not the preference text. Never persist it in the Markdown.
function preferenceRows(actor: OrgActor, context: PersonalContext) {
  const scope = JSON.stringify([actor.organizationId, actor.userId, context.revision]);
  const version = createHash("sha256").update(scope).digest("hex").slice(0, 16);
  const lines = context.instructions.split("\n");
  const unique = new Set<string>(), duplicates = new Set<string>();
  for (const line of lines) {
    const key = line.trimEnd();
    if (unique.has(key)) duplicates.add(key);
    unique.add(key);
  }
  return lines.map((line, i) => {
    // Only ordinary single-line bullets, not a continuation, a heading or a paragraph in the editor.
    const next = lines[i + 1]?.trimEnd();
    const standalone = /^- \S[^\r\n]{0,999}\r?$/.test(line) && (!next || next.startsWith("- ")) && !duplicates.has(line.trimEnd());
    return { line, ref: standalone ? version + ":" + (i + 1) : null };
  });
}

export function preferenceNotes(actor: OrgActor, context: PersonalContext) {
  return preferenceRows(actor, context).map(({ line, ref }) => ref ? "[" + ref + "] " + line : line).join("\n");
}

/** Keep the old wording out of tool arguments and results. A replacement uses the same conditional save as the editor. */
export async function rememberPreference(actor: OrgActor, blobs: BlobStore, preference: string, replace?: string) {
  const context = await readPersonalContext(actor, blobs, false);
  const { instructions, revision } = context;
  const line = "- " + preference.replace(/\s+/g, " ").trim();
  let updated: string;
  if (replace !== undefined) {
    const rows = preferenceRows(actor, context);
    const row = rows.find(r => r.ref === replace);
    if (!row) throw new Error("Personal context changed or the note is not standalone. Don't append. Try again later.");
    if (row.line.trimEnd() === line) return false;
    if (rows.some(r => r.line.trimEnd() === line)) throw new Error("That preference already exists. Ask the member to edit Personal context.");
    row.line = line + (row.line.endsWith("\r") ? "\r" : "");
    updated = rows.map(r => r.line).join("\n");
  } else {
    if (instructions.split(/\r?\n/).includes(line)) return false;
    const separator = instructions && !instructions.endsWith("\n") ? "\n" : "";
    updated = instructions + separator + line;
  }
  const result = await savePersonalContext(actor, blobs, { instructions: updated, revision });
  if (result === "full") throw new Error("Personal context is full.");
  if (result === "stale") throw new Error("Personal context changed. Try again later.");
  return true;
}
