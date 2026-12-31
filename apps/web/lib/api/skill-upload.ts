import {
  SKILL_FILE,
  SKILL_MD_MAX_BYTES,
  ZipError,
  isBuiltinSkillName,
  listZipEntries,
  readZipEntry,
  skillFileName,
  validateSkillFile,
} from "@waka/db";

/**
 * Reads what the Skills page uploads, a ZIP or the files of a picked folder, as exactly one skill, or says why not.
 * Pure: it neither reads nor writes the team's files (skills-api.ts does, and checks that the name is free).
 */

/** What one upload may hold. A ZIP is limited by Vercel's 4.5MB request bodies. */
export const SKILL_UPLOAD_LIMITS = {
  zipBytes: 4 * 1024 * 1024,
  files: 100,
  fileBytes: 1024 * 1024,
  totalBytes: 5 * 1024 * 1024,
  skillMdBytes: SKILL_MD_MAX_BYTES,
} as const;

/** A file of the upload. `read` is called only for files that are kept, after the limits were checked on `size`. */
export type UploadFile = { path: string; size: number; read: () => Promise<Uint8Array>; executable?: boolean; symlink?: boolean };

export type SkillUpload = {
  ignoredFields: string[];
  connectors: string[];
  name: string;
  description: string;
  /** The skill's files by path relative to its folder, sorted. */
  files: Array<{ path: string; bytes: Uint8Array; executable: boolean }>;
  /** Paths left out (junk and symlinks), relative to the skill's folder where they are inside it. */
  skipped: string[];
};

export type SkillUploadError = {
  ok: false;
  status: 400 | 413;
  error: "invalid_input" | "invalid_skill_file" | "name_reserved" | "too_large";
  reason: string;
  name?: string;
};

const fail = (status: 400 | 413, error: SkillUploadError["error"], reason: string, name?: string): SkillUploadError => ({
  ok: false,
  status,
  error,
  reason,
  ...(name ? { name } : {}),
});

const JUNK_NAMES = new Set([".DS_Store", "Thumbs.db"]);
const JUNK_DIRS = new Set(["__MACOSX", ".git", "node_modules", "__pycache__"]);

/** Junk a skill never needs: system files, dependency folders, compiled files and anything starting with a dot. */
export function isJunkPath(path: string): boolean {
  const parts = path.split("/");
  const name = parts[parts.length - 1]!;
  if (parts.slice(0, -1).some((part) => JUNK_DIRS.has(part) || part.startsWith("."))) return true;
  return JUNK_NAMES.has(name) || name.startsWith(".") || name.endsWith(".pyc");
}

/** `a\b/./c` becomes `a/b/c`. Null for an absolute path, a drive letter, `..` or a NUL byte. */
export function normalizeUploadPath(raw: string): string | null {
  if (raw.includes("\0")) return null;
  const slashed = raw.replace(/\\/g, "/");
  if (slashed.startsWith("/") || /^[A-Za-z]:/.test(slashed)) return null;
  const parts = slashed.split("/").filter((part) => part !== "" && part !== ".");
  if (parts.includes("..")) return null;
  return parts.join("/").normalize("NFC");
}

const MB = (bytes: number) => `${bytes / 1024 / 1024}MB`;

/** The files of a ZIP, as an upload. Throws ZipError. Directory entries are not files. */
export function zipUploadFiles(bytes: Uint8Array): UploadFile[] {
  return listZipEntries(bytes)
    .filter((entry) => !entry.directory && entry.path !== "")
    .map((entry) => ({
      path: entry.path,
      size: entry.size,
      read: async () => readZipEntry(bytes, entry),
      executable: entry.executable,
      symlink: entry.symlink,
    }));
}

/**
 * The one skill an upload holds. `strip` is for a picked folder: its own name is the first path segment of every file,
 * and is dropped when every file has it. The skill is `SKILL.md` at the top, or at the top of the one top-level folder.
 */
export async function readSkillUpload(input: { files: UploadFile[]; strip?: boolean }): Promise<{ ok: true; upload: SkillUpload } | SkillUploadError> {
  const seen = new Set<string>();
  const kept: Array<UploadFile> = [];
  const skippedFull: string[] = [];
  for (const file of input.files) {
    const path = normalizeUploadPath(file.path);
    if (path === null) return fail(400, "invalid_input", `"${file.path}" is not a path inside the skill (no absolute paths, drive letters or ..)`);
    if (path === "") continue;
    if (seen.has(path)) return fail(400, "invalid_input", `"${path}" appears twice`);
    seen.add(path);
    if (file.symlink || isJunkPath(path)) skippedFull.push(path);
    else kept.push({ ...file, path });
  }

  let prefix = "";
  if (input.strip && kept.length > 0) {
    const first = kept[0]!.path.split("/")[0]!;
    if (kept.every((file) => file.path.includes("/") && file.path.split("/")[0] === first)) prefix = `${first}/`;
  }
  const relative = kept.map((file) => ({ ...file, path: file.path.slice(prefix.length) }));

  const skillMds = relative.filter((file) => file.path.split("/").pop() === SKILL_FILE).map((file) => file.path);
  let root = "";
  if (!relative.some((file) => file.path === SKILL_FILE)) {
    const tops = new Set(relative.map((file) => (file.path.includes("/") ? file.path.split("/")[0]! : file.path)));
    const only = tops.size === 1 ? [...tops][0]! : null;
    if (only && relative.every((file) => file.path.startsWith(`${only}/`)) && relative.some((file) => file.path === `${only}/${SKILL_FILE}`)) {
      root = `${only}/`;
    } else if (skillMds.length === 0) {
      return fail(400, "invalid_input", `there is no ${SKILL_FILE}: the upload must hold one skill, with ${SKILL_FILE} at its top level`);
    } else if (skillMds.length > 1) {
      return fail(400, "invalid_input", `this upload holds ${skillMds.length} skills (${skillMds.join(", ")}); upload one skill at a time`);
    } else {
      return fail(400, "invalid_input", `${SKILL_FILE} must be at the top level of the upload, or at the top level of the one folder that holds everything (found ${skillMds[0]})`);
    }
  }
  const files = relative.map((file) => ({ ...file, path: file.path.slice(root.length) }));

  const paths = new Set(files.map((file) => file.path));
  for (const { path } of files) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) {
      if (paths.has(path.slice(0, i))) return fail(400, "invalid_input", `"${path.slice(0, i)}" is both a file and a directory`);
    }
  }
  if (files.length > SKILL_UPLOAD_LIMITS.files) return fail(413, "too_large", `a skill has at most ${SKILL_UPLOAD_LIMITS.files} files; this has ${files.length}`);
  for (const file of files) {
    if (file.size > SKILL_UPLOAD_LIMITS.fileBytes) return fail(413, "too_large", `${file.path} is larger than ${MB(SKILL_UPLOAD_LIMITS.fileBytes)}`);
  }
  const total = files.reduce((sum, file) => sum + file.size, 0);
  if (total > SKILL_UPLOAD_LIMITS.totalBytes) return fail(413, "too_large", `a skill holds at most ${MB(SKILL_UPLOAD_LIMITS.totalBytes)}; this holds more`);
  const skillMd = files.find((file) => file.path === SKILL_FILE)!;
  if (skillMd.size > SKILL_UPLOAD_LIMITS.skillMdBytes) return fail(413, "too_large", `${SKILL_FILE} is larger than ${SKILL_UPLOAD_LIMITS.skillMdBytes / 1024}KB`);

  let text: string;
  const skillMdBytes = await skillMd.read();
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(skillMdBytes);
  } catch {
    return fail(400, "invalid_skill_file", `${SKILL_FILE} is not valid UTF-8 text`);
  }
  // The skill's name is the one in its frontmatter; with none, the validator's first complaint says what is missing.
  const claimed = skillFileName(text);
  const checked = validateSkillFile(text, claimed ?? "");
  if (!checked.ok) return fail(400, "invalid_skill_file", checked.reason, claimed ?? undefined);
  if (isBuiltinSkillName(checked.name)) {
    return fail(400, "name_reserved", `"${checked.name}" is the name of a built-in skill; change name in ${SKILL_FILE}`, checked.name);
  }

  const out: SkillUpload["files"] = [];
  for (const file of files) {
    const bytes = file.path === SKILL_FILE ? skillMdBytes : await file.read();
    out.push({ path: file.path, bytes, executable: file.executable === true || file.path.startsWith("scripts/") });
  }
  out.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));

  const skipped = skippedFull.map((path) => {
    const rel = path.startsWith(prefix) ? path.slice(prefix.length) : path;
    return root && rel.startsWith(root) ? rel.slice(root.length) : rel;
  });
  return { ok: true, upload: { name: checked.name, description: checked.description, files: out, ignoredFields: checked.ignoredFields, connectors: checked.connectors, skipped } };
}

/** A ZipError or any other failure of reading an archive, as the upload's error. */
export function zipFailure(error: unknown): SkillUploadError {
  if (error instanceof ZipError) {
    return error.code === "archive_too_large" ? fail(413, "too_large", error.message) : fail(400, "invalid_input", error.message);
  }
  return fail(400, "invalid_input", "the file is not a readable ZIP archive");
}
