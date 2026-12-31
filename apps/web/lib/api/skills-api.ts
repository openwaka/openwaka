import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import {
  transaction,
  ObjectFileSystem,
  SKILLS_DIR,
  SKILL_DISABLED_FILE,
  SKILL_FILE,
  SKILL_MD_MAX_BYTES,
  fileScopePrefix,
  listSkillFolders,
  readSkillReads,
  validateSkillFile,
  writeZip,
  type BlobStore,
  type ObjectStore,
  type SkillFolder,
} from "@waka/db";

import { captureProductEvent } from "../analytics/product-server";
import { SkillImportTooLarge } from "./skill-import-body";
import { isOrgAdminRole } from "./org-role";
import type { OrgActor } from "./org-context";
import type { SkillDetail, SkillEntry, SkillImportResult } from "./skill-types";
import { readSkillUpload, zipFailure, zipUploadFiles, SKILL_UPLOAD_LIMITS, type SkillUpload, type SkillUploadError, type UploadFile } from "./skill-upload";

/**
 * What the Skills page shows and does. A team skill is the folder `skills/<name>/` in the team's space, `/team/skills/<name>/` to the model (packages/db
 * skill-folders.ts), so this reads and writes that folder and nothing else: no table, no version, no record of who changed it.
 * Admins can upload, edit, toggle and delete skills. Any member can read and export them.
 * The space is the actor's organization's, so a name or a path never reaches another team's files.
 */

export const teamSpace = (actor: OrgActor, blobs: BlobStore) =>
  new ObjectFileSystem({ scope: { kind: "org", organizationId: actor.organizationId }, blobs });

type ValidFolder = Extract<SkillFolder, { valid: true }>;

/** The valid folder of that name. An invalid folder, an unknown name and a name that is no skill name are all absent. */
async function findSkill(fs: ObjectFileSystem, name: string): Promise<ValidFolder | null> {
  const folder = (await listSkillFolders(fs)).find((item) => item.name === name);
  return folder?.valid ? folder : null;
}

/** What the team's skill of that name holds now, in one short value. Empty when the name is free. */
async function skillRevision(fs: ObjectFileSystem, name: string): Promise<string> {
  const folder = (await listSkillFolders(fs, { includeEtags: true })).find((item) => item.name === name);
  if (!folder) return "";
  if (!folder.valid) return "invalid";
  return createHash("sha256").update(JSON.stringify(folder.files)).digest("hex").slice(0, 16);
}

/** The files of the team's skill of that name, with the revision an import can require. No files when the name is free. */
export async function readTeamSkill(actor: OrgActor, name: string, blobs: BlobStore) {
  const fs = teamSpace(actor, blobs);
  const revision = await skillRevision(fs, name);
  const folder = await findSkill(fs, name);
  const files = folder?.files ?? [];
  return {
    revision,
    enabled: folder?.enabled ?? true,
    files: await Promise.all(files.map(async ({ path }) => ({ path, bytes: await fs.readFileBuffer(`${SKILLS_DIR}/${name}/${path}`) }))),
  };
}

/** The valid skill folders, by name. */
export async function listSkillsForOrg(actor: OrgActor, blobs: BlobStore): Promise<SkillEntry[]> {
  const folders = await listSkillFolders(teamSpace(actor, blobs));
  return folders.flatMap((folder) =>
    folder.valid
      ? [
          {
            name: folder.name,
            description: folder.description,
            enabled: folder.enabled,
            updatedAt: folder.updatedAt.toISOString(),
            files: folder.files.length,
            paths: folder.files.map((file) => file.path),
          },
        ]
      : [],
  );
}

/** Recent successful team loads only. Missing counters do not make the list unavailable. */
export async function recentlyReadSkills(actor: OrgActor, blobs: BlobStore, skills: Pick<SkillEntry, "name">[]) {
  if (!isOrgAdminRole(actor.role)) return [];
  const objects = blobs.objects();
  const reads: { name: string; at: number; count: number }[] = [];
  for (let i = 0; i < skills.length; i += 8) {
    await Promise.all(skills.slice(i, i + 8).map(async ({ name }) => {
      const metadata = await readSkillReads(objects, actor.organizationId, name).catch(() => null);
      if (metadata?.lastReadAt) reads.push({ name, count: metadata.count, at: Date.parse(metadata.lastReadAt) });
    }));
  }
  return reads.sort((a, b) => b.at - a.at || a.name.localeCompare(b.name)).slice(0, 5).map(({ name, count }) => ({ name, count }));
}

/**
 * One skill: its `SKILL.md` body without the frontmatter, every file of the folder, `SKILL.md` included, and how often Waka
 * has read it (the agent's counter, outside the team's space). Null when there is no valid folder of that name.
 */
export async function getSkillForOrg(actor: OrgActor, name: string, blobs: BlobStore): Promise<SkillDetail | null> {
  const fs = teamSpace(actor, blobs);
  const folder = await findSkill(fs, name);
  if (!folder) return null;
  const text = Buffer.from(await fs.readFileBuffer(`${SKILLS_DIR}/${name}/${SKILL_FILE}`)).toString("utf8");
  const checked = validateSkillFile(text, name);
  // A counter that cannot be read is not worth failing the page for.
  const reads = isOrgAdminRole(actor.role) ? await readSkillReads(blobs.objects(), actor.organizationId, name).catch(() => undefined) : undefined;
  return {
    name,
    description: folder.description,
    enabled: folder.enabled,
    updatedAt: folder.updatedAt.toISOString(),
    instructions: checked.ok ? checked.body : "",
    ...(checked.ok && checked.ignoredFields.length ? { ignoredFields: checked.ignoredFields } : {}),
    ...(checked.ok && checked.connectors.length ? { connectors: checked.connectors } : {}),
    files: folder.files,
    reads,
  };
}

export type SkillFileContent = { path: string; size: number; bytes: Uint8Array; etag: string };

/** The bytes of one file of the folder, with its etag. The path must be exactly one of the folder's files, so nothing else is read. */
export async function readSkillFileForOrg(actor: OrgActor, name: string, path: string, blobs: BlobStore): Promise<SkillFileContent | null> {
  const fs = teamSpace(actor, blobs);
  const folder = await findSkill(fs, name);
  const file = folder?.files.find((item) => item.path === path);
  if (!file) return null;
  const read = await fs.readFileDigest(`${SKILLS_DIR}/${name}/${file.path}`);
  return { path: file.path, size: file.size, bytes: read.bytes, etag: read.etag };
}

/** A file the page shows as text: valid UTF-8 without a NUL byte. Anything else is only offered as a download. */
export function isTextContent(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    return false;
  }
}

/** The longest file an admin can save in the editor (an upload holds the same: `SKILL_UPLOAD_LIMITS.fileBytes`). */
const SAVE_MAX_BYTES = SKILL_UPLOAD_LIMITS.fileBytes;

export type SkillFailure = { ok: false; status: 400 | 404 | 409 | 413 | 500; error: string; reason?: string; name?: string };
const failure = (status: SkillFailure["status"], error: string, reason?: string, name?: string): SkillFailure => ({
  ok: false,
  status,
  error,
  ...(reason ? { reason } : {}),
  ...(name ? { name } : {}),
});

/** The longest a write of one skill may take. */
export const SKILL_WRITE_MS = 15 * 60_000;

/** Console writes to the same package must not interleave, including across server instances. */
async function withSkillWrite<T>(actor: OrgActor, name: string, write: () => Promise<T>): Promise<T | SkillFailure> {
  return transaction(async (tx) => {
    const key = `waka:team-skill:${actor.organizationId}:${name}`;
    const [lock] = await tx.execute<{ acquired: boolean }>(sql`
      SELECT pg_try_advisory_xact_lock(hashtextextended(${key}, 0)) AS acquired
    `, "objects");
    if (!lock?.acquired) return failure(409, "conflict", "Another change to this skill is in progress. Try again.");
    return write();
  }, { timeout: SKILL_WRITE_MS });
}

/** Deletes a valid skill's folder and every file in it. */
export async function deleteSkillForOrg(actor: OrgActor, name: string, blobs: BlobStore): Promise<{ ok: true } | SkillFailure> {
  return withSkillWrite(actor, name, async () => {
    const fs = teamSpace(actor, blobs);
    if (!await findSkill(fs, name)) return failure(404, "not_found");
    await fs.rm(`${SKILLS_DIR}/${name}/`, { recursive: true, force: true });
    return { ok: true as const };
  });
}

/** Controls whether the agent receives a valid skill. */
export async function setSkillEnabledForOrg(
  actor: OrgActor, name: string, enabled: boolean, blobs: BlobStore,
): Promise<{ ok: true; enabled: boolean; changed: boolean } | SkillFailure> {
  const result = await withSkillWrite(actor, name, async () => {
    const fs = teamSpace(actor, blobs);
    const previous = await findSkill(fs, name);
    if (!previous) return failure(404, "not_found");
    const marker = `${SKILLS_DIR}/${name}/${SKILL_DISABLED_FILE}`;
    if (enabled) await fs.rm(marker, { force: true });
    else {
      try { await fs.writeFile(marker, ""); }
      catch (error) {
        const full = spaceFailure(error);
        if (full) return full;
        throw error;
      }
    }
    return { ok: true as const, enabled, changed: previous.enabled !== enabled };
  });
  if (result.ok && result.changed) captureProductEvent("waka_skill_state_changed",
    { userId: actor.userId, orgId: actor.organizationId, source: actor.source },
    { action: enabled ? "enable" : "disable", source_kind: "team" });
  return result;
}

/** The errors of the file system that mean the team's space is full, as a 413. Anything else is not ours to name. */
function spaceFailure(error: unknown): SkillFailure | null {
  const code = error instanceof Error ? error.message : "";
  return ["file_too_large", "scope_quota_exceeded", "path_limit_exceeded"].includes(code) ? failure(413, code) : null;
}

/**
 * Replaces the text of one file of a skill. The path must be one of the folder's files (it never creates one) and the
 * file must be text. It is written only if the file still has the etag the editor read; otherwise `conflict` and nothing
 * changes. The file keeps its mode. A `SKILL.md` must still be a valid one for this folder's name.
 */
export async function saveSkillFileForOrg(
  actor: OrgActor,
  name: string,
  path: string,
  input: { content: string; etag: string },
  blobs: BlobStore,
): Promise<{ ok: true; etag: string } | SkillFailure> {
  return withSkillWrite(actor, name, async () => {
    const fs = teamSpace(actor, blobs);
    const folder = await findSkill(fs, name);
    if (!folder?.files.some((item) => item.path === path)) return failure(404, "not_found");
    const full = `${SKILLS_DIR}/${name}/${path}`;
    const current = await fs.readFileDigest(full);
    if (!isTextContent(current.bytes)) return failure(400, "not_text", `${path} is not a text file`);
    if (input.content.includes("\0")) return failure(400, "not_text", "text cannot contain NUL bytes");
    const bytes = new TextEncoder().encode(input.content);
    if (bytes.byteLength > SAVE_MAX_BYTES) return failure(413, "too_large", `a file is at most ${SAVE_MAX_BYTES / 1024 / 1024}MB`);
    if (path === SKILL_FILE) {
      if (bytes.byteLength > SKILL_MD_MAX_BYTES) return failure(413, "too_large", `${SKILL_FILE} is at most ${SKILL_MD_MAX_BYTES / 1024}KB`);
      const checked = validateSkillFile(input.content, name);
      if (!checked.ok) return failure(400, "invalid_skill_file", checked.reason);
    }
    try {
      const outcome = await fs.putBytes(full, bytes, { expected: { id: input.etag, sha256: null } });
      if (outcome.status === "stale") return failure(409, "conflict");
      return { ok: true as const, etag: outcome.etag };
    } catch (error) {
      const tooBig = spaceFailure(error);
      if (tooBig) return tooBig;
      throw error;
    }
  });
}

/** A ZIP or the files of a picked folder, as the skill's upload. */
/** The files of a skill that Waka may run. */
export function skillScripts(files: SkillUpload["files"]): string[] {
  return files.filter(({ path, executable, bytes }) =>
    executable || /\.(py|sh|bash|zsh|js|mjs|cjs|ts|rb|pl|php|ps1|bat|cmd)$/i.test(path) || (bytes[0] === 35 && bytes[1] === 33)
  ).map(({ path }) => path);
}

export type SkillImportInput = { kind: "zip"; bytes: Uint8Array } | { kind: "folder" | "github"; files: UploadFile[] };

/** Validate and describe the incoming package. Confirmation rechecks collisions under the package write lock. */
export async function importSkillForOrg(
  actor: OrgActor,
  input: SkillImportInput,
  /** `revision`: import only while the team's skill is still the one the person reviewed (`readTeamSkill`). */
  options: { dryRun: boolean; overwrite?: boolean; revision?: string },
  blobs: BlobStore,
): Promise<{ ok: true; result: SkillImportResult } | SkillFailure | SkillUploadError> {
  let files: UploadFile[];
  if (input.kind === "zip") {
    if (input.bytes.byteLength > SKILL_UPLOAD_LIMITS.zipBytes) {
      return { ok: false, status: 413, error: "too_large", reason: `a ZIP is at most ${SKILL_UPLOAD_LIMITS.zipBytes / 1024 / 1024}MB` };
    }
    try {
      files = zipUploadFiles(input.bytes);
    } catch (error) {
      return zipFailure(error);
    }
  } else {
    files = input.files;
  }
  let read;
  try {
    read = await readSkillUpload({ files, strip: input.kind === "folder" });
  } catch (error) {
    if (input.kind === "github") {
      if (error instanceof SkillImportTooLarge) return failure(413, "too_large", error.message);
      return failure(400, "invalid_input", error instanceof Error ? error.message : "Could not read the selected GitHub files.");
    }
    // A ZIP entry that does not inflate to its declared size, an encrypted one, an unknown compression method.
    return zipFailure(error);
  }
  if (!read.ok) return read;
  const { upload } = read;
  const scripts = skillScripts(upload.files);
  // Bound encoded text, including JSON escapes, below the response limit. Never truncate a file silently.
  // SKILL.md and scripts come first, so large files beside them cannot keep them out of the preview.
  const previewTextBytes = 2 * 1024 * 1024;
  const preview = new Map<string, { text: string | null; notShown?: "binary" | "limit" }>();
  if (options.dryRun) {
    const rank = (path: string) => path === SKILL_FILE ? 0 : scripts.includes(path) ? 1 : 2;
    let room = previewTextBytes;
    for (const { path, bytes } of upload.files.toSorted((a, b) => rank(a.path) - rank(b.path))) {
      const text = isTextContent(bytes) ? Buffer.from(bytes).toString("utf8") : null;
      const size = text === null ? 0 : Buffer.byteLength(JSON.stringify(text));
      preview.set(path, text === null ? { text, notShown: "binary" } : size > room ? { text: null, notShown: "limit" } : { text });
      if (size <= room) room -= size;
    }
  }
  const result: SkillImportResult = {
    name: upload.name,
    description: upload.description,
    files: upload.files.map(({ path, bytes }) => ({ path, size: bytes.byteLength, ...preview.get(path) })),
    ...(options.dryRun && { previewTextBytes }),
    ...(upload.ignoredFields.length ? { ignoredFields: upload.ignoredFields } : {}),
    ...(upload.connectors.length ? { connectors: upload.connectors } : {}),
    scripts,
    skipped: upload.skipped,
  };

  const apply = async () => {
    const fs = teamSpace(actor, blobs);
    const folder = `${SKILLS_DIR}/${upload.name}`;
    if (options.revision !== undefined && await skillRevision(fs, upload.name) !== options.revision) {
      return failure(409, "skill_changed", "This skill changed after it was reviewed.", upload.name);
    }
    const exists = await fs.exists(folder);
    if (exists) {
      // Confirmation cannot replace an arbitrary folder or reserved name.
      if ((!options.dryRun && !options.overwrite) || !await findSkill(fs, upload.name)) {
        return failure(409, "skill_exists", "This name already exists in the team's skills.", upload.name);
      }
      result.exists = true;
    }
    if (!options.dryRun) {
      const prefix = fileScopePrefix({ kind: "org", organizationId: actor.organizationId }) + folder.slice(1) + "/";
      const error = await writePackage(fs, blobs.objects(), prefix, folder, upload.files, exists);
      if (error) return error;
    }
    return { ok: true as const, result };
  };
  return options.dryRun ? apply() : withSkillWrite(actor, upload.name, apply);
}

type StoredFile = NonNullable<Awaited<ReturnType<ObjectStore["get"]>>>;

/** Snapshot the actual objects, including empty directory markers and modes. Leave the on/off marker alone. */
async function writePackage(
  fs: ObjectFileSystem, store: ObjectStore, prefix: string, folder: string,
  files: Array<{ path: string; bytes: Uint8Array; executable: boolean }>, exists: boolean,
): Promise<SkillFailure | null> {
  const before = new Map<string, StoredFile>();
  if (exists) {
    let size = 0;
    for await (const row of store.list(prefix)) {
      const path = row.key.slice(prefix.length);
      if (path === SKILL_DISABLED_FILE) continue;
      size += row.size;
      if (size > SKILL_UPLOAD_LIMITS.totalBytes || before.size >= 10_000) {
        return failure(413, "too_large", "The existing skill is too large to back up for replacement.");
      }
      const object = await store.get(row.key);
      if (!object || object.meta.etag !== row.etag) return failure(409, "conflict");
      before.set(path, object);
    }
  }

  const incoming = new Set(files.map((file) => file.path));
  const dirs = new Set([""]);
  for (const path of incoming) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) dirs.add(path.slice(0, i + 1));
  }
  const touched = new Set<string>();
  const remove = async (path: string) => {
    touched.add(path);
    await store.delete(prefix + path);
  };
  try {
    // A file can become a directory or vice versa. Remove only those blocking paths before publishing the new files.
    for (const path of before.keys()) {
      if (dirs.has(path) || incoming.has(path)) continue;
      const blocksDirectory = dirs.has(path + "/");
      const blocksFile = path.split("/").some((_, index, parts) => incoming.has(parts.slice(0, index + 1).join("/")));
      if (blocksDirectory || blocksFile) await remove(path);
    }
    fs.forgetCached();
    for (const dir of dirs) {
      touched.add(dir);
      await fs.mkdir(`${folder}/${dir}`, { recursive: true });
    }
    const ordered = [...files.filter((file) => file.path !== SKILL_FILE), ...files.filter((file) => file.path === SKILL_FILE)];
    for (const file of ordered) {
      const target = `${folder}/${file.path}`;
      touched.add(file.path);
      await fs.writeFile(target, file.bytes);
      if (file.executable || before.has(file.path)) await fs.chmod(target, file.executable ? 0o755 : 0o644);
    }
    for (const path of before.keys()) {
      if (!touched.has(path)) await remove(path);
    }
  } catch (error) {
    // Restore just the objects this operation attempted to create, change or remove.
    let restored = true;
    for (const path of touched) {
      const old = before.get(path);
      try {
        if (old) await store.put(prefix + path, old.bytes, { contentType: old.meta.contentType, metadata: old.meta.metadata });
        else await store.delete(prefix + path);
      } catch {
        restored = false;
      }
    }
    if (!restored) return failure(500, "import_failed", "Storage failed during recovery. Check the skill files before trying again.");
    return spaceFailure(error) ?? failure(500, "import_failed");
  }
  return null;
}

/** Everything the exported ZIP may hold: a skill folder written by the model has no limit of its own. */
const EXPORT_MAX_BYTES = 64 * 1024 * 1024;

/**
 * `<name>.zip` with the folder under `<name>/`: every file's bytes and path as stored, and the executable bit of any file
 * that has one. Null when there is no valid folder of that name.
 */
export async function exportSkillForOrg(
  actor: OrgActor,
  name: string,
  blobs: BlobStore,
): Promise<{ ok: true; filename: string; bytes: Uint8Array } | SkillFailure> {
  const fs = teamSpace(actor, blobs);
  const folder = await findSkill(fs, name);
  if (!folder) return failure(404, "not_found");
  if (folder.files.reduce((sum, file) => sum + file.size, 0) > EXPORT_MAX_BYTES) {
    return failure(413, "too_large", `a skill is exported up to ${EXPORT_MAX_BYTES / 1024 / 1024}MB`);
  }
  const entries: Array<{ path: string; bytes: Uint8Array; executable: boolean }> = new Array(folder.files.length);
  let next = 0;
  const worker = async () => {
    while (next < folder.files.length) {
      const index = next++;
      const full = `${SKILLS_DIR}/${name}/${folder.files[index]!.path}`;
      const [bytes, stat] = await Promise.all([fs.readFileBuffer(full), fs.stat(full)]);
      entries[index] = { path: `${name}/${folder.files[index]!.path}`, bytes, executable: (stat.mode & 0o111) !== 0 };
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, folder.files.length) }, worker));
  return { ok: true, filename: `${name}.zip`, bytes: writeZip(entries) };
}
