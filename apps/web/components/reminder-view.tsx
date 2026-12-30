"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Ban, CalendarDays, Clock, Copy, List, LoaderCircle, Pause, Pencil, Play, Plus, RotateCcw } from "lucide-react";
import { runInProgress } from "@waka/db/turn-outcome";

import { FilterChips, FilterMenu, type FilterChoice } from "@/components/automation-filter";
import { EmptyState } from "@/components/empty-state";
import { templateCopy } from "@/lib/automation-template-copy";
import { ChannelsStaleBanner } from "@/components/channels-stale-banner";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { DataTablePagination, RowActionsMenu, useSortedPage } from "@/components/data-table";
import { PageHeader, PageLoadError, SearchInput } from "@/components/page-header";
import type { CreatedEvent } from "@/components/event-form-fields";
import { EventRow } from "@/components/event-handlers";
import { SystemRoutinesView } from "@/components/system-routines-view";
import { ReminderCalendar } from "@/components/reminder-calendar";
import { ReminderFormDialog, type ReminderFormMode } from "@/components/reminder-form-dialog";
import {
  AutomationRow,
  ReminderCancelDialog,
  ReminderStatusPill,
  RunNowNote,
  isCreatorOnly,
  privateChatNoteKey,
  scheduleText,
  useChannelReady,
  useReminderActions,
  useReminderCopy,
  type RunNow,
} from "@/components/reminder-parts";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { loadReasonKey } from "@/lib/error-copy";
import type { TranslationKey } from "@/lib/i18n";
import { eventItems } from "@/lib/event-view-model";
import {
  SORT_COLUMNS, failingRun, isEvent, matchesCreator, matchesSearch, matchesStatus, matchesTrigger,
  mergeAutomations, otherCreators, type Automation, type CreatorFilter, type SortKey, type StatusFilter, type TriggerFilter,
} from "@/lib/reminder-view-model";
import { useDemo, type ReminderItem } from "@/lib/state";
import { loadErrorText, orgResources, useOrgResource, warmHandlers } from "@/lib/org-data";
import { useWarm } from "@/components/workbench-state";

const STATUS_FILTERS: StatusFilter[] = ["all", "active", "failing", "paused", "cancelled"];
const STATUS_FILTER_LABELS: Record<StatusFilter, TranslationKey> = {
  all: "remindersFilterAll",
  active: "remindersFilterActive",
  failing: "remindersFilterFailing",
  paused: "remindersFilterPaused",
  cancelled: "remindersFilterCancelled",
};

const SORT_KEYS: SortKey[] = ["title", "nextRun", "lastRun"];
const SORT_LABELS: Record<SortKey, TranslationKey> = {
  title: "remindersColTitle",
  nextRun: "remindersColNextRun",
  lastRun: "remindersColLastRun",
};
type ViewMode = "list" | "calendar";
const TRIGGERS: TriggerFilter[] = ["all", "schedule", "event", "system"];
const TRIGGER_LABELS: Record<TriggerFilter, TranslationKey> = {
  all: "automationsAnyTrigger", schedule: "automationsOnSchedule", event: "automationsOnEvent", system: "systemRoutines",
};
/** Read the list again while a run started here goes on, for at most this long. */
const RUN_POLL_MS = 4_000;
const RUN_POLL_LIMIT_MS = 180_000;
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

  // Schedules load with the workbench and events on their own, so one failing does not hide the other.
  const eventList = useOrgResource(organizationId ? orgResources.eventHandlers(organizationId) : null);
  const [created, setCreated] = React.useState<CreatedEvent | null>(null);

  const [picked, setPicked] = React.useState<TriggerFilter>("all");
  const view = React.useSyncExternalStore(subscribeView, storedView, () => "list" as const);
  // The calendar shows planned times, and only schedules have them.
  const trigger = view === "calendar" ? "schedule" : picked;
  const pickTrigger = (next: TriggerFilter) => {
    setPicked(next);
    if (next !== "schedule") storeView("list");
    if (next === "event") trackProductEvent("waka_event_handlers_opened", { org_id: organizationId, view });
    if (next === "system") trackProductEvent("waka_system_routines_opened", { org_id: organizationId });
  };

  const [statusFilter, setStatusFilter] = React.useState<StatusFilter>("all");
  const [creatorFilter, setCreatorFilter] = React.useState<CreatorFilter>("anyone");
  const [searchQuery, setSearchQuery] = React.useState("");

  const automations = mergeAutomations(reminders, eventItems(eventList.data));
  const schedulesMissing = trigger !== "event" && !ready;
  const eventsMissing = trigger !== "schedule" && !eventList.data;
  // Without a schedule, only the events tell whether there is any automation, also for the calendar, which has none of them.
  const loading = (schedulesMissing && !syncError) || ((eventsMissing || !reminders.length) && !eventList.data && !eventList.error);

  const others = otherCreators(automations);
  const hasOwnerless = automations.some((item) => item.createdBy === null);
  const showCreatorFilter = others.length > 0 || hasOwnerless;

  /** Filters other than status determine the tab counts so switching status keeps the counts stable. */
  const narrowed = automations.filter((item) =>
    matchesTrigger(item, trigger) && matchesCreator(item, creatorFilter) && matchesSearch(item, searchQuery));
  const filtered = narrowed.filter((item) => matchesStatus(item, statusFilter));

  const { sort, setSort, visible, start, total, page, pageCount, setPage } = useSortedPage({
    rows: filtered,
    columns: SORT_COLUMNS,
    resetKey: `${trigger}|${statusFilter}|${creatorFilter}|${searchQuery}`,
  });

  // Runs started here, by automation. The row says how each goes, and nobody is taken away from the list.
  const [started, setStarted] = React.useState<Record<string, RunNow>>({});
  const runNow = (item: ReminderItem): RunNow | null => {
    const result = started[item.id];
    if (!result || "error" in result) return result ?? null;
    // A press soon after a run that ended starts nothing: the note says so, whatever that run came to.
    if (result.reused && !runInProgress(result.status)) return result;
    const run = item.simulationHistory.find((each) => each.id === result.runId);
    return run ? { ...result, reused: false, status: run.status } : result;
  };
  const watching = reminders.flatMap((item) => {
    const result = runNow(item);
    return result && "status" in result && runInProgress(result.status) ? [result.runId] : [];
  }).join();
  const refresh = React.useEffectEvent(reloadWorkbench);
  React.useEffect(() => {
    if (!watching) return;
    const timer = window.setInterval(() => { if (document.visibilityState === "visible") refresh(); }, RUN_POLL_MS);
    const stop = window.setTimeout(() => window.clearInterval(timer), RUN_POLL_LIMIT_MS);
    return () => { window.clearInterval(timer); window.clearTimeout(stop); };
  }, [watching]);

  const openForm = (mode: ReminderFormMode, opener: HTMLElement | null) => {
    formTriggerRef.current = opener ?? (document.activeElement as HTMLElement);
    trackProductEvent("waka_schedule_form_opened", {
      org_id: organizationId, mode: mode.kind, entry_point: "task_list", prefilled: mode.kind !== "create",
    });
    setFormMode(mode);
  };

  const handleRun = (item: ReminderItem) => {
    setStarted((all) => Object.fromEntries(Object.entries(all).filter(([id]) => id !== item.id)));
    void actions.run(item).then((result) => {
      if (result) setStarted((all) => ({ ...all, [item.id]: result }));
    });
  };

  /** Bring a new event automation to the top of the list, where its row opens with the setup link. */
  const showCreated = (event: CreatedEvent) => {
    setCreated(event);
    clearAll();
    storeView("list");
    void eventList.reload();
  };

  const clearFilters = () => {
    setPicked("all");
    setStatusFilter("all");
    setCreatorFilter("anyone");
    setSearchQuery("");
  };
  const clearAll = () => {
    clearFilters();
    setSort(null);
  };

  const creatorLabel = (value: CreatorFilter) => {
    if (value === "anyone") return t("remindersCreatorAnyone");
    if (value === "mine") return t("remindersCreatorMine");
    if (value === "none") return t("remindersCreatorNone");
    return others.find((person) => `user:${person.id}` === value)?.name ?? t("remindersCreatorAnyone");
  };

  const renderRow = (item: Automation) => {
    if (isEvent(item)) {
      return organizationId && <EventRow key={item.id} item={item} orgId={organizationId} setupUrl={created?.id === item.id ? created.setupUrl : undefined}
        onSetupUrl={(setupUrl) => setCreated({ id: item.id, setupUrl })} onChanged={eventList.reload} />;
    }
    const result = runNow(item);
    const running = Boolean(result && "status" in result && runInProgress(result.status));
    // The note already says how that run ended.
    const problem = result && "status" in result && item.simulationHistory[0]?.id === result.runId ? null : lastRunProblem(item);
    return (
      <AutomationRow
        key={item.id}
        item={item}
        channel={item.channel}
        openProps={{ onClick: () => router.push(`/reminders/${item.id}`), ...warmHandlers(warm, `/reminders/${item.id}`) }}
        trigger={<>
          <Clock className="size-3.5 shrink-0 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
          {scheduleText(item, userTimeZone, locale)}
        </>}
        target={targetLabel(item)}
        status={<ReminderStatusPill item={item} />}
        problem={problem ? <span className={failingRun(item) ? "text-destructive" : undefined}>{problem}</span> : null}
        when={item.status === "active" && item.nextRunAt ? t("remindersNextRun", { time: formatAt(item.nextRunAt, userTimeZone) }) : null}
        note={result ? <RunNowNote itemId={item.id} result={result} /> : null}
        failed={Boolean(result && "error" in result)}
        actions={
          <ReminderRowActions
            item={item}
            ready={channelReady(item)}
            running={running || actions.submittingRunId === item.id}
            onRun={() => handleRun(item)}
            onToggle={() => void actions.toggle(item)}
            onEdit={(opener) => openForm({ kind: "edit", item }, opener)}
            onDuplicate={(opener) => openForm({ kind: "duplicate", item }, opener)}
            onCancel={(opener) => {
              cancelTriggerRef.current = opener;
              setCancelTarget(item);
            }}
          />
        }
      />
    );
  };

  const sortId = (sort?.id as SortKey | undefined) ?? "default";
  const triggerChoice: FilterChoice = {
    id: "trigger", label: t("automationsTriggerLabel"), value: trigger, none: view === "calendar" ? "schedule" : "all",
    options: TRIGGERS.map((value) => ({ value, label: t(TRIGGER_LABELS[value]) })), onChange: (value) => pickTrigger(value as TriggerFilter),
  };
  const creatorChoice: FilterChoice = {
    id: "creator", label: t("remindersFilterCreatorLabel"), value: creatorFilter, none: "anyone",
    options: (["anyone", "mine", ...others.map((person) => `user:${person.id}`), ...(hasOwnerless ? ["none"] : [])] as CreatorFilter[]).map((value) => ({ value, label: creatorLabel(value) })),
    onChange: (value) => setCreatorFilter(value as CreatorFilter),
  };
  const sortChoice: FilterChoice = {
    id: "sort", label: t("remindersSortLabel"), value: sortId, none: "default",
    options: [{ value: "default", label: t("remindersSortDefault") }, ...SORT_KEYS.map((key) => ({ value: key, label: t(SORT_LABELS[key]) }))],
    onChange: (value) => setSort(value === "default" ? null : { id: value, direction: "asc" }),
  };
  // Waka's own routines have no creator, status or order to choose from.
  const choices = trigger === "system" ? [triggerChoice] : [triggerChoice, ...(showCreatorFilter ? [creatorChoice] : []), ...(view === "list" ? [sortChoice] : [])];
  const failed = Boolean(syncError || (eventList.error && trigger !== "schedule" && trigger !== "system"));
  // With no automation at all there is nothing to filter, and one button to create the first is enough.
  const nothing = !loading && !failed && Boolean(eventList.data) && !automations.length && trigger !== "system";
  const newAutomation = (opener: HTMLElement, tab?: "templates") => openForm({ kind: "create", trigger: trigger === "event" ? trigger : undefined, tab }, opener);
  const createButton = (
    <Button onClick={(event) => newAutomation(event.currentTarget)}>
      <Plus />
      {t("remindersNewBtn")}
    </Button>
  );
  const browseTemplates = (className?: string) => (
    <Button variant="outline" className={className} onClick={(event) => newAutomation(event.currentTarget, "templates")}>{templateCopy[locale].browse}</Button>
  );

  return (
    <div className="min-w-0 max-w-full space-y-6">
      {/* On a phone the templates are a tab of the form. */}
      <PageHeader title={t("remindersTitle")} actions={nothing || trigger === "system" ? null : <>{browseTemplates("max-sm:hidden")}{createButton}</>} />
      {syncError ? <PageLoadError error={syncError} onRetry={reloadWorkbench} /> : null}
      {eventList.error && trigger !== "schedule" && trigger !== "system" ? (
        <PageLoadError message={t("eventLoadError", { reason: t(loadReasonKey(loadErrorText(eventList.error))) })} onRetry={() => void eventList.reload()} />
      ) : null}
      <ChannelsStaleBanner />

      <div className="@container space-y-4">
          {nothing ? null : (
            <div className="space-y-3">
              {/* One line where it fits. Else the tabs take a line of their own, which scrolls sideways on a phone. */}
              <div className="flex flex-wrap items-center gap-2 @4xl:flex-nowrap @4xl:gap-3">
                {trigger === "system" ? null : <>
                  <SearchInput
                    wrapperClassName="w-auto min-w-0 flex-1 sm:w-auto @4xl:w-60 @4xl:flex-none"
                    placeholder={t("remindersSearchPlaceholder")}
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                  <Tabs value={statusFilter} onValueChange={(value) => setStatusFilter((value as StatusFilter | null) ?? "all")} className="order-1 w-full min-w-0 @4xl:order-none @4xl:w-auto">
                    <TabsList aria-label={t("remindersFilterStatusLabel")} className="max-w-full justify-start overflow-x-auto [scrollbar-width:none] max-sm:group-data-[orientation=horizontal]/tabs:flex-nowrap">
                      {STATUS_FILTERS.map((value) => (
                        <TabsTrigger key={value} value={value} className="flex-none px-2.5 text-2sm" onFocus={(event) => event.currentTarget.scrollIntoView({ block: "nearest", inline: "nearest" })}>
                          {t(STATUS_FILTER_LABELS[value])}
                          {schedulesMissing || eventsMissing ? null : <span className="font-normal text-muted-foreground tabular-nums">{narrowed.filter((item) => matchesStatus(item, value)).length}</span>}
                        </TabsTrigger>
                      ))}
                    </TabsList>
                  </Tabs>
                </>}
                <div className="flex shrink-0 items-center gap-2 @4xl:ml-auto">
                  <FilterMenu choices={choices} sort={sort} onSortDirection={() => { if (sort) setSort({ id: sort.id, direction: sort.direction === "asc" ? "desc" : "asc" }); }} />
                  {trigger === "system" ? null : (
                    <Tabs value={view} onValueChange={(value) => storeView(value === "calendar" ? "calendar" : "list")}>
                      <TabsList aria-label={t("remindersViewLabel")} className="max-sm:group-data-[orientation=horizontal]/tabs:flex-nowrap">
                        {([["list", List, "remindersViewList"], ["calendar", CalendarDays, "remindersViewCalendar"]] as const).map(([value, Icon, key]) => (
                          <TabsTrigger key={value} value={value} aria-label={t(key)} title={t(key)} className="flex-none px-2"><Icon aria-hidden /></TabsTrigger>
                        ))}
                      </TabsList>
                    </Tabs>
                  )}
                </div>
              </div>
              <FilterChips choices={choices} onClear={total ? clearAll : undefined} />
            </div>
          )}

          {trigger === "system" ? (
            organizationId && <SystemRoutinesView key={organizationId} orgId={organizationId} />
          ) : loading ? (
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
          ) : !total && (schedulesMissing || eventsMissing) ? null /* The error above says why. */
          : nothing ? (
            <div className="space-y-3">
              <EmptyState title={t("remindersEmptyTitle")} description={t("remindersEmptyDesc")} action={<>{createButton}{browseTemplates()}</>} />
              <Button variant="ghost" size="sm" className="mx-auto flex" onClick={() => pickTrigger("system")}>{t("systemRoutines")}</Button>
            </div>
          )
          : view === "calendar" ? (
            <ReminderCalendar items={filtered.filter((item): item is ReminderItem => !isEvent(item))} timeZone={userTimeZone} />
          ) : (
            <div className="space-y-3">
              <div className="overflow-hidden rounded-xl border border-border bg-card">
                {total > 0 ? (
                  <ul aria-label={t("remindersTitle")} className="divide-y divide-divider-subtle">
                    {visible.map(renderRow)}
                  </ul>
                ) : (
                  <EmptyState className="border-0" title={t("remindersSearchEmptyTitle")}
                    action={<Button variant="outline" onClick={clearAll}>{t("remindersClearFiltersBtn")}</Button>} />
                )}
              </div>
              <DataTablePagination start={start} shown={visible.length} total={total} page={page} pageCount={pageCount} onPageChange={setPage} />
              {state.remindersHasMore && trigger !== "event" ? <p className="text-xs text-muted-foreground">{t("remindersOlderHidden")}</p> : null}
            </div>
          )}
      </div>

      <ReminderCancelDialog
        target={cancelTarget}
        finalFocus={cancelTriggerRef}
        onClose={() => setCancelTarget(null)}
        onConfirm={(item) => void actions.cancel(item)}
      />
      <ReminderFormDialog
        mode={formMode}
        finalFocus={formTriggerRef}
        onEventCreated={showCreated}
        onSaved={() => { if (formMode?.kind !== "edit") clearFilters(); }}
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
  running,
  onRun,
  onToggle,
  onEdit,
  onDuplicate,
  onCancel,
}: {
  item: ReminderItem;
  ready: boolean;
  running: boolean;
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
  const creatorOnly = isCreatorOnly(item);
  const manage = item.canManage;

  return (
    <div className="flex items-center justify-end gap-0.5">
      {manage && !isCancelled ? (
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!isActive || !ready || creatorOnly || running}
          focusableWhenDisabled={running}
          onClick={onRun}
          aria-label={t("remindersRunAria", { title: item.title })}
          title={running ? t("remindersRunStatusRunning") : creatorOnly ? t(privateChatNoteKey(item)) : !ready ? t("remindersRunRejectedChannel") : t("remindersActionSimulate")}
          className="text-foreground/80 hover:text-foreground"
        >
          {running ? <LoaderCircle strokeWidth={1.7} className="animate-spin motion-reduce:animate-none" /> : <Play strokeWidth={1.7} />}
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
