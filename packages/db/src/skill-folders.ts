import { isBuiltinSkillName } from "./builtin-skills";
import type { WorkspaceFileRef } from "./fs/scope";
import { SKILL_FILE, isSkillName, validateSkillFile } from "./skill-file";

/**
 * Team skills are folders: `skills/<name>/` in the team's space (`/team/skills/<name>/` to the model) holds `SKILL.md` and whatever else the skill
 * needs, and there is nothing else to a skill: no table, no version, no owner. The model writes them with its
 * ordinary file tools; the only thing the code does is list the folders (`listSkillFolders`) and check each `SKILL.md`.
 *
 * It works on the team's `ObjectFileSystem` (`SkillFs`), whose root is the team's space: the agent and the web pass the
 * same thing. A folder with a built-in skill's name is listed as not a skill: the name is reserved.
 */

/** The team's skills folder, a path in the team's `ObjectFileSystem`. */
export const SKILLS_DIR = "/skills";

/** A file at the root of a skill folder that turns the skill off. */
export const SKILL_DISABLED_FILE = ".disabled";

/** What listing needs of the team's filesystem. */
export interface SkillFs {
  listFilesUnder(prefix: string): Promise<WorkspaceFileRef[]>;
  readFileBuffer(path: string): Promise<Uint8Array>;
}

/**
 * The longest `SKILL.md` that is listed. The skill tool hands back at most 32000 characters of body at once, so a
 * longer procedure belongs in references/.
 */
export const SKILL_MD_MAX_BYTES = 64 * 1024;

/** One folder under the team's `skills/`: a skill, or the reason it is not one. */
export type SkillFolder =
  | {
      valid: true;
      name: string;
      description: string;
      enabled: boolean;
      /** The tool names of the `allowed-tools` field. */
      allowedTools: string[];
      /** Explicit app dependencies in metadata, if any. */
      connectors?: string[];
      /** Whether the folder has files under `scripts/`. */
      hasScripts: boolean;
      /** Every file of the folder, `SKILL.md` included, by path relative to it, sorted. */
      files: Array<{ path: string; size: number; etag?: string }>;
      /** The latest modification time among the files. */
      updatedAt: Date;
    }
  | { valid: false; name: string; reason: string };

type Parsed = { ok: true; description: string; allowedTools: string[]; connectors: string[] } | { ok: false; reason: string };

/**
 * What this process learned from a `SKILL.md`, by folder name and the file's size and etag. The etag changes
 * whenever the content does, so a hit is exactly the bytes that were parsed, and the key holds nothing of whose
 * team the file is: the same bytes under the same folder name parse the same. A listing without an etag is not cached.
 * Least recently used goes first.
 */
const parsedSkillFiles = new Map<string, Parsed>();
const PARSED_MAX = 2000;

/** For tests: forget everything parsed, so that a read can be counted. */
export function clearSkillCache(): void {
  parsedSkillFiles.clear();
}

/** How many `SKILL.md` files are read at once. */
const READ_PARALLEL = 8;

const byPath = (a: { path: string }, b: { path: string }) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0);

/**
 * The folders directly under `skills/` in the team's space, by name. It makes one listing of `skills/`, and
 * reads each `SKILL.md` that this process has not parsed in its current form. A folder without a valid `SKILL.md` is
 * listed with the reason; a folder with no file in it, only an empty-directory marker, is not listed.
 */
export async function listSkillFolders(fs: SkillFs, options: { includeEtags?: boolean } = {}): Promise<SkillFolder[]> {
  const prefix = "skills/";
  const folders = new Map<string, Array<{ path: string; row: WorkspaceFileRef }>>();
  for (const row of await fs.listFilesUnder(prefix)) {
    const rest = row.path.slice(prefix.length);
    const slash = rest.indexOf("/");
    // A file directly under skills/ is not a skill folder.
    if (slash <= 0) continue;
    const name = rest.slice(0, slash);
    const files = folders.get(name) ?? [];
    files.push({ path: rest.slice(slash + 1), row });
    folders.set(name, files);
  }
  const names = [...folders.keys()].sort();
  const out: SkillFolder[] = new Array(names.length);
  let next = 0;
  const worker = async () => {
    while (next < names.length) {
      const index = next++;
      const name = names[index]!;
      out[index] = await describeFolder(fs, name, folders.get(name)!, options.includeEtags);
    }
  };
  await Promise.all(Array.from({ length: Math.min(READ_PARALLEL, names.length) }, worker));
  return out;
}

async function describeFolder(fs: SkillFs, name: string, entries: Array<{ path: string; row: WorkspaceFileRef }>, includeEtags?: boolean): Promise<SkillFolder> {
  const skillEntries = entries.filter((entry) => entry.path !== SKILL_DISABLED_FILE);
  const invalid = (reason: string): SkillFolder => ({ valid: false, name, reason });
  // The name belongs to a built-in skill, which the skill tool lists first: a team folder of that name would shadow it.
  if (isBuiltinSkillName(name)) return invalid(`the name "${name}" is reserved for a built-in skill; use another name for the folder`);
  if (!isSkillName(name)) {
    return invalid(`the folder name "${name}" is not a valid skill name (1-64 lowercase letters, digits and single hyphens, not starting or ending with a hyphen)`);
  }
  const skillMd = skillEntries.find((entry) => entry.path === SKILL_FILE);
  if (!skillMd) return invalid(`${SKILL_FILE} is missing`);
  if (skillMd.row.size > SKILL_MD_MAX_BYTES) return invalid(`${SKILL_FILE} is longer than ${SKILL_MD_MAX_BYTES / 1024}KB`);

  const key = skillMd.row.etag ? `${name}\0${skillMd.row.size}\0${skillMd.row.etag}` : null;
  let parsed = key ? parsedSkillFiles.get(key) : undefined;
  if (parsed && key) {
    parsedSkillFiles.delete(key);
    parsedSkillFiles.set(key, parsed);
  } else {
    let text: string;
    try {
      text = Buffer.from(await fs.readFileBuffer(`${SKILLS_DIR}/${name}/${SKILL_FILE}`)).toString("utf8");
    } catch (error) {
      return invalid(`${SKILL_FILE} could not be read: ${error instanceof Error ? error.message : "unknown error"}`);
    }
    const checked = validateSkillFile(text, name);
    parsed = checked.ok ? { ok: true, description: checked.description, allowedTools: checked.allowedTools, connectors: checked.connectors } : { ok: false, reason: checked.reason };
    if (key) {
      parsedSkillFiles.set(key, parsed);
      if (parsedSkillFiles.size > PARSED_MAX) parsedSkillFiles.delete(parsedSkillFiles.keys().next().value!);
    }
  }
  if (!parsed.ok) return invalid(parsed.reason);
  const files = skillEntries.map((entry) => ({ path: entry.path, size: entry.row.size, ...(includeEtags && entry.row.etag ? { etag: entry.row.etag } : {}) })).sort(byPath);
  return {
    valid: true,
    name,
    description: parsed.description,
    enabled: skillEntries.length === entries.length,
    allowedTools: parsed.allowedTools,
    ...(parsed.connectors.length ? { connectors: [...parsed.connectors] } : {}),
    hasScripts: files.some((file) => file.path.startsWith("scripts/")),
    files,
    updatedAt: new Date(Math.max(...skillEntries.map((entry) => entry.row.mtime.getTime()))),
  };
}
