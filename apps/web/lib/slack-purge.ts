import { detachMemberApps } from "./app-subscriptions";
import {
  webhookTargets, collectScopedMemoryKeys, db, deleteConnections, deleteNextStepActionsForSlackOrg, deleteObjectKeys, deletePrefixObjects, GOAL_PLAN_PREFIX, GOAL_START_PREFIX, keepChargeRows, lockDepartingMembers, SLACK_INVITATION_PREFIX, SLACK_PURGE_PREFIX, tables, transaction,
  withDeletionLock, type BlobStore, type Database, type SlackPurgeJob,
} from "@waka/db";
import { and, asc, eq, inArray, isNotNull, like, lte, ne, notExists, or, sql, type SQL } from "drizzle-orm";

import { clearSlackThreadCache, SLACK_REFUSAL_PREFIX } from "../agent/lib/slack-thread-cache";
import { workspaceBlobStore } from "./api/blob-runtime";
import { SLACK_EMAIL_DOMAIN, slackPlaceholderPrefix } from "./auth/placeholder-email";
import { clearWaitingApprovals } from "./waiting-approvals";

// Schedule at 13 business days so deletion strictly finishes within the promised 14 business days even with retry margin.
export const SLACK_PURGE_BUSINESS_DAYS = 13;

/** Move forward by weekdays (Monday to Friday, UTC) and keep the time of day. Public holidays count as weekdays. */
export function addBusinessDaysUtc(from: Date, businessDays: number): Date {
  const date = new Date(from);
  for (let left = businessDays; left > 0;) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (date.getUTCDay() !== 0 && date.getUTCDay() !== 6) left--;
  }
  return date;
}

const purgeKey = (organizationId: string, slackTeamId: string) => `${organizationId}:${slackTeamId}`;

/** Schedule the purge of what a team keeps from a disconnected workspace. The marker is a `chat_state_cache` row due at `expires_at`. */
export async function scheduleSlackDataPurge(
  organizationId: string, slackTeamId: string, database: Pick<typeof db, "execute"> = db, now = new Date(), channelIds: string[] = [],
): Promise<Date> {
  const purgeAt = addBusinessDaysUtc(now, SLACK_PURGE_BUSINESS_DAYS);
  const job: SlackPurgeJob = {
    organizationId, slackTeamId, scheduledAt: now.toISOString(), purgeAt: purgeAt.toISOString(), ...(channelIds.length && { channelIds }),
  };
  await database.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${SLACK_PURGE_PREFIX}, ${purgeKey(organizationId, slackTeamId)}, ${JSON.stringify(job)}, ${purgeAt})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at, updated_at = now()
  `);
  return purgeAt;
}

/** Reconnecting the same workspace keeps its data. Call before writing the connection, so a purge that is running finishes first. */
export async function cancelSlackDataPurge(organizationId: string, slackTeamId: string, database: Pick<typeof db, "execute"> = db): Promise<void> {
  await database.execute(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_PURGE_PREFIX} AND cache_key = ${purgeKey(organizationId, slackTeamId)}
  `);
}

/**
 * In the transaction that removes a connection: delete its channel policies, thread cache and waiting approval cards now and schedule the purge of
 * the rest. Pending reviews need Slack and storage calls, so callers clear them after the commit.
 */
export async function forgetSlackWorkspace(connection: { id: string; organizationId: string; slackTeamId: string }, tx: Database) {
  const policy = tables.slackChannelPolicy;
  const policies = await tx.delete(policy).where(eq(policy.organizationId, connection.organizationId)).returning({ channelId: policy.slackChannelId });
  await clearWaitingApprovals({ orgId: connection.organizationId, channel: "slack" }, tx);
  await deleteNextStepActionsForSlackOrg(connection.organizationId, tx);
  await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_INVITATION_PREFIX}
    AND starts_with(cache_key, ${purgeKey(connection.organizationId, connection.slackTeamId) + ":"})`);
  const threads = await clearSlackThreadCache(connection.id, tx);
  // A channel that only outside people used has no chat row, so remember the rooms these rows named for its memory.
  const channelIds = [...new Set([...policies.map(row => row.channelId), ...threads])];
  await scheduleSlackDataPurge(connection.organizationId, connection.slackTeamId, tx, undefined, channelIds);
}

/** Members created from this workspace's Slack accounts. Members with a console account are kept. */
function placeholderMembers(database: Database, { organizationId, slackTeamId }: SlackPurgeJob) {
  const { member, user } = tables;
  return database.select({ id: member.id, userId: member.userId }).from(member).innerJoin(user, eq(user.id, member.userId)).where(and(
    eq(member.organizationId, organizationId), placeholderEmail(user.email, slackTeamId),
  ));
}

function placeholderEmail(column: typeof tables.user.email | typeof tables.slackAutoJoinBlock.email, slackTeamId: string): SQL | undefined {
  return and(sql`starts_with(${column}, ${slackPlaceholderPrefix(slackTeamId)})`, like(column, `%@${SLACK_EMAIL_DOMAIN}`));
}

/**
 * Slack chats to purge. A chat does not record its workspace, so while the team also has another workspace only the chats
 * of this workspace's own placeholder members are known to belong to it.
 */
function purgedChats(organizationId: string, memberIds: string[], otherWorkspace: boolean) {
  const { chat } = tables;
  return and(eq(chat.organizationId, organizationId), eq(chat.platform, "slack"), otherWorkspace ? inArray(chat.threadRootId, memberIds) : undefined);
}

/** Another workspace is one that is connected now, or one that was disconnected too and still waits for its own purge. */
async function workspaceState({ organizationId, slackTeamId }: SlackPurgeJob, database: Database = db) {
  const { chatStateCache: cache } = tables;
  const connection = await database.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  const waiting = await database.$count(cache, and(
    eq(cache.keyPrefix, SLACK_PURGE_PREFIX), sql`starts_with(${cache.cacheKey}, ${organizationId + ":"})`,
    ne(cache.cacheKey, purgeKey(organizationId, slackTeamId)),
  ));
  return { reconnected: connection?.slackTeamId === slackTeamId, otherWorkspace: Boolean(connection) || waiting > 0 };
}

/** Delete the workspace's channel memory, and the memory and files of the members and tasks that the purge removes. */
async function deleteSlackObjects(job: SlackPurgeJob, blobs: BlobStore, otherWorkspace: boolean) {
  const { organizationId, slackTeamId } = job;
  const { reminder } = tables;
  const members = await placeholderMembers(db, job);
  const memberIds = members.map(member => member.id);
  const purged = db.select({ id: tables.chat.id }).from(tables.chat).where(purgedChats(organizationId, memberIds, otherWorkspace));
  const [chats, sources, reminders] = await Promise.all([
    db.query.chat.findMany({ where: { organizationId, platform: "slack" }, columns: { id: true, platform: true, channelId: true } }),
    db.query.eventSource.findMany({ where: { organizationId, kind: "slack_channel", slackTeamId }, columns: { slackChannelId: true } }),
    db.select({ id: reminder.id, chatId: reminder.chatId }).from(reminder)
      .where(and(eq(reminder.organizationId, organizationId), inArray(reminder.chatId, purged))),
  ]);
  const objects = blobs.objects();
  // Channel memory is keyed by workspace, so naming another workspace's channel here cannot reach its memory.
  await deleteObjectKeys(objects, collectScopedMemoryKeys({
    webhooks: await webhookTargets(organizationId, db, inArray(tables.chat.id, purged)),
    orgId: organizationId, memberIds, slackTeamIds: [slackTeamId], chats, reminders,
    slackChannelIds: [...job.channelIds ?? [], ...sources.flatMap(source => source.slackChannelId ?? [])],
  }));
  if (!members.length) return;
  const { prefixes } = await objects.listDirectory(`${organizationId}/member/`);
  for (const { userId } of members) {
    const files = `${organizationId}/member/${userId}/`;
    if (prefixes.includes(files)) await deletePrefixObjects(objects, files);
  }
}

async function deleteSlackRows(tx: Database, job: SlackPurgeJob, otherWorkspace: boolean) {
  const { organizationId, slackTeamId } = job;
  const { activityItem, chat, chatStateCache, eventSource, member, reminder, reminderToolConsent, slackAutoJoinBlock, slackChannelPolicy, user } = tables;
  const members = await placeholderMembers(tx, job);
  const memberIds = members.map(row => row.id);
  await lockDepartingMembers(tx, memberIds);
  const userIds = members.map(row => row.userId);

  await tx.delete(eventSource).where(and(
    eq(eventSource.organizationId, organizationId), eq(eventSource.kind, "slack_channel"), eq(eventSource.slackTeamId, slackTeamId),
  ));
  await tx.delete(chatStateCache).where(and(
    eq(chatStateCache.keyPrefix, "event-slack-access"), sql`starts_with(${chatStateCache.cacheKey}, ${purgeKey(organizationId, slackTeamId) + ":"})`,
  ));
  await tx.delete(slackAutoJoinBlock).where(and(
    eq(slackAutoJoinBlock.organizationId, organizationId), placeholderEmail(slackAutoJoinBlock.email, slackTeamId),
  ));
  if (!otherWorkspace) {
    await tx.delete(slackChannelPolicy).where(and(
      eq(slackChannelPolicy.organizationId, organizationId), eq(slackChannelPolicy.slackTeamId, slackTeamId),
    ));
    await tx.delete(chatStateCache).where(eq(chatStateCache.keyPrefix, SLACK_REFUSAL_PREFIX + organizationId));
    // Answered cards name what was asked and link into the workspace. Those of goals and removed members go with them.
    await tx.delete(activityItem).where(and(eq(activityItem.organizationId, organizationId), eq(activityItem.channel, "slack")));
  }

  const chats = purgedChats(organizationId, memberIds, otherWorkspace);
  const chatIds = tx.select({ id: chat.id }).from(chat).where(chats);
  // Memory tasks and goals cannot exist without their chat (reminder_execution_mode_check, reminder_goal_check).
  // Other tasks stay, cancelled, without one.
  const removed = and(eq(reminder.organizationId, organizationId), or(
    and(eq(reminder.visibility, "personal"), inArray(reminder.createdByUserId, userIds)),
    and(or(eq(reminder.executionMode, "memory"), isNotNull(reminder.capMicros)), inArray(reminder.chatId, chatIds)),
  ));
  // Before the goals go: the plan that was approved, in the person's words, and the record of what the approval set off.
  await tx.delete(chatStateCache).where(and(
    inArray(chatStateCache.keyPrefix, [GOAL_PLAN_PREFIX, GOAL_START_PREFIX]), inArray(chatStateCache.cacheKey, tx.select({ id: reminder.id }).from(reminder).where(removed)),
  ));
  await tx.delete(reminder).where(removed);
  const cancelled = tx.select({ id: reminder.id }).from(reminder).where(and(eq(reminder.organizationId, organizationId), inArray(reminder.chatId, chatIds)));
  await tx.delete(reminderToolConsent).where(inArray(reminderToolConsent.reminderId, cancelled));
  await tx.update(reminder).set({ status: "cancelled", nextRunAt: null, chatId: null })
    .where(and(eq(reminder.organizationId, organizationId), inArray(reminder.chatId, chatIds)));
  await keepChargeRows(tx, organizationId, chats);
  await tx.delete(chat).where(chats);

  if (!members.length) return;
  await detachMemberApps(organizationId, members, tx);
  // A trigger queues the provider's revocation of each personal connection.
  await deleteConnections(inArray(tables.connection.ownerMemberId, memberIds), tx);
  await tx.delete(member).where(inArray(member.id, memberIds));
  await tx.delete(user).where(and(
    inArray(user.id, userIds), placeholderEmail(user.email, slackTeamId),
    notExists(tx.select({ id: member.id }).from(member).where(eq(member.userId, user.id))),
  ));
}

/** Returns whether the marker was settled. A workspace that was reconnected only loses its marker. */
async function purgeSlackWorkspace(job: SlackPurgeJob, now: Date, blobs?: BlobStore | null): Promise<boolean> {
  const { organizationId, slackTeamId } = job;
  const { reconnected, otherWorkspace } = await workspaceState(job);
  if (!reconnected) {
    // Loaded on demand: the review module reads connections, which schedule purges.
    if (!otherWorkspace) await import("../agent/lib/slack-external-review").then(reviews => reviews.clearOrgSlackReviews(organizationId)).catch(() => {});
    // A storage failure stops here and keeps the marker: without the rows, the next tick could not find these objects.
    if (blobs !== null) await deleteSlackObjects(job, blobs ?? workspaceBlobStore(), otherWorkspace);
  }
  return transaction(async (tx) => {
    const { chatStateCache: cache } = tables;
    const marker = and(eq(cache.keyPrefix, SLACK_PURGE_PREFIX), eq(cache.cacheKey, purgeKey(organizationId, slackTeamId)));
    // Reconnecting deletes this row first, so it either waits for this purge or makes it stop here.
    const [due] = await tx.select({ key: cache.cacheKey }).from(cache).where(and(marker, lte(cache.expiresAt, now))).for("update");
    if (!due) return false;
    const current = await workspaceState(job, tx);
    if (!current.reconnected) await deleteSlackRows(tx, job, current.otherWorkspace);
    await tx.delete(cache).where(marker);
    return true;
  }, { timeout: 60_000 });
}

/** Purge workspaces disconnected 14 business days ago. A failed one keeps its marker and is tried again on the next tick. */
export async function purgeDueSlackData(options: { now?: Date; limit?: number; blobStore?: BlobStore | null } = {}): Promise<number> {
  const { now = new Date(), limit = 20, blobStore } = options;
  const { chatStateCache: cache } = tables;
  const due = await db.select({ value: cache.value }).from(cache)
    .where(and(eq(cache.keyPrefix, SLACK_PURGE_PREFIX), lte(cache.expiresAt, now))).orderBy(asc(cache.expiresAt)).limit(limit);
  let settled = 0;
  for (const { value } of due) {
    const job: SlackPurgeJob = JSON.parse(value);
    try {
      const run = await withDeletionLock(`waka:slack-purge:${purgeKey(job.organizationId, job.slackTeamId)}`, () => purgeSlackWorkspace(job, now, blobStore));
      if (run.acquired && run.value) settled++;
    } catch (error) {
      console.error(JSON.stringify({ event: "waka.slack_purge.failed", orgId: job.organizationId, reason: error instanceof Error ? error.name : "unknown" }));
    }
  }
  return settled;
}
