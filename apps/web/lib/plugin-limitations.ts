/** The team catalog reports what was skipped without exposing filenames, metadata keys or script paths. */
export function pluginLimitations(item: { skipped: { reason: string }[]; ignored: string[] }) {
  const local = item.skipped.filter(s => s.reason === "local_program").length;
  const hooks = item.skipped.filter(s => s.reason === "hooks").length;
  return { local, hooks: hooks > 0, other: item.skipped.length - local - hooks, ignored: item.ignored.length };
}
