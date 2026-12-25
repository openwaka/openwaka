import { and, desc, eq, gt, inArray, isNotNull, isNull, ne, notInArray, or, sql } from "drizzle-orm";
import { CHARGE_ROW_ID_PREFIX, ensureChat, parseWebThreadId } from "./chat";
import { db, transaction, type Database } from "./client";
import { billingEnabled, readCreditMarkup } from "./credits";
import { chat, chatParticipant, chatStateCache, chatStateLists, eventHandler, member, message, reminder, reminderOccurrence, slackConnection, user } from "./schema";

type Row = typeof reminder.$inferSelect;
/** `postTo`: the Teams place a goal was started in, as `teamsDestination` writes it. Every write of the board keeps it. */
type Board = NonNullable<Row["board"]> & { waitingSince?: string; postTo?: string };
export type GoalRow = Row & { board: Board | null };
type Creator = { organizationId: string; userId: string; memberId: string };
type Place = { app: "slack"; teamId: string; threadId: string; postTo?: never } | { app: "web"; threadId: string; teamId?: never; webAudience?: string; postTo?: string };
export type GoalActor = Creator & Place & { wakeId?: string; personalAccountsOnly?: boolean };
type CreatorChange = { action: "pause" | "stop" | "resume" } | { action: "cap"; capMicros: bigint }
  | { action: "visibility"; visibility: "personal" | "org" };
type GoalChange = CreatorChange
  | { action: "check"; at: Date }
  | { action: "update"; plan: Board["plan"]; progress: string; waitingFor?: string }
  | { action: "finish"; result: string; plan?: Board["plan"] };

// All charges, including child runs and late async settlements, use the submitting turn's
// content-free anchor. Round markup per charge, as in markedUpMicros. No interactive turns.
// A goal without charges is not in the map.
export async function goalSpends(organizationId: string, ids: string[], tx: Database = db) {
  if (!ids.length) return new Map<string, bigint>();
  const rows = await tx.execute<{ id: string; spent: string }>(sql`
    SELECT o."reminderId" AS id, COALESCE(SUM(round(m."costMicrosUsd" * ${readCreditMarkup()}::numeric)), 0)::text AS spent
    FROM reminder_occurrence o JOIN message m ON m."turnId" = ${CHARGE_ROW_ID_PREFIX} || o."messageId"
    WHERE o."reminderId" IN ${ids} AND m."organizationId" = ${organizationId} AND m.role = 'assistant'
    GROUP BY o."reminderId"
  `, "objects");
  return new Map(rows.map(({ id, spent }) => [id, BigInt(spent)]));
}

export async function goalSpend(organizationId: string, id: string, tx: Database = db) {
  return (await goalSpends(organizationId, [id], tx)).get(id) ?? BigInt(0);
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

// Team visibility alone grants no conversation access. Keep chat actions and notifications owner-only.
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
 * Who may see a goal's title and the report behind it: its owner, a person the owner added, the team for a web goal it can
 * see, and for a goal in a Slack channel whoever can open that channel. The list, the goal page and the team view all ask
 * here. `channels` are the ones Slack just confirmed for this member, so without an answer a title stays hidden.
 */
const maySeeTitle = (actor: Creator, channels: string[]) => or(ownedBy(actor),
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
  const query = () => db.select({ row: reminder, participant: chatParticipant.memberId, name: user.name, platform: chat.platform, threadId: chat.channelId, memberId: chat.threadRootId })
    .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId)).innerJoin(user, eq(user.id, reminder.createdByUserId))
    .leftJoin(chatParticipant, and(eq(chatParticipant.chatId, chat.id), eq(chatParticipant.memberId, actor.memberId)));
  const visible = and(goalsOf(actor.organizationId), maySeeTitle(actor, channels));
  if (id !== undefined) return query().where(and(visible, eq(reminder.id, id)));
  const [unfinished, finished] = await Promise.all([
    query().where(and(visible, isUnfinished)).orderBy(desc(reminder.createdAt), desc(reminder.id)),
    query().where(and(visible, inArray(reminder.status, ["completed", "cancelled"]))).orderBy(desc(reminder.updatedAt), desc(reminder.id)).limit(100),
  ]);
  return [...unfinished, ...finished];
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
  return transaction(async tx => {
    const { organizationId, userId } = actor;
    await membership(tx, actor);
    const [goal] = await tx.select({ chatId: chat.id, title: reminder.title, owner: user.name, platform: chat.platform })
      .from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId)).innerJoin(user, eq(user.id, reminder.createdByUserId))
      .where(and(scope(actor), eq(reminder.id, id))).for("update", { of: reminder });
    if (!goal) return { error: "not_found" } as const;
    if (goal.platform !== "web" || memberIds.includes(actor.memberId)) {
      return { error: "invalid_input" } as const;
    }
    const { chatId } = goal;
    const people = memberIds.length ? await tx.select({ memberId: member.id, email: user.email, locale: user.locale })
      .from(member).innerJoin(user, eq(user.id, member.userId))
      .where(and(eq(member.organizationId, organizationId), inArray(member.id, memberIds))) : [];
    if (people.length !== memberIds.length) return { error: "invalid_input" } as const;
    await tx.delete(chatParticipant).where(and(eq(chatParticipant.chatId, chatId),
      memberIds.length ? notInArray(chatParticipant.memberId, memberIds) : undefined));
    const added = people.length ? await tx.insert(chatParticipant)
      .values(memberIds.map(memberId => ({ organizationId, chatId, memberId, addedByUserId: userId })))
      .onConflictDoNothing().returning({ id: chatParticipant.memberId }) : [];
    return { owner: goal.owner, title: goal.title, recipients: people.filter(person => added.some(row => row.id === person.memberId)) };
  });
}

function slot(at = new Date(Date.now() + 60_000)) {
  if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) throw new Error("Choose a future check time.");
  const next = new Date(Math.ceil(at.getTime() / 60_000) * 60_000);
  return { localStart: next, nextRunAt: next };
}

/** Keep the SDK list while the goal is open, including pauses without a next check. */
async function retainHistory(tx: Database, threadId: string, open: boolean) {
  const expiresAt = open ? null : sql`now() + interval '90 days'`;
  await tx.update(chatStateLists).set({ expiresAt })
    .where(and(eq(chatStateLists.keyPrefix, "web"), eq(chatStateLists.listKey, "msg-history:" + threadId)));
  await tx.execute(sql`UPDATE chat_state_cache SET expires_at = ${expiresAt} WHERE key_prefix = 'web'
    AND (cache_key LIKE 'answered:%' OR cache_key LIKE 'uploads:%' OR cache_key LIKE 'sign-in-settled:%' OR cache_key LIKE 'prompt:%')
    AND right(cache_key, ${threadId.length + 1}) = ${":" + threadId}`);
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
  title: string; instruction: string; capMicros: bigint; plan: string[]; visibility?: "personal" | "org"; transferGrants?: string[];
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
    const [created] = await tx.insert(reminder).values({
      title: input.title, instruction: input.instruction, capMicros: input.capMicros, board,
      organizationId: actor.organizationId, createdByUserId: actor.userId, chatId: target.id,
      visibility: actor.app === "web" ? input.visibility ?? "personal" : direct ? "personal" : "org", kind: "once", timeZone: "UTC", contextMode: "conversation", ...slot(),
    }).onConflictDoNothing().returning();
    if (!created) throw new Error("This thread already has an unfinished goal.");
    if (actor.app === "web") await retainHistory(tx, actor.threadId, true);
    if (actor.app === "web" && input.transferGrants?.length) {
      await tx.insert(chatStateCache).values({ keyPrefix: "web", cacheKey: grantsKey(actor, created.id),
        value: JSON.stringify(input.transferGrants), expiresAt: new Date(Date.now() + 86_400_000) });
    }
    return created;
  });
}

export function changeVisibleGoal(actor: Creator, id: string, change: CreatorChange) {
  if (!["pause", "resume", "stop", "cap", "visibility"].includes(change.action)) throw new Error("This goal change is unavailable.");
  return applyChange(actor, id, change);
}

export function changeGoal(actor: GoalActor, id: string, change: GoalChange) {
  return applyChange(actor, id, change, actor);
}

function appendLog(board: Board, entry: string) {
  const text = entry.length > 500 ? entry.slice(0, 499) + "…" : entry;
  if (board.log.at(-1)?.text === text) return board.log;
  return [...board.log, { at: new Date().toISOString(), text }].slice(-50);
}

const version = sql`${reminder.scheduleVersion} + 1`;
async function applyChange(actor: Creator, id: string, change: GoalChange, thread?: GoalActor) {
  return transaction(async tx => {
    const { role } = await membership(tx, actor, thread?.teamId);
    const [result] = await tx.select({ reminder, platform: chat.platform, threadId: chat.channelId, memberId: chat.threadRootId }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
      .where(and(scope(actor, thread, change.action === "cap" && role === "admin"), eq(reminder.id, id),
        change.action === "visibility" ? undefined : inArray(reminder.status, ["active", "paused"]))).for("update", { of: reminder });
    const row = result?.reminder;
    const owner = row?.createdByUserId === actor.userId && result.memberId === actor.memberId;
    if (!row || (!owner && !(role === "admin" && change.action === "cap")) ||
        (thread?.wakeId && (row.status !== "active" || !["update", "check", "finish", "pause"].includes(change.action)))) {
      throw new Error("This goal change is unavailable.");
    }
    const save = async (patch: Partial<typeof reminder.$inferInsert>) => {
      const [saved] = await tx.update(reminder).set({ ...patch, scheduleVersion: version }).where(eq(reminder.id, id)).returning();
      const previous: Board | null = row.board;
      const board: Board | null = saved.board;
      return { ...saved, startedWaiting: !!board?.waitingSince && !previous?.waitingSince };
    };
    if (change.action === "visibility") {
      if (result.platform !== "web") throw new Error("Only web goals can be shared.");
      return save({ visibility: change.visibility, updatedAt: row.updatedAt });
    }
    if (change.action === "pause" || change.action === "finish" || change.action === "stop") {
      if (change.action !== "pause") {
        if (result.platform === "web") await retainHistory(tx, result.threadId, false);
        // The event subscription sweep reconciles sources that lost their last handler.
        await tx.delete(eventHandler).where(eq(eventHandler.reminderId, id));
      }
      if (change.action === "finish") {
        const previous: Board = row.board!;
        const board: Board = {
          plan: change.plan ?? previous.plan, result: change.result, log: appendLog(previous, change.result), postTo: previous.postTo,
        };
        return save({ status: "completed", nextRunAt: null, board });
      }
      return save({ status: change.action === "pause" ? "paused" : "cancelled", nextRunAt: null });
    }
    if (change.action === "cap" || change.action === "resume") {
      const spent = billingEnabled() ? await goalSpend(actor.organizationId, id, tx) : BigInt(0);
      const capMicros = change.action === "cap" ? change.capMicros : row.capMicros!;
      if (capMicros <= spent) throw new Error("Choose a cap above the credits already spent.");
      const resume = owner && row.status === "paused" && (change.action === "resume" || spent >= row.capMicros!);
      return save({ capMicros, ...(resume && { status: "active", ...slot() }) });
    }
    if (row.status !== "active") throw new Error("Resume the goal first.");
    if (change.action === "check") return save(slot(change.at));
    if (change.action === "update") {
      const previous: Board = row.board!;
      const board: Board = {
        plan: change.plan, progress: change.progress, waitingFor: change.waitingFor, approval: previous.approval,
        waitingSince: change.waitingFor || previous.approval ? previous.waitingSince ?? new Date().toISOString() : undefined,
        log: appendLog(previous, change.progress), postTo: previous.postTo,
      };
      return save({ board });
    }
    throw new Error("Unknown goal action.");
  });
}

/** Record the card that waits for the creator in this thread, or clear it. Only the creator's own page shows it. */
export async function setGoalApproval(actor: GoalActor, prompt: string | null, kind: "approval" | "question" = "approval") {
  return transaction(async tx => {
    const [item] = await tx.select({ row: reminder }).from(reminder).innerJoin(chat, eq(chat.id, reminder.chatId))
      .where(and(scope(actor, actor), eq(reminder.createdByUserId, actor.userId), inArray(reminder.status, ["active", "paused"])))
      .for("update", { of: reminder });
    const board: Board | null = item?.row.board;
    const field = kind === "question" ? "waitingFor" : "approval";
    if (!board || (board[field] ?? null) === prompt) return;
    const started = prompt && !board.waitingSince;
    board[field] = prompt?.slice(0, 500);
    board.waitingSince = board.approval || board.waitingFor ? board.waitingSince ?? new Date().toISOString() : undefined;
    await tx.update(reminder).set({ board }).where(eq(reminder.id, item.row.id));
    if (started) return item.row.id;
  });
}

export async function pauseGoal(organizationId: string, id: string, cap?: bigint, tx: Database = db) {
  const [changed] = await tx.update(reminder).set({ status: "paused", nextRunAt: null, scheduleVersion: version })
    .where(and(eq(reminder.organizationId, organizationId), eq(reminder.id, id), eq(reminder.status, "active"),
      cap === undefined ? isNotNull(reminder.capMicros) : eq(reminder.capMicros, cap))).returning({ id: reminder.id });
  return !!changed;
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

/** Give an active goal without a next check one. `sooner` also brings a later check forward. No check moves back. */
export async function scheduleGoalCheck(organizationId: string, id: string, at: Date, sooner = true) {
  const next = slot(at);
  const [changed] = await db.update(reminder).set({ ...next, scheduleVersion: version })
    .where(and(eq(reminder.organizationId, organizationId), eq(reminder.id, id), isNotNull(reminder.capMicros),
      eq(reminder.status, "active"), sooner ? or(isNull(reminder.nextRunAt), gt(reminder.nextRunAt, next.nextRunAt)) : isNull(reminder.nextRunAt)))
    .returning({ id: reminder.id });
  return !!changed;
}

/**
 * Give a goal without a next check one: in an hour, or later after each failure in a row, up to a day.
 * `missed`: a wake never ran, perhaps for an event that will not come again, so a later check moves up too.
 */
export async function ensureGoalCheck(organizationId: string, id: string, failures = 0, missed = false) {
  const hours = Math.min(2 ** failures, 24);
  const changed = await scheduleGoalCheck(organizationId, id, new Date(Date.now() + hours * 3600_000), missed);
  if (changed) console.warn(`Goal ${missed ? "missed a wake" : "had no next check"}. Scheduled one in ${hours} h.`);
}
