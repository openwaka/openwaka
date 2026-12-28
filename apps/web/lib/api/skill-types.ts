export type SkillUsage = { name: string; count: number };

/** One team skill in the list: a valid folder `/team/skills/<name>/` of the team's space. */
export type SkillEntry = {
  /** The folder name, which is also the name in `SKILL.md`. */
  name: string;
  description: string;
  /** Whether the agent receives this skill. */
  enabled: boolean;
  /** The latest modification time among the folder's files. */
  updatedAt: string;
  /** How many files the folder has, `SKILL.md` included. */
  files: number;
  /** Every file of the folder by path relative to it, sorted, `SKILL.md` included. */
  paths: string[];
};

/** How often Waka has read a team skill: the counter the agent keeps outside the team's space. */
type SkillReads = { count: number; lastReadAt: string | null };

/** A file of a skill folder: its path relative to the folder, and its size in bytes. */
type SkillFileEntry = { path: string; size: number };

/** The detail page: the list entry's fields (`files` is the list of files with their sizes, not a count), the body of `SKILL.md` without its frontmatter, and how often Waka has read it. */
export type SkillDetail = Omit<SkillEntry, "files" | "paths"> & {
  instructions: string;
  ignoredFields?: string[];
  connectors?: string[];
  files: SkillFileEntry[];
  reads?: SkillReads;
};

/** What an upload holds, answered by a dry run and by the import itself. */
export type SkillImportResult = {
  ignoredFields?: string[];
  connectors?: string[];
  scripts?: string[];
  exists?: boolean;
  commit?: string;
  /** The `name` in `SKILL.md`, which is the new folder's name. */
  name: string;
  description: string;
  /** Dry runs include exact source text, or why it cannot be shown. Imports omit preview content. */
  files: Array<SkillFileEntry & { text?: string | null; notShown?: "binary" | "limit" }>;
  /** Maximum JSON-encoded file text bytes in a dry run. */
  previewTextBytes?: number;
  /** Paths left out: junk and symlinks. */
  skipped: string[];
};
