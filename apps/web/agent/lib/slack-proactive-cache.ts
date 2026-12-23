import { db } from "@waka/db";
import { sql } from "drizzle-orm";

/**
 * What Waka said in Slack without being asked, kept in `chat_state_cache` for 30 days. Every key starts with the
 * installation's ID, so `clearSlackThreadCache` removes the rows with the installation.
 */
const POST_PREFIX = "openwaka:slack-proactive-post";
const COVER_PREFIX = "openwaka:slack-cover";
const RECAP_PREFIX = "openwaka:slack-cover-recap";
export const SLACK_PROACTIVE_PREFIXES = [POST_PREFIX, COVER_PREFIX, RECAP_PREFIX];
const RECAP_THREADS = 5;
const RECENT_POSTS = 30;

/** `to` is the Slack user a DM went to. */
export type ProactivePost = { kind: "heartbeat" | "workflow_discovery"; text: string; to?: string };

/** Remember a check-in or proposal, so a later reply can be understood and a later run does not say it again. */
export async function rememberProactivePost(connectionId: string, channelId: string, ts: string, post: ProactivePost): Promise<void> {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${POST_PREFIX}, ${[connectionId, channelId, ts].join(":")}, ${JSON.stringify(post)}, now() + interval '30 days'
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
  `);
}

/** The post a reply answers: the one that started the thread or, in a DM, the newest one there. */
export async function readProactivePost(connectionId: string, channelId: string, threadTs: string): Promise<ProactivePost | null> {
  const key = [connectionId, channelId, channelId.startsWith("D") ? "" : threadTs].join(":");
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${POST_PREFIX} AND expires_at > now()
      AND ${channelId.startsWith("D") ? sql`starts_with(cache_key, ${key})` : sql`cache_key = ${key}`}
    ORDER BY updated_at DESC LIMIT 1
  `, "objects");
  return row ? JSON.parse(row.value) as ProactivePost : null;
}

/** What earlier runs of this routine sent, newest first. */
export async function recentProactivePosts(connectionId: string, kind: ProactivePost["kind"]): Promise<(ProactivePost & { at: Date })[]> {
  const rows = await db.execute<{ value: string; at: Date | string }>(sql`
    SELECT value, updated_at AS at FROM chat_state_cache
    WHERE key_prefix = ${POST_PREFIX} AND starts_with(cache_key, ${connectionId + ":"}) AND expires_at > now()
      AND value::jsonb->>'kind' = ${kind}
    ORDER BY updated_at DESC LIMIT ${RECENT_POSTS}
  `, "objects");
  return rows.map(({ value, at }) => ({ ...JSON.parse(value) as ProactivePost, at: new Date(at) }));
}

/** Whether Waka has covered this thread. `claimCover` decides between two answers that finish together. */
export async function isCovered(connectionId: string, channelId: string, threadTs: string): Promise<boolean> {
  const rows = await db.execute(sql`
    SELECT 1 FROM chat_state_cache
    WHERE key_prefix = ${COVER_PREFIX} AND cache_key = ${[connectionId, channelId, threadTs].join(":")} AND expires_at > now()
  `, "objects");
  return rows.length > 0;
}

export async function claimCover(connectionId: string, channelId: string, threadTs: string): Promise<boolean> {
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${COVER_PREFIX}, ${[connectionId, channelId, threadTs].join(":")}, '1', now() + interval '30 days'
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET expires_at = EXCLUDED.expires_at, updated_at = now()
    WHERE chat_state_cache.expires_at <= now()
    RETURNING 1
  `, "objects");
  return rows.length > 0;
}

/** Add a covered thread to the absent teammate's recap. It keeps the latest five. */
export async function rememberCover(connectionId: string, slackUserId: string, permalink: string): Promise<void> {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${RECAP_PREFIX}, ${`${connectionId}:${slackUserId}`}, ${JSON.stringify([permalink])}, now() + interval '30 days'
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET
      value = CASE WHEN chat_state_cache.expires_at <= now() THEN EXCLUDED.value ELSE (
        SELECT jsonb_agg(link ORDER BY place)::text FROM (
          SELECT link, place FROM jsonb_array_elements(chat_state_cache.value::jsonb || EXCLUDED.value::jsonb)
            WITH ORDINALITY AS threads(link, place) ORDER BY place DESC LIMIT ${RECAP_THREADS}
        ) latest
      ) END,
      expires_at = EXCLUDED.expires_at, updated_at = now()
  `);
}

export async function hasCoverRecap(connectionId: string, slackUserId: string): Promise<boolean> {
  const rows = await db.execute(sql`
    SELECT 1 FROM chat_state_cache
    WHERE key_prefix = ${RECAP_PREFIX} AND cache_key = ${`${connectionId}:${slackUserId}`} AND expires_at > now()
  `, "objects");
  return rows.length > 0;
}

/** Take the recap. Of several messages posted at once, one gets the links and the others get nothing. */
export async function claimCoverRecap(connectionId: string, slackUserId: string): Promise<string[]> {
  const [row] = await db.execute<{ value: string; live: boolean }>(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${RECAP_PREFIX} AND cache_key = ${`${connectionId}:${slackUserId}`}
    RETURNING value, expires_at > now() AS live
  `, "objects");
  return row?.live ? JSON.parse(row.value) as string[] : [];
}
