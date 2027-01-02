import { beginGoalShare, changeSharePeriod, goalShareColumns, readGoalShare, type ShareCommand, visibleGoalBoard } from "./goal-sharing";
import { randomUUID } from "node:crypto";
import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, not, notInArray, or, sql } from "drizzle-orm";
import { settleGoalQuestion, settleWaitingApproval, type QuestionOutcome } from "./activity";
import { CHARGE_ROW_ID_PREFIX, asyncChargeId, ensureChat, parseWebThreadId, webConversationThreadId } from "./chat";
import { db, transaction, type Database } from "./client";
import { billingEnabled, readCreditMarkup } from "./credits";
import { GOAL_PLAN_PREFIX as planPrefix, GOAL_START_PREFIX as startPrefix } from "./deletion";
import { restoreGoalWatch, type SubscriptionAction } from "./event-triggers";
import { aisaAsyncJob, chat, chatParticipant, chatStateCache, chatStateLists, eventHandler, member, message, reminder, reminderOccurrence, slackConnection, user } from "./schema";

type Row = typeof reminder.$inferSelect;
/**
 * `postTo`: the Teams place a goal was started in, as `teamsDestination` writes it. Every write of the board keeps it.
 * `takenOver`: the goal came from a teammate and its first check has not started yet.
 * `gmailCheck`: this slot is the one follow-up for a Gmail wait, even if the subscription failed.
 * `pausedFor`: why work stopped. The API reports `complete` as an owner pause.
 * `finishCurrentCheck`: set only when marking an active goal complete. A system pause cannot grant this permission.
 * `takenFrom`: the ID of the goal it came from. Every write of the board keeps it.
 */
type Board = NonNullable<Row["board"]> & { shareId?: string; waitingSince?: string; postTo?: string; takenOver?: true; takenFrom?: string; gmailCheck?: true; finishCurrentCheck?: true; pausedFor?: "owner" | "complete" | "access" | "credits" };
export type GoalRow = Row & { board: Board | null };
type Creator = { organizationId: string; userId: string; memberId: string };
type Place = { app: "slack"; teamId: string; threadId: string; postTo?: never } | { app: "web"; threadId: string; teamId?: never; webAudience?: string; webShare?: string; postTo?: string };
export type GoalActor = Creator & Place & { wakeId?: string; personalAccountsOnly?: boolean };
type CreatorChange = { action: "pause" | "complete" | "stop" | "resume" } | { action: "cap"; capMicros: bigint }
  | { action: "reopen"; capMicros?: bigint }
  | { action: "visibility"; visibility: "personal" | "org" };
type GoalChange = CreatorChange
  | { action: "check"; at: Date; gmail?: boolean }
  | { action: "mailProgress"; text: string }
  | { action: "update"; plan?: Board["plan"]; progress: string; waitingFor?: string; at?: Date }
  | { action: "finish"; result: string; plan?: Board["plan"] };

/**
 * What the approval of a goal set off right away. `turns` are the charge anchors of that work: the turn that started the goal,
 * its subagents, and the turn that goes on with it when credits return. Empty when the first check does all the work.
 * `earlier` are charges of jobs that were submitted before the approval and settle after it. A goal from before this was
 * recorded has none, and its spend keeps counting checks only.
 */
type Start = { turns: string[]; earlier: string[] };

/**
 * The charges a goal's cap covers, one row each: those of its checks, and those of the work that began with its approval.
 * The talk before the approval has the same anchor as that work, so only what was charged after the goal was created counts.
 */
const capped = (organizationId: string, ids: string[]) => sql`
  SELECT o."reminderId" AS goal, m.id, m."costMicrosUsd" AS cost
  FROM reminder_occurrence o JOIN message m ON m."turnId" = ${CHARGE_ROW_ID_PREFIX} || o."messageId"
  WHERE o."reminderId" IN ${ids} AND m."organizationId" = ${organizationId} AND m.role = 'assistant'
  UNION ALL
  SELECT r.id, m.id, m."costMicrosUsd"
  FROM chat_state_cache s JOIN reminder r ON r.id = s.cache_key
    CROSS JOIN LATERAL jsonb_array_elements_text(s.value::jsonb -> 'turns') AS anchor(id)
    JOIN message m ON m."turnId" = anchor.id
  WHERE s.key_prefix = ${startPrefix} AND s.cache_key IN ${ids} AND m."organizationId" = ${organizationId} AND m.role = 'assistant'
    AND m."createdAt" >= r."createdAt" AND NOT (s.value::jsonb -> 'earlier') ? m.id`;

const spentOn = (cost: ReturnType<typeof sql>) => sql`COALESCE(SUM(round(${cost} * ${readCreditMarkup()}::numeric)), 0)::text`;

// All charges, including child runs and late async settlements, use the submitting turn's
// content-free anchor. Round markup per charge, as in markedUpMicros. No other interactive turns.
// A goal without charges is not in the map.
export async function goalSpends(organizationId: string, ids: string[], tx: Database = db) {
  if (!ids.length) return new Map<string, bigint>();
  const rows = await tx.execute<{ id: string; spent: string }>(sql`
    SELECT goal AS id, ${spentOn(sql`cost`)} AS spent FROM (${capped(organizationId, ids)}) AS charge GROUP BY goal
  `, "objects");
  return new Map(rows.map(({ id, spent }) => [id, BigInt(spent)]));
}

export async function goalSpend(organizationId: string, id: string, tx: Database = db) {
  return (await goalSpends(organizationId, [id], tx)).get(id) ?? BigInt(0);
}

/** What the owner's talk in the conversation of a web goal cost outside its cap. Null for a goal whose start was not recorded. */
export async function goalTalkSpend(organizationId: string, id: string) {
  const [row] = await db.execute<{ spent: string }>(sql`
    SELECT ${spentOn(sql`m."costMicrosUsd"`)} AS spent
    FROM chat_state_cache s JOIN reminder r ON r.id = s.cache_key JOIN chat c ON c.id = r."chatId" AND c.platform = 'web'
      LEFT JOIN message m ON m."chatId" = c.id AND m."organizationId" = ${organizationId} AND m.role = 'assistant'
        AND m."costMicrosUsd" IS NOT NULL AND m.id NOT IN (SELECT id FROM (${capped(organizationId, [id])}) AS charge)
    WHERE s.key_prefix = ${startPrefix} AND s.cache_key = ${id} AND r."organizationId" = ${organizationId}
    GROUP BY r.id
  `, "objects");
  return row ? BigInt(row.spent) : null;
}

/** The highest spend among the latest three completed checks with charges, or null before one finishes. */
export async function goalCheckCost(organizationId: string, id: string) {
  const [row] = await db.execute<{ highest: string | null }>(sql`
    SELECT MAX(spent)::text AS highest FROM (
      SELECT SUM(round(charge."costMicrosUsd" * ${readCreditMarkup()}::numeric)) AS spent
      FROM reminder_occurrence o JOIN message charge ON charge."turnId" = ${CHARGE_ROW_ID_PREFIX} || o."messageId" AND charge.role = 'assistant'
      WHERE o."reminderId" = ${id} AND charge."organizationId" = ${organizationId}
        AND EXISTS (SELECT 1 FROM message run WHERE run."turnId" = o."messageId" AND run.role = 'assistant' AND run."finishedAt" IS NOT NULL)
      GROUP BY o.id ORDER BY o."scheduledAt" DESC LIMIT 3
    ) AS checks
  `, "objects");
  return row?.highest ? BigInt(row.highest) : null;
}

async function saveStart(tx: Database, organizationId: string, id: string, turn?: string) {
  const jobs = turn ? await tx.select({ jobId: aisaAsyncJob.jobId }).from(aisaAsyncJob)
    .where(and(eq(aisaAsyncJob.organizationId, organizationId), eq(aisaAsyncJob.anchorMessageId, turn), eq(aisaAsyncJob.status, "pending"))) : [];
  const start: Start = { turns: turn ? [turn] : [], earlier: jobs.map(({ jobId }) => asyncChargeId(organizationId, jobId)) };
  await tx.insert(chatStateCache).values({ keyPrefix: startPrefix, cacheKey: id, value: JSON.stringify(start) });
}

/** The records of the goals in the conversation of these charge anchors, and the anchors in each. Reads no other goal's record. */
async function startsNear(organizationId: string, turns: string[]) {
  const goals = await db.selectDistinct({ id: reminder.id }).from(message).innerJoin(reminder, eq(reminder.chatId, message.chatId))
    .where(and(inArray(message.id, turns), eq(message.organizationId, organizationId), eq(reminder.organizationId, organizationId), isNotNull(reminder.capMicros)));
  if (!goals.length) return null;
  const near = and(eq(chatStateCache.keyPrefix, startPrefix), inArray(chatStateCache.cacheKey, goals.map(({ id }) => id)))!;
  // CASE keeps the cast away from other rows, whatever order Postgres checks the conditions in.
  const recorded = sql`(CASE WHEN ${near} THEN ${chatStateCache.value}::jsonb END -> 'turns')`;
  return { recorded, where: and(near, sql`EXISTS (SELECT 1 FROM jsonb_array_elements_text(${recorded}) AS turn(id) WHERE turn.id IN ${turns})`) };
}

/** Count a subagent's turn, or one that goes on after credits returned, with the first work of the goal that `turns` belong to. */
export async function joinGoalStart(organizationId: string, turns: string[], turn: string) {
  const starts = turns.length ? await startsNear(organizationId, turns) : null;
  if (!starts) return;
  await db.update(chatStateCache).set({ value: sql`jsonb_set(${chatStateCache.value}::jsonb, '{turns}', ${starts.recorded} || to_jsonb(${turn}::text))::text` })
    .where(and(starts.where, sql`NOT ${starts.recorded} ? ${turn}`));
}

/** The active goal whose first work ran in this turn, with its cap. */
export async function goalStartedBy(organizationId: string, turn: string) {
  const starts = await startsNear(organizationId, [turn]);
  if (!starts) return;
  const [row] = await db.select({ id: reminder.id, capMicros: reminder.capMicros }).from(chatStateCache)
    .innerJoin(reminder, eq(reminder.id, chatStateCache.cacheKey)).where(and(starts.where, eq(reminder.status, "active")));
  return row;
}

async function membership(tx: Database, actor: Creator, teamId?: string) {
  const { organizationId, userId, memberId } = actor;
  const current = await tx.query.member.findFirst({ where: { organizationId, userId, id: memberId }, columns: { role: true } });
  if (!current || (teamId !== undefined && !await tx.query.slackConnection.findFirst({ where: { organizationId, slackTeamId: teamId }, columns: { id: true } }))) {
    throw new Error("A current member is required.");
  }
  return current;
}

const ownedBy = (actor: Creator) => and(eq(reminder.createdByUserId, actor.userId), eq(chat.threadRootId, actor.memberId));
const goalsOf = (organizationId: string) => and(eq(reminder.organizationId, organizationId), isNotNull(reminder.capMicros),
  eq(chat.organizationId, organizationId), inArray(chat.platform, ["slack", "web"]));

// Whoever may read a goal's conversation cannot act in it. Keep chat actions and notifications owner-only.
// A shared Slack channel still requires the verified Slack thread.
function scope(actor: Creator, thread?: GoalActor, includeShared = false) {
  const own = ownedBy(actor);
  const shared = eq(reminder.visibility, "org");
  return and(goalsOf(actor.organizationId),
    thread ? and(eq(chat.platform, thread.app), eq(chat.channelId, thread.threadId),
      thread.app === "web" || thread.threadId.startsWith("D") ? own : shared,
      thread.wakeId ? eq(reminder.id, thread.wakeId) : undefined)
      : or(own, includeShared ? and(eq(chat.platform, "web"), shared) : undefined));
}

const slackChannel = sql<string>`split_part(${chat.channelId}, ':', 1)`;

/**
 * Who may read the whole of an unfinished web goal, with its conversation and files, and take it over once the membership that
 * owns it has ended: an admin while its owner is not in the team, or the owner after coming back as a new member. All of it is
 * read each time and never stored, so the right ends when any of it changes.
 */
export const mayTakeOver = ({ organizationId, userId }: Pick<Creator, "organizationId" | "userId">) => sql<boolean>`(
  ${and(eq(chat.platform, "web"), isUnfinished)}
  AND NOT EXISTS (SELECT 1 FROM member m WHERE m.id = ${chat.threadRootId})
  AND EXISTS (SELECT 1 FROM member m WHERE m."organizationId" = ${organizationId} AND m."userId" = ${userId} AND (m."userId" = ${reminder.createdByUserId}
    OR m.role = 'admin' AND NOT EXISTS (SELECT 1 FROM member o WHERE o."organizationId" = ${organizationId} AND o."userId" = ${reminder.createdByUserId}))))`;

/**
 * Who may see a goal's title and what is behind it: its owner, a person the owner added, the team for a web goal that is open
 * to it, whoever may take it over, and for a goal in a Slack channel whoever can open that channel. The list,
 * the goal page and the team view all ask here. `channels` are the ones Slack just confirmed for this member, so without an
 * answer a title stays hidden.
 */
const maySeeTitle = (actor: Creator, channels: string[]) => or(ownedBy(actor), mayTakeOver(actor),
  and(eq(chat.platform, "web"), or(eq(reminder.visibility, "org"), isNotNull(chatParticipant.memberId))),
  and(eq(chat.platform, "slack"), inArray(slackChannel, channels)));

// Shared Slack threads have one chat per speaker. Exclude other goals by the
// workspace and full Slack thread address instead of comparing member-bound chat IDs.
export async function sharedThreadHasGoal(organizationId: string, threadId: string, tx: Database = db) {
  const [row] = await tx.select({ id: reminder.id }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(eq(reminder.organizationId, organizationId), eq(chat.organizationId, organizationId),
      eq(chat.platform, "slack"), eq(chat.channelId, threadId), isNotNull(reminder.capMicros),
      inArray(reminder.status, ["active", "paused"]))).limit(1);
  return !!row;
}

async function selectGoals(actor: Creator, id?: string, thread?: GoalActor): Promise<GoalRow[]> {
  await membership(db, actor, thread?.teamId);
  const rows = await db.select({ reminder }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(scope(actor, thread), id !== undefined ? eq(reminder.id, id) : undefined)).orderBy(desc(reminder.createdAt), desc(reminder.id));
  return rows.map(row => row.reminder);
}

export function listGoals(actor: GoalActor, id?: string) {
  return selectGoals(actor, id, actor);
}

export function listOwnGoals(actor: Creator) {
  return selectGoals(actor);
}

export async function readOwnGoal(actor: Creator, id: string) {
  const [row] = await selectGoals(actor, id);
  return row ? { ...row, spentMicros: await goalSpend(actor.organizationId, row.id) } : null;
}

const isUnfinished = inArray(reminder.status, ["active", "paused"]);

/** The goals whose title this member may see. Without `channels` those that others have in Slack are left out. */
export async function visibleGoals(actor: Creator, id?: string, channels: string[] = []) {
  await membership(db, actor);
  const query = () => db.select({ ...goalShareColumns, row: reminder, participant: chatParticipant.memberId, takeOver: mayTakeOver(actor), name: user.name, platform: chat.platform, threadId: chat.channelId, memberId: chat.threadRootId })
    .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId)).innerJoin(user, eq(user.id, reminder.createdByUserId))
    .leftJoin(chatParticipant, and(eq(chatParticipant.chatId, chat.id), eq(chatParticipant.memberId, actor.memberId)));
  const visible = and(goalsOf(actor.organizationId), maySeeTitle(actor, channels));
  const project = (rows: Awaited<ReturnType<typeof query>>) => rows.flatMap(({ boundary, snapshot, ...item }) => {
    const share = readGoalShare({ boundary, snapshot });
    const mine = item.row.createdByUserId === actor.userId && item.memberId === actor.memberId;
    if (mine || item.platform !== "web") return [{ ...item, partialHistory: mine && share?.partialHistory === true }];
    if (share === null) return [];
    return [{ ...item, partialHistory: false, row: { ...item.row, board: visibleGoalBoard(item.row.board) } }];
  });
  if (id !== undefined) return project(await query().where(and(visible, eq(reminder.id, id))));
  const [unfinished, finished] = await Promise.all([
    query().where(and(visible, isUnfinished)).orderBy(desc(reminder.createdAt), desc(reminder.id)),
    query().where(and(visible, inArray(reminder.status, ["completed", "cancelled"]))).orderBy(desc(reminder.updatedAt), desc(reminder.id)).limit(100),
  ]);
  return project([...unfinished, ...finished]);
}

/** Check visibility on the successor itself, even when it is outside the list of recent goals. */
export async function visibleGoalReplacements(actor: Creator, ids: string[]) {
  const previous = sql<string>`${reminder.board} ->> 'takenFrom'`;
  const rows = ids.length ? await db.select({ previous, id: reminder.id }).from(reminder)
    .innerJoin(chat, eq(chat.id, reminder.chatId))
    .leftJoin(chatParticipant, and(eq(chatParticipant.chatId, chat.id), eq(chatParticipant.memberId, actor.memberId)))
    .where(and(goalsOf(actor.organizationId), eq(chat.platform, "web"), maySeeTitle(actor, []), inArray(previous, ids))) : [];
  return new Map(rows.map(({ previous, id }) => [previous, id]));
}

/** The team's unfinished goals whose title this member may not see. They are only counted, so their titles are not read. */
export async function untitledGoals(actor: Creator, channels: string[]) {
  return db.select({ id: reminder.id, status: reminder.status, board: reminder.board, userId: user.id, name: user.name })
    .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId)).innerJoin(user, eq(user.id, reminder.createdByUserId))
    .leftJoin(chatParticipant, and(eq(chatParticipant.chatId, chat.id), eq(chatParticipant.memberId, actor.memberId)))
    .where(and(goalsOf(actor.organizationId), isUnfinished, sql`(${maySeeTitle(actor, channels)}) IS NOT TRUE`));
}

/** The Slack channels where others have goals, those with an unfinished one first. A direct message is always private, so none is listed. */
export async function goalChannels(actor: Creator, id?: string) {
  const rows = await db.select({ channel: slackChannel }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(goalsOf(actor.organizationId), eq(chat.platform, "slack"), sql`${chat.channelId} NOT LIKE 'D%'`,
      sql`(${ownedBy(actor)}) IS NOT TRUE`, id !== undefined ? eq(reminder.id, id) : undefined))
    .groupBy(slackChannel).orderBy(desc(sql`bool_or(${isUnfinished})`), desc(sql`max(${reminder.updatedAt})`))
    // Each one is a call to Slack, which allows about 50 a minute.
    .limit(50);
  return rows.map(({ channel }) => channel);
}

/** Serialize replacement on the goal. Return only new grants for post-commit notices. */
export async function setGoalPeople(actor: Creator, id: string, memberIds: string[]) {
  const result = await changeGoalReaders(actor, id, memberIds);
  if ("recipients" in result || "error" in result) return result;
  throw new Error("Unexpected pending share");
}

/** Lock in the same order as reader edits and departures. A handover closes the old goal but leaves its creator on it. */
export async function lockLegacyShare(tx: Database, actor: Creator, id: string) {
  const [goal] = await tx.select({ row: reminder, thread: chat.channelId, chatId: chat.id })
    .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
    .where(and(scope(actor), eq(reminder.id, id), eq(chat.platform, "web"))).for("update", { of: reminder });
  if (!goal) return { error: "not_found" } as const;
  const [owner] = await tx.select({ id: member.id }).from(member)
    .where(and(eq(member.id, actor.memberId), eq(member.userId, actor.userId), eq(member.organizationId, actor.organizationId)))
    .for("key share");
  if (!owner) return { error: "not_found" } as const;
  if (!goal.row.board || "shareId" in goal.row.board ||
      await tx.$count(chatStateCache, and(eq(chatStateCache.keyPrefix, "web"), eq(chatStateCache.cacheKey, "goal-share:" + goal.thread))) ||
      (goal.row.status === "cancelled" && await tx.$count(reminder, and(eq(reminder.organizationId, actor.organizationId),
        sql`${reminder.board} ->> 'takenFrom' = ${id}`)))) return { error: "conflict" } as const;
  const readers = await tx.select({ id: member.id, name: user.name, since: chatParticipant.createdAt })
    .from(chatParticipant).innerJoin(member, eq(member.id, chatParticipant.memberId)).innerJoin(user, eq(user.id, member.userId))
    .where(and(eq(chatParticipant.chatId, goal.chatId), eq(member.organizationId, actor.organizationId))).orderBy(member.id);
  const team = goal.row.visibility === "org";
  if (!team && !readers.length) return { error: "conflict" } as const;
  return { ...goal, team, readers };
}

/** null opens the goal to the whole team without changing its invited writers. */
export async function changeGoalReaders(actor: Creator, id: string, readers: string[] | null, command?: ShareCommand) {
  const memberIds = readers ?? [];
  return transaction(async tx => {
    const { organizationId, userId } = actor;
    // Match lockDepartingMembers: lock the reminder first, then the memberships in ID order.
    const [goal] = await tx.select({ chatId: chat.id, row: reminder, threadId: chat.channelId, owner: user.name, platform: chat.platform })
      .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId)).innerJoin(user, eq(user.id, reminder.createdByUserId))
      .where(and(scope(actor), eq(reminder.id, id))).for("update", { of: reminder });
    if (!goal) return { error: "not_found" } as const;
    if (goal.platform !== "web" || memberIds.includes(actor.memberId)) {
      return { error: "invalid_input" } as const;
    }
    const { chatId } = goal;
    const members = await tx.select({ memberId: member.id, userId: member.userId, name: user.name, email: user.email, locale: user.locale })
      .from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), inArray(member.id, [actor.memberId, ...memberIds])))
      .orderBy(member.id).for("key share", { of: member });
    if (!members.some(person => person.memberId === actor.memberId && person.userId === userId)) throw new Error("A current member is required.");
    const people = members.filter(person => person.memberId !== actor.memberId);
    if (people.length !== memberIds.length) return { error: "invalid_input" } as const;
    const outcome = await changeSharePeriod(tx, goal.row, goal.threadId, readers && people.map(person => person.name), readers, command);
    if (outcome) return outcome;
    if (readers === null) {
      await tx.update(reminder).set({ visibility: "org", scheduleVersion: version, updatedAt: goal.row.updatedAt }).where(eq(reminder.id, id));
      return { owner: goal.owner, title: goal.row.title, recipients: [] };
    }
    await tx.delete(chatParticipant).where(and(eq(chatParticipant.chatId, chatId),
      memberIds.length ? notInArray(chatParticipant.memberId, memberIds) : undefined));
    // Someone who is added again later needs a new offer.
    await tx.delete(chatStateCache).where(and(offerOf(id), memberIds.length ? notInArray(chatStateCache.value, memberIds) : undefined));
    const added = people.length ? await tx.insert(chatParticipant)
      .values(memberIds.map(memberId => ({ organizationId, chatId, memberId, addedByUserId: userId })))
      .onConflictDoNothing().returning({ id: chatParticipant.memberId }) : [];
    return { owner: goal.owner, title: goal.row.title, recipients: people.filter(person => added.some(row => row.id === person.memberId)).map(({ memberId, email, locale }) => ({ memberId, email, locale })) };
  });
}

const OFFER_MS = 14 * 86_400_000;
const offerOf = (id: string) => and(eq(chatStateCache.keyPrefix, "web"), eq(chatStateCache.cacheKey, `goal-offer:${id}`));

/** Who the owner offered this unfinished goal to. Only someone who is still in the goal and in the team counts. */
export async function goalOffer(id: string, tx: Database = db) {
  const [offer] = await tx.select({ memberId: member.id, name: user.name }).from(chatStateCache)
    .innerJoin(reminder, and(eq(reminder.id, id), isUnfinished))
    .innerJoin(chatParticipant, and(eq(chatParticipant.chatId, reminder.chatId), eq(chatParticipant.memberId, chatStateCache.value)))
    .innerJoin(member, eq(member.id, chatParticipant.memberId)).innerJoin(user, eq(user.id, member.userId))
    .where(and(offerOf(id), gt(chatStateCache.expiresAt, new Date())));
  return offer ?? null;
}

/** Holds the row of an unfinished web goal, so an offer, its answer and the goal's end follow one another. */
async function lockWebGoal(tx: Database, actor: Creator, id: string) {
  await membership(tx, actor);
  const [goal] = await tx.select({ row: reminder, chatId: chat.id, threadId: chat.channelId, memberId: chat.threadRootId, owner: user.name, takeOver: mayTakeOver(actor) })
    .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId)).innerJoin(user, eq(user.id, reminder.createdByUserId))
    .where(and(goalsOf(actor.organizationId), eq(chat.platform, "web"), isUnfinished, eq(reminder.id, id))).for("update", { of: reminder });
  return goal && { ...goal, mine: goal.row.createdByUserId === actor.userId && goal.memberId === actor.memberId };
}

/** Offer a goal to someone in it. The goal itself does not change, so its checks go on. Return whom to tell. */
export async function offerGoal(actor: Creator, id: string, memberId: string) {
  return transaction(async tx => {
    const goal = await lockWebGoal(tx, actor, id);
    if (!goal?.mine) return { error: "conflict" } as const;
    const [person] = await tx.select({ email: user.email, locale: user.locale }).from(chatParticipant)
      .innerJoin(member, eq(member.id, chatParticipant.memberId)).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(chatParticipant.chatId, goal.chatId), eq(member.id, memberId)));
    if (!person) return { error: "invalid_input" } as const;
    const known = (await goalOffer(id, tx))?.memberId === memberId;
    const offer = { value: memberId, expiresAt: new Date(Date.now() + OFFER_MS) };
    await tx.insert(chatStateCache).values({ keyPrefix: "web", cacheKey: `goal-offer:${id}`, ...offer })
      .onConflictDoUpdate({ target: [chatStateCache.keyPrefix, chatStateCache.cacheKey], set: offer });
    return { owner: goal.owner, title: goal.row.title, recipients: known ? [] : [person] };
  });
}

/** The owner takes the offer back, or the person it was made to declines. */
export async function endGoalOffer(actor: Creator, id: string) {
  return transaction(async tx => {
    const goal = await lockWebGoal(tx, actor, id), offer = await goalOffer(id, tx);
    if (!goal || !offer || (!goal.mine && offer.memberId !== actor.memberId)) return { error: "conflict" } as const;
    await tx.delete(chatStateCache).where(offerOf(id));
    return { by: goal.mine ? "owner" : "person" } as const;
  });
}

/**
 * The person a goal was offered to takes it over, or whoever `mayTakeOver` names. A goal never changes its owner:
 * this ends it as Stop does and starts one of theirs in a new conversation, with the plan, the progress, the log and the
 * credits that are left. The old owner's accounts, watches and open cards stay behind. `entry` says in both logs who took over
 * from whom.
 */
export async function acceptGoal(actor: Creator, id: string, { entry, capMicros, postTo }: { entry: string; capMicros?: bigint; postTo?: string }) {
  return transaction(async tx => {
    const goal = await lockWebGoal(tx, actor, id);
    if (!goal || (!goal.takeOver && (await goalOffer(id, tx))?.memberId !== actor.memberId)) return { error: "conflict" } as const;
    const { organizationId, userId, memberId } = actor, { title, instruction } = goal.row;
    const left = goal.row.capMicros! - (billingEnabled() ? await goalSpend(organizationId, id, tx) : BigInt(0));
    const cap = left > 0 ? left : capMicros;
    if (!cap) return { error: "goal_cap_too_low" } as const;
    const previous: Board = goal.row.board!, log = appendLog(previous, entry);
    // The goal ends here, and with it this right to read it. Whoever took it over stays among its people.
    if (goal.takeOver) await tx.insert(chatParticipant).values({ organizationId, chatId: goal.chatId, memberId, addedByUserId: userId }).onConflictDoNothing();
    await leaveGoal(tx, goal.row, goal.threadId);
    await tx.update(reminder).set({ status: "cancelled", nextRunAt: null, board: { ...previous, log }, scheduleVersion: version }).where(eq(reminder.id, id));
    const target = await ensureChat({ organizationId, platform: "web", chatType: "p2p", threadRootId: memberId,
      channelId: webConversationThreadId(memberId, "goal-" + randomUUID()) }, tx);
    const visible = visibleGoalBoard({ ...previous, log })!;
    const board: Board = { plan: visible.plan, progress: visible.progress, log: visible.log, postTo, takenOver: true, takenFrom: id };
    const [created] = await tx.insert(reminder).values({
      title, instruction, capMicros: cap, board, organizationId, createdByUserId: userId, chatId: target.id,
      visibility: "personal", kind: "once", timeZone: "UTC", contextMode: "conversation", ...slot(),
    }).returning({ id: reminder.id });
    await saveApprovedPlan(tx, created.id, previous.plan.map(item => item.step));
    await saveStart(tx, organizationId, created.id);
    return { id: created.id };
  });
}

/** The first check has the old log now. Later ones read only the board, as in every goal. */
export async function goalLogGiven(id: string) {
  await db.execute(sql`UPDATE reminder SET board = board - 'takenOver' WHERE id = ${id}`);
}

function slot(at = new Date(Date.now() + 60_000)) {
  if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) throw new Error("Choose a future check time.");
  const next = new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
  return { localStart: next, nextRunAt: next };
}

/** Keep the SDK list while the goal is open, including pauses without a next check. What expired stays expired, also before its cleanup. */
async function retainHistory(tx: Database, threadId: string, open: boolean) {
  const expiresAt = open ? null : sql`now() + interval '90 days'`;
  await tx.update(chatStateLists).set({ expiresAt })
    .where(and(eq(chatStateLists.keyPrefix, "web"), eq(chatStateLists.listKey, "msg-history:" + threadId),
      sql`(${chatStateLists.expiresAt} IS NULL OR ${chatStateLists.expiresAt} > now())`));
  await tx.execute(sql`UPDATE chat_state_cache SET expires_at = ${expiresAt} WHERE key_prefix = 'web' AND (expires_at IS NULL OR expires_at > now())
    AND (cache_key LIKE 'answered:%' OR cache_key LIKE 'uploads:%' OR cache_key LIKE 'sign-in-settled:%' OR cache_key LIKE 'prompt:%' OR cache_key LIKE 'goal-session:%')
    AND right(cache_key, ${threadId.length + 1}) = ${":" + threadId}`);
}

/** The subscription sweep pauses the provider only when no other handler still needs it. */
async function pauseGoalWatches(tx: Database, id: string) {
  await tx.update(eventHandler).set({ status: "paused" }).where(and(eq(eventHandler.reminderId, id), eq(eventHandler.status, "active")));
}

/** Everything that ends with a goal. `webThread` is its conversation, if it has one here. */
async function leaveGoal(tx: Database, goal: GoalRow, webThread?: string, question: QuestionOutcome | null = "withdrawn", completed = false) {
  const { id } = goal;
  if (completed) {
    await pauseGoalWatches(tx, id);
  } else {
    // The event subscription sweep reconciles sources that lost their last handler.
    await tx.delete(eventHandler).where(eq(eventHandler.reminderId, id));
    await tx.delete(chatStateCache).where(and(eq(chatStateCache.keyPrefix, planPrefix), eq(chatStateCache.cacheKey, id)));
  }
  // After the handler: a member who leaves takes both locks in this order too.
  await settleGoalQuestion(tx, goal, question);
  if (!webThread) return;
  await retainHistory(tx, webThread, false);
  await tx.delete(chatStateCache).where(offerOf(id));
  // The card of a check takes no answer now, so it no longer waits in Activity. A card for the owner's own message still works.
  const prompts = await tx.select({ value: chatStateCache.value }).from(chatStateCache)
    .where(and(eq(chatStateCache.keyPrefix, "web"), sql`cache_key LIKE 'prompt:%' AND right(cache_key, ${webThread.length + 1}) = ${":" + webThread}`));
  for (const prompt of prompts) {
    const { id: card, check } = JSON.parse(prompt.value) as { id?: string; check?: { sessionId: string } };
    if (check && card) await settleWaitingApproval(check.sessionId, card, "withdrawn", undefined, tx);
  }
}

// The board is rewritten by the agent. Only the steps accepted at start or handover describe the owner's request.

async function saveApprovedPlan(tx: Database, id: string, steps: string[]) {
  await tx.insert(chatStateCache).values({ keyPrefix: planPrefix, cacheKey: id, value: JSON.stringify(steps) });
}

/** The goal in this conversation, if any. Never substitute progress or a revised plan for a missing approval. */
export async function approvedGoal(actor: Creator, platform: "slack" | "web", threadId: string, id?: string) {
  const [row] = await db.select({ title: reminder.title, doneWhen: reminder.instruction, createdAt: reminder.createdAt,
    owner: sql<boolean>`${ownedBy(actor)}`, plan: chatStateCache.value }).from(reminder)
    .innerJoin(chat, eq(chat.id, reminder.chatId))
    .leftJoin(chatStateCache, and(eq(chatStateCache.keyPrefix, planPrefix), eq(chatStateCache.cacheKey, reminder.id)))
    .where(and(goalsOf(actor.organizationId), eq(chat.platform, platform), eq(chat.channelId, threadId), isUnfinished,
      id ? eq(reminder.id, id) : undefined));
  if (!row) return;
  if (!row.owner || !row.plan) return null;
  return { ...row, plan: JSON.parse(row.plan) as string[] };
}

const grantsKey = (actor: GoalActor, id: string) => `goal-grants:${id}:${actor.userId}:${actor.threadId}`;

/** A reviewed start in main chat creates a new session. Only its first wake can claim the grants. */
export async function claimGoalGrants(actor: GoalActor) {
  if (actor.app !== "web" || !actor.wakeId || parseWebThreadId(actor.threadId)?.memberId !== actor.memberId) return [];
  const [saved] = await db.delete(chatStateCache).where(and(eq(chatStateCache.keyPrefix, "web"),
    eq(chatStateCache.cacheKey, grantsKey(actor, actor.wakeId)), gt(chatStateCache.expiresAt, new Date()))).returning();
  return saved ? JSON.parse(saved.value) as string[] : [];
}

export async function startGoal(actor: GoalActor, input: {
  title: string; instruction: string; capMicros: bigint; plan: string[]; visibility?: "personal" | "org"; protectHistory?: boolean; transferGrants?: string[];
  /** The charge anchor of the turn that starts the goal and goes on to work on it. */
  turn?: string;
  /** Working time allowed after approval, or zero when unlimited. */
  turnMinutes?: number;
}) {
  const web = parseWebThreadId(actor.threadId);
  if (actor.wakeId || (actor.app === "web" ? !web?.conversation || web.memberId !== actor.memberId
    : !/^[DCG][A-Z0-9]+:\d+\.\d+$/.test(actor.threadId))) throw new Error("Start in a goal conversation or an internal Slack thread.");
  return transaction(async tx => {
    await membership(tx, actor, actor.teamId);
    const direct = actor.app === "web" || actor.threadId.startsWith("D");
    if (!direct) {
      // Serialize starts by installation. The per-chat unique index alone only covers a single speaker.
      await tx.select({ id: slackConnection.id }).from(slackConnection)
        .where(eq(slackConnection.organizationId, actor.organizationId)).for("update");
      if (await sharedThreadHasGoal(actor.organizationId, actor.threadId, tx)) throw new Error("This thread already has an unfinished goal.");
    }
    const target = await ensureChat({ organizationId: actor.organizationId, platform: actor.app, channelId: actor.threadId,
      chatType: direct ? "p2p" : "group", threadRootId: actor.memberId }, tx);
    if (actor.app === "web" && await tx.query.reminder.findFirst({
      where: { chatId: target.id, capMicros: { isNotNull: true } }, columns: { id: true },
    })) throw new Error("Start a new conversation for another goal.");
    const board: Board = { plan: input.plan.map(step => ({ step, done: false })), log: [], postTo: actor.postTo };
    // An interrupted approval may never settle. Save a fallback beyond its working window in this transaction.
    // Starts elsewhere need the check now. Both dispatchers must see the same whole-minute slot.
    const now = new Date(Math.floor(Date.now() / 60_000) * 60_000);
    const first = actor.app === "web" && !input.turn
      ? { localStart: now, nextRunAt: now }
      : slot(new Date(Date.now() + Math.max(60, (input.turnMinutes ?? 0) + 1) * 60_000));
    const [created] = await tx.insert(reminder).values({
      title: input.title, instruction: input.instruction, capMicros: input.capMicros, board,
      organizationId: actor.organizationId, createdByUserId: actor.userId, chatId: target.id,
      visibility: actor.app === "web" ? input.visibility ?? "personal" : direct ? "personal" : "org", kind: "once", timeZone: "UTC", contextMode: "conversation", ...first,
    }).onConflictDoNothing().returning();
    if (!created) throw new Error("This thread already has an unfinished goal.");
    if (actor.app === "web" && input.visibility === "org" && input.protectHistory) await beginGoalShare(tx, created, actor.threadId, null);
    await saveApprovedPlan(tx, created.id, input.plan);
    await saveStart(tx, actor.organizationId, created.id, input.turn);
    if (actor.app === "web") await retainHistory(tx, actor.threadId, true);
    if (actor.app === "web" && input.transferGrants?.length) {
      await tx.insert(chatStateCache).values({ keyPrefix: "web", cacheKey: grantsKey(actor, created.id),
        value: JSON.stringify(input.transferGrants), expiresAt: new Date(Date.now() + 86_400_000) });
    }
    return created;
  });
}

export class GoalThreadBusy extends Error {}

export function changeVisibleGoal(actor: Creator, id: string, change: CreatorChange, sync?: SubscriptionAction) {
  if (!["pause", "complete", "resume", "reopen", "stop", "cap", "visibility"].includes(change.action)) throw new Error("This goal change is unavailable.");
  return applyChange(actor, id, change, undefined, sync);
}

export function changeGoal(actor: GoalActor, id: string, change: GoalChange, sync?: SubscriptionAction) {
  return applyChange(actor, id, change, actor, sync);
}

function appendLog(board: Board, entry: string) {
  const text = entry.length > 500 ? entry.slice(0, 499) + "…" : entry;
  if (board.log.at(-1)?.text === text) return board.log;
  return [...board.log, { at: new Date().toISOString(), text }].slice(-50);
}

/** Reserve minute boundaries for scheduled checks. Events already have a turn, a resume queues one. */
export async function manualGoalOccurrence(tx: Database, reminderId: string, messageId?: string) {
  let at = Date.now();
  for (;;) {
    if (at % 60_000 === 0) at++;
    const [saved] = await tx.insert(reminderOccurrence).values({ reminderId, trigger: "manual", scheduledAt: new Date(at++),
      ...(messageId && { status: "executed", executedAt: new Date(), messageId }) })
      .onConflictDoNothing({ target: [reminderOccurrence.reminderId, reminderOccurrence.scheduledAt] }).returning();
    if (saved) return saved;
  }
}

const version = sql`${reminder.scheduleVersion} + 1`;
async function applyChange(actor: Creator, id: string, change: GoalChange, thread?: GoalActor, sync?: SubscriptionAction) {
  let watches: { sourceId: string }[] = [];
  const changed = await transaction(async tx => {
    const { role } = await membership(tx, actor, thread?.teamId);
    const [result] = await tx.select({ reminder, platform: chat.platform, threadId: chat.channelId, memberId: chat.threadRootId }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
      .where(and(scope(actor, thread, change.action === "cap" && role === "admin"), eq(reminder.id, id),
        change.action === "visibility" ? undefined : change.action === "reopen" ? inArray(reminder.status, ["paused", "completed"]) : isUnfinished)).for("update", { of: reminder });
    const row: GoalRow | undefined = result?.reminder;
    const finishingCheck = thread?.wakeId && row?.status === "paused" && row.board?.finishCurrentCheck === true;
    const owner = row?.createdByUserId === actor.userId && result.memberId === actor.memberId;
    if (!row || (!owner && !(role === "admin" && change.action === "cap")) ||
        (thread?.wakeId && ((!finishingCheck && row.status !== "active") || !["update", "check", "mailProgress", "finish", "pause"].includes(change.action)))) {
      throw new Error("This goal change is unavailable.");
    }
    // An earlier private turn may finish in its own chat, never on the now shared board.
    if (thread?.app === "web" && row.board?.shareId && thread.webShare !== row.board.shareId &&
        (row.visibility === "org" || await tx.$count(chatParticipant, eq(chatParticipant.chatId, row.chatId!)))) {
      throw new Error("The goal audience changed.");
    }
    const save = async (patch: Partial<typeof reminder.$inferInsert>) => {
      const [saved] = await tx.update(reminder).set({ ...patch, scheduleVersion: version }).where(eq(reminder.id, id)).returning();
      const previous: Board | null = row.board;
      const board: Board | null = saved.board;
      if (saved.status === "active" && row.status !== "active") {
        watches = await tx.select({ sourceId: eventHandler.sourceId }).from(eventHandler)
          .where(and(eq(eventHandler.reminderId, id), eq(eventHandler.status, "paused")));
      }
      return { ...saved, startedWaiting: !!board?.waitingSince && !previous?.waitingSince };
    };
    if (change.action === "visibility") {
      if (result.platform !== "web") throw new Error("Only web goals can be shared.");
      if (change.visibility === "org" && row.board?.shareId) await changeSharePeriod(tx, row, result.threadId, null, null);
      return save({ visibility: change.visibility, updatedAt: row.updatedAt });
    }
    if (change.action === "finish" || change.action === "stop") {
      // Someone's own words led Waka to finish. A check may have found the result without an answer.
      await leaveGoal(tx, row, result.platform === "web" ? result.threadId : undefined,
        change.action === "stop" ? "withdrawn" : thread?.wakeId ? null : "answered", change.action === "finish");
      if (change.action === "finish") {
        const previous: Board = row.board!;
        const board: Board = {
          gmailCheck: previous.gmailCheck, plan: change.plan ?? previous.plan, result: change.result, log: appendLog(previous, change.result), postTo: previous.postTo, takenFrom: previous.takenFrom, shareId: previous.shareId,
        };
        return save({ status: "completed", nextRunAt: null, board });
      }
      return save({ status: "cancelled", nextRunAt: null });
    }
    if (change.action === "pause" || change.action === "complete") {
      const complete = change.action === "complete";
      if (complete) {
        if (row.status === "paused") {
          const reason = row.board?.pausedFor;
          const legacyCap = !reason && billingEnabled() && await goalSpend(actor.organizationId, id, tx) >= row.capMicros!;
          if (reason !== "access" && reason !== "credits" && !legacyCap) throw new Error("This goal is already paused by its owner.");
        }
        await pauseGoalWatches(tx, id);
      }
      const board: Board = { ...row.board!, pausedFor: complete ? "complete" : "owner",
        finishCurrentCheck: complete && row.status === "active" ? true : undefined };
      return save({ status: "paused", nextRunAt: null, board });
    }
    if (change.action === "cap" || change.action === "resume" || change.action === "reopen") {
      const spent = billingEnabled() ? await goalSpend(actor.organizationId, id, tx) : BigInt(0);
      const capMicros = ("capMicros" in change ? change.capMicros : undefined) ?? row.capMicros!;
      if (capMicros <= spent) throw new Error("Choose a cap above the credits already spent.");
      const board: Board = { ...row.board!, pausedFor: undefined, finishCurrentCheck: undefined, result: undefined };
      if (change.action === "reopen") {
        if (row.status === "completed" && result.platform === "slack") {
          // Another speaker may have started a new goal in this thread since completion.
          await tx.select({ id: slackConnection.id }).from(slackConnection)
            .where(eq(slackConnection.organizationId, actor.organizationId)).for("update");
          if (await sharedThreadHasGoal(actor.organizationId, result.threadId, tx)) throw new GoalThreadBusy();
        }
        if (result.platform === "web") await retainHistory(tx, result.threadId, true);
        // Goals have one explicit deadline. After it passes use the normal hourly fallback, without a catch-up.
        const next = row.localStart && row.localStart > new Date() ? { nextRunAt: row.localStart } : slot(new Date(Date.now() + 3600_000));
        return save({ status: "active", capMicros, board, ...next });
      }
      const resume = owner && row.status === "paused" && (change.action === "resume" || spent >= row.capMicros!);
      // A normal resume replaces localStart. Keep a future mail deadline and queue just one catch-up instead.
      if (resume && board.gmailCheck && row.localStart && row.localStart > new Date()) {
        const pending = await tx.query.reminderOccurrence.findFirst({
          where: { reminderId: id, trigger: "manual", status: "pending" }, columns: { id: true },
        });
        if (!pending) await manualGoalOccurrence(tx, id);
        return save({ capMicros, board, status: "active", nextRunAt: row.localStart });
      }
      return save({ capMicros, ...(resume && { status: "active", board, ...slot() }) });
    }
    if (row.status !== "active" && !finishingCheck) throw new Error("Resume the goal first.");
    const schedule = (at: Date, currentBoard: Board, gmail = false) => {
      const next = slot(at);
      const scheduled = finishingCheck ? row.localStart : row.nextRunAt;
      if (change.action === "update" && next.nextRunAt.getTime() === scheduled?.getTime()) return save({ board: currentBoard });
      const board: Board = { ...currentBoard, gmailCheck: gmail ? true : undefined };
      return save({ ...next, ...(finishingCheck && { nextRunAt: null }), board });
    };
    if (change.action === "check") return schedule(change.at, row.board!, change.gmail);
    if (change.action === "mailProgress") {
      const previous = row.board!;
      return save({ board: { ...previous, progress: change.text, log: appendLog(previous, change.text) } });
    }
    if (change.action === "update") {
      const previous: Board = row.board!;
      const board: Board = {
        pausedFor: previous.pausedFor, finishCurrentCheck: previous.finishCurrentCheck, plan: change.plan ?? previous.plan, progress: change.progress, gmailCheck: previous.gmailCheck, waitingFor: change.waitingFor, approval: previous.approval,
        waitingSince: change.waitingFor || previous.approval ? previous.waitingSince ?? new Date().toISOString() : undefined,
        log: appendLog(previous, change.progress), postTo: previous.postTo, takenOver: previous.takenOver, takenFrom: previous.takenFrom, shareId: previous.shareId,
      };
      // A check can put an open question in other words. Nobody answered it then.
      if (change.waitingFor !== previous.waitingFor && !(thread?.wakeId && change.waitingFor)) await settleGoalQuestion(tx, row, "answered");
      return change.at ? schedule(change.at, board) : save({ board });
    }
    throw new Error("Unknown goal action.");
  });
  // A rejected change never touches a subscription. Keep the deadline even if reconnection fails.
  for (const { sourceId } of watches) await restoreGoalWatch(id, sourceId, sync);
  return changed;
}

/**
 * Record the card that waits for the creator in this thread, or clear it. Only the creator's own page shows it.
 * `ended`: how the question it replaces ended, null when that is not known.
 */
export async function setGoalApproval(actor: GoalActor, prompt: string | null, kind: "approval" | "question" = "approval", ended: QuestionOutcome | null = "answered") {
  return transaction(async tx => {
    const [item] = await tx.select({ row: reminder }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
      .where(and(scope(actor, actor), eq(reminder.createdByUserId, actor.userId), inArray(reminder.status, ["active", "paused"])))
      .for("update", { of: reminder });
    const board: Board | null = item?.row.board;
    const field = kind === "question" ? "waitingFor" : "approval";
    if (!board || (board[field] ?? null) === prompt) return;
    if (prompt && actor.app === "web" && board.shareId && actor.webShare !== board.shareId &&
        (item.row.visibility === "org" || await tx.$count(chatParticipant, eq(chatParticipant.chatId, item.row.chatId!)))) return;
    if (kind === "question") await settleGoalQuestion(tx, item.row, ended);
    const started = prompt && !board.waitingSince;
    board[field] = prompt?.slice(0, 500);
    board.waitingSince = board.approval || board.waitingFor ? board.waitingSince ?? new Date().toISOString() : undefined;
    await tx.update(reminder).set({ board }).where(eq(reminder.id, item.row.id));
    if (started) return item.row.id;
  });
}

export async function pauseGoal(organizationId: string, id: string,
  { cap, reason = "access" }: { cap?: bigint; reason?: "access" | "credits" } = {}, tx: Database = db) {
  // A late charge stops the last check without replacing the owner's completion or sending a second notice.
  const keepCompletion = reason === "credits" ? eq(reminder.status, "paused") : sql`false`;
  const stopped = sql`${reminder.board} - 'finishCurrentCheck'`;
  const [changed] = await tx.update(reminder).set({ status: "paused", nextRunAt: null,
    scheduleVersion: sql`case when ${keepCompletion} then ${reminder.scheduleVersion} else ${version} end`,
    board: sql`case when ${keepCompletion} then ${stopped} else jsonb_set(${stopped}, '{pausedFor}', to_jsonb(${reason}::text)) end` })
    .where(and(eq(reminder.organizationId, organizationId), eq(reminder.id, id),
      or(eq(reminder.status, "active"), and(eq(reminder.status, "paused"), sql`${reminder.board} ->> 'finishCurrentCheck' = 'true'`)),
      cap === undefined ? isNotNull(reminder.capMicros) : eq(reminder.capMicros, cap))).returning({ pausedFor: sql<string>`${reminder.board} ->> 'pausedFor'` });
  return changed?.pausedFor === reason;
}

const MAX_FAILED_WAKES = 6;

/** Error codes of the wakes that failed in a row just before this one, newest first. */
export async function goalFailures(id: string, segmentId: string) {
  const runs = await db.select({ status: message.status, error: message.error }).from(reminderOccurrence)
    .innerJoin(message, and(eq(message.turnId, reminderOccurrence.messageId), eq(message.role, "assistant")))
    .where(and(eq(reminderOccurrence.reminderId, id), ne(message.id, segmentId)))
    .orderBy(desc(message.createdAt), desc(message.id)).limit(MAX_FAILED_WAKES);
  const end = runs.findIndex(run => run.status !== "failed");
  return (end < 0 ? runs : runs.slice(0, end)).map(run => run.error);
}

/** The poll clears nextRunAt when it queues a check, before that check is claimed. Moving localStart then would drop it. */
const checkQueued = sql`(${reminder.nextRunAt} IS NULL AND EXISTS (SELECT 1 FROM ${reminderOccurrence}
  WHERE ${reminderOccurrence.reminderId} = ${reminder.id} AND ${reminderOccurrence.status} = 'pending' AND ${reminderOccurrence.scheduledAt} = ${reminder.localStart}))`;

/** Give an active goal without a next check one. `sooner` also brings a later check forward. No check moves back. */
export async function scheduleGoalCheck(organizationId: string, id: string, at: Date, sooner = true, fallback = false) {
  const next = slot(at);
  const [changed] = await db.update(reminder).set({ ...next, board: sql`${reminder.board} - 'gmailCheck'`, scheduleVersion: version })
    .where(and(eq(reminder.organizationId, organizationId), eq(reminder.id, id), isNotNull(reminder.capMicros),
      eq(reminder.status, "active"), sooner ? or(isNull(reminder.nextRunAt), gt(reminder.nextRunAt, next.nextRunAt)) : isNull(reminder.nextRunAt),
      fallback ? not(checkQueued) : undefined))
    .returning({ id: reminder.id });
  return !!changed;
}

/**
 * Give a goal without a next check one: in an hour, or later after each failure in a row, up to a day.
 * `missed`: a wake never ran, perhaps for an event that will not come again, so a later check moves up too.
 * A check that is already queued stays as it is.
 */
export async function ensureGoalCheck(organizationId: string, id: string, failures = 0, missed = false) {
  const hours = Math.min(2 ** failures, 24);
  const changed = await scheduleGoalCheck(organizationId, id, new Date(Date.now() + hours * 3600_000), missed, true);
  if (changed) console.warn(`Goal ${missed ? "missed a wake" : "had no next check"}. Scheduled one in ${hours} h.`);
}
