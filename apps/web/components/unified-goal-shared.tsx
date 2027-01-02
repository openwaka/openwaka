"use client";

import * as React from "react";
import { toast } from "sonner";
import { ChevronDown } from "lucide-react";
import { cn } from "cn";

import { TeammatePicker } from "@/components/connector-access";
import { GoalCapDialog, GoalPeopleRemoveDialog, GoalRestartDialog, GoalShareDialog } from "@/components/goal-dialogs";
import { GoalChecksLeft, goalEnded } from "@/components/goal-parts";
import { scheduleText } from "@/components/reminder-parts";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { useWorkbenchOrg } from "@/components/workbench-state";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { cadenceOf, describeSchedule } from "@/lib/api/reminder-view-model";
import { changeOrgGoal, fetchOrgGoal, type OrgGoalChange } from "@/lib/api/real-client";
import { errorCopyKey } from "@/lib/error-copy";
import { pageWatch, type EventSource } from "@/lib/event-view-model";
import { headline } from "@/lib/goal-days";
import type { GoalDetail, GoalSharePreview, GoalSummary } from "@/lib/goals";
import { useLocale } from "@/lib/i18n";
import { intervalText, localeTag, type Locale } from "@/lib/locale";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { parseLocalDateTime, wallToInstant } from "@waka/db/reminder-schedule";
import type { ReminderItem } from "@/lib/state";
import {
  onceScheduledRun,
  resolveTeamBalanceState,
  wasOnceReminded,
  type TeamBalanceState,
  type UnifiedGoalItem,
  type WaitingHint,
} from "@/lib/unified-goals";

/** Read the team's credit balance via the existing lightweight balance resource, preserving stale data across refresh errors. */
export function useTeamBalanceState(): TeamBalanceState {
  const { orgId, billingEnabled } = useWorkbenchOrg();
  const query = useOrgResource(billingEnabled && orgId ? orgResources.billingBalance(orgId) : null);
  return React.useMemo(
    () =>
      resolveTeamBalanceState({
        billingEnabled,
        orgId,
        balanceMicros: query.data?.balanceMicros,
        error: query.error,
      }),
    [billingEnabled, orgId, query.data?.balanceMicros, query.error],
  );
}

/** Small green Waka status mark shown beside the "In progress" section heading. */
export function ActiveWakaIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 20 20"
      className={cn("size-5 shrink-0", className)}
    >
      <circle cx="10" cy="10" r="10" className="fill-success-dot" />
      <circle cx="7.4" cy="10.2" r="1.4" fill="#FFFFFF" />
      <path d="M11.1 10.6Q12.5 8.8 13.9 10.6" fill="none" stroke="#FFFFFF" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}

/** Format a waiting hint into a single localized line. */
export function useWaitingText() {
  const { t, locale } = useLocale();
  return React.useCallback(
    (waiting: WaitingHint): string => {
      if (waiting.forOwner) {
        const detail = waiting.detail ? headline(waiting.detail, locale) : null;
        if (waiting.kind === "answer") {
          return detail
            ? t("unifiedGoalsWaitColleagueAnswer", { name: waiting.forOwner, detail })
            : t("unifiedGoalsWaitColleagueAnswerShort", { name: waiting.forOwner });
        }
        if (waiting.kind === "approval") {
          return detail
            ? t("unifiedGoalsWaitColleagueApproval", { name: waiting.forOwner, detail })
            : t("unifiedGoalsWaitColleagueApprovalShort", { name: waiting.forOwner });
        }
        if (waiting.kind === "team_credits") {
          return t("unifiedGoalsWaitTeamCredits");
        }
        if (waiting.kind === "team_credits_ready") {
          return t("unifiedGoalsWaitColleagueTeamCreditsReady", { name: waiting.forOwner });
        }
        return detail
          ? t("unifiedGoalsWaitColleague", { name: waiting.forOwner, detail })
          : t("unifiedGoalsWaitColleagueShort", { name: waiting.forOwner });
      }
      switch (waiting.kind) {
        case "answer": {
          const detail = waiting.detail ? headline(waiting.detail, locale) : null;
          return detail ? t("unifiedGoalsWaitAnswer", { detail }) : t("unifiedGoalsWaitAnswerShort");
        }
        case "approval": {
          const detail = waiting.detail ? headline(waiting.detail, locale) : null;
          return detail ? t("unifiedGoalsWaitApproval", { detail }) : t("unifiedGoalsWaitApprovalShort");
        }
        case "credits":
          return t("unifiedGoalsWaitCredits");
        case "team_credits":
          return t("unifiedGoalsWaitTeamCredits");
        case "team_credits_ready":
          return t("unifiedGoalsWaitTeamCreditsReady");
        case "delivery":
          return t("unifiedGoalsWaitDelivery");
        case "run_failed":
          return t("unifiedGoalsWaitRunFailed");
        case "run_unconfirmed":
          return t("unifiedGoalsWaitRunUnconfirmed");
        case "event_failures":
          return t("unifiedGoalsWaitEventFailures");
        case "reconnected":
          return t("unifiedGoalsWaitReconnected");
        case "delivery_failed":
          return t("unifiedGoalsWaitDeliveryFailed");
        case "creator_left":
          return t("unifiedGoalsWaitCreatorLeft");
        case "auto_paused":
          return t("unifiedGoalsWaitAutoPaused");
        case "reconnect":
          return waiting.detail
            ? t("unifiedGoalsWaitReconnectApp", { app: waiting.detail })
            : t("unifiedGoalsWaitReconnect");
        case "takeover":
          return t("unifiedGoalsWaitTakeover");
        case "takeover_returned":
          return t("unifiedGoalsWaitTakeoverReturned");
      }
    },
    [locale, t],
  );
}

/** Human-readable trigger phrase for an event automation (e.g. "When a new email arrives"). */
export function useEventTriggerLabel() {
  const { t, locale } = useLocale();
  return React.useCallback(
    (source: EventSource): string => {
      const watch = pageWatch(source);
      if (watch) {
        try {
          return t("eventWhenPage", { page: new URL(watch.url).host, interval: intervalText(watch.everyMinutes, locale) });
        } catch {
          return t("eventWhenPage", { page: watch.url, interval: intervalText(watch.everyMinutes, locale) });
        }
      }
      switch (source.kind) {
        case "webhook":
          return t("eventWhenWebhook");
        case "slack_channel":
          return source.slackChannelId ? t("eventWhenMessage", { channel: `Slack ${source.name}` }) : t("eventWhenAnySlack");
        case "teams_channel":
          return t("eventWhenMessage", { channel: `Teams ${source.name}` });
        case "app":
          return source.appTriggerId === "gmail.on_message_received"
            ? t("eventWhenEmail")
            : t("eventWhenApp", { app: source.name.split(" · ")[0] ?? source.name });
      }
    },
    [locale, t],
  );
}

function formatNextDate(iso: string, timeZone: string, locale: Locale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(date);
  if (locale === "zh") {
    const md = new Intl.DateTimeFormat("zh-CN", { timeZone, month: "numeric", day: "numeric" }).format(date);
    const weekday = new Intl.DateTimeFormat("zh-CN", { timeZone, weekday: "short" }).format(date);
    const parts = md.match(/(\d+)\D+(\d+)/);
    const dayText = parts ? `${parts[1]} 月 ${parts[2]} 日` : md;
    return `${dayText}（${weekday}）${time}`;
  }
  const day = new Intl.DateTimeFormat(localeTag(locale), {
    timeZone,
    month: "short",
    day: "numeric",
    weekday: "short",
  }).format(date);
  return `${day} ${time}`;
}

/** Format a goal's non-web origin label (e.g. "Slack #sales", "Slack", or "Teams"). */
export function formatGoalSource(source: GoalSummary["source"] | null | undefined): string | null {
  if (!source) return null;
  if (source.app === "slack") {
    return source.channelName ? `Slack #${source.channelName}` : "Slack";
  }
  if (source.app === "teams") {
    return "Teams";
  }
  return null;
}

/** Resolve the ISO timestamp for a one-time reminder (preferring its nextRunAt or scheduled wall time). */
function onceReminderIso(reminder: Pick<ReminderItem, "schedule" | "timeZone" | "nextRunAt">, fallbackZone: string): string | null {
  if (reminder.nextRunAt) return reminder.nextRunAt;
  if (reminder.schedule?.kind !== "once" || !reminder.schedule.at) return null;
  const zone = reminder.timeZone || fallbackZone;
  const wall = parseLocalDateTime(reminder.schedule.at);
  return wall ? wallToInstant(wall, zone).toISOString() : null;
}

/** Format a one-time reminder's date/time for the list and modal (L3), in the viewer's zone like every other time. */
export function formatOnceDateTime(
  reminder: Pick<ReminderItem, "schedule" | "timeZone" | "nextRunAt" | "status" | "simulationHistory">,
  viewerZone: string,
  locale: Locale,
  t: ReturnType<typeof useLocale>["t"],
): string {
  if (wasOnceReminded(reminder)) {
    const run = onceScheduledRun(reminder);
    const iso = run?.runAt || onceReminderIso(reminder, viewerZone);
    const time = iso ? formatNextDate(iso, viewerZone, locale) : describeSchedule(reminder.schedule, locale);
    return t("unifiedGoalsOnceReminded", { time });
  }
  const iso = onceReminderIso(reminder, viewerZone);
  return iso ? formatNextDate(iso, viewerZone, locale) : describeSchedule(reminder.schedule, locale);
}

/** One-line schedule description for a recurring or one-time task in the unified list (L3). */
export function useScheduleSummary() {
  const { t, locale } = useLocale();
  const viewerZone = useMemberTimeZone();
  return React.useCallback(
    (reminder: ReminderItem): string => {
      if (reminder.schedule?.kind === "once") {
        return formatOnceDateTime(reminder, viewerZone, locale, t);
      }
      const cadence = cadenceOf(reminder.schedule);
      if (cadence === "daily" || cadence === "workdays") {
        return scheduleText(reminder, viewerZone, locale);
      }
      if (reminder.status === "active" && reminder.nextRunAt) {
        return t("unifiedGoalsNextAt", { time: formatNextDate(reminder.nextRunAt, viewerZone, locale) });
      }
      return scheduleText(reminder, viewerZone, locale);
    },
    [locale, t, viewerZone],
  );
}

/** Format visibility label shown on the right of a goal row (L2, T1). */
export function formatVisibilityLabel(
  item: Pick<UnifiedGoalItem, "visibility" | "people">,
  locale: Locale,
  t: ReturnType<typeof useLocale>["t"],
  options: { teamTab: boolean; currentUserName?: string | null },
): string | null {
  if (item.visibility === "org") return t("unifiedGoalsVisibilityTeam");
  if (item.visibility === "personal") return options.teamTab ? t("unifiedGoalsVisibilityOnlyYou") : null;

  const people = item.people;
  if (!people.length) return options.teamTab ? t("unifiedGoalsVisibilityOnlyYou") : null;

  const sep = locale === "zh" ? "、" : ", ";
  if (options.teamTab) {
    if (people.length === 1) return t("unifiedGoalsVisibilityOnlyYou");
    if (people.length === 2) {
      const other = people.find((p) => p.name !== options.currentUserName)?.name ?? people[0]!.name;
      const you = locale === "zh" ? "你" : locale === "de" ? "Du" : locale === "pt-BR" ? "Você" : "You";
      return `${you}${sep}${other}`;
    }
    return t("unifiedGoalsVisibilityYouAndOthers", { count: people.length });
  }

  const names = people.slice(0, 3).map((p) => p.name).join(sep);
  return people.length > 3 ? `${names} +${people.length - 3}` : names;
}

export type PendingShare = NonNullable<GoalDetail["pendingShare"]>;

function currentAudience(goal: GoalDetail) {
  return goal.visibility === "org" ? null : (goal.people ?? []).map(person => person.name);
}

function useShareCopy() {
  const { t, locale } = useLocale();
  return (key: "goalsSharePending" | "goalsShareWaiting" | "goalsShareDone", people: string[] | null) =>
    t(key, { names: people ? new Intl.ListFormat(locale).format(people) : t("unifiedGoalsVisibilityTeam") });
}

async function undoShare(org: string, goal: string, id: string, t: ReturnType<typeof useLocale>["t"], refresh: () => Promise<unknown>) {
  const { status, body } = await changeOrgGoal(org, goal, { action: "cancel_share", id });
  toast.dismiss(id);
  if (status !== 200 || (!body.cancelled && !body.shared)) toast.error(t("goalsShareUnknown"));
  else if (body.shared) toast(t("goalsShareLate"));
  await refresh();
}

/** Reopening the goal reads the committed audience or the outstanding request. It never retries a share. */
export function GoalShareStatus({ goal, refresh, onRetry }: {
  goal: GoalDetail; refresh: () => Promise<unknown>; onRetry?: () => void;
}) {
  const { orgId } = useWorkbenchOrg();
  const { t } = useLocale();
  const copy = useShareCopy();
  const pending = goal.pendingShare;
  if (!orgId || !goal.mine || (!pending && !goal.shareId)) return null;
  const names = currentAudience(goal);
  return <div role="status" className="flex items-center justify-between gap-2 px-3 py-2 text-sm text-muted-foreground">
    <span>{pending ? pending.failed ? t("goalsShareFailed") : copy("goalsShareWaiting", pending.names) : copy("goalsShareDone", names)}</span>
    {pending && !pending.failed && <Button size="sm" variant="outline" onClick={() => void undoShare(orgId, goal.id, pending.id, t, refresh)}>{t("skillsUndo")}</Button>}
    {pending?.failed && onRetry && <Button size="sm" variant="outline" onClick={onRetry}>{t("unifiedGoalsActionVisibility")}</Button>}
  </div>;
}

export function useWatchGoalShare() {
  const { t } = useLocale();
  const copy = useShareCopy();
  // Poll for confirmation only. Closing the page has no effect on the server's decision.
  return async (orgId: string, goalId: string, pending: PendingShare, onChanged: () => Promise<unknown>) => {
    let undoing = false;
    toast(copy("goalsSharePending", pending.names), {
      id: pending.id, duration: 6000,
      action: { label: t("skillsUndo"), onClick: () => {
        undoing = true;
        void undoShare(orgId, goalId, pending.id, t, onChanged);
      } },
    });
    await onChanged();
    for (let i = 0; i < 6 && !undoing; i++) {
      await new Promise(resolve => setTimeout(resolve, i === 0 ? 6000 : 1000));
      if (undoing) return;
      const { status, body } = await fetchOrgGoal(orgId, goalId);
      const current = body.goal as GoalDetail | undefined;
      if (status !== 200 || !current || undoing) continue;
      if (current.shareId === pending.id) toast.success(copy("goalsShareDone", currentAudience(current)));
      else if (current.pendingShare?.failed && current.pendingShare.id === pending.id) toast.error(t("goalsShareFailed"));
      else if (current.pendingShare?.id === pending.id) continue;
      await onChanged();
      return current.shareId === pending.id;
    }
    if (!undoing) toast.error(t("goalsShareUnknown"));
  };
}

type Audience = "personal" | "people" | "org";

/**
 * Compact "Who can see this" dialog matching the canvas (screen 36):
 * Only me | Specific people (expands inline TeammatePicker) | Whole team.
 */
export function GoalVisibilityDialog({
  open,
  goal,
  onClose,
  onChanged,
  finalFocus,
}: {
  open: boolean;
  goal: Pick<GoalSummary, "id" | "app" | "mine" | "visibility" | "people" | "state" | "protectedHistory" | "replacedBy"> | null;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { orgId } = useWorkbenchOrg();
  if (!open || !goal || !orgId) return null;
  return (
    <GoalVisibilityDialogBody
      key={`${goal.id}:${goal.visibility}:${(goal.people ?? []).map((p) => p.memberId).join(",")}`}
      orgId={orgId}
      goal={goal}
      onClose={onClose}
      onChanged={onChanged}
      finalFocus={finalFocus}
    />
  );
}

function GoalVisibilityDialogBody({
  orgId,
  goal,
  onClose,
  onChanged,
  finalFocus,
}: {
  orgId: string;
  goal: Pick<GoalSummary, "id" | "app" | "mine" | "visibility" | "people" | "state" | "protectedHistory" | "replacedBy">;
  onClose: () => void;
  onChanged: () => Promise<unknown>;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  const { t } = useLocale();
  const people = React.useMemo(() => goal.people ?? [], [goal.people]);
  const savedIds = React.useMemo(() => people.map((p) => p.memberId), [people]);
  const initialMode: Audience = goal.visibility === "org" ? "org" : savedIds.length > 0 ? "people" : "personal";
  const [mode, setMode] = React.useState<Audience>(initialMode);
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [selectedIds, setSelectedIds] = React.useState<string[]>(savedIds);
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [confirm, setConfirm] = React.useState<"share" | "alone" | "remove" | null>(null);
  const ended = goalEnded(goal);

  const [preview, setPreview] = React.useState<GoalSharePreview | null>(null);
  const firstShare = initialMode === "personal";
  const protectedHistory = firstShare || goal.protectedHistory;

  const watchShare = useWatchGoalShare();
  const { data, reload } = useOrgResource(firstShare ? orgResources.goal(orgId, goal.id) : null,
    { revalidateOnMount: true, refreshInterval: data => {
      const attempt = (data?.goal as GoalDetail | undefined)?.pendingShare;
      return attempt && !attempt.failed ? 1000 : 0;
    } });
  const detail = data?.goal as GoalDetail | undefined;

  const runChanges = async (...inputs: OrgGoalChange[]) => {
    setBusy(true);
    setError(null);
    for (const input of inputs) {
      const { status, body } = await changeOrgGoal(orgId, goal.id, input);
      if (input.action === "preview_restart" && status === 200 && body.preview) {
        setPreview(body.preview as GoalSharePreview);
        setBusy(false);
        return true;
      }
      if (status === 202 && body.pending) {
        // Only an opening grant can be pending. Switching from team to named readers is immediate.
        onClose();
        void watchShare(orgId, goal.id, body.pending as PendingShare, onChanged);
        return true;
      }
      if (status !== 200) {
        const code = typeof body.error === "string" ? body.error : `HTTP ${status}`;
        setError(t(errorCopyKey(code)));
        setBusy(false);
        return false;
      }
    }
    await onChanged();
    setBusy(false);
    return true;
  };

  const choose = (next: Audience) => {
    if (busy) return;
    setError(null);
    if (next === "people") {
      setMode("people");
      setPickerOpen(true);
      return;
    }
    setPickerOpen(false);
    if (next === "org") {
      if (goal.visibility === "org") {
        setMode("org");
        return;
      }
      setConfirm("share");
      return;
    }
    if (savedIds.length > 0) {
      setConfirm("alone");
      return;
    }
    if (goal.visibility === "org") {
      void runChanges({ action: "visibility", visibility: "personal" }).then((ok) => {
        if (ok) setMode("personal");
      });
    } else {
      setMode("personal");
    }
  };

  const peopleChanged =
    selectedIds.length !== savedIds.length || selectedIds.some((id) => !savedIds.includes(id));

  const savePeople = async () => {
    if (!peopleChanged) {
      setPickerOpen(false);
      return;
    }
    if (selectedIds.length === 0 && savedIds.length > 0) {
      setConfirm("remove");
      return;
    }
    const ok = await runChanges(
      { action: "people", memberIds: selectedIds },
      ...(goal.visibility === "org" ? [{ action: "visibility", visibility: "personal" } as const] : []),
    );
    if (ok) setPickerOpen(false);
  };

  const pillClass = (active: boolean) =>
    cn(
      "inline-flex h-9 items-center gap-1 rounded-md border px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
      active
        ? "border-primary bg-primary/5 text-primary"
        : "border-input bg-card text-foreground hover:bg-accent",
    );

  return (
    <>
      <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent finalFocus={finalFocus} className="max-h-[90dvh] overflow-y-auto sm:max-w-[460px]">
          <DialogHeader className="pr-8">
            <DialogTitle>{t("unifiedGoalsActionVisibility")}</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            {detail?.pendingShare && !detail.pendingShare.failed ? (
              <GoalShareStatus goal={detail} refresh={async () => { await reload(); await onChanged(); }} />
            ) : <>
            <div role="group" aria-label={t("unifiedGoalsActionVisibility")} className="flex flex-wrap gap-2">
              <button
                type="button"
                aria-pressed={mode === "personal"}
                disabled={busy}
                onClick={() => choose("personal")}
                className={pillClass(mode === "personal")}
              >
                {t("unifiedGoalsVisibilityOnlyMe")}
              </button>
              <button
                type="button"
                aria-pressed={mode === "people"}
                aria-expanded={pickerOpen}
                disabled={busy}
                onClick={() => choose("people")}
                className={pillClass(mode === "people")}
              >
                {t("unifiedGoalsVisibilityPeople")}
                <ChevronDown aria-hidden className={cn("size-4 transition-transform duration-150", pickerOpen && "rotate-180")} />
              </button>
              <button
                type="button"
                aria-pressed={mode === "org"}
                disabled={busy}
                onClick={() => choose("org")}
                className={pillClass(mode === "org")}
              >
                {t("unifiedGoalsVisibilityTeam")}
              </button>
            </div>

            {pickerOpen ? (
              <div className="space-y-3">
                <TeammatePicker
                  organizationId={orgId}
                  saved={savedIds}
                  selected={selectedIds}
                  disabled={busy}
                  max={20}
                  hint={protectedHistory ? "goalsShareBoundary" : ended ? "goalsPeopleNoteEnded" : "goalsPeopleNote"}
                  onChange={(ids) => {
                    setSelectedIds(ids);
                    setError(null);
                  }}
                />
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="outline" size="sm" disabled={busy} onClick={() => setPickerOpen(false)}>
                    {t("cancel")}
                  </Button>
                  <Button type="button" size="sm" disabled={busy || !peopleChanged} onClick={() => void savePeople()}>
                    {t("save")}
                  </Button>
                </div>
              </div>
            ) : null}

            {!pickerOpen && <p className="text-2sm text-muted-foreground">
              {mode === "personal" ? t("unifiedGoalsVisibilityPrivateNote") : t(protectedHistory ? "goalsShareBoundary" : "unifiedGoalsVisibilitySharedNote")}
            </p>}
            {!pickerOpen && mode !== "personal" && goal.mine && goal.app === "web" && !goal.replacedBy && !protectedHistory && (
              <Button variant="outline" size="sm" disabled={busy} onClick={() => void runChanges({ action: "preview_restart" })}>
                {t("goalsRestartShare")}
              </Button>
            )}
            </>}
            {error ? <p role="alert" className="text-2sm text-destructive">{error}</p> : null}
          </div>
        </DialogContent>
      </Dialog>

      {preview && (
        <GoalRestartDialog preview={preview} onClose={() => setPreview(null)} onConfirm={() => {
          setPreview(null);
          void runChanges({ action: "restart_share", revision: preview.revision }).then(ok => {
            if (ok) onClose();
          });
        }} />
      )}

      <GoalShareDialog
        open={confirm === "share"}
        protectedHistory={protectedHistory}
        ended={ended}
        onClose={() => setConfirm(null)}
        onShare={() => {
          setConfirm(null);
          void runChanges({ action: "visibility", visibility: "org" }).then((ok) => {
            if (ok) setMode("org");
          });
        }}
      />

      <GoalPeopleRemoveDialog
        open={confirm === "alone" || confirm === "remove"}
        stays={confirm === "remove" && goal.visibility === "org"}
        people={people}
        onClose={() => setConfirm(null)}
        onRemove={() => {
          const isAlone = confirm === "alone";
          setConfirm(null);
          void runChanges(
            { action: "people", memberIds: [] },
            ...(isAlone && goal.visibility === "org" ? [{ action: "visibility", visibility: "personal" } as const] : []),
          ).then((ok) => {
            if (ok) {
              setSelectedIds([]);
              setPickerOpen(false);
              if (isAlone) setMode("personal");
            }
          });
        }}
      />
    </>
  );
}

/** Loads a goal's credit cap on demand when opened from the unified list menu or reopen cap prompt. */
export function GoalCapModalLoader({
  goalId,
  mode = "cap",
  onClose,
  onSaved,
}: {
  goalId: string | null;
  mode?: "cap" | "reopen";
  onClose: () => void;
  onSaved: () => Promise<unknown>;
}) {
  const { orgId } = useWorkbenchOrg();
  const { data } = useOrgResource(goalId && orgId ? orgResources.goal(orgId, goalId) : null);
  const goal = data?.goal as GoalDetail | undefined;
  const [busy, setBusy] = React.useState(false);

  if (!goalId || !orgId) return null;

  if (!goal) {
    return (
      <Dialog open onOpenChange={(next) => { if (!next) onClose(); }}>
        <DialogContent className="sm:max-w-[420px]">
          <Skeleton className="h-6 w-32" />
          <Skeleton className="h-10 w-full" />
        </DialogContent>
      </Dialog>
    );
  }

  if (!goal.credits) return null;

  return (
    <GoalCapDialog
      open
      credits={goal.credits}
      note={<GoalChecksLeft checksLeft={goal.credits.checksLeft} className="text-2sm" />}
      busy={busy}
      onClose={onClose}
      onSave={async (capCredits) => {
        setBusy(true);
        const payload: OrgGoalChange =
          mode === "reopen" ? { action: "reopen", capCredits } : { action: "cap", capCredits };
        const { status, body } = await changeOrgGoal(orgId, goalId, payload);
        setBusy(false);
        if (status !== 200) return typeof body.error === "string" ? body.error : `HTTP ${status}`;
        await onSaved();
        return null;
      }}
    />
  );
}
