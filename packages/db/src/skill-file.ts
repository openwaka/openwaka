import { parse as parseYaml, stringify as stringifyYaml } from "yaml";

/**
 * An Agent Skills folder (agentskills.io) contains a SKILL.md with YAML frontmatter and instructions for the
 * model.
 * Required fields are name and description. Optional fields are license, compatibility, metadata and
 * allowed-tools. The folder may also include scripts/, references/, assets/ and other files.
 * A skill is the folder `/team/skills/<name>/` in the team's space (skill-folders.ts).
 */
export const SKILL_FILE = "SKILL.md";
/** Limits from the specification. */
const SKILL_NAME_MAX = 64;
const SKILL_DESCRIPTION_MAX = 1024;
const COMPATIBILITY_MAX = 500;
const ALLOWED_FIELDS = new Set(["name", "description", "license", "compatibility", "metadata", "allowed-tools"]);
/** Lowercase letters, digits and hyphens only. Disallow leading, trailing and consecutive hyphens. */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

type SkillDocument = {
  name: string;
  description: string;
  body: string;
  /** Tool names parsed from allowed-tools. For parameterized entries like Bash(git:*), keep the name before the parentheses. Empty when the field is absent. */
  allowedTools: string[];
  metadata: Record<string, string>;
  ignoredFields: string[];
  connectors: string[];
};
export type SkillValidation = ({ ok: true } & SkillDocument) | { ok: false; reason: string };

/** Separate frontmatter from the body. Return null for frontmatter when the file lacks an opening block delimited by ---. */
function splitFrontmatter(text: string): { frontmatter: string | null; body: string } {
  const source = text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");
  const match = /^---\n([\s\S]*?)\n---(?:\n|$)([\s\S]*)$/.exec(source);
  if (!match) return { frontmatter: null, body: source };
  return { frontmatter: match[1] ?? "", body: match[2] ?? "" };
}

/** Whether the skill name meets the specification. */
export function isSkillName(name: string): boolean {
  return name.length <= SKILL_NAME_MAX && NAME.test(name);
}

/** Plugin commands have a reserved namespace. They are never valid upload or folder names. */
export function isPluginSkillName(name: string): boolean {
  if (name.length > SKILL_NAME_MAX) return false;
  const separator = name.indexOf("--");
  const plugin = name.slice(0, separator);
  return separator > 0 && /^(?!.*__)[a-z0-9](?:[a-z0-9_-]*[a-z0-9])?$/.test(plugin) && isSkillName(name.slice(separator + 2));
}

/** The `name` field of a SKILL.md's frontmatter, or null when there is no readable one. It is not checked: `validateSkillFile` does that. */
export function skillFileName(text: string): string | null {
  const { frontmatter } = splitFrontmatter(text);
  if (frontmatter === null) return null;
  try {
    const data = parseYaml(frontmatter) as { name?: unknown } | null;
    return data && typeof data === "object" && !Array.isArray(data) && typeof data.name === "string" && data.name ? data.name : null;
  } catch {
    return null;
  }
}

/**
 * Validate SKILL.md against the specification. Its name must match the containing folder.
 * On failure, return an actionable reason for agent logs, skill tool errors and the web UI.
 */
export function validateSkillFile(text: string, folder: string): SkillValidation {
  const { frontmatter, body } = splitFrontmatter(text);
  if (frontmatter === null) return { ok: false, reason: "SKILL.md must start with YAML frontmatter between --- lines" };
  let data: unknown;
  try {
    data = parseYaml(frontmatter);
  } catch (error) {
    return { ok: false, reason: `frontmatter is not valid YAML: ${error instanceof Error ? error.message.split("\n")[0] : "parse error"}` };
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) return { ok: false, reason: "frontmatter must be a YAML mapping" };
  const fields = data as Record<string, unknown>;
  const ignoredFields = Object.keys(fields).filter((key) => !ALLOWED_FIELDS.has(key));
  const name = fields.name;
  if (typeof name !== "string" || !name) return { ok: false, reason: "frontmatter needs a name" };
  if (!isSkillName(name)) {
    return { ok: false, reason: `name "${name}" must be 1-64 lowercase letters, digits, and single hyphens, not starting or ending with a hyphen` };
  }
  if (name !== folder) return { ok: false, reason: `name "${name}" must match the folder name "${folder}"` };
  const description = fields.description;
  if (typeof description !== "string" || !description.trim()) return { ok: false, reason: "frontmatter needs a description" };
  if (Array.from(description).length > SKILL_DESCRIPTION_MAX) {
    return { ok: false, reason: `description is longer than ${SKILL_DESCRIPTION_MAX} characters` };
  }
  if (fields.license !== undefined && typeof fields.license !== "string") return { ok: false, reason: "license must be a string" };
  if (
    fields.compatibility !== undefined &&
    (typeof fields.compatibility !== "string" || Array.from(fields.compatibility).length > COMPATIBILITY_MAX)
  ) {
    return { ok: false, reason: `compatibility must be a string of at most ${COMPATIBILITY_MAX} characters` };
  }
  const tools = fields["allowed-tools"];
  if (tools !== undefined && typeof tools !== "string" &&
      !(Array.isArray(tools) && tools.every(item => typeof item === "string"))) {
    return { ok: false, reason: "allowed-tools must be a space-separated string or an array of strings" };
  }
  if (fields.metadata !== undefined) {
    const metadata = fields.metadata;
    if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return { ok: false, reason: "metadata must be a mapping" };
  }
  const allowedTools = tools === undefined ? [] : splitAllowedTools(tools);
  const entries = Object.entries(fields.metadata ?? {});
  const metadata = Object.fromEntries(entries.filter((entry): entry is [string, string] => typeof entry[1] === "string"));
  for (const [key, value] of entries) {
    if (typeof value !== "string") ignoredFields.push("metadata." + key);
  }
  const connectors = [...new Set((metadata["waka-connectors"] ?? "").split(/\s+/).filter(Boolean))];
  return { ok: true, name, description: description.trim(), body: body.trim(), allowedTools, metadata, ignoredFields, connectors };
}

/** Array entries may contain spaces inside parameters. Keep each entry intact until its arguments are removed. */
export function splitAllowedTools(value: string | string[]): string[] {
  const names = (typeof value === "string" ? value.split(/\s+/) : value)
    .map((token) => token.trim().replace(/\(.*\)$/, "").trim())
    .filter(Boolean);
  return [...new Set(names)];
}

/** Write a minimal valid SKILL.md with its description on one line. */
export function renderSkillFile(input: { name: string; description: string; body: string }): string {
  const frontmatter = stringifyYaml(
    { name: input.name, description: input.description.replace(/\s+/g, " ").trim() },
    { lineWidth: 0 },
  ).trimEnd();
  const body = input.body.replace(/\r\n?/g, "\n").trim();
  return `---\n${frontmatter}\n---\n\n${body ? `${body}\n` : ""}`;
}
