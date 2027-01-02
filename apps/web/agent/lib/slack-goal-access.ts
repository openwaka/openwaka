import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import { pauseGoalWithNotice } from "./goals";
import { readableSlackSource, SLACK_EVENT_ACCESS_CACHE_PREFIX } from "./slack-event-access";

// Only a watch on a specific channel has a membership to lose. A workspace-wide listener
// skipping a channel does not mean its owner lost access to the whole workspace.
const channelSources = sql`
  FROM event_source s JOIN event_handler h ON h."sourceId" = s.id JOIN reminder r ON r.id = h."reminderId"
  JOIN chat c ON c.id = r."chatId"
  WHERE s.kind = 'slack_channel' AND s.status = 'active' AND h.status = 'active'
    AND s."slackEventTypes" @> '["message"]' AND s."slackChannelId" IS NOT NULL AND s."slackTeamId" IS NOT NULL
    AND s."ownerMemberId" = c."threadRootId"`;

const channelWatches = sql`${channelSources} AND c.platform = 'slack'`;

const watches = sql`${channelWatches} AND r.status = 'active'`;

/** A paused goal can still have active handlers. Check their channels live before reporting a successful chat resume. */
export async function requireSlackWatchAccess(org: string, member: string, id: string) {
  const channels = await db.execute<{ team: string; channel: string; origin: string }>(sql`
    SELECT DISTINCT s."slackTeamId" AS team, s."slackChannelId" AS channel, split_part(c."channelId", ':', 1) AS origin
    ${channelWatches} AND r.id = ${id} AND r.status = 'paused' AND s."organizationId" = ${org} AND s."ownerMemberId" = ${member}`, "objects");
  for (const { team, channel, origin } of channels) {
    let leftOrigin = false;
    const access = await readableSlackSource(org, member, channel, team, {
      async onLoss() { leftOrigin = channel === origin; },
    });
    if (!access || leftOrigin) throw new Error("Could not verify access to a watched channel. Check access for the owner and Setall, then try again.");
  }
}

type Watch = { match: Record<string, (string | number | boolean)[]> };

function matchingAuthors(rows: Watch[], fields: Record<string, string>) {
  const matches = rows.filter(({ match }) => match && Object.keys(match).length &&
    Object.entries(match).every(([key, choices]) => key === "user" || choices.includes(fields[key])));
  if (!matches.length) return false;
  return (user: unknown) => matches.some(({ match }) => !match.user || (typeof user === "string" && match.user.includes(user)));
}

export async function webGoalWatchesSlackReply(org: string, team: string, threadId: string, message: { channel: string; ts: string; user: string }) {
  const rows = await db.execute<Watch>(sql`
    SELECT h.match ${channelSources} AND c.platform = 'web' AND r.status = 'active'
      AND s."organizationId" = ${org} AND s."slackTeamId" = ${team} AND s."slackChannelId" = ${message.channel}`, "objects").catch(() => {
    console.warn("Could not check Slack goal watches");
    return [];
  });
  const accepts = matchingAuthors(rows, { channel: message.channel, threadId, ts: message.ts });
  return accepts && accepts(message.user);
}

/** A later timer has no event credentials. Recheck the current goal and its approved watch. */
export async function watchesSlackMessage(attrs: Record<string, unknown>, team: string, channel: string, threadId: string, ts: string) {
  const { goalId, orgId, memberId, scheduledChatId } = attrs;
  const rows = await db.execute<{ match: Record<string, (string | number | boolean)[]> }>(sql`
    SELECT h.match ${watches} AND s."organizationId" = ${orgId} AND s."ownerMemberId" = ${memberId}
      AND s."slackTeamId" = ${team} AND s."slackChannelId" = ${channel}
      AND r.id = ${goalId} AND c.id = ${scheduledChatId}`, "objects");
  // Reject unrelated lookups before calling Slack. Only the live message can confirm its author.
  return matchingAuthors(rows, { channel, threadId, ts });
}

export function checkSlackWatches(org: string, member: string, channel: string, team: string, membershipOnly = false) {
  return readableSlackSource(org, member, channel, team, { useCache: !membershipOnly, membershipOnly, async onLoss(loss, audience) {
    // Public channels require owner membership only for goals running in that channel.
    const originOnly = loss.cause === "left" && audience === "public";
    // Re-read after Slack answered. The owner may have removed the watch in the meantime.
    const goals = await db.execute<{ id: string; name: string }>(sql`
      SELECT DISTINCT r.id, s.name ${watches} AND s."organizationId" = ${org} AND s."slackTeamId" = ${team}
      AND s."slackChannelId" = ${channel} AND s."ownerMemberId" = ${member}
      ${originOnly ? sql`AND split_part(c."channelId", ':', 1) = s."slackChannelId"` : sql``}`, "objects");
    for (const { id, name } of goals) {
      // Private channels may disappear from conversations.info. Use the name saved at approval.
      const saved = name.startsWith("#") ? name.slice(1) : undefined;
      await pauseGoalWithNotice(org, id, "access", undefined, { ...loss, name: loss.name ?? saved });
    }
  } });
}

/** Reserve the oldest due owner/channel pairs across overlapping ticks, independently of model check dates. */
export async function checkSlackGoalAccess(organizationId?: string) {
  // Share access-cache cleanup on member removal and disconnect, never its authorization decisions.
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND expires_at <= now()`);
  const batch = await db.execute<{ org: string; team: string; member: string; channel: string }>(sql`
    WITH pairs AS (
      SELECT DISTINCT s."organizationId" AS org, s."slackTeamId" AS team, s."ownerMemberId" AS member,
        s."slackChannelId" AS channel, concat_ws(':', s."organizationId", s."slackTeamId", s."ownerMemberId", s."slackChannelId", 'goal') AS key
      ${watches} ${organizationId ? sql`AND s."organizationId" = ${organizationId}` : sql``}
    ), claimed AS (
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      SELECT ${SLACK_EVENT_ACCESS_CACHE_PREFIX}, p.key, '', now() + interval '1 day' FROM pairs p
      LEFT JOIN chat_state_cache c ON c.key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND c.cache_key = p.key
      WHERE c.updated_at IS NULL OR c.updated_at <= now() - interval '1 hour'
      ORDER BY c.updated_at NULLS FIRST, p.key LIMIT 8
      ON CONFLICT (key_prefix, cache_key) DO UPDATE SET updated_at = now(), expires_at = excluded.expires_at
      WHERE chat_state_cache.updated_at <= now() - interval '1 hour'
      RETURNING cache_key
    )
    SELECT org, team, member, channel FROM pairs JOIN claimed ON cache_key = key`, "objects");
  await Promise.all(batch.map(({ org, member, channel, team }) =>
    checkSlackWatches(org, member, channel, team, true).catch(() => console.warn("Slack goal access check unavailable."))));
}
