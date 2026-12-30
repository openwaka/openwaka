"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { ChevronLeft, ChevronRight, Clock, Mail, Search, Zap } from "lucide-react";
import { cn } from "cn";

import { useNow } from "@/components/goal-parts";
import { PageLoadError } from "@/components/page-header";
import { runStatusKey, useReminderCopy } from "@/components/reminder-parts";
import { SystemRoutinesView } from "@/components/system-routines-view";
import { Skeleton } from "@/components/ui/skeleton";
import { GoalCheckCardModal, OneTimeReminderCardModal } from "@/components/unified-goal-modals";
import { useEventTriggerLabel, useTeamBalanceState, useWaitingText } from "@/components/unified-goal-shared";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useGoals } from "@/hooks/use-goals";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { describeSchedule } from "@/lib/api/reminder-view-model";
import { errorCopyKey } from "@/lib/error-copy";
import { eventItems, sourceState } from "@/lib/event-view-model";
import { plain, soon } from "@/lib/goal-days";
import { useLocale } from "@/lib/i18n";
import { loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { useDemo } from "@/lib/state";
import {
  buildAutomationsOverview,
  filterOverviewRows,
  overviewGoalFallbackResultKey,
  resolveCreditsPauseKind,
  resolveTaskPauseState,
  type OverviewRow,
} from "@/lib/unified-goals";

export function AutomationsOverview() {
  return (
    <React.Suspense fallback={<OverviewSkeleton />}>
      <AutomationsOverviewContent />
    </React.Suspense>
  );
}

function AutomationsOverviewContent() {
  const { t, locale } = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const { orgId } = useWorkbenchOrg();
  const { state, dataSource, syncError, reloadWorkbench } = useDemo();
  const { formatAt, lastRunProblem } = useReminderCopy();
  const triggerLabel = useEventTriggerLabel();
  const waitingText = useWaitingText();
  const viewerZone = useMemberTimeZone();
  const now = useNow();

  const goalsQuery = useGoals();
  const eventList = useOrgResource(orgId ? orgResources.eventHandlers(orgId) : null);
  const teamBalance = useTeamBalanceState();

  const [query, setQuery] = React.useState("");
  const [stoppedOpen, setStoppedOpen] = React.useState(false);
  const [openGoalCheckId, setOpenGoalCheckId] = React.useState<string | null>(null);
  const lastRowRef = React.useRef<HTMLElement | null>(null);

  const openTaskId = searchParams.get("task");
  const openRunId = searchParams.get("run");

  const rawEvents = React.useMemo(() => eventItems(eventList.data), [eventList.data]);
  const overview = React.useMemo(
    () =>
      buildAutomationsOverview({
        goals: goalsQuery.data?.goals ?? [],
        reminders: state.reminders,
        events: rawEvents,
      }),
    [goalsQuery.data?.goals, state.reminders, rawEvents],
  );

  const searching = query.trim().length > 0;
  const runningRows = React.useMemo(() => filterOverviewRows(overview.running, query), [overview.running, query]);
  const stoppedRows = React.useMemo(() => filterOverviewRows(overview.stopped, query), [overview.stopped, query]);
  const showStopped = stoppedOpen || searching;

  const loading = dataSource !== "live" && !syncError && !eventList.data && !eventList.error;

  const openRow = (row: OverviewRow, trigger: HTMLElement | null) => {
    lastRowRef.current = trigger;
    if (row.kind === "schedule" || row.kind === "event") {
      // Single-task recurring goals open directly in the unified Goals modal (O2).
      router.push(`/goals?task=${encodeURIComponent(row.id)}`);
      return;
    }
    if (row.kind === "once") {
      // One-time reminders open their card over the overview so they can be inspected or cancelled (O3).
      router.push(`/reminders?task=${encodeURIComponent(row.id)}`, { scroll: false });
      return;
    }
    if (row.kind === "goal-check" && row.goalId) {
      setOpenGoalCheckId(row.goalId);
    }
  };

  const closeOnceCard = () => {
    router.replace("/reminders", { scroll: false });
    window.requestAnimationFrame(() => lastRowRef.current?.focus());
  };

  const closeGoalCheckCard = () => {
    setOpenGoalCheckId(null);
    window.requestAnimationFrame(() => lastRowRef.current?.focus());
  };

  const describeWhen = (row: OverviewRow): string => {
    if (!row.running) {
      if (row.stoppedReason === "paused") return t("remindersStatusPaused");
      if (row.stoppedReason === "goal_completed") return t("unifiedGoalsOverviewGoalDone");
      return t("remindersStatusCompleted");
    }
    if (row.reminder) return describeSchedule(row.reminder.schedule, locale);
    if (row.event) return triggerLabel(row.event.source);
    if (row.goal?.nextCheckAt) return soon(row.goal.nextCheckAt, now, viewerZone, locale);
    return "";
  };

  const describeResult = (row: OverviewRow): { text: string; time: string | null; isError: boolean; isWarning?: boolean } => {
    if (row.reminder) {
      const taskState = resolveTaskPauseState({ kind: "reminder", reminder: row.reminder });
      const last = row.reminder.simulationHistory[0];
      const time = last?.runAt ? formatAt(last.runAt, row.reminder.timeZone) : null;
      if (taskState.systemPause && taskState.waiting) {
        return { text: waitingText(taskState.waiting), time, isError: true };
      }
      const problem = lastRunProblem(row.reminder);
      if (problem) return { text: problem, time, isError: true };
      if (row.kind === "once" && !last) return { text: t("unifiedGoalsOverviewNotDue"), time: null, isError: false };
      if (!last) return { text: t("unifiedGoalsNoRunsYet"), time: null, isError: false };
      const summary = last.messages[0] ? plain(last.messages[0]) : t(runStatusKey(last.status));
      return { text: summary, time, isError: false };
    }
    if (row.event) {
      const taskState = resolveTaskPauseState({ kind: "event", event: row.event });
      const { problem } = sourceState(row.event.source);
      const time = row.event.lastRunAt ? formatAt(row.event.lastRunAt, viewerZone) : null;
      if (problem) return { text: t(problem), time, isError: true };
      if (taskState.systemPause === "event_failures" && taskState.waiting) {
        return { text: waitingText(taskState.waiting), time, isError: true };
      }
      if (row.event.lastError) return { text: row.event.lastError, time, isError: true };
      if (!row.event.lastRunAt) return { text: t("unifiedGoalsNoRunsYet"), time: null, isError: false };
      const summary = row.event.lastRun?.output
        ? plain(row.event.lastRun.output)
        : row.event.lastRun?.status === "skipped"
          ? t("eventNothingToSend")
          : t("remindersRunStatusCompleted");
      return { text: summary, time, isError: false };
    }
    if (row.goal) {
      if (row.goal.takeOver === "left") return { text: t("unifiedGoalsWaitTakeover"), time: null, isError: true };
      if (row.goal.takeOver === "returned") return { text: t("unifiedGoalsWaitTakeoverReturned"), time: null, isError: true };
      if (row.goal.pausedFor === "access") return { text: t("unifiedGoalsWaitReconnect"), time: null, isError: true };
      const creditKind = resolveCreditsPauseKind(row.goal, teamBalance);
      if (creditKind === "credits") return { text: t("unifiedGoalsWaitCredits"), time: null, isError: true };
      if (creditKind === "team_credits") return { text: t("unifiedGoalsWaitTeamCredits"), time: null, isError: true };
      if (creditKind === "team_credits_ready") {
        return {
          text: row.goal.mine
            ? t("unifiedGoalsWaitTeamCreditsReady")
            : t("unifiedGoalsWaitColleagueTeamCreditsReady", { name: row.goal.owner.name }),
          time: null,
          isError: false,
          isWarning: row.goal.mine,
        };
      }
      if (row.goal.pausedFor === "credits") return { text: "", time: null, isError: false };
      const summary = row.goal.progress
        ? plain(row.goal.progress)
        : t(overviewGoalFallbackResultKey(row.goal));
      const time = row.goal.endedAt ? formatAt(row.goal.endedAt, viewerZone) : null;
      return { text: summary, time, isError: false };
    }
    return { text: "—", time: null, isError: false };
  };

  return (
    <div className="mx-auto w-full max-w-[800px] space-y-6">
      {/* Header: < Goals + Automations (44.png) */}
      <header className="space-y-2">
        <Link
          href="/goals"
          className="inline-flex items-center gap-1 rounded-xs text-2sm text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          <ChevronLeft aria-hidden className="size-4" strokeWidth={1.8} />
          {t("navGoals")}
        </Link>
        <h1 className="text-2.5xl leading-9 font-semibold tracking-[-0.01em] text-foreground">{t("remindersTitle")}</h1>
      </header>

      {/* Search (44.png, O1, O4) */}
      <div className="relative">
        <Search aria-hidden className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
        <input
          type="search"
          aria-label={t("unifiedGoalsOverviewSearch")}
          placeholder={t("unifiedGoalsOverviewSearch")}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          className="h-10 w-full rounded-xl border border-input bg-card pr-3 pl-10 text-sm text-foreground outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-1 focus-visible:ring-ring"
        />
      </div>

      {syncError ? (
        <PageLoadError message={t("syncError", { error: t(errorCopyKey(syncError)) })} onRetry={reloadWorkbench} />
      ) : null}
      {eventList.error ? (
        <PageLoadError
          message={t("eventLoadError", { error: t(errorCopyKey(loadErrorText(eventList.error))) })}
          onRetry={() => void eventList.reload()}
        />
      ) : null}

      {loading ? (
        <OverviewSkeleton />
      ) : (
        <div className="space-y-8">
          {/* Running table (O1, O3) */}
          <section aria-labelledby="overview-running-heading" className="space-y-3">
            <h2 id="overview-running-heading" className="text-2sm font-semibold text-success">
              {t("unifiedGoalsOverviewRunning")}
            </h2>
            {runningRows.length === 0 ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                {t(searching ? "unifiedGoalsOverviewNoMatch" : "unifiedGoalsOverviewEmpty")}
              </p>
            ) : (
              <ul className="divide-y divide-divider-subtle border-b border-divider-subtle">
                {runningRows.map((row) => (
                  <OverviewRowItem
                    key={row.key}
                    row={row}
                    whenText={describeWhen(row)}
                    result={describeResult(row)}
                    onOpen={openRow}
                  />
                ))}
              </ul>
            )}
          </section>

          {/* Not running N (collapsed by default, expands on search, O4, 45.png) */}
          {stoppedRows.length > 0 ? (
            <section className="space-y-2">
              <h2>
                <button
                  type="button"
                  aria-expanded={showStopped}
                  onClick={() => setStoppedOpen((prev) => !prev)}
                  className="inline-flex items-center gap-1.5 rounded-md py-1 text-2sm font-medium text-muted-foreground transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="tabular-nums">{t("unifiedGoalsOverviewStopped", { count: stoppedRows.length })}</span>
                  <ChevronRight
                    aria-hidden
                    className={cn("size-4 transition-transform duration-150 motion-reduce:transition-none", showStopped && "rotate-90")}
                  />
                </button>
              </h2>
              {showStopped ? (
                <ul className="divide-y divide-divider-subtle border-b border-divider-subtle">
                  {stoppedRows.map((row) => (
                    <OverviewRowItem
                      key={row.key}
                      row={row}
                      whenText={describeWhen(row)}
                      result={describeResult(row)}
                      onOpen={openRow}
                    />
                  ))}
                </ul>
              ) : null}
            </section>
          ) : null}

          {/* System routines preserved at bottom (O5, A14) */}
          {orgId ? (
            <section aria-labelledby="overview-system-heading" className="space-y-3 pt-4">
              <h2 id="overview-system-heading" className="text-2sm font-semibold text-muted-foreground">
                {t("systemRoutines")}
              </h2>
              <SystemRoutinesView key={orgId} orgId={orgId} />
            </section>
          ) : null}
        </div>
      )}

      {/* One-time reminder card (?task=&run=) — O3 */}
      {openTaskId ? (
        <OneTimeReminderCardModal
          reminderId={openTaskId}
          selectedRunId={openRunId}
          finalFocus={lastRowRef}
          onClose={closeOnceCard}
        />
      ) : null}

      {/* Finite goal check card (O2, 46.png) */}
      {openGoalCheckId ? (
        <GoalCheckCardModal
          goalId={openGoalCheckId}
          finalFocus={lastRowRef}
          onClose={closeGoalCheckCard}
          onListChanged={() => goalsQuery.reload()}
        />
      ) : null}
    </div>
  );
}

function OverviewRowItem({
  row,
  whenText,
  result,
  onOpen,
}: {
  row: OverviewRow;
  whenText: string;
  result: { text: string; time: string | null; isError: boolean; isWarning?: boolean };
  onOpen: (row: OverviewRow, trigger: HTMLElement | null) => void;
}) {
  const { t } = useLocale();
  const isMail = row.event?.source.appTriggerId === "gmail.on_message_received";
  const Icon = isMail ? Mail : row.kind === "event" ? Zap : Clock;
  const mutedTile = !row.running || row.hasProblem;
  const primaryTitle = row.kind === "goal-check" ? t("unifiedGoalsScheduledCheck") : row.title;
  const subtitle =
    row.kind === "once"
      ? t("unifiedGoalsOverviewOneTime")
      : row.kind === "goal-check"
        ? row.goalTitle
        : row.goalTitle && row.goalTitle !== row.title
          ? row.goalTitle
          : null;

  return (
    <li>
      <button
        type="button"
        onClick={(event) => onOpen(row, event.currentTarget)}
        className="grid w-full grid-cols-1 items-center gap-2 py-3 text-left transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring sm:grid-cols-[minmax(0,1.4fr)_minmax(0,0.8fr)_minmax(0,1fr)] sm:gap-4 sm:px-2 sm:rounded-lg"
      >
        {/* Col 1: Icon + Task name + Belonging goal */}
        <div className="flex min-w-0 items-center gap-3">
          <span
            aria-hidden
            className={cn(
              "flex size-9 shrink-0 items-center justify-center rounded-lg",
              mutedTile ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary",
            )}
          >
            <Icon className="size-4" strokeWidth={1.8} />
          </span>
          <div className="min-w-0 flex-1">
            <p className={cn("truncate text-sm font-semibold", row.running ? "text-foreground" : "text-muted-foreground")}>
              {primaryTitle}
            </p>
            {subtitle ? <p className="truncate text-2sm text-muted-foreground">{subtitle}</p> : null}
          </div>
        </div>

        {/* Col 2: Schedule / Trigger / Stopped reason */}
        <div className="min-w-0 pl-12 text-sm text-foreground sm:pl-0">
          <p className={cn("truncate", !row.running && "text-muted-foreground")}>{whenText}</p>
        </div>

        {/* Col 3: Latest result + time (errors in red, O1) */}
        <div className="min-w-0 pl-12 sm:pl-0">
          <p
            className={cn(
              "truncate text-2sm",
              result.isError
                ? "font-medium text-destructive"
                : result.isWarning
                  ? "font-medium text-warning"
                  : "text-foreground",
            )}
          >
            {result.text}
          </p>
          {result.time ? <p className="truncate text-xs text-muted-foreground tabular-nums">{result.time}</p> : null}
        </div>
      </button>
    </li>
  );
}

function OverviewSkeleton() {
  return (
    <div aria-busy="true" className="space-y-4">
      <Skeleton className="h-5 w-24" />
      {Array.from({ length: 4 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 py-3">
          <Skeleton className="size-9 rounded-lg" />
          <div className="flex-1 space-y-2">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
        </div>
      ))}
    </div>
  );
}
