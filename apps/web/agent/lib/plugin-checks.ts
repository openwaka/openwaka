import { randomUUID } from "node:crypto";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { pluginPreviewEnabled } from "../../lib/feature-flags";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { checkKey, savePluginCheck, trackable, type CheckState } from "../../lib/api/plugin-checks";
import { comparePlugin } from "../../lib/api/plugin-diff";
import { installedPlugins, packageKey } from "../../lib/api/plugin-store";
import { githubCandidate } from "../../lib/api/plugin-update";
import { GitHubCheckBatch, pluginBranchTip } from "../../lib/api/skill-github";

type Due = { cache_key: string; value: string };

async function checkOne(row: Due, batch: GitHubCheckBatch) {
  const started = Date.now();
  const [orgId] = row.cache_key.split(":");
  if (!await pluginPreviewEnabled(orgId)) {
    // A flag service timeout also returns false. Move this item behind other work without renewing its expiry.
    await db.execute(sql`UPDATE chat_state_cache SET updated_at = now() WHERE key_prefix = 'plugin-update-check'
      AND cache_key = ${row.cache_key} AND value = ${row.value}`);
    return;
  }
  const objects = workspaceBlobStore().objects();
  const item = (await installedPlugins(objects, orgId)).find(p => checkKey(orgId, p) === row.cache_key);
  if (!item || !trackable(item)) {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'plugin-update-check'
      AND cache_key = ${row.cache_key} AND value = ${row.value}`);
    return;
  }

  const last: CheckState = JSON.parse(row.value);
  let outcome;
  try {
    const { commit } = await pluginBranchTip(item.github, item.branch, batch);
    if (commit === item.commit) outcome = { changed: false, commit };
    else if (commit === last.commit && last.changed !== undefined) {
      outcome = { changed: last.changed, commit, version: last.version };
    } else {
      // All reads in this batch share the same exact branch response, even across teams.
      const { candidate } = await githubCandidate(item, item.branch, commit, batch);
      const archive = await objects.get(packageKey(orgId, item));
      if (archive) {
        const { changed, version } = await comparePlugin(item, archive.bytes, candidate, false);
        outcome = { changed, commit, version };
      }
    }
  } catch {
    // A missing source, an invalid package or exhausted quota says nothing about the last good result.
  }
  await savePluginCheck(orgId, item, started, outcome, row.value);
}

/** One renewable-at-expiry lease covers the entire anonymous GitHub budget. Never hold a DB lock during I/O. */
export async function runPluginChecks() {
  const token = randomUUID();
  const lease = await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES ('plugin-check-batch', 'github', ${token}, now() + interval '2 minutes')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
    WHERE chat_state_cache.expires_at <= now() RETURNING cache_key`, "objects");
  if (!lease.length) return;
  const batch = new GitHubCheckBatch();
  try {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'plugin-update-check' AND expires_at <= now()`);
    // A success is due at the same hourly slot tomorrow. For new and failed items try the next slot.
    const due = await db.execute<Due>(sql`SELECT cache_key, value FROM chat_state_cache
      WHERE key_prefix = 'plugin-update-check' AND updated_at < date_trunc('hour', now())
        AND (value = '{}' OR CASE WHEN key_prefix = 'plugin-update-check' THEN value::jsonb ? 'failedAt' END
          OR date_trunc('hour', updated_at) <= now() - interval '24 hours')
      ORDER BY updated_at, cache_key LIMIT 6`, "objects");
    for (const row of due) {
      if (batch.stopped) break;
      await checkOne(row, batch).catch(() => console.warn("Could not finish a scheduled plugin check."));
    }
  } finally {
    const owned = sql`key_prefix = 'plugin-check-batch' AND cache_key = 'github' AND value = ${token}`;
    await db.execute(batch.retryAt
      ? sql`UPDATE chat_state_cache SET expires_at = to_timestamp(${batch.retryAt / 1000}) WHERE ${owned}`
      : sql`DELETE FROM chat_state_cache WHERE ${owned}`);
  }
}
