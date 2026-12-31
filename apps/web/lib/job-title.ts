const TITLE_CHARS = 80;

/** The first line that says something, at most 80 characters. */
export function jobTitle(...texts: (string | null | undefined)[]) {
  const line = texts.flatMap((text) => text?.split("\n") ?? []).map((text) => text.replace(/\s+/g, " ").trim()).find(Boolean) ?? "";
  const chars = Array.from(line);
  return chars.length <= TITLE_CHARS ? line : chars.slice(0, TITLE_CHARS - 1).join("").trimEnd() + "…";
}
