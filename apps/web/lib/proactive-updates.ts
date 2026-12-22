import { db, resolveTimeZone, tables, transaction } from "@waka/db";
import { wallClock, wallToInstant } from "@waka/db/reminder-schedule";
import { and, eq, isNull, lt, or, sql } from "drizzle-orm";

import { captureProductEvent } from "./analytics/product-server";
import { currentSubscriptionWhere } from "./billing/stripe";

/** The two system routines every team has. Their schedule and pause state are in `proactive_routine_state`. */
export const ROUTINE_KINDS = ["heartbeat", "workflow_discovery"] as const;
export type RoutineKind = (typeof ROUTINE_KINDS)[number];
export type RoutineState = typeof tables.proactiveRoutineState.$inferSelect;
type QuietPause = "quiet_small_workspace" | "quiet_free_84d";

const DAY_MS = 86_400_000;
const CHECK_IN_HOURS = [9, 15];
const DISCOVERY_HOUR = 10;
/** Business days before the first discovery, then after one, two, and three or more delivered proposals. */
const DISCOVERY_GAPS = [2, 5, 10, 20] as const;

export function isRoutineKind(value: unknown): value is RoutineKind {
  return typeof value === "string" && (ROUTINE_KINDS as readonly string[]).includes(value);
}

function isBusinessDay(date: Date) {
  return date.getUTCDay() !== 0 && date.getUTCDay() !== 6;
}

export function nextHeartbeatAt(now: Date, timeZone: string): Date {
  const { year, month, day } = wallClock(now, timeZone);
  for (const offset of [0, 1, 2, 3]) {
    const date = new Date(Date.UTC(year, month - 1, day + offset));
    if (!isBusinessDay(date)) continue;
    for (const hour of CHECK_IN_HOURS) {
      const at = wallToInstant({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour, minute: 0 }, timeZone);
      if (at > now) return at;
    }
  }
  throw new Error("No check-in time found");
}

function discoveryAfter(from: Date, businessDays: number, timeZone: string): Date {
  const { year, month, day } = wallClock(from, timeZone);
  const date = new Date(Date.UTC(year, month - 1, day));
  for (let left = businessDays; left > 0;) {
    date.setUTCDate(date.getUTCDate() + 1);
    if (isBusinessDay(date)) left--;
  }
  return wallToInstant({ year: date.getUTCFullYear(), month: date.getUTCMonth() + 1, day: date.getUTCDate(), hour: DISCOVERY_HOUR, minute: 0 }, timeZone);
}

/** Counted from the last run, or from the Slack installation. A date that has passed moves to the next business day. */
export function nextDiscoveryAt(since: Date, proposalCount: number, now: Date, timeZone: string): Date {
  const at = discoveryAfter(since, DISCOVERY_GAPS[Math.min(proposalCount, DISCOVERY_GAPS.length - 1)]!, timeZone);
  return at > now ? at : discoveryAfter(now, 1, timeZone);
}

export type QuietFacts = {
  now: Date;
  /** A paid plan, or a deployment without billing. The two free-plan rules do not apply. */
  paid: boolean;
  installedAt: Date;
  /** Null before the first recorded message. The state row's age then stands in for it. */
  lastActivityAt: Date | null;
  state: Pick<RoutineState, "createdAt" | "pausedAt">;
  /** Full members of the Slack workspace. Called only when the small-workspace rule could apply; null when unknown. */
  slackMembers: () => Promise<number | null>;
};

/** Whether a quiet team's routine runs, waits for the next message or pauses. */
export async function quietDecision({ now, paid, installedAt, lastActivityAt, state, slackMembers }: QuietFacts): Promise<
  "run" | "wait" | QuietPause
> {
  const quietSince = lastActivityAt ?? state.createdAt;
  const quietDays = (now.getTime() - quietSince.getTime()) / DAY_MS;
  // An admin who resumed during this quiet period has already answered the pause.
  const mayPause = !state.pausedAt || state.pausedAt < quietSince;
  if (mayPause && quietDays >= 3 && now.getTime() - installedAt.getTime() >= 4 * DAY_MS) {
    const members = await slackMembers();
    if (members !== null && members <= 2) return "quiet_small_workspace";
  }
  if (paid) return "run";
  if (mayPause && quietDays >= 84) return "quiet_free_84d";
  return quietDays >= 21 ? "wait" : "run";
}

/** A person wrote to Waka, or in a Slack channel Waka is in. Never call this for scheduled runs, events or billing rows. */
export async function recordHumanActivity(organizationId: string, at = new Date()): Promise<void> {
  const { organization, proactiveRoutineState: state } = tables;
  await db.update(organization).set({ lastHumanActivityAt: at }).where(and(
    eq(organization.id, organizationId), or(isNull(organization.lastHumanActivityAt), lt(organization.lastHumanActivityAt, at)),
  ));
  // Only the 84-day pause ends by itself. The schedule plans the next run.
  await db.update(state).set({ status: "active", pauseReason: null, nextEligibleAt: null })
    .where(and(eq(state.organizationId, organizationId), eq(state.pauseReason, "quiet_free_84d")));
}

/** Pause both routines of a quiet team. A manual pause stays as it is. */
export async function pauseQuietRoutines(organizationId: string, pauseReason: QuietPause, at: Date): Promise<void> {
  const { proactiveRoutineState: state } = tables;
  await db.update(state).set({ status: "paused", pauseReason, pausedAt: at, pausedByUserId: null, nextEligibleAt: null })
    .where(and(eq(state.organizationId, organizationId), eq(state.status, "active")));
}

export async function routineTeam(organizationId: string) {
  const team = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { id: true, name: true, timeZone: true, replyLanguage: true, workspaceInstructions: true, lastHumanActivityAt: true },
    with: {
      slackConnection: { columns: { id: true, slackTeamId: true, createdAt: true, createdById: true } },
      subscriptions: { where: currentSubscriptionWhere, columns: { id: true }, limit: 1 },
      proactiveRoutines: true,
    },
  });
  return team && { ...team, timeZone: resolveTimeZone(null, team.timeZone) };
}

export type RoutineTeam = NonNullable<Awaited<ReturnType<typeof routineTeam>>>;

export function plannedAt(kind: RoutineKind, state: Pick<RoutineState, "lastRunAt" | "proposalCount"> | undefined, team: Pick<RoutineTeam, "timeZone" | "slackConnection">, now: Date): Date | null {
  if (!team.slackConnection) return null;
  if (kind === "heartbeat") return nextHeartbeatAt(now, team.timeZone);
  return nextDiscoveryAt(state?.lastRunAt ?? team.slackConnection.createdAt, state?.proposalCount ?? 0, now, team.timeZone);
}

/** Pause or resume by an admin. Null when nothing changed. */
export async function setRoutinePaused(input: { organizationId: string; userId: string; source?: "agent"; kind: RoutineKind; paused: boolean; now?: Date }) {
  const { organizationId, userId, source, kind, paused, now = new Date() } = input;
  const { proactiveRoutineState: state } = tables;
  const team = await routineTeam(organizationId);
  if (!team) return null;
  const current = team.proactiveRoutines.find(row => row.kind === kind);
  const change = paused
    ? { status: "paused" as const, pauseReason: "manual" as const, pausedByUserId: userId, pausedAt: now, nextEligibleAt: null }
    // Moving pausedAt to the resume keeps the same quiet period from pausing it again.
    : { status: "active" as const, pauseReason: null, pausedByUserId: null, pausedAt: now, nextEligibleAt: plannedAt(kind, current, team, now) };
  const [row] = await transaction(async tx => {
    await tx.insert(state).values(ROUTINE_KINDS.map(each => ({ organizationId, kind: each }))).onConflictDoNothing();
    return tx.update(state).set(change).where(and(
      eq(state.organizationId, organizationId), eq(state.kind, kind),
      // Pausing a quietly paused routine makes the pause permanent.
      paused ? or(eq(state.status, "active"), sql`${state.pauseReason} <> 'manual'`) : eq(state.status, "paused"),
    )).returning();
  });
  if (row) {
    captureProductEvent("waka_system_routine_toggled", { orgId: organizationId, userId, source }, {
      routine: kind, action: paused ? "pause" : "resume", previous: current?.pauseReason ?? "none",
    });
  }
  return row ?? null;
}

/** Give teams with Slack their two rows, and plan the rows that have no next run. */
export async function planRoutines(now: Date, limit = 200): Promise<void> {
  const { proactiveRoutineState: state, slackConnection } = tables;
  const missing = await db.select({ organizationId: slackConnection.organizationId }).from(slackConnection).where(sql`(
    SELECT count(*) FROM ${state} WHERE ${state.organizationId} = ${slackConnection.organizationId}
  ) < ${ROUTINE_KINDS.length}`).limit(limit);
  if (missing.length) {
    await db.insert(state).values(missing.flatMap(({ organizationId }) => ROUTINE_KINDS.map(kind => ({ organizationId, kind }))))
      .onConflictDoNothing();
  }
  const unplanned = await db.select({ id: state.id, organizationId: state.organizationId, kind: state.kind }).from(state)
    .innerJoin(slackConnection, eq(slackConnection.organizationId, state.organizationId))
    .where(and(eq(state.status, "active"), isNull(state.nextEligibleAt))).limit(limit);
  for (const { id, organizationId, kind } of unplanned) {
    const team = await routineTeam(organizationId);
    const row = team?.proactiveRoutines.find(item => item.id === id);
    if (!team || !row) continue;
    await db.update(state).set({ nextEligibleAt: plannedAt(kind, row, team, now) })
      .where(and(eq(state.id, id), eq(state.status, "active"), isNull(state.nextEligibleAt)));
  }
}

export async function dueRoutines(now: Date, limit: number): Promise<RoutineState[]> {
  return db.query.proactiveRoutineState.findMany({
    where: { status: "active", nextEligibleAt: { lte: now } }, orderBy: { nextEligibleAt: "asc" }, limit,
  });
}

/**
 * Take a due run by moving its next time, so two overlapping ticks cannot both start it. An interrupted run is not
 * repeated: the routine continues at its next time. For discovery that is the next business day, until the run starts.
 */
export async function claimRoutine(row: RoutineState, next: Date | null): Promise<boolean> {
  const { proactiveRoutineState: state } = tables;
  const claimed = await db.update(state).set({ nextEligibleAt: next }).where(and(
    eq(state.id, row.id), eq(state.status, "active"), eq(state.nextEligibleAt, row.nextEligibleAt!),
  )).returning({ id: state.id });
  return claimed.length > 0;
}

export async function markRoutineStarted(id: string, at: Date, next: Date | null): Promise<void> {
  const { proactiveRoutineState: state } = tables;
  await db.update(state).set({ lastRunAt: at }).where(eq(state.id, id));
  // An admin may have paused the routine since the claim.
  await db.update(state).set({ nextEligibleAt: next }).where(and(eq(state.id, id), eq(state.status, "active")));
}

/** Record a delivery. A delivered proposal lengthens the wait before the next discovery. */
export async function markRoutineDelivered(row: RoutineState, timeZone: string, at: Date): Promise<void> {
  const { proactiveRoutineState: state } = tables;
  const proposalCount = row.kind === "workflow_discovery" ? row.proposalCount + 1 : row.proposalCount;
  await db.update(state).set({ lastDeliveredAt: at, proposalCount }).where(eq(state.id, row.id));
  if (row.kind !== "workflow_discovery") return;
  await db.update(state).set({ nextEligibleAt: nextDiscoveryAt(at, proposalCount, at, timeZone) })
    .where(and(eq(state.id, row.id), eq(state.status, "active")));
}
