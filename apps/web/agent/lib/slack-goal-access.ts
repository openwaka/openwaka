import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { isGoalWake } from "./goal-auth";
import { pauseGoalWithNotice } from "./goals";
import { readableSlackSource, SLACK_EVENT_ACCESS_CACHE_PREFIX } from "./slack-event-access";
import { requireMember, type MemberAuth } from "./tool-support";
import { webGoalReportsPrivately } from "./web-conversation";

// Only a watch on a specific channel has a membership to lose. A workspace-wide listener
// skipping a channel does not mean its owner lost access to the whole workspace.
const watchTables = sql`
  FROM event_source s JOIN event_handler h ON h."sourceId" = s.id JOIN reminder r ON r.id = h."reminderId"
  JOIN chat c ON c.id = r."chatId"`;
const activeWatch = sql`
  WHERE s.kind = 'slack_channel' AND s.status = 'active' AND h.status = 'active'
    AND s."slackEventTypes" @> '["message"]' AND s."slackChannelId" IS NOT NULL AND s."slackTeamId" IS NOT NULL
    AND s."ownerMemberId" = c."threadRootId"`;

const channelWatches = sql`${watchTables} ${activeWatch} AND c.platform = 'slack'`;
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

/** A later timer has no event credentials. Recheck the current goal and its approved watch. */
export async function watchesSlackMessage(attrs: Record<string, unknown>, team: string, channel: string, threadId: string, ts: string) {
  const { goalId, orgId, memberId, scheduledChatId } = attrs;
  const rows = await db.execute<Watch>(sql`
    SELECT h.match ${watches} AND s."organizationId" = ${orgId} AND s."ownerMemberId" = ${memberId}
      AND s."slackTeamId" = ${team} AND s."slackChannelId" = ${channel}
      AND r.id = ${goalId} AND c.id = ${scheduledChatId}`, "objects");
  return watchedSender(rows, channel, threadId, ts);
}

type Watch = { match: Record<string, (string | number | boolean)[]> };

function watchedSender(rows: Watch[], channel: string, threadId: string, ts: string) {
  const fields: Record<string, string> = { channel, threadId, ts };
  // Reject unrelated lookups before calling Slack. Only the live message can confirm its author.
  const matches = rows.filter(({ match }) => match && Object.keys(match).length &&
    Object.entries(match).every(([key, choices]) => key === "user" || choices.includes(fields[key])));
  if (!matches.length) return false;
  return (user: unknown) => matches.some(({ match }) => !match.user || (typeof user === "string" && match.user.includes(user)));
}

const timestamp = z.string().regex(/^\d+\.\d+$/);
export const webSlackInput = z.object({
  channel: z.string().regex(/^[CG][A-Z0-9]+$/), threadTs: timestamp, messageTs: timestamp,
}).strict();
const reference = webSlackInput.extend({ team: z.string().min(1) });
const retryPrefix = "goal-slack-read";
export const sharedSlackRead = "Others can read this goal or its result. Even public Slack messages are unavailable. Ask the owner to supply the relevant information.";

/** A thread watch alone would let a timer guess any timestamp in that thread. Keep only failed reads, one per admitted run. */
export async function saveSlackReadRetry(run: string, ref: z.infer<typeof reference> | null) {
  if (!ref) {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${retryPrefix} AND cache_key = ${run}`);
    return;
  }
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${retryPrefix}, ${run}, ${JSON.stringify(ref)}, now() + interval '1 day')
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET expires_at = excluded.expires_at`);
}

export async function webSlackReads(current: MemberAuth["current"]) {
  if (current?.authenticator !== "waka-web" || !isGoalWake(current)) return [];
  const attrs = current.attributes;
  const { goalId, scheduledTrigger, goalSlackRunId, scheduledTurnId, scheduledChatId } = attrs;
  if (attrs.webIntroduction || attrs.eventRunId || typeof goalId !== "string" || attrs.scheduledReminderId !== goalId) return [];
  const timer = scheduledTrigger === "schedule";
  if (!timer && (scheduledTrigger !== "manual" || typeof goalSlackRunId !== "string" || typeof scheduledTurnId !== "string")) return [];
  const member = await requireMember({ current });
  if (!member.memberId) return [];
  if (!await webGoalReportsPrivately(member, attrs)) return null;
  const { memberId, orgId, userId } = member;
  const rows = await db.execute<Watch & { run: string; team: string; channel: string; retry: string | null }>(sql`
    SELECT h.match, e.id AS run, s."slackTeamId" AS team, s."slackChannelId" AS channel, ${timer ? sql`p.value` : sql`NULL`} AS retry
    ${watchTables}
    JOIN event_handler_run e ON e."handlerId" = h.id AND e."sourceId" = s.id AND e."organizationId" = s."organizationId"
      AND e.status IN ('running', 'completed')
    ${timer ? sql`JOIN chat_state_cache p ON p.key_prefix = ${retryPrefix} AND p.cache_key = e.id AND p.expires_at > now()`
      : sql`AND e.id = ${goalSlackRunId} AND e."turnMessageId" = ${scheduledTurnId}`}
    ${activeWatch} AND c.platform = 'web' AND c.id = ${scheduledChatId} AND c."channelId" = ${attrs.webThreadId}
      AND r.status = 'active' AND r.id = ${goalId} AND r."createdByUserId" = ${userId} AND r."organizationId" = ${orgId}
      AND s."organizationId" = ${orgId} AND s."ownerMemberId" = ${memberId} AND h."createdByUserId" = ${userId}
  `, "objects");
  return rows.flatMap(row => {
    const ref = reference.safeParse(timer ? JSON.parse(row.retry!) : {
      team: attrs.goalSlackTeam, channel: attrs.goalSlackChannel, threadTs: attrs.goalSlackThread, messageTs: attrs.goalSlackTs,
    }).data;
    if (!ref || ref.threadTs === ref.messageTs || ref.team !== row.team || ref.channel !== row.channel || !row.match?.threadId?.includes(ref.threadTs)) return [];
    const acceptsSender = watchedSender([row], ref.channel, ref.threadTs, ref.messageTs);
    return acceptsSender ? [{ ref, run: row.run, acceptsSender, orgId, goalId, memberId }] : [];
  });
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
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${SLACK_EVENT_ACCESS_CACHE_PREFIX}, ${retryPrefix}) AND expires_at <= now()`);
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
