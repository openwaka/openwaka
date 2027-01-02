export type PageElement = { ref: string; role: string; name: string; state: string; value: string };
/** `value` is null for a password: the browser says that it is filled in, not what it is. */
export type FilledField = { role: string; name: string; value: string | null };

const LINE = /^\s*- [\w-]+(?: "(?:[^"\\]|\\.)*")? \[([^\]]*)\](?: hint="(?:[^"\\]|\\.)*")?(?:: (.*))?$/;

/**
 * Reads a browser_snapshot. A value can hold line breaks, so a page can put text there that looks like an element. Only a
 * ref that the browser lists starts one. Everything else belongs to the value before it.
 */
export function pageElements(snapshot: string, refs: Record<string, { role: string; name: string }>): PageElement[] {
  const elements = new Map<string, PageElement>();
  for (const line of snapshot.split("\n")) {
    const [, state = "", value = ""] = LINE.exec(line) ?? [];
    const ref = /\bref=(e\d+)$/.exec(state)?.[1];
    if (ref && Object.hasOwn(refs, ref) && !elements.has(ref)) elements.set(ref, { ref, role: refs[ref].role, name: refs[ref].name, state, value });
    else {
      const last = [...elements.values()].at(-1);
      if (last) last.value += "\n" + line;
    }
  }
  return [...elements.values()];
}

/** The names, texts and values in a snapshot, without the browser's words for roles and states. Each match stays in its line, so no page makes it slow. */
export const pageWords = (snapshot: string) => snapshot.replace(/^ *- [\w-]+(?: "((?:[^"\\\n]|\\.)*)")?(?: \[[^\]\n]*\])?/gm,
  (_line, name = "") => name.replace(/\\[nrt]|\\(.)/g, (_escape: string, char = " ") => char));

const FIELDS = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider"]);

/** What the page holds and a "Send" would send: filled fields and chosen options. */
export function filledIn(elements: PageElement[]): FilledField[] {
  let list = "";
  return elements.flatMap(({ role, name, state, value }) => {
    if (role !== "option") list = role;
    if (FIELDS.has(role)) return value.trim() ? [{ role, name, value: /^•+$/.test(value.trim()) ? null : value }] : [];
    // A dropdown shows its choice as its value. A list with several choices does not.
    const chosen = role === "option" ? list === "listbox" && /\bselected\b/.test(state) : /\bchecked=(?:true|mixed)\b/.test(state);
    return chosen ? [{ role, name, value: "✓" }] : [];
  });
}
