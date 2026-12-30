import { db, transaction } from "@waka/db";
import { sql } from "drizzle-orm";
import { pluginPreviewEnabled } from "../feature-flags";
import { workspaceBlobStore } from "./blob-runtime";
import { installedPlugins, type Installed } from "./plugin-store";
import { validBranch } from "./skill-github";

type Tracked = Installed & { github: string; branch: string };
export type PluginCheck = { checkedAt?: string; changed?: boolean; version?: string; failedAt?: string };
export type CheckState = PluginCheck & { commit?: string; started?: number };
type Outcome = { commit: string; changed: boolean; version?: string };

export const trackable = (item: Installed): item is Tracked => !!item.github && !item.removing && validBranch(item.branch);
export const checkKey = (orgId: string, item: Installed) => [orgId, item.id, item.fingerprint].join(":");

function cacheUnavailable() {
  console.warn("Plugin update status could not be saved.");
}

/** The queue stores only team, installation and archive identity. Resolve sources from the current index each time. */
export async function registerPluginChecks(orgId: string, items: Installed[]) {
  const keys = items.filter(trackable).map(item => checkKey(orgId, item));
  if (!keys.length) return;
  // Never pin a connection across a GitHub or object-store request. Serialize creation with team deletion.
  await transaction(async tx => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock_shared(hashtextextended(${"waka:delete-org:" + orgId}, 0))`);
    await tx.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, updated_at, expires_at)
      SELECT 'plugin-update-check', k, '{}', now(), now() + interval '30 days'
      FROM unnest(ARRAY[${sql.join(keys.map(k => sql`${k}`), sql`, `)}]::text[]) AS k
      WHERE EXISTS (SELECT 1 FROM organization WHERE id = ${orgId})
      ON CONFLICT (key_prefix, cache_key) DO UPDATE
      SET value = '{}', updated_at = EXCLUDED.updated_at, expires_at = EXCLUDED.expires_at
      WHERE chat_state_cache.expires_at <= now()`);
  }).catch(cacheUnavailable);
}

export async function forgetPluginChecks(orgId: string, id: string, previous?: Installed) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'plugin-update-check'
    AND ${previous ? sql`cache_key = ${checkKey(orgId, previous)}` : sql`starts_with(cache_key, ${orgId + ":" + id + ":"})`}`)
    .catch(cacheUnavailable);
}

/** Never return a commit, path, branch, server configuration or file from the poller to a member. */
export async function pluginCheckSummaries(orgId: string, items: Installed[], register = false) {
  const results = new Map<string, PluginCheck>();
  const tracked = items.filter(trackable);
  if (!tracked.length) return results;
  const rows = await db.execute<{ cache_key: string; value: string }>(sql`SELECT cache_key, value FROM chat_state_cache
    WHERE key_prefix = 'plugin-update-check' AND starts_with(cache_key, ${orgId + ":"}) AND expires_at > now()`, "objects");
  const byKey = new Map(rows.map(row => [row.cache_key, row.value]));
  const missing = [];
  for (const item of tracked) {
    const value = byKey.get(checkKey(orgId, item));
    if (!value) { missing.push(item); continue; }
    const { checkedAt, changed, version, failedAt }: CheckState = JSON.parse(value);
    if (checkedAt || failedAt) results.set(item.id, { checkedAt, changed, version, failedAt });
  }
  if (register) await registerPluginChecks(orgId, missing);
  return results;
}

/** Both console and chat publish here. A failed attempt retains the last good comparison.
 * A late poll must not supersede a manual check or recreate a row deleted while reading GitHub. */
export async function savePluginCheck(orgId: string, item: Installed, started: number, result?: Outcome, polledValue?: string) {
  if (!trackable(item)) return;
  if (polledValue === undefined) await registerPluginChecks(orgId, [item]);
  const latest = (await installedPlugins(workspaceBlobStore().objects(), orgId)).find(p => p.id === item.id);
  if (!latest || latest.removing || latest.fingerprint !== item.fingerprint || latest.branch !== item.branch ||
      !await pluginPreviewEnabled(orgId)) {
    await forgetPluginChecks(orgId, item.id, item);
    return;
  }
  const now = new Date().toISOString();
  const version = result?.version;
  const next = result ? { started, checkedAt: now, commit: result.commit, changed: result.changed,
    version: result.changed && version && version !== item.version && version.length <= 80 ? version : undefined } : { started, failedAt: now };
  // Other cache prefixes can contain plain text. Guard the cast even if Postgres reorders the predicates.
  const old = sql`(CASE WHEN key_prefix = 'plugin-update-check' THEN value::jsonb END)`;
  await db.execute(sql`UPDATE chat_state_cache SET
    value = ${result ? sql`${JSON.stringify(next)}` : sql`(${old} || ${JSON.stringify(next)}::jsonb)::text`},
    updated_at = now(), expires_at = now() + interval '30 days'
    WHERE key_prefix = 'plugin-update-check' AND cache_key = ${checkKey(orgId, item)}
      AND ${polledValue === undefined ? sql`coalesce((${old}->>'started')::bigint, 0) <= ${started}` : sql`value = ${polledValue}`}`);
}
