import { readFileSync } from "node:fs";
import { basename } from "node:path";

const SECONDS = JSON.parse(readFileSync(new URL("spec-seconds.json", import.meta.url), "utf8"));
// About the median. A spec that nobody has timed yet runs all the same.
const UNTIMED = 80;

/** The spec files of one part. The slowest files go first, each to the part with the least to do, so the parts end together. */
export function splitSpecs(files, { part, total }) {
  const seconds = (file) => SECONDS[basename(file, ".spec.mjs")] ?? UNTIMED;
  const parts = Array.from({ length: total }, () => ({ files: [], seconds: 0 }));
  for (const file of files.toSorted((a, b) => seconds(b) - seconds(a) || (a < b ? -1 : 1))) {
    const next = parts.reduce((least, each) => (each.seconds < least.seconds ? each : least));
    next.files.push(file);
    next.seconds += seconds(file);
  }
  return parts[part - 1].files.sort();
}
