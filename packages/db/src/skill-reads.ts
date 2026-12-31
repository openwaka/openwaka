import { isPluginSkillName, isSkillName } from "./skill-file";
import type { ObjectStore } from "./object-store";

/**
 * How often Waka has read each team or plugin skill: one small JSON object per skill, `{orgId}/meta/skill-reads/<name>.json`, holding
 * `{ "count": number, "lastReadAt": ISO string }`. The `skill` tool bumps it each time it loads a team skill; the Skills
 * page shows it.
 *
 * The key is outside every space (`{orgId}/team/…`, `{orgId}/member/…`): no file tool, no `ObjectFileSystem` and no sandbox
 * credential reaches it, so the model cannot edit its own counters and no skill folder carries them. It is not part of
 * the skill (the folder stays the only source of truth); losing or deleting it only resets the number.
 *
 * It is a counter for people to read, not a ledger: a refused write is retried a few times and then given up on.
 */

export type SkillReads = { count: number; lastReadAt: string | null };

/** The attempts one `recordSkillRead` makes when another writer wins the conditional write. */
const RECORD_ATTEMPTS = 6;

/** The object holding a skill's read counter. */
export function skillReadsKey(organizationId: string, name: string): string {
  return `${organizationId}/meta/skill-reads/${name}.json`;
}

function parseReads(bytes: Uint8Array): SkillReads {
  try {
    const data = JSON.parse(Buffer.from(bytes).toString("utf8")) as { count?: unknown; lastReadAt?: unknown };
    const count = typeof data.count === "number" && Number.isInteger(data.count) && data.count > 0 ? data.count : 0;
    const lastReadAt = typeof data.lastReadAt === "string" && !Number.isNaN(Date.parse(data.lastReadAt)) ? data.lastReadAt : null;
    return { count, lastReadAt: count > 0 ? lastReadAt : null };
  } catch {
    return { count: 0, lastReadAt: null };
  }
}

/** A skill's counter. A missing or unreadable object, and a name that is no skill name, read as no reads. */
export async function readSkillReads(objects: ObjectStore, organizationId: string, name: string): Promise<SkillReads> {
  if (!isSkillName(name) && !isPluginSkillName(name)) return { count: 0, lastReadAt: null };
  const found = await objects.get(skillReadsKey(organizationId, name));
  return found ? parseReads(found.bytes) : { count: 0, lastReadAt: null };
}

/**
 * Counts one read: count + 1 and `lastReadAt` = `now`. The first read creates the object (`ifAbsent`), later ones replace
 * it only if it is still the version they read (`ifMatch`), and a refused write reads again, up to a few times.
 * Throws when the store fails or the writes keep being refused; the caller decides that a counter is not worth failing for.
 */
export async function recordSkillRead(objects: ObjectStore, organizationId: string, name: string, now: Date): Promise<SkillReads> {
  if (!isSkillName(name) && !isPluginSkillName(name)) throw new Error("invalid_skill_name");
  const key = skillReadsKey(organizationId, name);
  for (let attempt = 0; attempt < RECORD_ATTEMPTS; attempt += 1) {
    const found = await objects.get(key);
    const current = found ? parseReads(found.bytes) : { count: 0, lastReadAt: null };
    const next: SkillReads = { count: current.count + 1, lastReadAt: now.toISOString() };
    const result = await objects.put(key, Buffer.from(JSON.stringify(next), "utf8"), {
      contentType: "application/json",
      ...(found ? { ifMatch: found.meta.etag } : { ifAbsent: true }),
    });
    if (result.status === "written") return next;
  }
  throw new Error("skill_reads_contended");
}
