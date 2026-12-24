"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Ban, CalendarDays, ChevronRight, Clock, Copy, List, Pause, Pencil, Play, Plus, RotateCcw } from "lucide-react";
import { cn } from "cn";

import { localePrefix } from "@/i18n/routing";
import { templateCopy } from "@/lib/automation-template-copy";
import { ChannelsStaleBanner } from "@/components/channels-stale-banner";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { DataTablePagination, RowActionsMenu, useSortedPage, type SortableColumn } from "@/components/data-table";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import { EventHandlers } from "./event-handlers";
import { SystemRoutinesView } from "@/components/system-routines-view";
import { ReminderCalendar } from "@/components/reminder-calendar";
import { ReminderFormDialog, type ReminderFormMode } from "@/components/reminder-form-dialog";
import {
  MetaDot,
  ReminderAvatar,
  ReminderCancelDialog,
  ReminderStatusPill,
  TaskChannelLogo,
  isPrivateChat,
  privateChatNoteKey,
  useChannelReady,
  useReminderActions,
  useReminderCopy,
} from "@/components/reminder-parts";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { describeSchedule } from "@/lib/api/reminder-view-model";
import { errorCopyKey } from "@/lib/error-copy";
import type { TranslationKey } from "@/lib/i18n";
import type { RunStatus } from "@waka/db/turn-outcome";
import { failingRun, matchesCreator, otherCreators, type CreatorFilter } from "@/lib/reminder-view-model";
import { useDemo, type ReminderItem } from "@/lib/state";
import { warmHandlers } from "@/lib/org-data";
import { useWarm } from "@/components/workbench-state";

type StatusFilter = "all" | "active" | "failing" | "paused" | "cancelled";
const STATUS_FILTERS: StatusFilter[] = ["all", "active", "failing", "paused", "cancelled"];
const STATUS_FILTER_LABELS: Record<StatusFilter, TranslationKey> = {
  all: "remindersFilterAll",
  active: "remindersFilterActive",
  failing: "remindersFilterFailing",
  paused: "remindersFilterPaused",
  cancelled: "remindersFilterCancelled",
};

function matchesStatus(item: ReminderItem, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  if (filter === "failing") return Boolean(failingRun(item));
  return item.status === filter;
}

/** When sorting by last run, put runs with problems first. */
/** Typed by RunStatus, so every status has a rank and none needs a fallback. */
const LAST_RUN_RANK: Record<RunStatus, number> = { failed: 0, missed: 0, unknown: 1, running: 2, pending: 2, awaiting_continuation: 2, awaiting_reply: 2, delivered: 3, completed: 3, skipped: 4 };

type SortKey = "title" | "nextRun" | "lastRun";
const SORT_KEYS: SortKey[] = ["title", "nextRun", "lastRun"];
const SORT_LABELS: Record<SortKey, TranslationKey> = {
  title: "remindersColTitle",
  nextRun: "remindersColNextRun",
  lastRun: "remindersColLastRun",
};
/** Sort by title, next run (active tasks only) or last run (failures and missed runs first). */
const SORT_COLUMNS: SortableColumn<ReminderItem>[] = [
  { id: "title", sortValue: (item) => item.title },
  { id: "nextRun", sortValue: (item) => (item.status === "active" && item.nextRunAt ? Date.parse(item.nextRunAt) : null) },
  {
    id: "lastRun",
    sortValue: (item) => {
      const run = item.simulationHistory[0];
      return run ? LAST_RUN_RANK[run.status] : null;
    },
  },
];

type ViewMode = "list" | "calendar";
/** What the page lists. Only scheduled tasks have a calendar, status tabs and a creator. */
type Scope = "scheduled" | "events" | "system";
const SCOPE_LABELS: Record<Scope, TranslationKey> = { scheduled: "remindersTitle", events: "eventHandlers", system: "systemRoutines" };
const VIEW_STORAGE_KEY = "waka_reminders_view";
const viewListeners = new Set<() => void>();

/** Remember the last view in this browser. Fall back to the list if storage is unavailable. */
function storedView(): ViewMode {
  try {
    return window.localStorage.getItem(VIEW_STORAGE_KEY) === "calendar" ? "calendar" : "list";
  } catch {
    return "list";
  }
}

function storeView(next: ViewMode) {
  try {
    window.localStorage.setItem(VIEW_STORAGE_KEY, next);
  } catch {
    // Switch views even if the preference cannot be saved.
  }
  for (const listener of viewListeners) listener();
}

function subscribeView(listener: () => void) {
  viewListeners.add(listener);
  return () => viewListeners.delete(listener);
}

export function ReminderView() {
  const { state, organizationId, reloadWorkbench, syncError, dataSource } = useDemo();
  const ready = dataSource === "live";
  const router = useRouter();
  const warm = useWarm();
  const { locale, t, formatAt, targetLabel, lastRunProblem } = useReminderCopy();
  const userTimeZone = useMemberTimeZone();
  const reminders = state.reminders;
  const channelReady = useChannelReady();
  const actions = useReminderActions();

  const formTriggerRef = React.useRef<HTMLElement | null>(null);
  const cancelTriggerRef = React.useRef<HTMLElement | null>(null);
  const [formMode, setFormMode] = React.useState<ReminderFormMode | null>(null);
  const [cancelTarget, setCancelTarget] = React.useState<ReminderItem | null>(null);

  const [scope, setScope] = React.useState<Scope>("scheduled");
  const events = scope === "events";
  const scheduled = scope === "scheduled";
  const [creatingHandler, setCreatingHandler] = React.useState(false);
  const stored = React.useSyncExternalStore(subscribeView, storedView, () => "list" as const);
  const view = scheduled ? stored : "list";
  const changeView = (mode: ViewMode) => {
    if (mode === "calendar") setScope("scheduled");
    storeView(mode);
  };

  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [creatorFilter, setCreatorFilter] = React.useState<CreatorFilter>("anyone");
  const [searchQuery, setSearchQuery] = React.useState("");

  const others = otherCreators(reminders);
  const hasOwnerless = reminders.some((item) => item.createdBy === null);
  const showCreatorFilter = others.length > 0 || hasOwnerless;

  /** Filters other than status determine the tab counts so switching status keeps the counts stable. */
  const narrowed = reminders.filter((item) => {
    if (!matchesCreator(item, creatorFilter)) return false;
    if (searchQuery.trim()) {
      const q = searchQuery.toLowerCase();
      return item.title.toLowerCase().includes(q) || item.instruction.toLowerCase().includes(q);
    }
    return true;
  });
  const filtered = narrowed.filter((item) => matchesStatus(item, statusFilter));
  const filtersNarrowing = statusFilter !== "all" || creatorFilter !== "anyone" || searchQuery.trim().length > 0;

  const { sort, setSort, visible, start, total, page, pageCount, setPage } = useSortedPage({
    rows: filtered,
    columns: SORT_COLUMNS,
    resetKey: `${statusFilter}|${creatorFilter}|${searchQuery}`,
  });

  const openForm = (mode: ReminderFormMode, opener: HTMLElement | null) => {
    formTriggerRef.current = opener ?? (document.activeElement as HTMLElement);
    trackProductEvent("waka_schedule_form_opened", {
      org_id: organizationId, mode: mode.kind, entry_point: "task_list", prefilled: mode.kind !== "create",
    });
    setFormMode(mode);
  };

  const handleRun = (item: ReminderItem) => {
    void actions.run(item).then((result) => {
      if (result) router.push(`/reminders/${item.id}?tab=runs&run=${encodeURIComponent(result.occurrenceId)}`);
    });
  };

  const clearFilters = () => {
    setStatusFilter("all");
    setCreatorFilter("anyone");
    setSearchQuery("");
  };

  const creatorLabel = (value: CreatorFilter) => {
    if (value === "anyone") return t("remindersCreatorAnyone");
    if (value === "mine") return t("remindersCreatorMine");
    if (value === "none") return t("remindersCreatorNone");
    return others.find((person) => `user:${person.id}` === value)?.name ?? t("remindersCreatorAnyone");
  };

  const renderRow = (item: ReminderItem) => {
    const problem = lastRunProblem(item);
    const next = item.status === "active" && item.nextRunAt ? t("remindersNextRun", { time: formatAt(item.nextRunAt, item.timeZone) }) : null;
    return (
      <li key={item.id} className="relative flex min-h-[72px] items-center gap-3.5 px-4 py-3 transition-colors hover:bg-row-hover">
        {/* Make the whole row open the detail page. Layer the row actions above it. */}
        <button
          type="button"
          aria-label={t("remindersOpenRuns", { title: item.title })}
          onClick={() => router.push(`/reminders/${item.id}`)}
          {...warmHandlers(warm, `/reminders/${item.id}`)}
          className="absolute inset-0 outline-hidden focus-visible:outline-2 focus-visible:outline-solid focus-visible:-outline-offset-2 focus-visible:outline-ring"
        />
        <span className="pointer-events-none relative" title={item.createdBy?.name ?? t("remindersCreatorUnknown")}>
          <ReminderAvatar item={item} />
        </span>
        <div className="pointer-events-none relative flex min-w-0 flex-1 flex-col gap-1">
          <span className={cn("truncate text-sm font-medium", item.status === "active" ? "text-foreground" : "text-muted-foreground")}>
            {item.title}
          </span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13px] text-muted-foreground">
            <ReminderStatusPill item={item} />
            <span className="inline-flex items-center gap-[5px]">
              <Clock className="size-3.5 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
              {describeSchedule(item.schedule, locale)}
              {/* Show the task's time zone when it differs from the viewer's so distinct run times remain distinguishable. */}
              {item.timeZone !== userTimeZone ? <span className="text-subtle-foreground">{item.timeZone}</span> : null}
            </span>
            <MetaDot />
            <span className="inline-flex items-center gap-[5px]">
              <TaskChannelLogo channel={item.channel} className="size-3.5" />
              {targetLabel(item)}
            </span>
            {item.visibility === "org" ? (
              <>
                <MetaDot />
                <span>{t("scopeTeam")}</span>
              </>
            ) : null}
            {problem ? (
              <>
                <MetaDot />
                <span className={failingRun(item) ? "text-destructive" : undefined}>{problem}</span>
              </>
            ) : null}
            {next ? (
              <span className="inline-flex items-center gap-2 md:hidden">
                <MetaDot />
                {next}
              </span>
            ) : null}
          </span>
        </div>
        {next ? (
          <span className="pointer-events-none relative hidden shrink-0 text-[13px] whitespace-nowrap text-muted-foreground tabular-nums md:inline">
            {next}
          </span>
        ) : null}
        <div className="relative">
          <ReminderRowActions
            item={item}
            ready={channelReady(item)}
            submitting={actions.submittingRunId === item.id}
            onRun={() => handleRun(item)}
            onToggle={() => void actions.toggle(item)}
            onEdit={(opener) => openForm({ kind: "edit", item }, opener)}
            onDuplicate={(opener) => openForm({ kind: "duplicate", item }, opener)}
            onCancel={(opener) => {
              cancelTriggerRef.current = opener;
              setCancelTarget(item);
            }}
          />
        </div>
        <ChevronRight className="pointer-events-none relative size-4 shrink-0 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
      </li>
    );
  };

  const sortId = (sort?.id as SortKey | undefined) ?? null;

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <PageHeader
        title={t("remindersTitle")}
        actions={
          <>
            <Tabs value={view} onValueChange={(value) => changeView(value === "calendar" ? "calendar" : "list")}>
              <TabsList aria-label={t("remindersViewLabel")}>
                <TabsTrigger value="list" className="flex-none px-2.5 text-[13px]">
                  <List aria-hidden />
                  {t("remindersViewList")}
                </TabsTrigger>
                <TabsTrigger value="calendar" className="flex-none px-2.5 text-[13px]">
                  <CalendarDays aria-hidden />
                  {t("remindersViewCalendar")}
                </TabsTrigger>
              </TabsList>
            </Tabs>
            {scheduled && <a href={`${localePrefix(locale)}/templates`} className="px-1 text-sm font-medium text-muted-foreground hover:text-foreground">
              {templateCopy[locale].browse}
            </a>}
            {scope !== "system" && <Button onClick={(event) => events ? setCreatingHandler(true) : openForm({ kind: "create" }, event.currentTarget)}>
              <Plus />
              {t(events ? "eventNew" : "remindersNewBtn")}
            </Button>}
          </>
        }
      />
      {syncError ? <PageLoadError message={t("syncError", { error: t(errorCopyKey(syncError)) })} onRetry={reloadWorkbench} /> : null}
      <ChannelsStaleBanner />

      {!ready && syncError ? null : (
        <div className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
            <Select value={scope} onValueChange={value => {
              if (!value) return;
              setScope(value);
              if (value === "events") {
                changeView("list");
                trackProductEvent("waka_event_handlers_opened", { org_id: organizationId, view });
              } else if (value === "system") {
                trackProductEvent("waka_system_routines_opened", { org_id: organizationId });
              }
            }}>
              <SelectTrigger className="h-[38px] max-w-full" aria-label={t("eventScope")}>
                <SelectValue>{t(SCOPE_LABELS[scope])}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                <SelectItem value="scheduled">{t("remindersTitle")}</SelectItem>
                <SelectItem value="events">{t("eventHandlers")}</SelectItem>
                <SelectItem value="system">{t("systemRoutines")}</SelectItem>
              </SelectContent>
            </Select>
            {scheduled && <Tabs value={statusFilter} onValueChange={(value) => setStatusFilter((value as StatusFilter | null) ?? "all")}>
              <TabsList aria-label={t("remindersFilterStatusLabel")} className="max-w-full overflow-x-auto">
                {STATUS_FILTERS.map((value) => (
                  <TabsTrigger key={value} value={value} className="flex-none px-3 text-[13px]">
                    {t(STATUS_FILTER_LABELS[value])}
                    {ready ? <span className="tabular-nums">{narrowed.filter((item) => matchesStatus(item, value)).length}</span> : null}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>}
            {scope !== "system" && <SearchInput
              wrapperClassName="w-full md:w-60"
              placeholder={t("remindersSearchPlaceholder")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />}
          </div>
          {scheduled && <div className="-mt-1 flex flex-wrap items-center gap-2">
              {showCreatorFilter ? (
                <Select value={creatorFilter} onValueChange={(value) => setCreatorFilter((value as CreatorFilter | null) ?? "anyone")}>
                  <SelectTrigger className="h-[38px] w-40" aria-label={t("remindersFilterCreatorLabel")}>
                    <SelectValue>{(value) => creatorLabel((value as CreatorFilter | null) ?? "anyone")}</SelectValue>
                  </SelectTrigger>
                  <SelectContent alignItemWithTrigger={false} align="end">
                    <SelectItem value="anyone">{t("remindersCreatorAnyone")}</SelectItem>
                    <SelectItem value="mine">{t("remindersCreatorMine")}</SelectItem>
                    {others.map((person) => (
                      <SelectItem key={person.id} value={`user:${person.id}`}>
                        {person.name}
                      </SelectItem>
                    ))}
                    {hasOwnerless ? <SelectItem value="none">{t("remindersCreatorNone")}</SelectItem> : null}
                  </SelectContent>
                </Select>
              ) : null}
              {view === "list" ? (
                <>
                  <Select
                    value={sortId ?? "default"}
                    onValueChange={(value) => {
                      if (!value || value === "default") setSort(null);
                      else setSort({ id: value, direction: sort?.id === value ? sort.direction : "asc" });
                    }}
                  >
                    <SelectTrigger className="h-[38px] w-36" aria-label={t("remindersSortLabel")}>
                      <SelectValue>
                        {(value) => (value && value !== "default" ? t(SORT_LABELS[value as SortKey]) : t("remindersSortDefault"))}
                      </SelectValue>
                    </SelectTrigger>
                    <SelectContent alignItemWithTrigger={false} align="end">
                      <SelectItem value="default">{t("remindersSortDefault")}</SelectItem>
                      {SORT_KEYS.map((key) => (
                        <SelectItem key={key} value={key}>
                          {t(SORT_LABELS[key])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {sort ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="size-[38px]"
                      aria-label={t(sort.direction === "asc" ? "remindersSortAscending" : "remindersSortDescending")}
                      title={t(sort.direction === "asc" ? "remindersSortAscending" : "remindersSortDescending")}
                      onClick={() => setSort({ id: sort.id, direction: sort.direction === "asc" ? "desc" : "asc" })}
                    >
                      {sort.direction === "asc" ? <ArrowUp /> : <ArrowDown />}
                    </Button>
                  ) : null}
                </>
              ) : null}
          </div>}

          {!ready ? (
            <div aria-busy="true" aria-label={t("remindersTitle")} className="overflow-hidden rounded-xl border border-border bg-card">
              <ul aria-hidden className="divide-y divide-divider-subtle">
                {Array.from({ length: 5 }, (_, index) => (
                  <li key={index} className="flex min-h-[72px] items-center gap-3.5 px-4 py-3">
                    <Skeleton className="size-[30px] shrink-0 rounded-full" />
                    <div className="flex-1 space-y-2">
                      <Skeleton className="h-3.5 w-48" />
                      <Skeleton className="h-3 w-72 max-w-full" />
                    </div>
                  </li>
                ))}
              </ul>
            </div>
          ) : events && organizationId ? (
            <EventHandlers key={organizationId} orgId={organizationId} search={searchQuery} creating={creatingHandler} onCreatingChange={setCreatingHandler} />
          ) : scope === "system" && organizationId ? (
            <SystemRoutinesView key={organizationId} orgId={organizationId} />
          ) : view === "calendar" ? (
            <ReminderCalendar items={filtered} timeZone={userTimeZone} />
          ) : (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                {total > 0 ? (
                  <ul aria-label={t("remindersTitle")} className="divide-y divide-divider-subtle">
                    {visible.map(renderRow)}
                  </ul>
                ) : (
                  <div className="flex flex-col items-center gap-1.5 px-4 py-12 text-center">
                    <p className="text-sm font-medium text-foreground">{t(filtersNarrowing ? "remindersSearchEmptyTitle" : "remindersEmptyTitle")}</p>
                    {filtersNarrowing ? (
                      <Button variant="ghost" size="sm" className="underline underline-offset-2" onClick={clearFilters}>
                        {t("remindersClearFiltersBtn")}
                      </Button>
                    ) : (
                      <>
                        <p className="max-w-sm text-[13px] text-muted-foreground">{t("remindersEmptyDesc")}</p>
                        <Button className="mt-4" onClick={(event) => openForm({ kind: "create" }, event.currentTarget)}>
                          <Plus />
                          {t("remindersCreateFirstBtn")}
                        </Button>
                      </>
                    )}
                  </div>
                )}
              </div>
              <DataTablePagination start={start} shown={visible.length} total={total} page={page} pageCount={pageCount} onPageChange={setPage} />
              {state.remindersHasMore ? <p className="text-xs text-muted-foreground">{t("remindersOlderHidden")}</p> : null}
            </div>
          )}
        </div>
      )}

      <ReminderCancelDialog
        target={cancelTarget}
        finalFocus={cancelTriggerRef}
        onClose={() => setCancelTarget(null)}
        onConfirm={(item) => void actions.cancel(item)}
      />
      <ReminderFormDialog
        mode={formMode}
        finalFocus={formTriggerRef}
        onClose={() => {
          setFormMode(null);
          setTimeout(() => formTriggerRef.current?.focus(), 0);
        }}
      />
    </div>
  );
}

/**
 * Keep Run now on the row as the most common action and explain disabled states in its title. Put other actions in
 * the overflow menu.
 * Members can duplicate visible tasks and pause active team tasks. Closing a menu dialog restores focus to its
 * trigger.
 */
function ReminderRowActions({
  item,
  ready,
  submitting,
  onRun,
  onToggle,
  onEdit,
  onDuplicate,
  onCancel,
}: {
  item: ReminderItem;
  ready: boolean;
  submitting: boolean;
  onRun: () => void;
  onToggle: () => void;
  onEdit: (opener: HTMLElement | null) => void;
  onDuplicate: (opener: HTMLElement | null) => void;
  onCancel: (opener: HTMLElement | null) => void;
}) {
  const { t } = useReminderCopy();
  const menuRef = React.useRef<HTMLButtonElement | null>(null);
  const isCancelled = item.status === "cancelled";
  const isActive = item.status === "active";
  const isCompleted = item.status === "completed";
  const privateChat = isPrivateChat(item);
  const manage = item.canManage;

  return (
    <div className="flex items-center justify-end gap-0.5">
      {manage && !isCancelled ? (
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!isActive || !ready || privateChat || submitting}
          onClick={onRun}
          aria-label={t("remindersRunAria", { title: item.title })}
          title={privateChat ? t(privateChatNoteKey(item)) : !ready ? t("remindersRunRejectedChannel") : t("remindersActionSimulate")}
          className="text-foreground/80 hover:text-foreground"
        >
          <Play strokeWidth={1.7} />
        </Button>
      ) : (
        <span aria-hidden className="size-8" />
      )}
      <RowActionsMenu label={t("rowActions")} triggerRef={menuRef}>
        {(isActive && item.visibility === "org") || (manage && !isCancelled && !isCompleted) ? (
          <DropdownMenuItem onClick={onToggle}>
            {isActive ? <Pause /> : <RotateCcw />}
            {isActive ? t("remindersActionPause") : t("remindersActionResume")}
          </DropdownMenuItem>
        ) : null}
        {manage && !isCancelled ? (
          <DropdownMenuItem onClick={() => onEdit(menuRef.current)}>
            <Pencil />
            {t("remindersActionEdit")}
          </DropdownMenuItem>
        ) : null}
        <DropdownMenuItem onClick={() => onDuplicate(menuRef.current)}>
          <Copy />
          {t("remindersActionDuplicate")}
        </DropdownMenuItem>
        {manage && !isCancelled ? (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" onClick={() => onCancel(menuRef.current)}>
              <Ban />
              {t("remindersActionCancelTask")}
            </DropdownMenuItem>
          </>
        ) : null}
      </RowActionsMenu>
    </div>
  );
}
