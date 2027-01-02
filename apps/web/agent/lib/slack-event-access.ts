import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { joinedSlackChannels } from "../../lib/slack-joined-channels";
import { readSlackRoom, slackChannelMembers, SLACK_VERIFICATION_MS, slackUnanswered, verifiedSlackAudience, type SlackAudience } from "./slack-channel-meta";
import { scheduledSlackMember } from "./slack-member";
import { record } from "./tool-support";

export const SLACK_EVENT_ACCESS_CACHE_PREFIX = "event-slack-access";
const SLACK_EVENT_ACCESS_TTL_MS = 5 * 60_000;

export type SlackGoalLoss = { channel: string; cause: "archived" | "absent" | "left"; name?: string };
export type SlackSourceAccess = { slackTeamId: string; slackChannelId: string | null; name: string };
type CachedSlackSourceAccess = { ok: true; value: SlackSourceAccess } | { ok: false };

export function slackEventMessage(input: unknown, botUserId: string) {
  const event = record(input);
  if (event?.type !== "message" || typeof event.user !== "string" || !event.user ||
      event.user === botUserId || event.user === "USLACKBOT" || event.bot_id || event.bot_profile || event.app_id ||
      (event.subtype && event.subtype !== "file_share" && event.subtype !== "thread_broadcast" && event.subtype !== "canvas_sharing_message") ||
      typeof event.channel !== "string" || !/^[CG][A-Z0-9]+$/.test(event.channel) ||
      typeof event.text !== "string" || typeof event.ts !== "string") return null;
  return { channel: event.channel, user: event.user, text: event.text, ts: event.ts };
}

function slackAccessCacheKey(organizationId: string, teamId: string, memberId: string, channelId: string) {
  return `${organizationId}:${teamId}:${memberId}:${channelId}`;
}

/** Recheck the restored goal's channels on the next message. Leave allows and sweep times alone. */
export async function clearDeniedSlackWatches(goalId: string) {
  await db.execute(sql`
    DELETE FROM chat_state_cache c USING event_source s, event_handler h
    WHERE h."reminderId" = ${goalId} AND h."sourceId" = s.id AND s.kind = 'slack_channel'
      AND c.key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND c.value = ${JSON.stringify({ ok: false })}
      AND c.cache_key = concat_ws(':', s."organizationId", s."slackTeamId", s."ownerMemberId", s."slackChannelId")
  `).catch(() => console.warn("Could not clear cached Slack access after resuming a goal."));
}

async function readCachedSlackAccess(cacheKey: string): Promise<CachedSlackSourceAccess | null> {
  const rows = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND cache_key = ${cacheKey} AND expires_at > now()
    LIMIT 1
  `, "objects");
  const raw = rows[0]?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return null;
    if ((parsed as { ok?: unknown }).ok === false) return { ok: false };
    const value = (parsed as { ok?: unknown; value?: unknown }).value;
    if ((parsed as { ok?: unknown }).ok === true && value && typeof value === "object") {
      const { slackTeamId, slackChannelId, name } = value as Record<string, unknown>;
      if (typeof slackTeamId === "string" && (typeof slackChannelId === "string" || slackChannelId === null) && typeof name === "string") {
        return { ok: true, value: { slackTeamId, slackChannelId, name } };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function writeCachedSlackAccess(cacheKey: string, entry: CachedSlackSourceAccess): Promise<void> {
  const expiresAt = new Date(Date.now() + SLACK_EVENT_ACCESS_TTL_MS);
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${SLACK_EVENT_ACCESS_CACHE_PREFIX}, ${cacheKey}, ${JSON.stringify(entry)}, ${expiresAt})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE
    SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
}

/**
 * The sender and the bot's access never authorize a listener.
 * Creation checks Slack live; inbound message dispatch enables a short-lived cache per (org, team, member, channel)
 * so workspace-wide listeners cannot exhaust the bot token's Slack rate limits.
 */
export async function readableSlackSource(
  organizationId: string,
  memberId: string,
  channel: string | null,
  teamId?: string,
  options?: { useCache?: boolean; onLoss?: (loss: SlackGoalLoss, audience: SlackAudience) => Promise<void>; membershipOnly?: boolean; requireMembership?: boolean; signal?: AbortSignal },
): Promise<SlackSourceAccess | null> {
  const team = teamId ?? (await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } }))?.slackTeamId;
  if (!team) return null;
  const cacheKey = options?.useCache && !options.requireMembership && channel !== null && /^[CG][A-Z0-9]+$/.test(channel)
    ? slackAccessCacheKey(organizationId, team, memberId, channel)
    : null;
  if (cacheKey) {
    const cached = await readCachedSlackAccess(cacheKey).catch(() => null);
    if (cached) return cached.ok ? cached.value : null;
  }

  const finish = async (result: SlackSourceAccess | null) => {
    if (cacheKey) {
      await writeCachedSlackAccess(cacheKey, result ? { ok: true, value: result } : { ok: false }).catch(() => {});
    }
    return result;
  };

  const member = await db.query.member.findFirst({
    where: { id: memberId, organizationId }, columns: { id: true }, with: { user: { columns: { email: true } } },
  });
  if (!member) return finish(null);
  const connection = await slackConnectionForTeam(team, true);
  if (connection?.organizationId !== organizationId) return finish(null);
  const { botToken, botUserId } = connection;
  const signal = options?.signal ?? AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const owner = await scheduledSlackMember(botToken, team, organizationId, member.user.email, undefined, signal);
  if (owner?.id !== memberId) return finish(null);
  if (channel === null) return { slackTeamId: team, slackChannelId: null, name: "Slack" };
  const id = /^[CG][A-Z0-9]+$/.test(channel) ? channel :
    (await joinedSlackChannels(botToken, signal, true)).find(c => c.name.toLowerCase() === channel.replace(/^#/, "").toLowerCase())?.id;
  if (!id) return finish(null);
  const room = await readSlackRoom(botToken, id, signal);
  // A restricted result alone (including an incomplete member list) is never evidence of lost access.
  const lost = async (cause: SlackGoalLoss["cause"]) => {
    if (!slackUnanswered(signal)) await options?.onLoss?.({ channel: id, name: room.channelName, cause }, room.audience);
  };
  if (room.archived || room.isMember === false) {
    // A resume can arrive while the notice is being sent. Never write the denial after it.
    await finish(null);
    await lost(room.archived ? "archived" : "absent");
    return null;
  }
  if (!room.isMember || room.isGroupDm || (room.audience !== "public" && room.audience !== "private")) return finish(null);
  const members = await slackChannelMembers(botToken, id, signal);
  if (!members || slackUnanswered(signal)) return finish(null);
  if (!members.has(owner.slackUserId)) {
    if (room.audience === "private") await finish(null);
    await lost("left");
    if (room.audience === "private" || options?.requireMembership) return null;
  }
  if (options?.membershipOnly) return null;
  // Use the same snapshot for the audience check. Listeners can read public channels without joining.
  const audience = await verifiedSlackAudience(room.audience, botToken, team, [], [botUserId, owner.slackUserId], signal, undefined, [...members]);
  if (audience !== room.audience) return finish(null);
  return finish({ slackTeamId: team, slackChannelId: id, name: "#" + (room.channelName ?? id) });
}
