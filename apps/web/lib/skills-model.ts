import { dayText } from "@/lib/dates";
import type { Locale } from "@/lib/locale";
/** The skill's entry file. Every skill folder has one at its top level. */
export const SKILL_FILE = "SKILL.md";

/** A file size as B, KB or MB. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** Where the skill's folder is in the team's file space, as the info panel and Waka's file tools show it. */
export function skillFolderPath(name: string): string {
  return `/team/skills/${name}/`;
}

export const isMarkdownPath = (path: string) => /\.(md|markdown)$/i.test(path);

/** A skill's file paths with `SKILL.md` first and the rest sorted. */
export function sortSkillPaths(paths: ReadonlyArray<string>): string[] {
  return [...paths].sort((a, b) => (a === SKILL_FILE ? -1 : b === SKILL_FILE ? 1 : a.localeCompare(b, "en")));
}

/** The file the URL asks for if the skill has it, else `SKILL.md`. */
export function resolveSkillFile(paths: ReadonlyArray<string>, requested: string | null | undefined): string {
  return requested && paths.includes(requested) ? requested : SKILL_FILE;
}

export type SkillTreeEntry = {
  name: string;
  /** What the row shows. */
  title: string;
  description: string;
  /** The files to list under the skill, `SKILL.md` first. Only the ones that match while searching. */
  paths: string[];
  /** True while a search is active: every skill in the result is shown open. */
  searching: boolean;
};

/**
 * The skills sidebar's tree for a search text: a skill matches by title, name, description or the path of any file (case
 * ignored). When the name or the description matches, all its files are listed; when only paths match, just those.
 * An empty search lists every skill with all its files.
 */
export function filterSkillTree(
  skills: ReadonlyArray<{ name: string; title?: string; description: string; paths: ReadonlyArray<string> }>,
  query: string,
): SkillTreeEntry[] {
  const needle = query.trim().toLowerCase();
  const out: SkillTreeEntry[] = [];
  for (const skill of skills) {
    const paths = sortSkillPaths(skill.paths);
    if (!needle) {
      out.push({ name: skill.name, title: skill.title ?? skill.name, description: skill.description, paths, searching: false });
      continue;
    }
    const whole = skill.name.toLowerCase().includes(needle) || (skill.title ?? "").toLowerCase().includes(needle) || skill.description.toLowerCase().includes(needle);
    const matching = whole ? paths : paths.filter((path) => path.toLowerCase().includes(needle));
    if (matching.length > 0 || whole) out.push({ name: skill.name, title: skill.title ?? skill.name, description: skill.description, paths: matching, searching: true });
  }
  return out;
}

/** The number of lines of a text: a final newline does not start another line, and an empty text has none. */
export function countLines(text: string): number {
  if (text === "") return 0;
  return text.endsWith("\n") ? text.split("\n").length - 1 : text.split("\n").length;
}

const LANGUAGE_BY_EXTENSION: Record<string, string> = {
  py: "Python",
  js: "JavaScript",
  mjs: "JavaScript",
  cjs: "JavaScript",
  ts: "TypeScript",
  tsx: "TypeScript",
  jsx: "JavaScript",
  sh: "Shell",
  bash: "Shell",
  zsh: "Shell",
  json: "JSON",
  yaml: "YAML",
  yml: "YAML",
  toml: "TOML",
  md: "Markdown",
  markdown: "Markdown",
  csv: "CSV",
  html: "HTML",
  css: "CSS",
  sql: "SQL",
  xml: "XML",
  rb: "Ruby",
  go: "Go",
  rs: "Rust",
  java: "Java",
  php: "PHP",
};

/**
 * The language of a text file for the "<language> · N lines" label: by the file's extension, else by the `#!` line of a
 * script without one (`scripts/run` starting `#!/usr/bin/env python3` is Python). Null when it is plain text.
 */
export function languageLabel(path: string, text: string): string | null {
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const byExtension = LANGUAGE_BY_EXTENSION[name.slice(dot + 1).toLowerCase()];
    if (byExtension) return byExtension;
  }
  if (!text.startsWith("#!")) return null;
  const line = text.slice(2, text.indexOf("\n") === -1 ? undefined : text.indexOf("\n")).trim();
  const program = (line.split(/\s+/)[0] ?? "").split("/").pop() ?? "";
  const interpreter = program === "env" ? (line.split(/\s+/).find((part, index) => index > 0 && !part.startsWith("-")) ?? "") : program;
  if (/^python/.test(interpreter)) return "Python";
  if (/^(ba|z|da)?sh$/.test(interpreter)) return "Shell";
  if (/^(node|bun|deno)$/.test(interpreter)) return "JavaScript";
  if (/^ruby/.test(interpreter)) return "Ruby";
  return null;
}

/** Format in the selected locale: "Today 09:42", "Yesterday 16:08", "Nov 15", or "Nov 15, 2025" outside the current year. Return null for an invalid time. */
export function whenLabel(iso: string, locale: Locale, now = new Date(), timeZone?: string): string | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = (value: Date) => {
    const list = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).formatToParts(value);
    const read = (type: Intl.DateTimeFormatPartTypes) => list.find((part) => part.type === type)?.value ?? "";
    return { year: Number(read("year")), month: Number(read("month")), day: Number(read("day")), time: `${read("hour")}:${read("minute")}` };
  };
  const at = parts(date);
  const today = parts(now);
  const ordinal = (day: { year: number; month: number; day: number }) => Date.UTC(day.year, day.month - 1, day.day) / 86_400_000;
  const ago = ordinal(today) - ordinal(at);
  if (ago === 0) return locale === "zh" ? `今天 ${at.time}` : locale === "pt-BR" ? `Hoje ${at.time}` : locale === "de" ? `Heute ${at.time}` : `Today ${at.time}`;
  if (ago === 1) return locale === "zh" ? `昨天 ${at.time}` : locale === "pt-BR" ? `Ontem ${at.time}` : locale === "de" ? `Gestern ${at.time}` : `Yesterday ${at.time}`;
  return dayText(date, locale, { timeZone, now: now.getTime() });
}

/** Localize the info panel's Read line (e.g. "Never", "Nunca" in pt-BR, or "12 times · Today 09:42"). */
export function readsLabel(
  reads: { count: number; lastReadAt: string | null },
  locale: Locale,
  now = new Date(),
  timeZone?: string,
): string {
  if (reads.count <= 0) return locale === "zh" ? "从未" : locale === "pt-BR" ? "Nunca" : locale === "de" ? "Nie" : "Never";
  const count = locale === "zh" ? `${reads.count} 次` : locale === "pt-BR" ? `${reads.count} ${reads.count === 1 ? "vez" : "vezes"}` : locale === "de" ? `${reads.count} Mal` : `${reads.count} ${reads.count === 1 ? "time" : "times"}`;
  const when = reads.lastReadAt ? whenLabel(reads.lastReadAt, locale, now, timeZone) : null;
  return when ? `${count} · ${when}` : count;
}

/** The language ids prism-react-renderer bundles, for the files the code viewer highlights. Anything else is shown as plain text. */
const PRISM_BY_EXTENSION: Record<string, string> = {
  py: "python",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  jsx: "jsx",
  ts: "typescript",
  tsx: "tsx",
  json: "json",
  yaml: "yaml",
  yml: "yaml",
  css: "css",
  sql: "sql",
  html: "markup",
  xml: "markup",
  go: "go",
  rs: "rust",
};

const PRISM_BY_LABEL: Record<string, string> = { Python: "python", JavaScript: "javascript" };

/** Highlighting a file this large would stall the page; it is shown as plain text instead. */
export const HIGHLIGHT_MAX_CHARS = 200_000;

/**
 * The prism language to highlight a text file with: by extension, else by the `#!` line (`python3`, `node`). Shell scripts, TOML
 * and other languages the library does not bundle are `"text"`, as is a file over `HIGHLIGHT_MAX_CHARS`.
 */
export function highlightLanguage(path: string, text: string): string {
  if (text.length > HIGHLIGHT_MAX_CHARS) return "text";
  const name = path.split("/").pop() ?? path;
  const dot = name.lastIndexOf(".");
  if (dot > 0) {
    const byExtension = PRISM_BY_EXTENSION[name.slice(dot + 1).toLowerCase()];
    if (byExtension) return byExtension;
  }
  return PRISM_BY_LABEL[languageLabel(path, text) ?? ""] ?? "text";
}

/** The lines of a text as the code viewer numbers them: a final newline does not add a line, and an empty text has none. */
export function textLines(text: string): string[] {
  return text === "" ? [] : (text.endsWith("\n") ? text.slice(0, -1) : text).split("\n");
}
