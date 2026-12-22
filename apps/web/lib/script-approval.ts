/** End an approval prompt with the script it covers. The fence is longer than any run of backticks inside, so the script cannot close it. */
export function withScript(text: string, source: string) {
  const longest = Array.from(source.matchAll(/`+/g)).reduce((length, run) => Math.max(length, run[0].length), 2);
  const fence = "`".repeat(longest + 1);
  return text + "\n" + fence + "python\n" + source + "\n" + fence;
}

/** Split a prompt from withScript, so each chat app can show the script with its indentation. Null without a script. */
export function splitScript(prompt: string) {
  const match = /\n((`{3,})python\n([\s\S]*)\n\2)$/.exec(prompt);
  return match && { text: prompt.slice(0, match.index), block: match[1]!, source: match[3]! };
}
