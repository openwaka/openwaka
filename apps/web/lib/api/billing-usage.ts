import { CHARGE_ROW_ID_PREFIX, GOOGLE_COMMENTS, TASK_SUMMARY_CHARGE_CHANNEL, UNATTRIBUTED_CHARGE_CHANNEL, db, memberTimeZone, parseWebThreadId, type Database } from "@waka/db";
import { readCreditMarkup, roundRatio } from "@waka/db/credits";
import { sql, type SQL } from "drizzle-orm";

import { captureProductEvent } from "../analytics/product-server";
import type { UsageRange } from "../billing-model";
import { conversationPath } from "../jobs";
import { modelDisplayName } from "../model-catalog";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const DAY_MS = 86_400_000;
const WEEK_MS = 7 * DAY_MS;

function markedUpCost() {
  return sql`ROUND(m."costMicrosUsd" * ${readCreditMarkup()}::numeric)`;
}

export async function readRunway(db: Database, organizationId: string, balance: bigint, now: Date) {
  const since = new Date(now.getTime() - WEEK_MS);
  const [row] = await db.execute<{ spent: string }>(sql`
    SELECT COALESCE(SUM(${markedUpCost()}), 0)::text AS spent
    FROM message m WHERE "organizationId" = ${organizationId} AND role = 'assistant'
      AND "createdAt" >= ${since.toISOString()} AND "createdAt" <= ${now.toISOString()} AND "costMicrosUsd" IS NOT NULL
  `, "objects");
  const spent = BigInt(row!.spent);
  if (spent === BigInt(0)) return { dailyMicros: "0", runOutAt: null };
  const runOutAt = now.getTime() + Number(balance * BigInt(WEEK_MS) / spent);
  return {
    dailyMicros: roundRatio(spent, BigInt(7)).toString(),
    runOutAt: new Date(Math.min(runOutAt, 8.64e15)).toISOString(),
  };
}

/** What the team got from its credits, in counts every admin may read. `people` sent the requests. */
export type WorkSummary = { requests: number; people: number; docs: number; automationRuns: number };

type Spend = { totalMicros: string; turnCount: number };
type MemberSpend = Spend & { userId: string | null; name: string; email: string | null };
/** One automation: a scheduled task or an event handler. Both IDs are null for all the personal ones the reader may not see. */
type TaskSpend = {
  reminderId: string | null; handlerId: string | null; title: string; visibility: "team" | "personal"; totalMicros: string; runCount: number;
};
/** `model` is null for paid data and for charges recorded before models were. */
type ModelSpend = Spend & { model: string | null; name: string | null };

/**
 * One conversation or automation on one UTC day. `private` is another member's direct chat or personal automation: it has
 * no title and no link. `href` is set only for what the reader can open.
 */
export type UsageActivity = Spend & {
  at: string;
  kind: "chat" | "task" | "summary" | "other";
  channel: string;
  chatType: "p2p" | "group";
  private: boolean;
  title: string | null;
  href: string | null;
};

export type UsageBreakdown = {
  range: UsageRange;
  effectiveRange: UsageRange;
  from: string;
  to: string;
  totals: Spend;
  scheduledRuns: number;
  /** UTC days with at least one run. */
  activeDays: number;
  daily: { date: string; totalMicros: string }[];
  byTask: TaskSpend[];
  byChannel: (Spend & { channel: string })[];
  byModel: ModelSpend[];
  /** The latest first, at most RECENT_ACTIVITY. */
  recentActivity: UsageActivity[];
} & (
  | { scope: "team"; byMember: MemberSpend[] }
  /** `whenYouWork`: runs the member started in the last 30 days, by hour of the day in `timeZone`. Only when asked for. */
  | { scope: "self"; whenYouWork?: { timeZone: string; hours: number[] } }
);

const RECENT_ACTIVITY = 30;

type Group = Spend & {
  kind: "total" | "day" | "member" | "task" | "channel" | "model";
  day: string;
  userId: string | null;
  name: string | null;
  email: string | null;
  channel: string;
  model: string | null;
  reminderId: string | null;
  handlerId: string | null;
  title: string | null;
  visibility: "org" | "personal" | null;
  scheduledRuns: number;
  activeDays: number;
};

type ActivityRow = Spend & {
  at: string;
  platform: string;
  channelId: string;
  chatType: string;
  mine: boolean;
  task: string | null;
  title: string | null;
  executionMode: string | null;
  visibility: "org" | "personal" | null;
};

type Period = { periodStart: Date | null; periodEnd: Date | null } | null;

type ReadOptions = {
  now?: Date;
  /** The reader's answer is visible to others, so personal automation titles are hidden from their owner too. */
  sharedRoom?: boolean;
  source?: "web" | "agent";
  /** Only the reader's own usage, also for an admin, with `whenYouWork`. */
  self?: boolean;
};

export async function readUsageBreakdown(
  actor: OrgActor, range: UsageRange, period: Period,
  { now = new Date(), sharedRoom = false, source = "web", self = false }: ReadOptions = {},
): Promise<UsageBreakdown> {
  const admin = !self && isOrgAdminRole(actor.role);
  const record = (outcome: "loaded" | "empty" | "failed") => captureProductEvent("waka_usage_read",
    { orgId: actor.organizationId, userId: actor.userId, source }, { range, scope: admin ? "team" : "self", outcome });
  try {
    const [usage, whenYouWork] = await Promise.all([
      aggregateUsage(actor, range, period, now, sharedRoom, admin), self ? readWorkingHours(actor, now) : undefined,
    ]);
    record(usage.totals.totalMicros === "0" ? "empty" : "loaded");
    return usage.scope === "self" && whenYouWork ? { ...usage, whenYouWork } : usage;
  } catch (error) {
    record("failed");
    throw error;
  }
}

/** Fewer requests and automation runs than this say little about what the credits bought. */
const MIN_WORK = 10;

/** What Waka did for the team since credits were last added. Null when it is too little to mention. */
export async function readWorkSummary(organizationId: string, now = new Date()): Promise<WorkSummary | null> {
  const added = await db.query.creditGrant.findFirst({ where: { organizationId }, columns: { createdAt: true }, orderBy: { createdAt: "desc", id: "desc" } });
  if (!added) return null;
  const reader = { organizationId, userId: "", role: "admin" } as OrgActor;
  const [work] = await db.execute<WorkSummary>(sql`
    WITH ${readableCharges(reader, added.createdAt, now, true, true)}
    SELECT COUNT(DISTINCT "turnId") FILTER (WHERE channel NOT IN ('scheduled', 'task_summary', 'other') AND NOT silent)::int AS requests,
      COUNT(DISTINCT author) FILTER (WHERE channel NOT IN ('scheduled', 'task_summary', 'other') AND NOT silent)::int AS people,
      COUNT(DISTINCT "turnId") FILTER (WHERE channel = 'scheduled')::int AS "automationRuns",
      (SELECT COUNT(*)::int FROM doc_version v JOIN doc d ON d.id = v."docId" WHERE d."organizationId" = ${organizationId}
        AND v.number = 1 AND v."createdAt" BETWEEN ${added.createdAt.toISOString()} AND ${now.toISOString()}) AS docs
    FROM charges
  `, "objects");
  return work && work.requests + work.automationRuns >= MIN_WORK ? work : null;
}

const utcDay = (now: Date) => Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());

/**
 * Every charge the reader may see, as the CTE `charges`. Both model and paid data IDs are opaque hashes. Sum every cost once,
 * counting the shared user anchor (not each step or data chunk) as one turn. Never infer a task by time.
 * `turnId` is null for a check that ran before any turn, so it counts as no request and no run.
 *
 * Scheduled tasks and event handlers follow the same rules. A goal's handler wakes its reminder, which has the charge.
 * Event runs start before their charges, so older ones are left out. The week covers a run that waited for an approval.
 * A person asks for each Google comment run, so those stay in their web chat.
 */
function readableCharges(actor: OrgActor, from: Date, now: Date, admin: boolean, sharedRoom: boolean) {
  const author = sql`COALESCE(m."createdByUserId", anchor."createdByUserId")`;
  const trigger = sql`CASE WHEN starts_with(anchor.id, ${CHARGE_ROW_ID_PREFIX})
    THEN substr(anchor.id, ${CHARGE_ROW_ID_PREFIX.length + 1}) ELSE anchor.id END`;
  return sql`charges AS (
      SELECT CASE WHEN m.error IS DISTINCT FROM 'no_turn' THEN m."turnId" END AS "turnId",
        m."createdAt" AS at, m."createdAt"::date AS day, m.model, m."chatId", ${markedUpCost()} AS cost,
        ${author} AS author, m.error IS NOT DISTINCT FROM 'no_reply' AS silent,
        CASE WHEN COALESCE(r.id, h.id) IS NOT NULL THEN 'scheduled'
             WHEN c."channelId" = ${TASK_SUMMARY_CHARGE_CHANNEL} THEN 'task_summary'
             WHEN c."channelId" = ${UNATTRIBUTED_CHARGE_CHANNEL} THEN 'other' ELSE c.platform END AS channel,
        COALESCE(r.visibility, h.visibility) AS visibility, COALESCE(r.id, h.id) AS activity_task,
        CASE WHEN COALESCE(r.visibility, h.visibility) = 'org'
          OR (NOT ${sharedRoom} AND COALESCE(r."createdByUserId", h."createdByUserId") = ${actor.userId}) THEN COALESCE(r.id, h.id) END AS task
      FROM message m
      JOIN message anchor ON anchor.id = m."turnId" AND anchor."organizationId" = m."organizationId"
      JOIN chat c ON c.id = m."chatId" AND c."organizationId" = m."organizationId"
      LEFT JOIN reminder_occurrence direct ON direct."messageId" = m.id
      LEFT JOIN reminder_occurrence run ON run."messageId" = ${trigger}
      LEFT JOIN reminder r ON r.id = COALESCE(direct."reminderId", run."reminderId") AND r."organizationId" = m."organizationId"
        ${admin ? sql`` : sql`AND r."createdByUserId" = ${actor.userId}`}
      LEFT JOIN (
        SELECT event."turnMessageId", handler.id, handler.visibility, handler."createdByUserId"
        FROM event_handler handler
        JOIN event_source source ON source.id = handler."sourceId" AND source."appTriggerId" IS DISTINCT FROM ${GOOGLE_COMMENTS}
        JOIN event_handler_run event ON event."handlerId" = handler.id
        WHERE handler."organizationId" = ${actor.organizationId} AND handler."reminderId" IS NULL AND handler."handlerType" = 'agent'
          AND event."createdAt" >= ${new Date(from.getTime() - WEEK_MS).toISOString()}
          ${admin ? sql`` : sql`AND handler."createdByUserId" = ${actor.userId}`}
      ) h ON h."turnMessageId" = ${trigger}
      WHERE m."organizationId" = ${actor.organizationId} AND m.role = 'assistant'
        AND m."createdAt" BETWEEN ${from.toISOString()} AND ${now.toISOString()} AND m."costMicrosUsd" IS NOT NULL
        ${admin ? sql`` : sql`AND ${author} = ${actor.userId}`}
    )`;
}

async function aggregateUsage(
  actor: OrgActor, range: UsageRange, period: Period,
  now: Date, sharedRoom: boolean, admin: boolean,
): Promise<UsageBreakdown> {
  const start = period?.periodStart;
  const current = start && start <= now && (!period.periodEnd || period.periodEnd > now);
  const effectiveRange = range === "cycle" && !current ? "30d" : range;
  // Fixed windows include today and the preceding N-1 UTC calendar days.
  const today = utcDay(now);
  const from = effectiveRange === "cycle" ? start! : new Date(today - (parseInt(effectiveRange, 10) - 1) * DAY_MS);
  const dates = new Map<string, string>();
  for (let day = Math.floor(from.getTime() / DAY_MS) * DAY_MS; day <= today; day += DAY_MS) {
    dates.set(new Date(day).toISOString().slice(0, 10), "0");
  }

  const charges = readableCharges(actor, from, now, admin, sharedRoom);
  const [rows, recentActivity] = await Promise.all([db.execute<Group>(sql`
    WITH ${charges}, grouped AS (
      SELECT CASE WHEN grouping(day) = 0 THEN 'day' WHEN grouping(channel) = 0 THEN 'channel'
             WHEN grouping(task) = 0 THEN 'task' WHEN grouping(model) = 0 THEN 'model'
             ${admin ? sql`WHEN grouping(author) = 0 THEN 'member'` : sql``}
             ELSE 'total' END AS kind,
        day, channel, task, visibility, model, ${admin ? sql`author` : sql`NULL::text`} AS "userId",
        COALESCE(SUM(cost), 0) AS total, COUNT(DISTINCT "turnId")::int AS "turnCount",
        COUNT(DISTINCT "turnId") FILTER (WHERE channel = 'scheduled')::int AS "scheduledRuns",
        COUNT(DISTINCT day) FILTER (WHERE "turnId" IS NOT NULL)::int AS "activeDays"
      FROM charges
      GROUP BY GROUPING SETS ((), (day), (channel), (model), (task, visibility) ${admin ? sql`, (author)` : sql``})
    )
    SELECT g.kind, g.day::text, g.channel, g.model, r.id AS "reminderId", h.id AS "handlerId", g.visibility,
      COALESCE(r.title, h.title) AS title, g."userId",
      ${admin ? sql`u.name, u.email` : sql`NULL AS name, NULL AS email`},
      g.total::text AS "totalMicros", g."turnCount", g."scheduledRuns", g."activeDays"
    FROM grouped g
    LEFT JOIN reminder r ON r.id = g.task AND r."organizationId" = ${actor.organizationId}
    LEFT JOIN event_handler h ON h.id = g.task AND h."organizationId" = ${actor.organizationId}
    ${admin ? sql`LEFT JOIN "user" u ON u.id = g."userId"` : sql``}
    ORDER BY g.total DESC, g."userId", g.task, g.channel, g.model
  `, "objects"), readRecentActivity(actor, charges, sharedRoom)]);

  const byMember: MemberSpend[] = [];
  const byTask: TaskSpend[] = [];
  const byChannel: UsageBreakdown["byChannel"] = [];
  const byModel: ModelSpend[] = [];
  let totals: Spend = { totalMicros: "0", turnCount: 0 };
  let scheduledRuns = 0;
  let activeDays = 0;
  for (const row of rows) {
    const { totalMicros, turnCount } = row;
    switch (row.kind) {
      case "total":
        totals = { totalMicros, turnCount };
        ({ scheduledRuns, activeDays } = row);
        break;
      case "day": dates.set(row.day, totalMicros); break;
      case "member":
        byMember.push({ userId: row.userId, name: row.name ?? "Unattributed usage", email: row.email, totalMicros, turnCount });
        break;
      case "task":
        if (row.visibility) byTask.push({
          reminderId: row.reminderId, handlerId: row.handlerId, title: row.title ?? "Private automations",
          visibility: row.visibility === "org" ? "team" : "personal", totalMicros, runCount: turnCount,
        });
        break;
      case "channel": byChannel.push({ channel: row.channel, totalMicros, turnCount }); break;
      case "model": byModel.push({ model: row.model, name: row.model && modelDisplayName(row.model), totalMicros, turnCount }); break;
    }
  }
  return {
    range, effectiveRange, from: from.toISOString(), to: now.toISOString(), totals, scheduledRuns, activeDays,
    byTask, byChannel, byModel, recentActivity,
    daily: Array.from(dates, ([date, totalMicros]) => ({ date, totalMicros })),
    ...(admin ? { scope: "team" as const, byMember } : { scope: "self" as const }),
  };
}

async function readRecentActivity(actor: OrgActor, charges: SQL, sharedRoom: boolean): Promise<UsageActivity[]> {
  const [rows, member] = await Promise.all([
    db.execute<ActivityRow>(sql`
      WITH ${charges}, recent AS (
        SELECT day, "chatId", task, visibility, author IS NOT DISTINCT FROM ${actor.userId} AS mine,
          max(at) AS last, SUM(cost) AS total, COUNT(DISTINCT "turnId")::int AS "turnCount"
        FROM charges GROUP BY 1, 2, 3, 4, 5, activity_task
        ORDER BY last DESC, total DESC, "chatId", task LIMIT ${RECENT_ACTIVITY}
      )
      SELECT to_char(a.last, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at, c.platform, c."channelId", c."chatType", a.mine, a.visibility,
        a.task, COALESCE(r.title, h.title) AS title, r."executionMode", a.total::text AS "totalMicros", a."turnCount"
      FROM recent a
      JOIN chat c ON c.id = a."chatId"
      LEFT JOIN reminder r ON r.id = a.task
      LEFT JOIN event_handler h ON h.id = a.task
      ORDER BY a.last DESC, a.total DESC, a."chatId", a.task
    `, "objects"),
    db.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true } }),
  ]);
  return rows.map(({ at, platform, channelId, mine, visibility, task, title, executionMode, totalMicros, turnCount, ...row }) => {
    const chatType = row.chatType === "group" ? "group" : "p2p";
    const spend = { at, channel: platform, chatType, totalMicros, turnCount } as const;
    if (visibility) {
      // An event handler has no execution mode and no page of its own.
      const href = task && executionMode === "turn" ? `/reminders/${encodeURIComponent(task)}` : null;
      return { ...spend, kind: "task", private: !task, title, href };
    }
    if (channelId === TASK_SUMMARY_CHARGE_CHANNEL) return { ...spend, kind: "summary", channel: "task_summary", private: false, title: null, href: "/reminders" };
    if (channelId === UNATTRIBUTED_CHARGE_CHANNEL) return { ...spend, kind: "other", private: false, title: null, href: null };
    const hidden = chatType === "p2p" && (!mine || sharedRoom);
    // The main chat and those about jobs have an address. A goal is found by its task.
    const thread = platform === "web" && parseWebThreadId(channelId);
    const open = !hidden && thread && member && thread.memberId === member.id && !thread.conversation;
    return { ...spend, kind: "chat", private: hidden, title: null, href: open ? conversationPath(channelId) : null };
  });
}

/** When the member starts work, over the last 30 days whatever the selected range. Automations start on their own. */
async function readWorkingHours(actor: OrgActor, now: Date) {
  const timeZone = await memberTimeZone(actor.organizationId, actor.userId);
  const from = new Date(utcDay(now) - 29 * DAY_MS);
  const rows = await db.execute<{ hour: number; runs: number }>(sql`
    WITH ${readableCharges(actor, from, now, false, false)}, started AS (
      SELECT extract(hour FROM min(at) AT TIME ZONE 'UTC' AT TIME ZONE ${timeZone})::int AS hour
      FROM charges WHERE channel NOT IN ('scheduled', 'task_summary', 'other') GROUP BY "turnId"
    )
    SELECT hour, count(*)::int AS runs FROM started GROUP BY hour
  `, "objects");
  const hours = Array<number>(24).fill(0);
  for (const { hour, runs } of rows) hours[hour] = runs;
  return { timeZone, hours };
}
