import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import type { Locale } from "../../lib/locale";

/**
 * What Waka said in Slack outside the conversation that a reply arrives in, kept in `chat_state_cache` for 30 days.
 * Every key starts with the installation's ID, so `clearSlackThreadCache` removes the rows with the installation.
 */
const POST_PREFIX = "openwaka:slack-proactive-post";
const COVER_PREFIX = "openwaka:slack-cover";
const RECAP_PREFIX = "openwaka:slack-cover-recap";
const RELAY_PREFIX = "openwaka:slack-relay";
export const SLACK_PROACTIVE_PREFIXES = [POST_PREFIX, COVER_PREFIX, RECAP_PREFIX, RELAY_PREFIX];
const RECAP_THREADS = 5;
const RECENT_POSTS = 30;

/** `to` is the Slack user a DM went to. */
export type ProactivePost = { kind: "heartbeat" | "workflow_discovery"; text: string; to?: string };

/**
 * Remember a check-in or proposal, so a later reply can be understood and a later run does not say it again. `threadTs`
 * is the thread it went to, or the post itself. The newest post in a thread replaces an earlier one.
 */
export async function rememberProactivePost(connectionId: string, channelId: string, threadTs: string, post: ProactivePost): Promise<void> {
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${POST_PREFIX}, ${[connectionId, channelId, threadTs].join(":")}, ${JSON.stringify(post)}, now() + interval '30 days'
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
  `);
}

/** When a routine last wrote in this channel, in a thread or not. */
export async function lastProactivePostAt(connectionId: string, channelId: string): Promise<Date | null> {
  const [row] = await db.execute<{ at: Date | string | null }>(sql`
    SELECT max(updated_at) AS at FROM chat_state_cache
    WHERE key_prefix = ${POST_PREFIX} AND starts_with(cache_key, ${`${connectionId}:${channelId}:`}) AND expires_at > now()
  `, "objects");
  return row?.at ? new Date(row.at) : null;
}

/** The post a reply answers: the one in its thread or, in a DM, the newest one there. */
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

/** A question one member asked another by DM from a channel thread. `locale` is the language of that DM. */
export type SlackRelay = {
  orgId: string;
  dmTs: string;
  question: string;
  locale: Locale;
  recipientName: string;
  asker: { memberId: string; slackUserId: string; name: string };
  origin: { channelId: string; threadTs: string };
};

/** Only the person who was asked can find the question: their Slack user is part of the key. */
const relayKey = (connectionId: string, slackUserId: string, relayId = "") => [connectionId, slackUserId, relayId].join(":");

/** Keep the question so that its answer can go back. False when it was not saved. */
export async function rememberSlackRelay(connectionId: string, slackUserId: string, relayId: string, relay: SlackRelay, expiresAt?: Date): Promise<boolean> {
  const rows = await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    SELECT ${RELAY_PREFIX}, ${relayKey(connectionId, slackUserId, relayId)}, ${JSON.stringify(relay)},
      ${expiresAt ? sql`${expiresAt.toISOString()}::timestamptz` : sql`now() + interval '30 days'`}
    FROM slack_connection WHERE id = ${connectionId} FOR KEY SHARE
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
    RETURNING 1
  `, "objects");
  return rows.length > 0;
}

/** The questions this person has not answered yet, newest first. */
export async function openSlackRelays(connectionId: string, slackUserId: string): Promise<{ id: string; relay: SlackRelay }[]> {
  const key = relayKey(connectionId, slackUserId);
  const rows = await db.execute<{ id: string; value: string }>(sql`
    SELECT substr(cache_key, ${key.length + 1}::int) AS id, value FROM chat_state_cache
    WHERE key_prefix = ${RELAY_PREFIX} AND starts_with(cache_key, ${key}) AND expires_at > now()
    ORDER BY expires_at DESC
  `, "objects");
  return rows.map(({ id, value }) => ({ id, relay: JSON.parse(value) as SlackRelay }));
}

export async function readSlackRelay(connectionId: string, slackUserId: string, relayId: string): Promise<SlackRelay | null> {
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${RELAY_PREFIX} AND cache_key = ${relayKey(connectionId, slackUserId, relayId)} AND expires_at > now()
  `, "objects");
  return row ? JSON.parse(row.value) as SlackRelay : null;
}

/** Take the question just before its answer is posted. Of two presses, one gets it. `restore` puts it back as it was. */
export async function claimSlackRelay(connectionId: string, slackUserId: string, relayId: string) {
  const [row] = await db.execute<{ value: string; at: Date | string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${RELAY_PREFIX} AND cache_key = ${relayKey(connectionId, slackUserId, relayId)} AND expires_at > now()
    RETURNING value, expires_at AS at
  `, "objects");
  if (!row) return null;
  const relay = JSON.parse(row.value) as SlackRelay;
  return { relay, restore: () => rememberSlackRelay(connectionId, slackUserId, relayId, relay, new Date(row.at)) };
}
