/** Beyond this many line pairs the comparison costs too much memory, and the whole changed part is listed. */
const MAX_PAIRS = 4_000_000;

/** The lines that differ, `- ` for a removed line and `+ ` for an added one. */
export function diffLines(before: string, after: string): string[] {
  const aAll = before.split(/\r?\n/);
  const bAll = after.split(/\r?\n/);
  let prefix = 0;
  while (prefix < aAll.length && prefix < bAll.length && aAll[prefix] === bAll[prefix]) prefix++;
  let aEnd = aAll.length;
  let bEnd = bAll.length;
  while (aEnd > prefix && bEnd > prefix && aAll[aEnd - 1] === bAll[bEnd - 1]) {
    aEnd--;
    bEnd--;
  }
  const a = aAll.slice(prefix, aEnd);
  const b = bAll.slice(prefix, bEnd);
  if (a.length * b.length > MAX_PAIRS) return [...a.map(line => `- ${line}`), ...b.map(line => `+ ${line}`)];
  const rows = a.length + 1;
  const cols = b.length + 1;
  const dp = new Uint32Array(rows * cols);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      dp[i * cols + j] = a[i] === b[j]
        ? dp[(i + 1) * cols + (j + 1)]! + 1
        : Math.max(dp[(i + 1) * cols + j]!, dp[i * cols + (j + 1)]!);
    }
  }
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
    } else if (dp[(i + 1) * cols + j]! >= dp[i * cols + (j + 1)]!) {
      out.push(`- ${a[i++]!}`);
    } else {
      out.push(`+ ${b[j++]!}`);
    }
  }
  while (i < a.length) out.push(`- ${a[i++]!}`);
  while (j < b.length) out.push(`+ ${b[j++]!}`);
  return out;
}
