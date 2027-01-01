import { activitySince, approvalItemId, db, questionItemId, readImessageSettings, readWhatsappSettings, tables, transaction, type GoalRow } from "@waka/db";
import { destinationSelect } from "@waka/db/reminder-management";
import { and, eq, inArray, isNotNull, isNull, or, sql } from "drizzle-orm";

import { SLACK_VERIFICATION_MS } from "../../agent/lib/slack-channel-meta";
import { teamsChannelRooms } from "../../agent/lib/teams-rooms";
import { readTeamsDestination } from "../../agent/lib/teams-scheduled";
import { ACTIVITY_SOURCES, type ActivityChange, type ActivityChannel, type ActivityFeed, type ActivityItem, type ActivityPage, type ActivitySource } from "../activity";
import { isUnifiedGoalsEnabled } from "../feature-flags";
import { runPath } from "../run-link";
import { telegramBotUsername } from "../telegram-bot";
import { approvalChannel, listWaitingApprovals, type WaitingApproval } from "../waiting-approvals";
import { countOpenReceivedDocRequests } from "./doc-access-requests";
import { goalsWithQuestion, listGoalQuestions, slackChannelNames } from "./goals-api";
import type { OrgActor } from "./org-context";
import { listRunProblems, loadReminderRuns, type RunProblem } from "./reminders-api";

const item = tables.activityItem;
type Kept = typeof item.$inferSelect;
type NewItem = typeof item.$inferInsert;

const mine = (actor: OrgActor) => and(eq(item.organizationId, actor.organizationId), eq(item.userId, actor.userId));

/** These apps cannot link to one message, so the link opens the chat with Waka. */
export async function chatUrl(channel: ActivityChannel) {
  if (channel === "whatsapp") {
    const number = readWhatsappSettings()?.displayNumber;
    return number ? `https://wa.me/${number}` : null;
  }
  if (channel === "imessage") {
    const number = readImessageSettings()?.phoneNumber;
    return number ? `sms:${number}` : null;
  }
  if (channel !== "telegram") return null;
  const name = await telegramBotUsername().catch(() => null);
  return name ? `https://t.me/${name}` : null;
}

async function chatUrls(channels: ActivityChannel[]) {
  return new Map(await Promise.all([...new Set(channels)].map(async (channel) => [channel, await chatUrl(channel)] as const)));
}

function approvalItem({ channel, url, title, room }: Pick<WaitingApproval, "channel" | "url" | "title" | "room">, chats: Map<ActivityChannel, string | null>) {
  if (channel === "web" && url?.startsWith("/approvals/")) channel = "email";
  const link = url ?? (channel === "web" ? "/chat" : chats.get(channel) ?? null), inside = link?.startsWith("/");
  return { kind: "approval", source: channel, title, url: inside ? null : link, href: inside ? link : null, room, question: null, run: null } as const;
}

const questionItem = (goal: Pick<GoalRow, "id" | "title">, question: string) =>
  ({ kind: "question", source: "goal", title: goal.title, url: null, href: `/goals/${goal.id}`, question, run: null }) as const;

const runItem = ({ id, taskId, title, status, taskOutcome, reason }: Omit<RunProblem, "at" | "direct">, sentTo: string | null) =>
  ({ id, kind: "run", source: "task", title, url: null, href: runPath(taskId, id), room: null, question: null, run: { status, taskOutcome: taskOutcome ?? null, reason, sentTo } }) as const;

const GOAL_PATH_RE = /^\/goals\/([^/?#]+)$/;

function unifiedGoalChatHref(goalId: string) {
  return `/goals?chat=${encodeURIComponent(goalId)}&focus=waiting`;
}

/** What waits for this member and nobody else, also not for an admin. */
export async function getActivity(actor: OrgActor): Promise<ActivityFeed> {
  const { organizationId } = actor, problems = listRunProblems(actor);
  const unified = await isUnifiedGoalsEnabled(organizationId);
  const [cards, questions, runs, handled, slack, teams, openRequests] = await Promise.all([
    listWaitingApprovals(organizationId, actor.userId), listGoalQuestions(actor, { unified }), problems, handledSources(actor, problems),
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    countOpenReceivedDocRequests(actor),
  ]);
  const chats = await chatUrls(cards.map((card) => card.channel));

  // When unified-goals is on, web-initiated goal approval cards open in the right-side goal chat,
  // while Teams-initiated goals keep their `/goals/{id}` link so no existing capability is lost.
  let webGoalIds: Set<string> | null = null;
  if (unified) {
    const candidateIds = cards.flatMap((card) => {
      if (card.channel !== "web" || !card.url) return [];
      const match = GOAL_PATH_RE.exec(card.url);
      return match?.[1] ? [match[1]] : [];
    });
    if (candidateIds.length) {
      const rows = await db.query.reminder.findMany({
        where: { organizationId, id: { in: [...new Set(candidateIds)] } },
        columns: { id: true, board: true },
      });
      webGoalIds = new Set(
        rows
          .filter((row) => {
            const board = row.board as GoalRow["board"];
            return !(board?.postTo && readTeamsDestination(board.postTo));
          })
          .map((row) => row.id),
      );
    }
  }

  const open: Omit<ActivityItem, "unread" | "outcome">[] = [
    ...cards.map((card) => {
      const mapped = approvalItem(card, chats);
      if (unified && webGoalIds && card.channel === "web" && mapped.href) {
        const match = GOAL_PATH_RE.exec(mapped.href);
        if (match?.[1] && webGoalIds.has(match[1])) {
          return {
            id: approvalItemId(card.sessionId, card.interactionId),
            at: card.at,
            direct: card.direct,
            ...mapped,
            href: unifiedGoalChatHref(match[1]),
          };
        }
      }
      return { id: approvalItemId(card.sessionId, card.interactionId), at: card.at, direct: card.direct, ...mapped };
    }),
    ...questions.map(({ goal, direct, room, origin, slackUrl }) => {
      const base = questionItem(goal, goal.board!.waitingFor!);
      const routed = !unified
        ? base
        : origin === "slack" && slackUrl
          ? { ...base, url: slackUrl, href: null }
          : origin === "web"
            ? { ...base, url: null, href: unifiedGoalChatHref(goal.id) }
            : base;
      return { id: questionItemId(goal), at: goal.board?.waitingSince ?? null, direct, room, ...routed };
    }),
    ...runs.filter(({ id }) => !cards.some(({ run }) => run === id)).map((run) => ({ at: run.at, direct: run.direct, ...runItem(run, null) })),
  ];
  const kept = await keptItems(actor, open.map(({ id }) => id));
  const waiting = open.filter(({ id }) => kept.get(id)?.outcome !== "dismissed")
    .map((each): ActivityItem => ({ ...each, unread: !kept.get(each.id)?.seenAt, outcome: null }))
    .sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""));
  const sources = new Set([...handled, ...waiting.map((each) => each.source)]);
  return {
    waiting, connected: [...slack ? ["slack" as const] : [], ...teams ? ["teams" as const] : []],
    sources: ACTIVITY_SOURCES.filter((source) => sources.has(source)),
    openRequests,
  };
}

/** What the member did with these items, by public ID. */
async function keptItems(actor: OrgActor, ids: string[]) {
  const rows = ids.length ? await db.select().from(item).where(and(mine(actor), or(inArray(item.id, ids), inArray(item.occurrenceId, ids)))) : [];
  return new Map(rows.map((row) => [row.occurrenceId ?? row.id, row]));
}

const PAGE = 30;
/** Results from before this many days are not news, so the history does not start out full of new ones. */
const NEW_RESULT_DAYS = 7;

const cursorOf = ({ at, id }: { at: Date; id: string }) => at.toISOString() + "_" + id;
export const ACTIVITY_CURSOR = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z_[\w-]{1,100}$/;

/**
 * IDs of handled items, newest first. Runs are read from the task's own history: `activity_item` has only those the member
 * opened, dismissed or removed. The database merges both, so no page skips or repeats an item, also within one millisecond.
 */
async function handledIds(actor: OrgActor, { source, before, limit, problems }: { source: ActivitySource | null; before: string | null; limit: number; problems?: Promise<RunProblem[]> }) {
  const since = activitySince().toISOString();
  const [beforeAt, beforeId] = before ? [before.slice(0, 24), before.slice(25)] : [];
  const older = (at: ReturnType<typeof sql>, id: ReturnType<typeof sql>) => before ? sql`AND (${at}, ${id}) < (${beforeAt}::timestamp, ${beforeId})` : sql``;
  const kind = source === "goal" ? sql`AND a.kind = 'question'` : source === "task" ? sql`AND a.kind = 'run'` : source ? sql`AND ${approvalChannel(sql`a.channel`, sql`a.url`)} = ${source}` : sql``;
  const kept = sql`(SELECT COALESCE(a."occurrenceId", a.id) AS id, a.at FROM activity_item a
    WHERE a."organizationId" = ${actor.organizationId} AND a."userId" = ${actor.userId} AND a."removedAt" IS NULL AND a.at > ${since}::timestamp
      ${kind} ${older(sql`a.at`, sql`COALESCE(a."occurrenceId", a.id)`)}
    ORDER BY 2 DESC, 1 DESC LIMIT ${limit})`;
  if (source && source !== "task") return db.execute<{ id: string; at: Date }>(kept, "objects");
  const waiting = (await (problems ?? listRunProblems(actor))).map((run) => run.id);
  const at = sql`COALESCE(o."executedAt", o."scheduledAt")`;
  // A run in progress has no result yet: it is queued, at work (Eve reports only its end) or asks whether to continue.
  const runs = sql`(SELECT o.id, ${at} AS at FROM reminder r JOIN reminder_occurrence o ON o."reminderId" = r.id
      LEFT JOIN activity_item a ON a."occurrenceId" = o.id AND a."organizationId" = r."organizationId" AND a."userId" = r."createdByUserId"
    WHERE r."organizationId" = ${actor.organizationId} AND r."createdByUserId" = ${actor.userId} AND r."capMicros" IS NULL AND r."executionMode" = 'turn'
      AND o.status NOT IN ('pending', 'skipped') AND ${at} > ${since}::timestamp AND a.outcome IS NULL AND a."removedAt" IS NULL
      AND o.id <> ALL(${sql.param(waiting)}::text[])
      AND NOT (${at} > ${new Date(Date.now() - 3600_000).toISOString()}::timestamp AND EXISTS (SELECT 1 FROM message m
        WHERE m."turnId" = o."messageId" AND m.role = 'assistant' AND m.status IN ('running', 'unknown') AND m.error IS NULL))
      AND o.id NOT IN (SELECT COALESCE(c.value::jsonb #>> '{auth,attributes,scheduledOccurrenceId}', '') FROM chat_state_cache c WHERE c.key_prefix = 'scheduled-budget')
      ${older(at, sql`o.id`)}
    ORDER BY 2 DESC, 1 DESC LIMIT ${limit})`;
  return db.execute<{ id: string; at: Date }>(sql`${kept} UNION ALL ${runs} ORDER BY 2 DESC, 1 DESC LIMIT ${limit}`, "objects");
}

async function handledSources(actor: OrgActor, problems: Promise<RunProblem[]>): Promise<ActivitySource[]> {
  const [rows, runs] = await Promise.all([
    db.selectDistinct({ kind: item.kind, channel: approvalChannel(item.channel, item.url) }).from(item).where(and(mine(actor), isNotNull(item.outcome), isNull(item.removedAt))),
    handledIds(actor, { source: "task", before: null, limit: 1, problems }),
  ]);
  return [...rows.flatMap(({ kind, channel }) => kind === "question" ? "goal" as const : channel ?? []), ...runs.length ? ["task" as const] : []];
}

/** The rooms these runs posted in as their apps write them, by the ID of their chat. */
async function roomNames(organizationId: string, chats: { id: string; platform: string; channelId: string; chatType: string }[]) {
  const rooms = chats.filter((chat) => chat.chatType === "group");
  const teams = rooms.filter((chat) => chat.platform === "teams");
  const slack = rooms.flatMap((chat) => {
    const channel = chat.platform === "slack" && /^[CG][A-Z0-9]+/.exec(chat.channelId)?.[0];
    return channel ? [{ id: chat.id, channel }] : [];
  });
  const [channels, teamsRooms] = await Promise.all([
    slack.length ? slackChannelNames(organizationId, slack.map(({ channel }) => channel)) : null,
    teams.length ? teamsChannelRooms(organizationId, AbortSignal.timeout(SLACK_VERIFICATION_MS)).catch(() => []) : [],
  ]);
  return new Map([
    ...slack.map(({ id, channel }) => { const name = channels!.get(channel); return [id, name ? "#" + name : null] as const; }),
    ...teams.map((chat) => [chat.id, teamsRooms.find(({ id }) => id === readTeamsDestination(chat.channelId)?.room)?.name ?? null] as const),
  ]);
}

/** Where a run posted, never what: the text of a private result stays in its chat. */
async function handledRuns(actor: OrgActor, ids: string[]) {
  if (!ids.length) return new Map<string, Pick<ActivityItem, "direct"> & ReturnType<typeof runItem>>();
  const rows = await db.query.reminderOccurrence.findMany({
    where: { id: { in: ids }, reminder: { organizationId: actor.organizationId, createdByUserId: actor.userId } }, columns: { id: true },
    with: {
      reminder: { columns: { id: true, title: true, chatId: true }, with: { chat: { columns: destinationSelect } } },
      message: { columns: { id: true }, with: { chat: { columns: destinationSelect } } },
    },
  });
  const tasks = new Map(rows.map(({ reminder }) => [reminder.id, reminder]));
  const { runs } = await loadReminderRuns([...tasks.values()], 0, ids);
  const views = new Map([...runs.values()].flat().map((view) => [view.id, view]));
  const sent = rows.flatMap(({ id, message }) => views.get(id)?.status === "delivered" && message ? [[id, message.chat] as const] : []);
  const chats = new Map(sent), names = await roomNames(actor.organizationId, [...new Map(sent.map(([, chat]) => [chat.id, chat])).values()]);
  return new Map(rows.flatMap(({ id, reminder }) => {
    const view = views.get(id), chat = chats.get(id);
    return view ? [[id, { ...runItem({ ...view, taskId: reminder.id, title: reminder.title }, chat ? names.get(chat.id) ?? null : null), direct: chat?.chatType === "p2p" }] as const] : [];
  }));
}

/** The member's handled items, newest first. */
export async function getActivityHistory(actor: OrgActor, { source = null, before = null }: { source?: ActivitySource | null; before?: string | null } = {}): Promise<ActivityPage> {
  const found = await handledIds(actor, { source, before, limit: PAGE + 1 }), page = found.slice(0, PAGE);
  const kept = await keptItems(actor, page.map(({ id }) => id));
  const goalIds = [...kept.values()].flatMap((row) => row.reminderId ?? []);
  const [runs, chats, goals] = await Promise.all([
    handledRuns(actor, page.flatMap(({ id }) => (kept.get(id)?.kind ?? "run") === "run" ? [id] : [])),
    chatUrls([...kept.values()].flatMap((row) => row.channel ?? [])),
    goalIds.length ? db.query.reminder.findMany({ where: { id: { in: goalIds } }, columns: { id: true, title: true } }) : [],
  ]);
  const newest = Date.now() - NEW_RESULT_DAYS * 86_400_000;
  return {
    items: page.flatMap(({ id, at }): ActivityItem[] => {
      const row = kept.get(id), run = runs.get(id), time = at.toISOString();
      if (run) {
        // A run that had nothing to say left no result to look at.
        const silent = run.run.status === "completed" && (run.run.taskOutcome ?? "completed") === "completed";
        return [{ ...run, at: time, outcome: row?.outcome ?? "done", unread: !row && !silent && at.getTime() > newest }];
      }
      if (!row?.outcome) return [];
      const goal = goals.find((each) => each.id === row.reminderId);
      const shown = goal ? { room: null, ...questionItem(goal, row.title!) } : row.channel ? approvalItem({ ...row, channel: row.channel, title: row.title! }, chats) : null;
      // The member gave every other outcome themselves. What ran out may be news to them.
      return shown ? [{ id, at: time, direct: false, ...shown, outcome: row.outcome, unread: row.outcome === "expired" && !row.seenAt && Boolean(shown.url ?? shown.href) }] : [];
    }),
    next: found.length > PAGE ? cursorOf(page.at(-1)!) : null,
  };
}

/** One of the member's own items, looked up again so that an ID from elsewhere finds nothing. `open`: it still waits. */
async function findItem(actor: OrgActor, id: string): Promise<{ row?: Kept; values?: Pick<NewItem, "id" | "kind" | "title" | "channel" | "room" | "url" | "reminderId" | "occurrenceId">; open: boolean } | null> {
  const row = (await keptItems(actor, [id])).get(id);
  if (!row || row.kind === "run") {
    const run = await db.query.reminderOccurrence.findFirst({
      where: { id, status: { notIn: ["pending", "skipped"] }, reminder: { organizationId: actor.organizationId, createdByUserId: actor.userId, capMicros: { isNull: true }, executionMode: "turn" } }, columns: { id: true },
    });
    if (run) return { row, values: { kind: "run", occurrenceId: id }, open: (await listRunProblems(actor)).some((each) => each.id === id) };
  }
  if (!row || row.kind === "approval") {
    const card = (await listWaitingApprovals(actor.organizationId, actor.userId)).find((each) => approvalItemId(each.sessionId, each.interactionId) === id);
    if (card) return { row, values: { id, kind: "approval", title: card.title, channel: card.channel === "email" ? "web" : card.channel, room: card.room, url: card.url }, open: true };
  }
  if (!row || row.kind === "question") {
    const goal = (await goalsWithQuestion(actor)).find((each) => questionItemId(each) === id);
    if (goal) return { row, values: { id, kind: "question", title: goal.board!.waitingFor, reminderId: goal.id }, open: true };
  }
  return row ? { row, open: false } : null;
}

/**
 * Marks one of the member's own items as opened, dismisses it while it waits, removes it once it is handled, or takes the
 * last of these back. A change that does not fit the item any more does nothing, so repeating one is safe. False when it
 * is not theirs.
 */
export async function changeActivityItem(actor: OrgActor, id: string, change: ActivityChange): Promise<boolean> {
  const found = await findItem(actor, id);
  if (!found) return false;
  const { row, values, open } = found, now = new Date();
  if (change === "undo") {
    if (row) await undo(actor, row.id, Boolean(values));
    return true;
  }
  if (change === "dismiss" ? !open : change === "remove" && open && !row?.outcome) return true;
  const [patch, fits] = change === "seen" ? [{ seenAt: now }, isNull(item.seenAt)] as const
    : change === "dismiss" ? [{ outcome: "dismissed" as const, at: now }, isNull(item.outcome)] as const
    : [{ removedAt: now }, isNull(item.removedAt)] as const;
  const guard = and(mine(actor), fits);
  if (!values) await db.update(item).set(patch).where(and(eq(item.id, id), guard));
  else await db.insert(item).values({ ...values, ...patch, organizationId: actor.organizationId, userId: actor.userId })
    .onConflictDoUpdate({ target: values.occurrenceId ? item.occurrenceId : item.id, set: patch, setWhere: guard });
  return true;
}

/** Removing comes last, so it is taken back first. `waits`: the request can be listed again. */
async function undo(actor: OrgActor, rowId: string, waits: boolean) {
  await transaction(async (tx) => {
    const own = and(mine(actor), eq(item.id, rowId));
    const [row] = await tx.select().from(item).where(own).for("update");
    const patch = row?.removedAt ? { removedAt: null } : row?.outcome === "dismissed" && waits ? { outcome: null, at: null } : null;
    if (!patch) return;
    const next = { ...row, ...patch };
    if (next.outcome || next.seenAt || next.removedAt) await tx.update(item).set(patch).where(own);
    else await tx.delete(item).where(own);
  });
}
