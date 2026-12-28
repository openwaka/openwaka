export type ModelCommand = "fast" | "deep";

// Keep source offsets for the textarea mirror and history bubbles. Consume quotes and code before tokens.
const tokens = /^[^\S\n]*>.*$|```[\s\S]*?(?:```|(?![\s\S]))|``[^`]*``|`[^`]*`|(?<![\p{L}\p{M}\p{N}_])!(fast|deep)(?![\p{L}\p{M}\p{N}_])/gimu;

function typedCommands(text: string) {
  return [...text.matchAll(tokens)].flatMap(match => match[1]
    ? [{ command: match[1].toLowerCase() as ModelCommand, start: match.index, end: match.index + match[0].length }] : []);
}

export function modelCommandMatches(text: string) {
  const matches = typedCommands(text);
  return matches.some(({ command }) => command !== matches[0]!.command) ? [] : matches;
}

/** Whether the text names a command at all. Two different ones cancel each other, which is still a choice. */
export function hasModelCommand(text: string) {
  return typedCommands(text).length > 0;
}

export function parseModelCommand(text: string): ModelCommand | null {
  return modelCommandMatches(text)[0]?.command ?? null;
}

/** Complete the token at the caret only where the parser would recognize the inserted command. */
export function modelCommandPrefix(text: string, cursor: number) {
  const prefix = /![a-z]*$/i.exec(text.slice(0, cursor));
  if (!prefix) return null;
  const start = prefix.index;
  const end = cursor;
  const commands = (["fast", "deep"] as const).filter(command =>
    ("!" + command).startsWith(prefix[0].toLowerCase()) &&
    modelCommandMatches(text.slice(0, start) + "!" + command + text.slice(end)).some(token => token.start === start));
  return commands.length ? { start, end, commands } : null;
}
