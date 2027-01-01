import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import { pauseGoalWithNotice } from "./goals";
import { readableSlackSource, SLACK_EVENT_ACCESS_CACHE_PREFIX } from "./slack-event-access";

// Only a watch on a specific channel has a membership to lose. A workspace-wide listener
// skipping a channel does not mean its owner lost access to the whole workspace.
const watches = sql`
  FROM event_source s JOIN event_handler h ON h."sourceId" = s.id JOIN reminder r ON r.id = h."reminderId"
  JOIN chat c ON c.id = r."chatId"
  WHERE s.kind = 'slack_channel' AND s.status = 'active' AND h.status = 'active' AND r.status = 'active'
    AND s."slackEventTypes" @> '["message"]' AND s."slackChannelId" IS NOT NULL AND s."slackTeamId" IS NOT NULL
    AND s."ownerMemberId" = c."threadRootId" AND c.platform = 'slack'`;

export async function slackGoalOwners(org: string, team: string, channel: string) {
  const owners = await db.execute<{ member: string }>(sql`
    SELECT DISTINCT s."ownerMemberId" AS member ${watches}
    AND s."organizationId" = ${org} AND s."slackTeamId" = ${team} AND s."slackChannelId" = ${channel}`, "objects");
  return new Set(owners.map(row => row.member));
}

export function checkSlackWatches(org: string, member: string, channel: string, team: string, membershipOnly = false) {
  return readableSlackSource(org, member, channel, team, { membershipOnly, async onLoss(loss) {
    // Re-read after Slack answered. The owner may have removed the watch in the meantime.
    const goals = await db.execute<{ id: string; name: string }>(sql`
      SELECT DISTINCT r.id, s.name ${watches} AND s."organizationId" = ${org} AND s."slackTeamId" = ${team}
      AND s."slackChannelId" = ${channel} AND s."ownerMemberId" = ${member}`, "objects");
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
