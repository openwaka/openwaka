"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Ellipsis,
  ExternalLink,
  FileText,
  Link2,
  Loader,
  Mail,
  MessageSquare,
  Pencil,
  Play,
  Send,
  Trash2,
  X,
  Zap,
} from "lucide-react";
import { toast } from "sonner";
import { cn } from "cn";

import { EventDestination, appNames, canDeliver, deliveryFields, eventRoot, useEventChoices, type Selection } from "@/components/event-form-fields";
import { GoalCapDialog, GoalHandoverDialog, GoalPeopleDialog } from "@/components/goal-dialogs";
import { GoalChecksLeft, goalEnded, visibleGoalLogLines } from "@/components/goal-parts";
import { WATCH_GOAL } from "@/hooks/use-goals";
import { useNow } from "@/hooks/use-now";
import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { ReminderFormDialog, type ReminderFormMode } from "@/components/reminder-form-dialog";
import { useSideChatSplit } from "@/components/side-chat-shell";
import {
  RunNowNote,
  TaskChannelLogo,
  isCreatorOnly,
  privateChatNoteKey,
  runStatusKey,
  scheduleText,
  useChannelReady,
  useReminderActions,
  useReminderCopy,
  type RunNow,
} from "@/components/reminder-parts";
import { useCredits } from "@/components/starter-reward";
import { TaskApprovals } from "@/components/task-approvals";
import { Button, buttonVariants } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  GoalVisibilityDialog,
  useWatchGoalShare,
  type PendingShare,
  GoalShareStatus,
  formatGoalSource,
  formatOnceDateTime,
  useEventTriggerLabel,
  useTeamBalanceState,
  useWaitingText,
} from "@/components/unified-goal-shared";
import { WebhookGuide } from "@/components/webhook-guide";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { isOrgAdminRole } from "@/lib/api/org-role";
import { changeOrgGoal, type OrgGoalChange } from "@/lib/api/real-client";
import { mapApiReminderToDemo } from "@/lib/api/reminder-view-model";
import { dayText } from "@/lib/dates";
import { errorCopyKey, loadReasonKey } from "@/lib/error-copy";
import { pageWatch, sourceState, type EventItem } from "@/lib/event-view-model";
import { dateLabel, plain, soon } from "@/lib/goal-days";
import type { GoalDetail, GoalWatch } from "@/lib/goals";
import { useLocale, type TranslationKey } from "@/lib/i18n";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { formatDuration, isChannelProblem } from "@/lib/reminder-view-model";
import { useDemo, type ReminderItem, type SimulationRecord } from "@/lib/state";
import {
  EVENT_RUN_LABELS,
  extractGoalDocLinks,
  groupGoalActivityByDay,
  hasHigherOverlay,
  isMissingSelectedRun,
  isOnceUnconfirmedRun,
  isWebOriginatedGoal,
  taskDiscussion,
  taskSourceUrl,
  onceScheduledRun,
  runUnderway,
  resolveCreditsPauseKind,
  resolveRecurringTaskModalState,
  resolveTaskPauseState,
  type TeamBalanceState,
  type WaitingHint,
} from "@/lib/unified-goals";
import { runInProgress, runNotSent } from "@waka/db/turn-outcome";

const RUN_POLL_MS = 5_000;
const RUN_POLL_LIMIT_MS = 120_000;

const WATCH_KEYS: Record<GoalWatch["on"], TranslationKey> = {
  email: "goalsWatchEmail",
  reply: "goalsWatchReply",
  message: "goalsWatchMessage",
  event: "goalsWatchEvent",
};

function watchIcon(on: GoalWatch["on"]) {
  if (on === "email") return Mail;
  if (on === "reply" || on === "message") return MessageSquare;
  return Zap;
}

function goalWaitingHint(goal: GoalDetail, teamBalance: TeamBalanceState): WaitingHint | null {
  if (goal.state === "done" || goal.state === "stopped") return null;
  // Check takeOver before pausedFor === "access": when the owner left or returned, the API returns takeOver with pausedFor: "access".
  if (goal.takeOver === "left") {
    return { kind: "takeover", tone: "warning", detail: goal.owner.name, since: goal.waitingSince };
  }
  if (goal.takeOver === "returned") {
    return { kind: "takeover_returned", tone: "warning", detail: null, since: goal.waitingSince };
  }
  if (goal.pausedFor === "access") {
    return { kind: "reconnect", tone: goal.mine ? "danger" : "muted", detail: null, since: goal.waitingSince, forOwner: goal.mine ? null : goal.owner.name };
  }
  if (goal.state === "waiting") {
    return {
      kind: goal.approval ? "approval" : "answer",
      tone: goal.mine ? "warning" : "muted",
      detail: goal.waitingFor ?? null,
      since: goal.waitingSince,
      forOwner: goal.mine ? null : goal.owner.name,
    };
  }
  const creditKind = resolveCreditsPauseKind(goal, teamBalance);
  if (creditKind) {
    return {
      kind: creditKind,
      tone: goal.mine ? "warning" : "muted",
      detail: null,
      since: goal.waitingSince ?? goal.createdAt ?? null,
      forOwner: goal.mine ? null : goal.owner.name,
    };
  }
  return null;
}

// ---- Finite Goal Modal (?goal={id}) — D1, D4, D6–D8 ----

export function GoalDetailModal({
  goalId,
  teamBalance,
  sideChatGoalId = null,
  onOpenChat,
  onClose,
  onListChanged,
  onReplaced,
  onToggleComplete,
  finalFocus,
}: {
  goalId: string;
  teamBalance?: TeamBalanceState;
  /** When set, the right-side chat panel is open; non-modal coexistence keeps it interactive (C4, D5). */
  sideChatGoalId?: string | null;
  onOpenChat?: (goalId: string, options?: { focusWaiting?: boolean }) => void;
  onClose: () => void;
  onListChanged: () => Promise<unknown>;
  onReplaced: (newGoalId: string) => void;
  onToggleComplete: (goal: GoalDetail, complete: boolean) => Promise<void>;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { t, locale } = useLocale();
  const watchShare = useWatchGoalShare();
  const { orgId, role } = useWorkbenchOrg();
  const timeZone = useMemberTimeZone();
  const now = useNow();
  const formatCredits = useCredits();
  const waitingText = useWaitingText();
  const fetchedTeamBalance = useTeamBalanceState();
  const resolvedTeamBalance = teamBalance ?? fetchedTeamBalance;
  const router = useRouter();
  const isAdmin = isOrgAdminRole(role);
  const coexist = Boolean(sideChatGoalId);

  const { data, error, reload } = useOrgResource(
    orgId ? orgResources.goal(orgId, goalId) : null,
    WATCH_GOAL,
  );
  const goal = data?.goal as GoalDetail | undefined;

  // Handover-replaced old goals redirect straight to the replacement goal (PRD: Old links).
  const replacedBy = goal?.replacedBy ?? null;
  React.useEffect(() => {
    if (replacedBy && replacedBy !== goalId) onReplaced(replacedBy);
  }, [goalId, onReplaced, replacedBy]);

  const [subDialog, setSubDialog] = React.useState<"visibility" | "cap" | "handover" | "handover-people" | null>(null);
  const [busy, setBusy] = React.useState(false);
  const resumeInFlightRef = React.useRef(false);

  const applyChange = async (...inputs: OrgGoalChange[]): Promise<string | null> => {
    if (!orgId) return "not_found";
    setBusy(true);
    let refused: string | null = null;
    for (const input of inputs) {
      const { status, body } = await changeOrgGoal(orgId, goalId, input);
      if (status === 202 && body.pending) {
        setSubDialog(null);
        const shared = await watchShare(orgId, goalId, body.pending as PendingShare, () => Promise.all([reload(), onListChanged()]));
        setBusy(false);
        return shared ? null : "conflict";
      }
      if (status === 200) {
        if (typeof body.goalId === "string") router.push(`/goals/${body.goalId}`);
        continue;
      }
      refused = typeof body.error === "string" ? body.error : `HTTP ${status}`;
      break;
    }
    await Promise.all([reload().catch(() => undefined), onListChanged().catch(() => undefined)]);
    setBusy(false);
    return refused;
  };

  const handleResumeCredits = async () => {
    if (busy || resumeInFlightRef.current) return;
    resumeInFlightRef.current = true;
    try {
      const refused = await applyChange({ action: "resume" });
      if (refused) toast.error(t(errorCopyKey(refused)));
    } finally {
      resumeInFlightRef.current = false;
    }
  };

  const notFound = error instanceof LoadError && error.status === 404;

  const renderBody = () => {
    if (notFound) {
      return (
        <div className="p-6">
          <div className="flex items-start justify-between gap-4">
            <DialogTitle>{t("goalsNotFoundTitle")}</DialogTitle>
            <CloseIconButton onClick={onClose} label={t("close")} />
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{t("goalsNotFoundDesc")}</p>
          <div className="mt-5">
            <Button variant="outline" size="sm" onClick={onClose}>{t("goalsBack")}</Button>
          </div>
        </div>
      );
    }

    if (!goal) {
      if (error) {
        return (
          <div className="p-6">
            <div className="mb-4 flex items-center justify-between gap-4">
              <DialogTitle>{t("navGoals")}</DialogTitle>
              <CloseIconButton onClick={onClose} label={t("close")} />
            </div>
            <PageLoadError error={loadErrorText(error)} onRetry={() => void reload()} />
          </div>
        );
      }
      return (
        <div aria-busy="true" className="space-y-4 p-6">
          <Skeleton className="h-6 w-56" />
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-12 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      );
    }

    const ended = goalEnded(goal);
    const systemPaused =
      goal.pausedFor === "access" ||
      goal.pausedFor === "credits" ||
      goal.takeOver === "left" ||
      goal.takeOver === "returned";
    const isCompleted = ended || (goal.state === "paused" && !systemPaused);
    const waiting = goalWaitingHint(goal, resolvedTeamBalance);
    const docLinks = extractGoalDocLinks(goal);
    const hasDeliverables = docLinks.length > 0 || Boolean(goal.result || goal.deliveries?.length);
    const watches = goal.watches ?? [];
    const hasCheck = !isCompleted && Boolean(goal.nextCheckAt);
    const hasAutomations = hasCheck || watches.length > 0;
    const logs = goal.log ?? [];

    // Reuse `visibleGoalLogLines` so any finish-result copy already rendered in Deliverables is omitted,
    // and add the existing completion/stopped summary line on the end day (matching GoalPane's timeline).
    const activityLogs: { at: string; text: string }[] = [];
    if (ended && goal.endedAt) {
      const done = goal.state === "done";
      const time = dateLabel(Date.parse(goal.endedAt), timeZone, locale);
      activityLogs.push({
        at: goal.endedAt,
        text: goal.credits
          ? t(done ? "goalsDoneUsed" : "goalsStoppedUsed", { time, used: formatCredits(goal.credits.used) })
          : t(done ? "goalsDoneOn" : "goalsStoppedOn", { time }),
      });
    }
    for (const line of visibleGoalLogLines(logs, [], goal.result)) {
      activityLogs.push({
        at: Number.isFinite(line.at) ? new Date(line.at).toISOString() : (goal.endedAt ?? goal.createdAt ?? new Date().toISOString()),
        text: line.text,
      });
    }

    // Group past activity entries by calendar day descending (D4: waiting items stay in the banner above, never repeated here).
    const groupedLogs = groupGoalActivityByDay({
      logs: activityLogs,
      waiting: null,
      timeZone,
      locale,
    });

    // Strict backend permission checks for menu items (D6, D7).
    const canVisibility = goal.mine && goal.app === "web";
    const canCap = Boolean(goal.credits) && !isCompleted && (goal.mine || (isAdmin && goal.visibility === "org"));
    const canHandover = goal.mine && goal.app === "web" && !ended && !goal.offer;
    const canComplete = goal.mine && !isCompleted && !goal.takeOver;
    const canReopen = goal.mine && isCompleted && goal.state !== "stopped";
    const hasMenu = canVisibility || canCap || canHandover || canComplete || canReopen;

    const discussHref = `/goals/${goal.id}`;
    const sourceLabel = formatGoalSource(goal.source);
    const dateText = goal.endedAt
      ? dateLabel(goal.endedAt, timeZone, locale)
      : goal.createdAt
        ? dateLabel(goal.createdAt, timeZone, locale)
        : null;
    const fromSourceText = sourceLabel ? t("unifiedGoalsFromSource", { source: sourceLabel }) : null;
    const dateAndSource = dateText && fromSourceText
      ? locale === "zh"
        ? `${dateText}，${fromSourceText}`
        : `${dateText} · ${fromSourceText}`
      : dateText ?? fromSourceText;
    const subtitleParts: string[] = [];
    if (!goal.mine) subtitleParts.push(t("unifiedGoalsOwnedBy", { name: goal.owner.name }));
    if (dateAndSource) subtitleParts.push(dateAndSource);

    const ratio = goal.steps.total > 0 ? Math.min(1, goal.steps.done / goal.steps.total) : 0;

    return (
      <>
        {/* Sticky header */}
        <div className="px-6 pt-6 pb-4">
          <div className="flex items-start justify-between gap-3">
            <DialogTitle className="min-w-0 flex-1 text-lg leading-snug font-semibold break-words text-foreground">{goal.title}</DialogTitle>
            <div className="flex shrink-0 items-center gap-2">
            {isWebOriginatedGoal(goal) ? (
              sideChatGoalId === goal.id ? null : (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-goal-discuss-button=""
                  onClick={() => onOpenChat?.(goal.id)}
                >
                  {t("unifiedGoalsActionDiscuss")}
                </Button>
              )
            ) : goal.app === "slack" ? (
              goal.slackUrl ? (
                <a
                  href={goal.slackUrl}
                  target="_blank"
                  rel="noreferrer"
                  className={buttonVariants({ variant: "outline", size: "sm" })}
                >
                  {t("unifiedGoalsActionDiscussSlack")}
                  <ExternalLink aria-hidden className="size-3.5" />
                </a>
              ) : (
                <Link href={discussHref} className={buttonVariants({ variant: "outline", size: "sm" })}>
                  {t("unifiedGoalsActionDiscussSlack")}
                </Link>
              )
            ) : (
              <Link href={discussHref} className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t("unifiedGoalsActionDiscuss")}
              </Link>
            )}
            {hasMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={t("goalsMore")}
                  className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "rounded-full text-muted-foreground hover:text-foreground")}
                >
                  <Ellipsis aria-hidden className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-56">
                  {canVisibility ? (
                    <DropdownMenuItem onClick={() => setSubDialog("visibility")}>
                      {t("unifiedGoalsActionVisibility")}
                    </DropdownMenuItem>
                  ) : null}
                  {canCap && goal.credits ? (
                    <DropdownMenuItem onClick={() => setSubDialog("cap")} className="flex-wrap justify-between gap-x-3 gap-y-0.5">
                      <span>{t("goalsCap")}</span>
                      <span className="text-xs text-muted-foreground tabular-nums">
                        {formatCredits(goal.credits.used)} / {formatCredits(goal.credits.cap)}
                      </span>
                      <GoalChecksLeft checksLeft={goal.credits.checksLeft} brief className="basis-full text-xs" />
                    </DropdownMenuItem>
                  ) : null}
                  {canHandover ? (
                    <DropdownMenuItem onClick={() => setSubDialog("handover")}>
                      {t("goalsHandover")}
                    </DropdownMenuItem>
                  ) : null}
                  {(canVisibility || canCap || canHandover) && (canComplete || canReopen) ? <DropdownMenuSeparator /> : null}
                  {canComplete ? (
                    <DropdownMenuItem
                      disabled={busy}
                      onClick={() => void onToggleComplete(goal, true).then(() => void reload())}
                    >
                      {t("unifiedGoalsActionMarkComplete")}
                    </DropdownMenuItem>
                  ) : null}
                  {canReopen ? (
                    <DropdownMenuItem
                      disabled={busy}
                      onClick={() => void onToggleComplete(goal, false).then(() => void reload())}
                    >
                      {t("unifiedGoalsActionReopen")}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            <CloseIconButton onClick={onClose} label={t("close")} />
            </div>
          </div>
          {subtitleParts.length > 0 ? (
            <p className="mt-1 text-2sm text-muted-foreground">{subtitleParts.join(" · ")}</p>
          ) : null}
        </div>

        {/* Scrollable body (D1 order: progress, waiting prompt, deliverables, automations, activity) */}
        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6">
          <GoalShareStatus goal={goal} refresh={reload} onRetry={() => setSubDialog("visibility")} />
          {/* Progress */}
          {goal.steps.total > 0 || goal.progress ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-foreground">
                {goal.progress
                  ? plain(goal.progress)
                  : t("unifiedGoalsStepProgress", { done: goal.steps.done, total: goal.steps.total })}
              </p>
              {goal.steps.total > 0 ? (
                <div aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full origin-left rounded-full bg-primary transition-transform duration-200 motion-reduce:transition-none"
                    style={{ transform: `scaleX(${ratio})` }}
                  />
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Waiting prompt banner */}
          {waiting ? (
            waiting.kind === "team_credits_ready" ? (
              goal.mine ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleResumeCredits()}
                  className="flex w-full items-center justify-between gap-3 rounded-xl bg-warning-bg px-4 py-3 text-left text-sm font-medium text-warning transition-colors duration-150 hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="min-w-0 flex-1 break-words">{waitingText(waiting)}</span>
                  {busy ? (
                    <Loader aria-hidden className="size-4 shrink-0 motion-safe:animate-spin" />
                  ) : (
                    <ChevronRight aria-hidden className="size-4 shrink-0" />
                  )}
                </button>
              ) : (
                <div className="flex w-full items-center gap-3 rounded-xl bg-muted px-4 py-3 text-left text-sm text-muted-foreground">
                  <span className="min-w-0 flex-1 break-words">{waitingText(waiting)}</span>
                </div>
              )
            ) : goal.app === "slack" && goal.slackUrl && !(waiting.kind === "team_credits" && isAdmin) ? (
              <a
                href={goal.slackUrl}
                target="_blank"
                rel="noreferrer"
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  waiting.tone === "danger"
                    ? "bg-destructive/10 text-destructive hover:bg-destructive/15"
                    : waiting.tone === "warning"
                      ? "bg-warning-bg text-warning hover:opacity-90"
                      : "bg-muted text-foreground hover:bg-accent",
                )}
              >
                <span className="min-w-0 flex-1 break-words">{waitingText(waiting)}</span>
                <span className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap">
                  {t("unifiedGoalsOpenSlack")}
                  <ExternalLink aria-hidden className="size-3.5" />
                </span>
              </a>
            ) : isWebOriginatedGoal(goal) && !(waiting.kind === "team_credits" && isAdmin) ? (
              <button
                type="button"
                onClick={() => onOpenChat?.(goal.id, { focusWaiting: true })}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  waiting.tone === "danger"
                    ? "bg-destructive/10 text-destructive hover:bg-destructive/15"
                    : waiting.tone === "warning"
                      ? "bg-warning-bg text-warning hover:opacity-90"
                      : "bg-muted text-foreground hover:bg-accent",
                )}
              >
                <span className="min-w-0 flex-1 break-words">{waitingText(waiting)}</span>
                <ChevronRight aria-hidden className="size-4 shrink-0" />
              </button>
            ) : (
              <Link
                href={waiting.kind === "team_credits" && isAdmin ? "/billing" : discussHref}
                className={cn(
                  "flex w-full items-center justify-between gap-3 rounded-xl px-4 py-3 text-left text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                  waiting.tone === "danger"
                    ? "bg-destructive/10 text-destructive hover:bg-destructive/15"
                    : waiting.tone === "warning"
                      ? "bg-warning-bg text-warning hover:opacity-90"
                      : "bg-muted text-foreground hover:bg-accent",
                )}
              >
                <span className="min-w-0 flex-1 break-words">{waitingText(waiting)}</span>
                <ChevronRight aria-hidden className="size-4 shrink-0" />
              </Link>
            )
          ) : null}

          {/* Deliverables (产出) — D1, D8 */}
          {hasDeliverables ? (
            <section className="overflow-hidden rounded-xl border border-border bg-card">
              <h3 className="border-b border-divider-subtle px-4 py-2 text-2sm font-medium text-muted-foreground">
                {t("unifiedGoalsDeliverables")}
              </h3>
              <div className="divide-y divide-divider-subtle">
                {docLinks.map((doc) => (
                  <Link
                    key={doc.docId}
                    href={doc.href}
                    className="flex items-center gap-3 px-4 py-3 transition-colors duration-150 hover:bg-row-hover focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring"
                  >
                    <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-success-dot/10 text-success">
                      <FileText className="size-4" strokeWidth={1.8} />
                    </span>
                    <span className="min-w-0 flex-1 text-sm font-medium break-words text-foreground">{doc.title}</span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-subtle-foreground" />
                  </Link>
                ))}
                {goal.deliveries?.filter(file => !goal.result?.includes(file.url)).map(file => (
                  <a key={file.url} href={file.url} className="flex items-center gap-3 px-4 py-3 text-sm hover:bg-row-hover">
                    <FileText aria-hidden className="size-4 shrink-0" /><span className="break-all">{file.filename}</span>
                  </a>
                ))}
                {goal.result ? (
                  <div className="px-4 py-3 text-sm text-foreground">
                    <Markdown source={goal.result} />
                  </div>
                ) : null}
              </div>
            </section>
          ) : null}

          {/* Automations inside goal (自动任务) — D1 */}
          {hasAutomations ? (
            <section className="overflow-hidden rounded-xl border border-border bg-card">
              <h3 className="border-b border-divider-subtle px-4 py-2 text-2sm font-medium text-muted-foreground">
                {t("unifiedGoalsAutomations")}
              </h3>
              <ul className="divide-y divide-divider-subtle">
                {hasCheck && goal.nextCheckAt ? (
                  <li className="flex items-center gap-3 px-4 py-3">
                    <span
                      aria-hidden
                      className={cn(
                        "flex size-9 shrink-0 items-center justify-center rounded-lg",
                        goal.pausedFor === "access" ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary",
                      )}
                    >
                      <Clock className="size-4" strokeWidth={1.8} />
                    </span>
                    <div className="min-w-0 flex-1">
                      <p className="text-sm font-medium text-foreground">{t("unifiedGoalsScheduledCheck")}</p>
                      <p className="text-2sm text-muted-foreground">
                        {goal.pausedFor === "access"
                          ? t("unifiedGoalsWaitReconnectShort")
                          : soon(goal.nextCheckAt, now, timeZone, locale)}
                      </p>
                    </div>
                  </li>
                ) : null}
                {watches.map((watch, index) => {
                  const Icon = watchIcon(watch.on);
                  return (
                    <li key={`${watch.on}-${watch.name}-${index}`} className="flex items-center gap-3 px-4 py-3">
                      <span
                        aria-hidden
                        className={cn(
                          "flex size-9 shrink-0 items-center justify-center rounded-lg",
                          goal.pausedFor === "access" ? "bg-muted text-muted-foreground" : "bg-primary/10 text-primary",
                        )}
                      >
                        <Icon className="size-4" strokeWidth={1.8} />
                      </span>
                      <div className="min-w-0 flex-1">
                        <p className="text-sm font-medium break-words text-foreground">{t(WATCH_KEYS[watch.on], { name: watch.name })}</p>
                        {goal.pausedFor === "access" ? (
                          <p className="text-2sm text-muted-foreground">{t("unifiedGoalsWaitReconnectShort")}</p>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          ) : null}

          {/* Activity (动态) — D4: reverse chronological by day, past + waiting only */}
          {groupedLogs.length > 0 ? (
            <section className="space-y-4">
              <h3 className="text-sm font-semibold text-foreground">{t("unifiedGoalsActivity")}</h3>
              {groupedLogs.map((group) => (
                <div key={group.dayKey} className="space-y-2">
                  <h4 className="text-2sm text-muted-foreground">{group.label}</h4>
                  <ul className="space-y-2">
                    {group.entries.map((entry) => (
                      <li key={entry.key} className="flex items-start gap-2 text-sm">
                        {entry.waiting ? (
                          <Clock
                            aria-hidden
                            className={cn(
                              "mt-0.5 size-4 shrink-0",
                              entry.tone === "danger" ? "text-destructive" : entry.tone === "warning" ? "text-warning" : "text-muted-foreground",
                            )}
                          />
                        ) : (
                          <CheckCircle2 aria-hidden className="mt-0.5 size-4 shrink-0 text-success" />
                        )}
                        <span
                          className={cn(
                            "min-w-0 flex-1 break-words",
                            entry.waiting
                              ? entry.tone === "danger"
                                ? "font-medium text-destructive"
                                : entry.tone === "warning"
                                  ? "font-medium text-warning"
                                  : "text-muted-foreground"
                              : "text-foreground",
                          )}
                        >
                          {entry.text}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </section>
          ) : null}
        </div>

        {/* Sub-dialogs */}
        <GoalVisibilityDialog
          open={subDialog === "visibility"}
          goal={goal}
          onClose={() => setSubDialog(null)}
          onChanged={async () => {
            await Promise.all([reload(), onListChanged()]);
          }}
        />
        {goal.credits ? (
          <GoalCapDialog
            open={subDialog === "cap"}
            credits={goal.credits}
            note={<GoalChecksLeft checksLeft={goal.credits.checksLeft} className="text-2sm" />}
            busy={busy}
            onClose={() => setSubDialog(null)}
            onSave={(capCredits) => applyChange({ action: "cap", capCredits })}
          />
        ) : null}
        <GoalHandoverDialog
          open={subDialog === "handover"}
          people={goal.people ?? []}
          busy={busy}
          onClose={() => setSubDialog(null)}
          onAdd={() => setSubDialog("handover-people")}
          onOffer={async (memberId) => {
            const err = await applyChange({ action: "offer", memberId });
            if (!err) setSubDialog(null);
            return err;
          }}
        />
        <GoalPeopleDialog
          open={subDialog === "handover-people"}
          protectedHistory={goal.protectedHistory || (goal.visibility === "personal" && !goal.people?.length)}
          people={goal.people ?? []}
          ended={ended}
          busy={busy}
          onClose={() => setSubDialog(null)}
          onSave={async (memberIds) => {
            const err = await applyChange({ action: "people", memberIds });
            if (!err) setSubDialog("handover");
            return err;
          }}
        />
      </>
    );
  };

  return (
    <DiscussionDialog coexist={coexist} onClose={onClose} finalFocus={finalFocus}>
      {renderBody()}
    </DiscussionDialog>
  );
}

function DiscussionDialog({ coexist, onClose, finalFocus, children }: {
  coexist: boolean;
  onClose: () => void;
  finalFocus?: React.RefObject<HTMLElement | null>;
  children: React.ReactNode;
}) {
  const split = useSideChatSplit();
  const popupRef = React.useRef<HTMLDivElement | null>(null);
  const backdropPressedRef = React.useRef(false);
  // Single Base UI Dialog tree across modal-only and side-chat-coexisting states so opening/closing the right
  // side chat never remounts the modal, replays its entrance animation, or resets its scroll position.
  return (
    <DialogPrimitive.Root
      open
      modal={!coexist}
      disablePointerDismissal={coexist}
      onOpenChange={(next, details) => {
        if (next) return;
        if (coexist && details.reason === "escape-key" && (!split || hasHigherOverlay(popupRef.current))) {
          details.cancel();
          return;
        }
        onClose();
      }}
    >
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          data-slot="dialog-overlay"
          onPointerDown={(event) => {
            if (!coexist) return;
            backdropPressedRef.current = event.target === event.currentTarget && event.button === 0;
          }}
          onPointerUp={(event) => {
            if (!coexist) return;
            const shouldClose = backdropPressedRef.current && event.target === event.currentTarget && event.button === 0;
            backdropPressedRef.current = false;
            if (shouldClose && split && !hasHigherOverlay(popupRef.current)) onClose();
          }}
          className={cn(
            "fixed inset-y-0 left-0 isolate bg-black/20 duration-100 dark:bg-black/50 data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
            coexist ? (split ? "right-[clamp(400px,40vw,680px)] z-35" : "right-0 z-35") : "right-0 z-50",
          )}
        />
        <DialogPrimitive.Popup
          ref={popupRef}
          data-slot="dialog-content"
          data-side-chat-underlay={coexist && !split ? "true" : undefined}
          finalFocus={finalFocus}
          className={cn(
            "fixed top-1/2 flex max-h-[88dvh] w-full -translate-x-1/2 -translate-y-1/2 flex-col gap-0 overflow-hidden rounded-2xl bg-popover p-0 text-sm text-popover-foreground shadow-overlay ring-1 ring-border duration-100 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95",
            coexist
              ? split
                ? "left-[calc((100vw-clamp(400px,40vw,680px))/2)] z-40 max-w-[min(600px,calc(100vw-clamp(400px,40vw,680px)-2rem))]"
                : "left-1/2 z-40 max-w-[calc(100%-2rem)] sm:max-w-[600px]"
              : "left-1/2 z-50 max-w-[calc(100%-2rem)] sm:max-w-[600px]",
          )}
        >
          {children}
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

// ---- Recurring Task / Event Automation Modal (?task={id}&run={runId}) — D2, O6 ----

type DiscussionProps = {
  sideChatOpen: boolean;
  currentChat: string | null;
  onDiscuss: (conversation: string, options?: { focusWaiting?: boolean }) => void;
};

export function RecurringTaskModal({
  sideChatOpen, currentChat, onDiscuss,
  taskId,
  selectedRunId,
  events,
  eventsLoading = false,
  eventsError = null,
  onRetryEvents,
  onClose,
  onEventChanged,
  onResumeReminder,
  onResumeEvent,
  onToggleReminder,
  onToggleEvent,
  finalFocus,
}: DiscussionProps & {
  taskId: string;
  selectedRunId: string | null;
  events: readonly EventItem[];
  eventsLoading?: boolean;
  eventsError?: Error | null;
  onRetryEvents?: () => Promise<unknown>;
  onClose: () => void;
  onEventChanged: () => Promise<unknown>;
  onResumeReminder: (item: ReminderItem) => Promise<void>;
  onResumeEvent: (item: EventItem) => Promise<void>;
  onToggleReminder: (item: ReminderItem, complete: boolean, viaCancel?: boolean) => Promise<void>;
  onToggleEvent: (item: EventItem, complete: boolean) => Promise<void>;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  const state = resolveRecurringTaskModalState({ taskId, events, eventsLoading, eventsError });

  if (state.kind === "event") {
    return (
      <EventTaskModal
        item={state.event}
        onClose={onClose}
        onChanged={onEventChanged}
        onResume={onResumeEvent}
        onToggleComplete={onToggleEvent}
        finalFocus={finalFocus}
      />
    );
  }

  if (state.kind === "loading") {
    return (
      <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent showCloseButton={false} finalFocus={finalFocus} className="p-6 sm:max-w-[560px]">
          <DialogTitle className="sr-only">{t("remindersTitle")}</DialogTitle>
          <div aria-busy="true" className="space-y-4">
            <Skeleton className="h-6 w-48" />
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-24 w-full rounded-xl" />
            <Skeleton className="h-32 w-full rounded-xl" />
          </div>
        </DialogContent>
      </Dialog>
    );
  }

  if (state.kind === "error") {
    return (
      <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent showCloseButton={false} finalFocus={finalFocus} className="p-6 sm:max-w-[560px]">
          <div className="mb-4 flex items-center justify-between gap-4">
            <DialogTitle>{t("remindersTitle")}</DialogTitle>
            <CloseIconButton onClick={onClose} label={t("close")} />
          </div>
          <PageLoadError
            message={t("eventLoadError", { reason: t(loadReasonKey(eventsError ? loadErrorText(eventsError) : "rejected")) })}
            onRetry={() => void onRetryEvents?.()}
          />
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <ScheduledTaskModal
      sideChatOpen={sideChatOpen}
      currentChat={currentChat}
      onDiscuss={onDiscuss}
      reminderId={taskId}
      selectedRunId={selectedRunId}
      onClose={onClose}
      onResume={onResumeReminder}
      onToggleComplete={onToggleReminder}
      finalFocus={finalFocus}
    />
  );
}

function ScheduledTaskModal({
  sideChatOpen, currentChat, onDiscuss,
  reminderId,
  selectedRunId,
  onClose,
  onResume,
  onToggleComplete,
  finalFocus,
}: DiscussionProps & {
  reminderId: string;
  selectedRunId: string | null;
  onClose: () => void;
  onResume: (item: ReminderItem) => Promise<void>;
  onToggleComplete: (item: ReminderItem, complete: boolean, viaCancel?: boolean) => Promise<void>;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { organizationId, reloadWorkbench } = useDemo();
  const { locale, t, formatAt, targetLabel, runReason } = useReminderCopy();
  const waitingText = useWaitingText();
  const userTimeZone = useMemberTimeZone();
  const now = useNow();
  const channelReady = useChannelReady();
  const actions = useReminderActions();

  const resource = useOrgResource(
    organizationId ? orgResources.reminder(organizationId, reminderId, selectedRunId) : null,
  );
  const reminderBody = resource.data?.reminder;
  const item = React.useMemo(
    () => (reminderBody ? mapApiReminderToDemo(reminderBody as Parameters<typeof mapApiReminderToDemo>[0]) : null),
    [reminderBody],
  );

  const [instructionsOpen, setInstructionsOpen] = React.useState(false);
  const [expandedRunKey, setExpandedRunKey] = React.useState<{ base: string | null; value: string | null }>({
    base: selectedRunId,
    value: selectedRunId,
  });
  const expandedRunId = expandedRunKey.base === selectedRunId ? expandedRunKey.value : selectedRunId;
  const setExpandedRunId = (value: string | null) => setExpandedRunKey({ base: selectedRunId, value });
  const [runningOptimistic, setRunningOptimistic] = React.useState(false);
  // The list above shows a run that started. Only one that did not is told beside the button.
  const [notRun, setNotRun] = React.useState<RunNow | null>(null);
  const [resendingRunId, setResendingRunId] = React.useState<string | null>(null);
  const [statusBusy, setStatusBusy] = React.useState(false);
  const [formMode, setFormMode] = React.useState<ReminderFormMode | null>(null);

  const load = resource.reload;
  const watched = selectedRunId
    ? item?.simulationHistory.find((run) => run.id === selectedRunId)
    : item?.simulationHistory[0];
  const activeOptimistic = runningOptimistic && (!watched || runInProgress(watched.status));
  const scheduled = item?.schedule?.kind === "once" ? onceScheduledRun(item) : null;
  const sending = scheduled && runUnderway(scheduled, new Date(now));
  const pollId = sending ? scheduled.id : activeOptimistic || (watched && runInProgress(watched.status)) ? (watched?.id ?? "optimistic") : null;

  React.useEffect(() => {
    if (!pollId) return;
    const timer = window.setInterval(() => void load(), RUN_POLL_MS);
    const stop = sending ? undefined : window.setTimeout(() => {
      window.clearInterval(timer);
      setRunningOptimistic(false);
    }, RUN_POLL_LIMIT_MS);
    return () => {
      window.clearInterval(timer);
      window.clearTimeout(stop);
    };
  }, [pollId, load, sending]);

  const notFound = resource.error instanceof LoadError && resource.error.status === 404;

  const handleRunNow = async () => {
    if (!item) return;
    setNotRun(null);
    setRunningOptimistic(true);
    const result = await actions.run(item);
    if (!result || "error" in result) {
      setRunningOptimistic(false);
      setNotRun(result);
      return;
    }
    // Less than a minute after a run the server gives that one back, which can be over.
    if (!runInProgress(result.status)) {
      setRunningOptimistic(false);
      if (result.reused) setNotRun(result);
    }
    setExpandedRunId(result.runId);
    await load();
  };

  const handleResend = async (run: SimulationRecord) => {
    if (!organizationId || !run.canResend) return;
    setResendingRunId(run.id);
    try {
      const response = await fetch(`/api/orgs/${organizationId}/reminders/${reminderId}/runs/${run.id}/resend`, {
        method: "POST",
      });
      const status = response.ok ? (await response.json()).status : "failed";
      if (status === "failed") toast.error(t("remindersResendFailed"));
      else if (status === "awaiting_approval") toast.success(t("remindersResendReview"));
    } catch {
      toast.error(t("remindersResultUnknown"));
    } finally {
      setResendingRunId(null);
      await load();
      reloadWorkbench();
    }
  };

  const renderContent = () => {
    if (notFound) {
      return (
        <div className="p-6">
          <div className="flex items-start justify-between gap-4">
            <DialogTitle>{t("remindersNotFoundTitle")}</DialogTitle>
            <CloseIconButton onClick={onClose} label={t("close")} />
          </div>
          <p className="mt-2 text-sm text-muted-foreground">{t("remindersNotFoundDesc")}</p>
          <div className="mt-5">
            <Button variant="outline" size="sm" onClick={onClose}>{t("goalsBack")}</Button>
          </div>
        </div>
      );
    }

    if (!item) {
      if (resource.error) {
        return (
          <div className="p-6">
            <div className="mb-4 flex items-center justify-between gap-4">
              <DialogTitle>{t("remindersTitle")}</DialogTitle>
              <CloseIconButton onClick={onClose} label={t("close")} />
            </div>
            <PageLoadError error={loadErrorText(resource.error)} onRetry={() => void load()} />
          </div>
        );
      }
      return (
        <div aria-busy="true" className="space-y-4 p-6">
          <Skeleton className="h-6 w-48" />
          <Skeleton className="h-4 w-32" />
          <Skeleton className="h-24 w-full rounded-xl" />
          <Skeleton className="h-32 w-full rounded-xl" />
        </div>
      );
    }

    const isOnce = item.schedule?.kind === "once";
    const isActive = item.status === "active";
    const isCancelled = item.status === "cancelled";
    const creatorOnly = isCreatorOnly(item);
    const ready = channelReady(item);
    const taskState = resolveTaskPauseState({ kind: "reminder", reminder: item }, new Date(now));
    const canEdit = item.canManage && !isCancelled && !isOnce;
    const canResume = taskState.canResume;
    const canComplete = taskState.canComplete;
    const discussion = taskDiscussion(item);
    const sourceUrl = item.mine ? taskSourceUrl(reminderBody) : null;
    const canReopen = taskState.canReopen || Boolean(discussion && taskState.reopenBlockedReason && !taskState.inProgress);
    const canRun = !isOnce && item.canManage && isActive && !creatorOnly;
    // Anyone who can view a reminder can duplicate it as their own task (matches legacy reminder-detail-view.tsx).
    const hasMenu = true;
    const scheduleSubtitle = isOnce
      ? formatOnceDateTime(item, userTimeZone, locale, t)
      : scheduleText(item, userTimeZone, locale);
    const onceRun = isOnce ? onceScheduledRun(item) : null;
    const clearedFailedOnce = isOnce && isCancelled && isOnceUnconfirmedRun(onceRun);
    const clearedFailedReason = clearedFailedOnce && onceRun ? runReason(onceRun) : null;
    const showRunsSection = !isOnce || item.simulationHistory.length > 0 || Boolean(selectedRunId) || activeOptimistic;

    const handleStatusAction = async (run: () => Promise<void>) => {
      if (statusBusy) return;
      setStatusBusy(true);
      try {
        await run();
        await load();
      } finally {
        setStatusBusy(false);
      }
    };

    return (
      <>
        <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-4">
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-lg leading-snug font-semibold break-words text-foreground">{item.title}</DialogTitle>
            <p className="mt-1 text-2sm text-muted-foreground">{scheduleSubtitle}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            {sourceUrl ? (
              <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className={buttonVariants({ variant: "outline", size: "sm" })}>
                {t(item.channel === "slack" ? "unifiedGoalsActionDiscussSlack" : "unifiedGoalsActionDiscussTeams")}
              </a>
            ) : null}
            {discussion && discussion !== currentChat ? (
              <Button type="button" variant="outline" size="sm" data-goal-discuss-button="" onClick={() => onDiscuss(discussion)}>
                {t("unifiedGoalsActionDiscuss")}
              </Button>
            ) : null}
            {hasMenu ? (
              <DropdownMenu>
                <DropdownMenuTrigger
                  aria-label={t("goalsMore")}
                  className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "rounded-full text-muted-foreground hover:text-foreground")}
                >
                  <Ellipsis aria-hidden className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {canEdit ? (
                    <DropdownMenuItem onClick={() => setFormMode({ kind: "edit", item })}>
                      <Pencil aria-hidden className="size-4" />
                      {t("remindersActionEdit")}
                    </DropdownMenuItem>
                  ) : null}
                  <DropdownMenuItem onClick={() => setFormMode({ kind: "duplicate", item })}>
                    <Copy aria-hidden className="size-4" />
                    {t("remindersActionDuplicate")}
                  </DropdownMenuItem>
                  {canResume || canComplete || canReopen ? <DropdownMenuSeparator /> : null}
                  {canResume ? (
                    <DropdownMenuItem
                      disabled={statusBusy}
                      onClick={() => void handleStatusAction(() => onResume(item))}
                    >
                      {t("remindersActionResume")}
                    </DropdownMenuItem>
                  ) : null}
                  {canComplete ? (
                    <DropdownMenuItem
                      disabled={statusBusy || taskState.sending}
                      onClick={() => void handleStatusAction(() => onToggleComplete(item, true, taskState.completeViaCancel))}
                    >
                      <span>{t("unifiedGoalsActionMarkComplete")}
                        {taskState.sending ? <span className="block text-xs">{t("unifiedGoalsReminderSending")}</span> : null}
                      </span>
                    </DropdownMenuItem>
                  ) : null}
                  {canReopen ? (
                    <DropdownMenuItem
                      disabled={statusBusy}
                      onClick={() => void handleStatusAction(() => onToggleComplete(item, false))}
                    >
                      {t("unifiedGoalsActionReopen")}
                    </DropdownMenuItem>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
            <CloseIconButton onClick={onClose} label={t("close")} />
          </div>
        </div>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6">
          {/* System auto-pause or failed one-time banner (ST4): managers can resume/mark complete; non-managers see muted explanation */}
          {taskState.waiting && (taskState.systemPause || isOnce || discussion || sourceUrl) ? (
            canResume || canComplete ? (
              <div role="status" className="space-y-3 rounded-xl bg-warning-bg px-4 py-3 text-sm text-warning">
                {sourceUrl ? (
                  <a href={sourceUrl} target="_blank" rel="noopener noreferrer" className="font-medium break-words hover:underline">
                    {waitingText(taskState.waiting)}
                  </a>
                ) : discussion ? (
                  <button type="button" className="text-left font-medium break-words hover:underline"
                    onClick={() => onDiscuss(discussion, { focusWaiting: true })}>{waitingText(taskState.waiting)}</button>
                ) : <p className="font-medium break-words">{waitingText(taskState.waiting)}</p>}
                <div className="flex flex-wrap items-center gap-2">
                  {canResume ? (
                    <Button
                      type="button"
                      size="sm"
                      disabled={statusBusy}
                      onClick={() => void handleStatusAction(() => onResume(item))}
                    >
                      {t("remindersActionResume")}
                    </Button>
                  ) : null}
                  {canComplete ? (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={statusBusy || taskState.sending}
                      onClick={() => void handleStatusAction(() => onToggleComplete(item, true, taskState.completeViaCancel))}
                    >
                      {t("unifiedGoalsActionMarkComplete")}
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <div role="status" className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
                <p className="break-words">{waitingText(taskState.waiting)}</p>
              </div>
            )
          ) : null}

          {/* Cleared failed one-time reminder: keep showing that it was not sent and the original failure reason */}
          {clearedFailedOnce ? (
            <div role="status" className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
              <p className="font-medium text-foreground">{t("unifiedGoalsOnceNotSent")}</p>
              {clearedFailedReason ? (
                <p className="mt-1 text-2sm break-words text-destructive">{clearedFailedReason.label}</p>
              ) : null}
            </div>
          ) : null}

          {/* Past one-time reminder notice (ST7): cannot reopen without rescheduling */}
          {isOnce && !canReopen && taskState.reopenBlockedReason === "once_past" ? (
            <div role="status" className="rounded-xl bg-muted px-4 py-3 text-2sm text-muted-foreground">
              {t("unifiedGoalsOncePastNotice")}
            </div>
          ) : null}

          {/* Summary info panel (09.png, D2) */}
          <div className="divide-y divide-divider-subtle overflow-hidden rounded-xl bg-muted/50">
            {isActive && item.nextRunAt ? (
              <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
                <span className="text-muted-foreground">{t(isOnce ? "unifiedGoalsOnceScheduled" : "remindersColNextRun")}</span>
                <span className="font-medium text-foreground tabular-nums">{isOnce ? scheduleSubtitle : formatAt(item.nextRunAt, userTimeZone)}</span>
              </div>
            ) : null}
            <div className="flex items-center justify-between gap-4 px-4 py-3 text-sm">
              <span className="text-muted-foreground">{t("unifiedGoalsSendTo")}</span>
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                <TaskChannelLogo channel={item.channel} className="size-4" />
                {targetLabel(item)}
              </span>
            </div>
            {!isOnce ? (
              <div className="px-4 py-3">
                <button
                  type="button"
                  aria-expanded={instructionsOpen}
                  onClick={() => setInstructionsOpen((prev) => !prev)}
                  className="flex w-full items-center justify-between gap-4 text-left text-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                >
                  <span className="shrink-0 text-muted-foreground">{t("unifiedGoalsIntegrations")}</span>
                  <span className="flex min-w-0 items-center gap-1 text-foreground">
                    <span className="truncate text-2sm">{plain(item.instruction)}</span>
                    <ChevronDown
                      aria-hidden
                      className={cn("size-4 shrink-0 text-muted-foreground transition-transform duration-150", instructionsOpen && "rotate-180")}
                    />
                  </span>
                </button>
                {instructionsOpen ? (
                  <div className="mt-3 border-t border-divider-subtle pt-3 text-sm text-foreground">
                    <Markdown source={item.instruction} />
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>

          {organizationId && !isOnce ? <TaskApprovals organizationId={organizationId} item={item} /> : null}

          {/* Results / Run history (09.png) */}
          {showRunsSection ? (
          <section className="space-y-2">
            <h3 className="text-2sm font-medium text-muted-foreground">
              {isOnce ? t("unifiedGoalsRunHistory") : t("unifiedGoalsEachResult")}
            </h3>
            {isMissingSelectedRun(selectedRunId, item.simulationHistory) ? (
              <p role="status" className="rounded-lg bg-muted/60 px-3 py-2 text-2sm text-muted-foreground">
                {t("unifiedGoalsRunNotFound")}
              </p>
            ) : null}
            {activeOptimistic && (!watched || !runInProgress(watched.status)) ? (
              <div className="flex items-center gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm text-foreground">
                <Loader aria-hidden className="size-3.5 text-primary motion-safe:animate-spin" />
                <span>{t("unifiedGoalsRunningNow")}</span>
              </div>
            ) : null}

            {item.simulationHistory.length === 0 ? (
              <p className="text-sm text-muted-foreground">{t("unifiedGoalsNoRunsYet")}</p>
            ) : (
              <ul className="divide-y divide-divider-subtle">
                {item.simulationHistory.map((run) => {
                  const isExpanded = expandedRunId === run.id;
                  const bad = runNotSent(run.status);
                  const running = runInProgress(run.status);
                  const quiet = run.status === "skipped";
                  const shown = runReason(run);
                  const dotClass = bad
                    ? "bg-destructive"
                    : running
                      ? "bg-primary"
                      : quiet
                        ? "bg-subtle-foreground"
                        : "bg-success-dot";
                  const summaryLine =
                    run.messages[0]
                      ? plain(run.messages[0])
                      : shown?.label
                        ? shown.label
                        : t(runStatusKey(run.status));

                  return (
                    <li key={run.id} className={cn("py-2", selectedRunId === run.id && "rounded-lg bg-muted/60 px-2")}>
                      <button
                        type="button"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedRunId(isExpanded ? null : run.id)}
                        className="flex w-full items-center gap-3 py-1 text-left text-sm transition-colors duration-150 hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
                      >
                        <span aria-hidden className={cn("size-2 shrink-0 rounded-full", dotClass)} />
                        <span className={cn("min-w-0 flex-1 truncate", quiet ? "text-muted-foreground" : bad ? "font-medium text-destructive" : "text-foreground")}>
                          {running ? t("unifiedGoalsRunningNow") : summaryLine}
                        </span>
                        <span className="shrink-0 text-2sm text-muted-foreground tabular-nums">
                          {run.runAt ? dayText(run.runAt, locale, { timeZone: userTimeZone }) : ""}
                        </span>
                        <ChevronRight
                          aria-hidden
                          className={cn("size-4 shrink-0 text-subtle-foreground transition-transform duration-150", isExpanded && "rotate-90")}
                        />
                      </button>

                      {isExpanded ? (
                        <div className="mt-2 space-y-2 pl-5 text-2sm text-muted-foreground">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="tabular-nums">#{run.number}</span>
                            <span>·</span>
                            <span className="tabular-nums">{formatAt(run.runAt, userTimeZone)}</span>
                            {run.durationMs !== null ? (
                              <>
                                <span>·</span>
                                <span className="tabular-nums">{t("remindersRunDuration", { duration: formatDuration(run.durationMs, locale) })}</span>
                              </>
                            ) : null}
                            {shown ? (
                              <>
                                <span>·</span>
                                <span className={bad ? "text-destructive" : undefined}>{shown.label}</span>
                              </>
                            ) : null}
                          </div>

                          {run.messages.length > 0 ? (
                            <div className="space-y-1.5">
                              {run.messages.map((text, idx) => (
                                <p key={idx} className="rounded-lg bg-muted px-3 py-2 text-2sm whitespace-pre-wrap break-words text-foreground">
                                  {text}
                                </p>
                              ))}
                            </div>
                          ) : null}

                          {run.files.length > 0 ? (
                            <p className="text-xs break-all text-muted-foreground">
                              {t("remindersRecordFilesLabel")} {run.files.join(", ")}
                            </p>
                          ) : null}

                          <div className="flex flex-wrap gap-2 pt-1">
                            {run.channel === "web" && run.status === "delivered" ? (
                              <Link
                                href={run.job ? `/chat?job=${encodeURIComponent(run.job)}` : "/chat"}
                                className={buttonVariants({ variant: "outline", size: "sm" })}
                              >
                                {t("remindersOpenWebChat")}
                              </Link>
                            ) : null}
                            {run.status === "failed" && run.canResend ? (
                              <Button
                                variant="outline"
                                size="sm"
                                disabled={resendingRunId === run.id}
                                onClick={() => void handleResend(run)}
                              >
                                {resendingRunId === run.id ? <Loader className="size-3 motion-safe:animate-spin" /> : null}
                                {t("remindersResend")}
                              </Button>
                            ) : null}
                            {run.continuable ? (
                              <Link
                                href={`/chat?${new URLSearchParams({ ...(run.job ? { job: run.job } : {}), run: run.id }).toString()}`}
                                className={buttonVariants({ variant: "outline", size: "sm" })}
                              >
                                {t("remindersContinueRun")}
                              </Link>
                            ) : null}
                            {bad && isChannelProblem(run.reason) ? (
                              <Link href="/channels" className={buttonVariants({ variant: "outline", size: "sm" })}>
                                {t("remindersReconnect")}
                              </Link>
                            ) : null}
                          </div>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
          ) : null}
        </div>

        {/* Footer action */}
        {canRun ? (
          <div className="border-t border-divider-subtle px-6 py-4">
            <Button
              variant="outline"
              className="w-full"
              disabled={!ready || actions.submittingRunId === item.id}
              title={!ready ? t("remindersRunRejectedChannel") : creatorOnly ? t(privateChatNoteKey(item)) : undefined}
              onClick={() => void handleRunNow()}
            >
              <Play aria-hidden className="size-4" strokeWidth={1.7} />
              {t("remindersActionSimulate")}
            </Button>
            {notRun ? <p className="mt-2 text-center text-2sm"><RunNowNote itemId={item.id} result={notRun} link={false} /></p> : null}
          </div>
        ) : null}

        <ReminderFormDialog
          mode={formMode}
          onClose={() => setFormMode(null)}
          onSaved={() => {
            void load();
            reloadWorkbench();
          }}
        />
      </>
    );
  };

  return (
    <DiscussionDialog coexist={sideChatOpen} onClose={onClose} finalFocus={finalFocus}>
      {renderContent()}
    </DiscussionDialog>
  );
}

// ---- Event Automation Modal (?task={eventId}) — D2, O2 ----

function EventTaskModal({
  item,
  onClose,
  onChanged,
  onResume,
  onToggleComplete,
  finalFocus,
}: {
  item: EventItem;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
  onResume: (item: EventItem) => Promise<void>;
  onToggleComplete: (item: EventItem, complete: boolean) => Promise<void>;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { orgId } = useWorkbenchOrg();
  const { t, formatAt } = useReminderCopy();
  const waitingText = useWaitingText();
  const zone = useMemberTimeZone();
  const triggerLabel = useEventTriggerLabel();

  const [busy, setBusy] = React.useState(false);
  const [setupUrl, setSetupUrl] = React.useState<string | null>(null);
  const [editingDelivery, setEditingDelivery] = React.useState<Selection | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const { choices } = useEventChoices(item.mine && (item.deliveryChannel === "chat" || editingDelivery !== null));

  const { source, lastRun, deliveryPlatform } = item;
  const taskState = resolveTaskPauseState({ kind: "event", event: item });
  const webhook = source.kind === "webhook";
  const needsSetup = webhook && source.canManage && !source.id.startsWith("site_");
  const watch = pageWatch(source);
  const { problem, notice } = sourceState(source);
  const channel = choices?.channels.find((c) => c.id === item.deliverySlackChannel);
  const baseTarget =
    item.deliveryChannel === "slack_dm"
      ? t("eventDeliverySlack")
      : item.deliveryChannel === "web"
        ? t("eventDeliveryWeb")
        : deliveryPlatform && deliveryPlatform !== "slack"
          ? appNames[deliveryPlatform]
          : t("eventDeliveryChannel");
  const exactTarget = !choices
    ? baseTarget
    : channel
      ? `#${channel.name}`
      : deliveryPlatform === "teams" || (deliveryPlatform && deliveryPlatform !== "slack" && choices.apps.includes(deliveryPlatform))
        ? baseTarget
        : t("eventTargetUnavailable");

  const runAction = async (action: "setup" | "delivery" | "delete") => {
    if (!orgId) return;
    setBusy(true);
    try {
      const root = eventRoot(orgId);
      const res =
        action === "setup"
          ? await fetch(`${root}/sources/${source.id}/setup-link`, { method: "POST" })
          : await fetch(
              `${root}/handlers/${item.id}`,
              action === "delete"
                ? { method: "DELETE" }
                : {
                    method: "PATCH",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify(deliveryFields(editingDelivery!)),
                  },
            );
      if (!res.ok) throw new Error();
      if (action === "setup") {
        setSetupUrl((await res.json()).setupUrl);
        return;
      }
      toast.success(t(action === "delete" ? "eventDeleted" : "remindersToastSaved", { title: item.title }));
      setEditingDelivery(null);
      await onChanged();
      if (action === "delete") onClose();
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(false);
    }
  };

  const runStatusAction = async (run: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await run();
    } finally {
      setBusy(false);
    }
  };

  const canMenu = item.canManage || item.mine || (webhook && source.canManage);

  return (
    <>
      <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent
          showCloseButton={false}
          finalFocus={finalFocus}
          className="flex max-h-[88dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-[560px]"
        >
          <div className="flex items-start justify-between gap-3 px-6 pt-6 pb-4">
            <div className="min-w-0 flex-1">
              <DialogTitle className="text-lg leading-snug font-semibold break-words text-foreground">{item.title}</DialogTitle>
              <p className="mt-1 text-2sm text-muted-foreground">{triggerLabel(source)}</p>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {canMenu ? (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    aria-label={t("goalsMore")}
                    className={cn(buttonVariants({ variant: "ghost", size: "icon-sm" }), "rounded-full text-muted-foreground hover:text-foreground")}
                  >
                    <Ellipsis aria-hidden className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-48">
                    {item.mine ? (
                      <DropdownMenuItem
                        onClick={() =>
                          setEditingDelivery(
                            item.deliveryChannel === "chat"
                              ? { target: deliveryPlatform ?? "slack", channel: item.deliverySlackChannel ?? undefined }
                              : { target: item.deliveryChannel },
                          )
                        }
                      >
                        <Send aria-hidden className="size-4" />
                        {t("eventChangeDelivery")}
                      </DropdownMenuItem>
                    ) : null}
                    {webhook && source.canManage ? (
                      <DropdownMenuItem onClick={() => void runAction("setup")}>
                        <Link2 aria-hidden className="size-4" />
                        {t("eventNewLink")}
                      </DropdownMenuItem>
                    ) : null}
                    {taskState.canResume ? (
                      <DropdownMenuItem
                        disabled={busy}
                        onClick={() => void runStatusAction(() => onResume(item))}
                      >
                        {t("remindersActionResume")}
                      </DropdownMenuItem>
                    ) : null}
                    {taskState.canComplete ? (
                      <DropdownMenuItem
                        disabled={busy}
                        onClick={() => void runStatusAction(() => onToggleComplete(item, true))}
                      >
                        {t("unifiedGoalsActionMarkComplete")}
                      </DropdownMenuItem>
                    ) : null}
                    {taskState.canReopen ? (
                      <DropdownMenuItem
                        disabled={busy || Boolean(problem)}
                        onClick={() => void runStatusAction(() => onToggleComplete(item, false))}
                      >
                        {t("unifiedGoalsActionReopen")}
                      </DropdownMenuItem>
                    ) : null}
                    {item.canManage ? (
                      <>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem variant="destructive" onClick={() => setDeleting(true)}>
                          <Trash2 aria-hidden className="size-4" />
                          {t("delete")}
                        </DropdownMenuItem>
                      </>
                    ) : null}
                  </DropdownMenuContent>
                </DropdownMenu>
              ) : null}
              <CloseIconButton onClick={onClose} label={t("close")} />
            </div>
          </div>

          <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-6 pb-6">
            {problem ? (
              <div className="rounded-xl bg-destructive/10 px-4 py-3 text-sm text-destructive">
                {t(problem)}
                {watch ? source.lastError?.match(/ \(HTTP \d+\)/)?.[0] : null}
              </div>
            ) : taskState.systemPause && taskState.waiting ? (
              taskState.canResume || taskState.canComplete ? (
                <div role="status" className="space-y-3 rounded-xl bg-warning-bg px-4 py-3 text-sm text-warning">
                  <p className="font-medium break-words">{waitingText(taskState.waiting)}</p>
                  <div className="flex flex-wrap items-center gap-2">
                    {taskState.canResume ? (
                      <Button
                        type="button"
                        size="sm"
                        disabled={busy}
                        onClick={() => void runStatusAction(() => onResume(item))}
                      >
                        {t("remindersActionResume")}
                      </Button>
                    ) : null}
                    {taskState.canComplete ? (
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        disabled={busy}
                        onClick={() => void runStatusAction(() => onToggleComplete(item, true))}
                      >
                        {t("unifiedGoalsActionMarkComplete")}
                      </Button>
                    ) : null}
                  </div>
                </div>
              ) : (
                <div role="status" className="rounded-xl bg-muted px-4 py-3 text-sm text-muted-foreground">
                  <p className="break-words">{waitingText(taskState.waiting)}</p>
                </div>
              )
            ) : null}
            {notice && taskState.systemPause !== "reconnected" ? (
              <div className="rounded-xl bg-muted px-4 py-3 text-sm text-foreground">{t(notice)}</div>
            ) : null}

            {/* Summary info panel */}
            <div className="divide-y divide-divider-subtle overflow-hidden rounded-xl bg-muted/50 text-sm">
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="text-muted-foreground">{t("unifiedGoalsSendTo")}</span>
                <span className="font-medium text-foreground">{exactTarget}</span>
              </div>
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="text-muted-foreground">{t("eventSource")}</span>
                <span className="min-w-0 truncate font-medium text-foreground">
                  {watch ? (
                    <a className="text-primary underline" href={watch.url} target="_blank" rel="noreferrer">
                      {watch.url}
                    </a>
                  ) : (
                    source.name
                  )}
                </span>
              </div>
              <div className="flex items-center justify-between gap-4 px-4 py-3">
                <span className="text-muted-foreground">{t("eventType")}</span>
                <span className="font-medium text-foreground">
                  {t(item.handlerType === "script" ? "eventTypeScript" : "eventTypeAgent")}
                </span>
              </div>
            </div>

            {editingDelivery ? (
              <div className="space-y-3 rounded-xl border border-border bg-card p-4">
                <EventDestination value={editingDelivery} onChange={setEditingDelivery} personal={source.kind === "app" && item.visibility === "personal"} />
                <div className="flex gap-2">
                  <Button size="sm" disabled={busy || !canDeliver(editingDelivery, choices)} onClick={() => void runAction("delivery")}>
                    {t("save")}
                  </Button>
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => setEditingDelivery(null)}>
                    {t("cancel")}
                  </Button>
                </div>
              </div>
            ) : null}

            {/* Webhook setup & signature guide (O6) */}
            {needsSetup ? (
              <div className="space-y-3 rounded-xl border border-border bg-muted/30 p-4 text-sm">
                <div className="flex flex-wrap items-center gap-2">
                  {setupUrl ? (
                    <a className={buttonVariants({ size: "sm" })} href={setupUrl} target="_blank" rel="noreferrer">
                      {t("eventOpenLink")}
                    </a>
                  ) : null}
                  <Button size="sm" variant="outline" disabled={busy} onClick={() => void runAction("setup")}>
                    {t("eventNewLink")}
                  </Button>
                </div>
                {item.inboundUrl ? (
                  <WebhookGuide url={item.inboundUrl} shared={source.webhookAuthMode === "shared_token"} />
                ) : null}
              </div>
            ) : null}

            {/* Instruction & script (O6) */}
            <div className="space-y-2 text-sm">
              <p className="whitespace-pre-wrap text-foreground">{item.instruction}</p>
              {item.filterDescription ? <p className="text-2sm text-muted-foreground">{item.filterDescription}</p> : null}
            </div>

            {item.scriptSource ? (
              <pre
                tabIndex={0}
                aria-label={t("eventScript")}
                className="max-h-80 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono text-xs leading-5 text-foreground"
              >
                {item.scriptSource}
              </pre>
            ) : null}

            {/* Last run */}
            <section className="space-y-2">
              <h3 className="text-2sm font-medium text-muted-foreground">{t("unifiedGoalsRunHistory")}</h3>
              {item.lastRunAt ? (
                <div className="space-y-2 rounded-xl border border-border bg-card p-4 text-sm">
                  <div className="flex items-center justify-between gap-3">
                    <span className="font-medium text-foreground">
                      {lastRun ? t(EVENT_RUN_LABELS[lastRun.status]) : t("remindersColLastRun")}
                    </span>
                    <span className="text-2sm text-muted-foreground tabular-nums">{formatAt(item.lastRunAt, zone)}</span>
                  </div>
                  {lastRun?.status === "completed" && lastRun.output ? (
                    <p className="rounded-lg bg-muted/50 p-3 text-2sm whitespace-pre-wrap text-foreground">{lastRun.output}</p>
                  ) : null}
                  {item.lastError ? (
                    <p className="rounded-lg bg-destructive/10 p-3 text-2sm whitespace-pre-wrap text-destructive">{item.lastError}</p>
                  ) : null}
                </div>
              ) : (
                <p className="text-sm text-muted-foreground">{t("unifiedGoalsNoRunsYet")}</p>
              )}
            </section>
          </div>
        </DialogContent>
      </Dialog>

      <AlertDialog open={deleting} onOpenChange={setDeleting}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("eventDeleteTitle", { title: item.title })}</AlertDialogTitle>
            <AlertDialogDescription>
              {t(watch ? "eventPageDelete" : source.kind === "app" ? "eventAppDeleteBody" : "eventDeleteBody")}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive text-destructive-foreground" disabled={busy} onClick={() => void runAction("delete")}>
              {t("delete")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function CloseIconButton({ onClick, label }: { onClick: () => void; label: string }) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      onClick={onClick}
      className="rounded-full bg-muted text-muted-foreground hover:bg-accent hover:text-foreground"
    >
      <X aria-hidden className="size-4" />
    </Button>
  );
}
