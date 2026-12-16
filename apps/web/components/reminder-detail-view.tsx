"use client";

import * as React from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Ban, Check, ChevronRight, Clock, Copy, Download, Loader, Minus, Pause, Pencil, Play, RotateCcw, X } from "lucide-react";
import { cn } from "cn";

import { RowActionsMenu } from "@/components/data-table";
import { Markdown } from "@/components/markdown";
import { PageLoadError } from "@/components/page-header";
import { PersonAvatar } from "@/components/person-avatar";
import { ReminderFormDialog, type ReminderFormMode } from "@/components/reminder-form-dialog";
import {
  MetaDot,
  ReminderCancelDialog,
  ReminderStatusPill,
  TaskChannelLogo,
  isPrivateChat,
  privateChatNoteKey,
  runStatusKey,
  statusKey,
  useChannelReady,
  useReminderActions,
  useReminderCopy,
} from "@/components/reminder-parts";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { describeSchedule, mapApiReminderToDemo } from "@/lib/api/reminder-view-model";
import { LoadError, loadErrorText, orgResources, useOrgResource } from "@/lib/org-data";
import { errorCopyKey } from "@/lib/error-copy";
import { formatDuration, isChannelProblem, failingRun, runHistoryCsv } from "@/lib/reminder-view-model";
import { useDemo, type ReminderItem, type SimulationRecord } from "@/lib/state";
import { runInProgress, runNotSent, type RunStatus } from "@waka/db/turn-outcome";

/** Polling interval while the latest run is unfinished or just after Run now. */
const RUN_POLL_MS = 5_000;
/** Number of runs returned per detail request. Keep in sync with REMINDER_DETAIL_RUNS on the server. */
const DETAIL_RUNS = 50;

type Loaded = { kind: "loading" } | { kind: "ready"; item: ReminderItem } | { kind: "not_found" } | { kind: "error"; error: string };
type Tab = "instructions" | "runs";


export function ReminderDetailView({ reminderId }: { reminderId: string }) {
  const { state, organizationId, dataSource } = useDemo();
  const router = useRouter();
  const { locale, t, formatAt, targetLabel } = useReminderCopy();
  const userTimeZone = useMemberTimeZone();
  const channelReady = useChannelReady();
  const actions = useReminderActions();

  const resource = useOrgResource(organizationId ? orgResources.reminder(organizationId, reminderId) : null);
  const reminderBody = resource.data?.reminder;
  const readyItem = React.useMemo(
    () => (reminderBody ? mapApiReminderToDemo(reminderBody as Parameters<typeof mapApiReminderToDemo>[0]) : null),
    [reminderBody],
  );
  // After a successful load, keep the last result if a background refresh fails. A 404 means the task is gone.
  const loaded: Loaded =
    resource.error instanceof LoadError && resource.error.status === 404
      ? { kind: "not_found" }
      : readyItem
        ? { kind: "ready", item: readyItem }
        : resource.error
          ? { kind: "error", error: loadErrorText(resource.error) }
          : resource.data
            ? { kind: "error", error: "rejected" }
            : { kind: "loading" };
  // Open run history when arriving from Run now in the list. The workbench confirms the session on the client before rendering, so window exists here.
  const [tab, setTab] = React.useState<Tab>(() =>
    typeof window !== "undefined" && new URLSearchParams(window.location.search).get("tab") === "runs" ? "runs" : "instructions",
  );
  const [formMode, setFormMode] = React.useState<ReminderFormMode | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<ReminderItem | null>(null);
  /** After Run now, remember the latest run ID and show Queued until a new run appears. */
  const [pendingRun, setPendingRun] = React.useState<{ latestRunId: string | null } | null>(null);
  const menuRef = React.useRef<HTMLButtonElement | null>(null);
  const formTriggerRef = React.useRef<HTMLElement | null>(null);

  const load = resource.reload;

  // Refresh details after the workbench reloads the list for a pause, edit, cancellation or manual run. The cache handles the initial load.
  const listVersion = state.reminders.find((item) => item.id === reminderId);
  const seenVersion = React.useRef(listVersion);
  React.useEffect(() => {
    const previous = seenVersion.current;
    seenVersion.current = listVersion;
    if (previous && listVersion && previous !== listVersion) void load();
  }, [load, listVersion]);

  const item = loaded.kind === "ready" ? loaded.item : null;
  const latest = item?.simulationHistory[0] ?? null;
  const runQueued = pendingRun !== null && (latest?.id ?? null) === pendingRun.latestRunId;
  // Poll while the latest run can still change; the same rule decides the spinner icon below.
  const unfinished = latest ? runInProgress(latest.status) : false;
  const polling = runQueued || unfinished;
  const loadRef = React.useRef(load);
  React.useEffect(() => {
    loadRef.current = load;
  }, [load]);
  React.useEffect(() => {
    if (!polling) return;
    const timer = window.setInterval(() => void loadRef.current(), RUN_POLL_MS);
    return () => window.clearInterval(timer);
  }, [polling]);

  if (loaded.kind === "loading" || dataSource !== "live") {
    return (
      <div aria-busy="true" className="space-y-6">
        <Skeleton className="h-3.5 w-40" />
        <Skeleton className="h-8 w-72" />
        <Skeleton className="h-3.5 w-96 max-w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }
  if (loaded.kind === "not_found") {
    return (
      <div className="space-y-6">
        <Breadcrumb title={null} />
        <div className="flex flex-col items-center gap-1.5 rounded-xl border border-border bg-card px-4 py-12 text-center">
          <p className="text-sm font-medium text-foreground">{t("remindersNotFoundTitle")}</p>
          <p className="text-[13px] text-muted-foreground">{t("remindersNotFoundDesc")}</p>
          <Button className="mt-4" variant="outline" nativeButton={false} render={<Link href="/reminders" />}>
            {t("remindersBackToList")}
          </Button>
        </div>
      </div>
    );
  }
  if (loaded.kind === "error" || !item) {
    return (
      <div className="space-y-6">
        <Breadcrumb title={null} />
        <PageLoadError
          message={t("syncError", { error: t(errorCopyKey(loaded.kind === "error" ? loaded.error : "rejected")) })}
          onRetry={() => void load()}
        />
      </div>
    );
  }

  const manage = item.canManage;
  const isActive = item.status === "active";
  const isCancelled = item.status === "cancelled";
  const isCompleted = item.status === "completed";
  const privateChat = isPrivateChat(item);
  const ready = channelReady(item);
  const canRun = manage && isActive && ready && !privateChat && actions.submittingRunId !== item.id;

  const handleRun = () => {
    const latestRunId = item.simulationHistory[0]?.id ?? null;
    void actions.run(item).then((started) => {
      if (!started) return;
      setTab("runs");
      setPendingRun({ latestRunId });
      void load();
    });
  };

  const openForm = (mode: ReminderFormMode, opener: HTMLElement | null) => {
    formTriggerRef.current = opener ?? (document.activeElement as HTMLElement);
    setFormMode(mode);
  };

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <Breadcrumb title={item.title} />

      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-2">
          <h1 className="text-[26px] leading-tight font-semibold tracking-[-0.01em] break-words text-foreground">{item.title}</h1>
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-[13px] text-muted-foreground">
            {failingRun(item) ? (
              <ReminderStatusPill item={item} />
            ) : (
              <span className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden
                  className={cn("size-2 rounded-full", isActive ? "bg-success-dot" : isCancelled ? "bg-destructive" : "bg-input-hover")}
                />
                {t(statusKey(item.status))}
              </span>
            )}
            <MetaDot />
            <span className="inline-flex items-center gap-1.5">
              <Clock className="size-3.5 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
              {describeSchedule(item.schedule, locale)}
              {item.timeZone !== userTimeZone ? <span className="text-subtle-foreground">{item.timeZone}</span> : null}
            </span>
            <MetaDot />
            <span className="inline-flex items-center gap-1.5">
              <TaskChannelLogo channel={item.channel} className="size-3.5" />
              {targetLabel(item)}
            </span>
            <MetaDot />
            <span className="inline-flex items-center gap-1.5">
              {item.createdBy ? (
                <>
                  <PersonAvatar id={item.createdBy.id} label={item.createdBy.name} className="size-[18px] text-[10px]" />
                  {item.createdBy.name}
                </>
              ) : (
                t("remindersCreatorUnknown")
              )}
            </span>
            <MetaDot />
            <span>{t(item.visibility === "org" ? "scopeTeam" : "scopePrivate")}</span>
            <MetaDot />
            <span>{t(item.contextMode === "task" ? "remindersContextTask" : "remindersContextConversation")}</span>
            {item.aisaBudgetMicros !== null ? (
              <>
                <MetaDot />
                <span className="tabular-nums">
                  {t("remindersAisaBudgetMeta", { amount: formatAisaBudgetMeta(item.aisaBudgetMicros) })}
                </span>
              </>
            ) : null}
          </p>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {manage && !isCancelled ? (
            <Button
              variant="outline"
              disabled={!canRun}
              onClick={handleRun}
              title={privateChat ? t(privateChatNoteKey(item)) : !ready ? t("remindersRunRejectedChannel") : undefined}
            >
              <Play strokeWidth={1.7} />
              {t("remindersActionSimulate")}
            </Button>
          ) : null}
          {manage && !isCancelled ? (
            <Button variant="outline" onClick={(event) => openForm({ kind: "edit", item }, event.currentTarget)}>
              <Pencil strokeWidth={1.7} />
              {t("remindersActionEdit")}
            </Button>
          ) : null}
          <RowActionsMenu label={t("rowActions")} triggerRef={menuRef}>
            <DropdownMenuItem onClick={() => openForm({ kind: "duplicate", item }, menuRef.current)}>
              <Copy />
              {t("remindersActionDuplicate")}
            </DropdownMenuItem>
            {(isActive && item.visibility === "org") || (manage && !isCancelled && !isCompleted) ? (
              <DropdownMenuItem onClick={() => void actions.toggle(item)}>
                {isActive ? <Pause /> : <RotateCcw />}
                {isActive ? t("remindersActionPause") : t("remindersActionResume")}
              </DropdownMenuItem>
            ) : null}
            {manage && !isCancelled ? (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onClick={() => setCancelTarget(item)}>
                  <Ban />
                  {t("remindersActionCancelTask")}
                </DropdownMenuItem>
              </>
            ) : null}
          </RowActionsMenu>
        </div>
      </div>

      {item.status === "paused" ? (
        <div role="status" className="flex items-center gap-3 rounded-xl border border-border bg-muted px-4 py-3">
          <Pause className="size-4 shrink-0 text-muted-foreground" strokeWidth={1.7} aria-hidden />
          <p className="flex-1 text-[13px] text-foreground">{t("remindersPausedBanner")}</p>
          {manage ? (
            <Button size="sm" onClick={() => void actions.toggle(item)}>
              <RotateCcw />
              {t("remindersActionResume")}
            </Button>
          ) : null}
        </div>
      ) : null}
      {privateChat ? <p className="text-xs text-muted-foreground">{t(privateChatNoteKey(item))}</p> : null}

      <Tabs value={tab} onValueChange={(value) => setTab(value === "runs" ? "runs" : "instructions")}>
        <TabsList>
          <TabsTrigger value="instructions" className="flex-none px-3 text-[13px]">
            {t("remindersTabInstructions")}
          </TabsTrigger>
          <TabsTrigger value="runs" className="flex-none px-3 text-[13px]">
            {t("remindersTabRuns")}
            <span className="tabular-nums">{item.runCount}</span>
          </TabsTrigger>
        </TabsList>
        <TabsContent value="instructions" className="mt-4">
          <div className="rounded-xl border border-border bg-card px-5 py-4">
            <Markdown source={item.instruction} />
          </div>
        </TabsContent>
        <TabsContent value="runs" className="mt-4 space-y-3">
          {item.simulationHistory.length > 0 ? (
            <div className="flex justify-end">
              <Button variant="outline" size="sm" onClick={() => downloadRunHistoryCsv(item)}>
                <Download strokeWidth={1.7} />
                {t("remindersExportCsv")}
              </Button>
            </div>
          ) : null}
          {runQueued || item.simulationHistory.length > 0 ? (
            <ul className="divide-y divide-divider-subtle overflow-hidden rounded-xl border border-border bg-card dark:divide-border">
              {runQueued ? (
                <li role="status" className="flex items-center gap-3.5 px-4 py-3">
                  <span aria-hidden className="flex size-[22px] shrink-0 items-center justify-center rounded-full bg-primary text-white">
                    <Loader className="size-3 animate-spin" strokeWidth={2.6} />
                  </span>
                  <span className="text-[13px] text-muted-foreground">{t("remindersRecordRunning")}</span>
                </li>
              ) : null}
              {item.simulationHistory.map((run) => (
                <RunRow key={run.id} run={run} timeZone={item.timeZone} formatAt={formatAt} />
              ))}
            </ul>
          ) : (
            <div className="rounded-xl border border-border bg-card px-4 py-10 text-center text-[13px] text-muted-foreground">{t("remindersRecordEmpty")}</div>
          )}
          {item.runCount > item.simulationHistory.length ? (
            <p className="text-xs text-muted-foreground">{t("remindersRunsEmptyOlder", { count: String(DETAIL_RUNS) })}</p>
          ) : null}
        </TabsContent>
      </Tabs>

      <ReminderCancelDialog target={cancelTarget} onClose={() => setCancelTarget(null)} onConfirm={(target) => void actions.cancel(target)} />
      <ReminderFormDialog
        mode={formMode}
        finalFocus={formTriggerRef}
        onClose={() => setFormMode(null)}
        onSaved={(id) => {
          // Open the newly duplicated task's detail page.
          if (formMode?.kind === "duplicate" && id) router.push(`/reminders/${id}`);
          else void load();
        }}
      />
    </div>
  );
}

/** Download the runs this page already shows (the latest 50) as CSV. Nothing is fetched, so the export only ever contains runs the viewer can see here. */
function downloadRunHistoryCsv(item: ReminderItem) {
  const url = URL.createObjectURL(new Blob([runHistoryCsv(item.simulationHistory)], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = `${item.id}-run-history.csv`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function formatAisaBudgetMeta(micros: number): string {
  const fixed = (micros / 1_000_000).toFixed(4).replace(/0+$/, "");
  const [dollars, frac = ""] = fixed.split(".");
  return `US$${dollars}.${frac.padEnd(2, "0")}`;
}

function Breadcrumb({ title }: { title: string | null }) {
  const { t } = useReminderCopy();
  return (
    <nav aria-label={t("skillsBreadcrumb")} className="flex min-w-0 items-center gap-1.5 text-[13px] text-muted-foreground">
      <Link href="/reminders" className="hover:text-foreground">
        {t("remindersTitle")}
      </Link>
      {title ? (
        <>
          <ChevronRight className="size-3.5 shrink-0 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
          <span aria-current="page" className="truncate text-foreground">
            {title}
          </span>
        </>
      ) : null}
    </nav>
  );
}

/**
 * The run's icon and colour, from the same predicates as its label's neighbours (runNotSent, runInProgress). With separate
 * checks, a status one of them did not know got a grey icon next to a "Pending" label.
 */
function runTone(status: RunStatus) {
  if ((status === "delivered" || status === "completed")) return { icon: <Check className="size-3" strokeWidth={2.6} />, dot: "bg-success-dot", text: "text-success" };
  if (runNotSent(status)) return { icon: <X className="size-3" strokeWidth={2.6} />, dot: "bg-destructive", text: "text-destructive" };
  if (runInProgress(status)) return { icon: <Loader className="size-3" strokeWidth={2.6} />, dot: "bg-primary", text: "text-primary" };
  return { icon: <Minus className="size-3" strokeWidth={2.6} />, dot: "bg-subtle-foreground", text: "text-muted-foreground" };
}

/** One run shows its number, time, trigger, duration, status, and any sent content and files. Show the reason for a failed delivery and a reconnect action for channel issues. */
function RunRow({ run, timeZone, formatAt }: { run: SimulationRecord; timeZone: string; formatAt: (value: string | null, timeZone: string) => string }) {
  const { locale, t, runReason } = useReminderCopy();
  const shown = runReason(run);
  const tone = runTone(run.status);
  const bad = runNotSent(run.status);
  const trigger =
    run.trigger === "manual"
      ? run.triggeredBy
        ? t("remindersTriggerManual", { name: run.triggeredBy.name })
        : t("remindersTriggerManualAnon")
      : t("remindersTriggerSchedule");
  return (
    <li className="flex gap-3.5 px-4 py-3">
      <span aria-hidden className={cn("mt-px flex size-[22px] shrink-0 items-center justify-center rounded-full text-white", tone.dot)}>
        {tone.icon}
      </span>
      <div className="min-w-0 flex-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
          <span className="font-mono text-[13px] text-subtle-foreground tabular-nums">#{run.number}</span>
          <span className="font-semibold text-foreground tabular-nums">{formatAt(run.runAt, timeZone)}</span>
          <span className={cn("ml-auto text-[13px] font-medium", tone.text)}>{t(runStatusKey(run.status))}</span>
        </p>
        <p className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
          <span>{trigger}</span>
          {run.durationMs !== null ? (
            <>
              <MetaDot />
              <span className="tabular-nums">{t("remindersRunDuration", { duration: formatDuration(run.durationMs, locale) })}</span>
            </>
          ) : null}
          {shown ? (
            <>
              <MetaDot />
              <span className={bad ? "text-destructive" : undefined}>{shown.label}</span>
            </>
          ) : null}
        </p>
        {shown?.detail ? <p className="mt-1 font-mono text-[11px] break-all text-muted-foreground">{shown.detail}</p> : null}
        {run.channel === "web" && run.status === "delivered" ? (
          <Link href="/chat" className="mt-1.5 inline-block text-[13px] font-medium text-foreground underline underline-offset-4 hover:text-muted-foreground">
            {t("remindersOpenWebChat")}
          </Link>
        ) : null}
        {bad && isChannelProblem(run.reason) ? (
          <Button variant="outline" size="sm" className="mt-2" nativeButton={false} render={<Link href="/channels" />}>
            {t("remindersReconnect")}
          </Button>
        ) : null}
        {run.messages.length > 0 ? (
          <div className="mt-2.5 space-y-1.5">
            <p className="text-xs text-muted-foreground">{t("remindersRecordMessagesLabel")}</p>
            {run.messages.map((text, index) => (
              <p key={index} className="bg-muted px-3 py-2 text-[13px] whitespace-pre-wrap break-words text-foreground">
                {text}
              </p>
            ))}
          </div>
        ) : null}
        {run.files.length > 0 ? (
          <p className="mt-2 text-xs break-all text-muted-foreground">
            {t("remindersRecordFilesLabel")} {run.files.join(", ")}
          </p>
        ) : null}
      </div>
    </li>
  );
}
