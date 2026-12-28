"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { ArrowDown, ArrowUp, Ban, CalendarDays, Clock, Copy, List, Pause, Pencil, Play, Plus, RotateCcw } from "lucide-react";

import { localePrefix } from "@/i18n/routing";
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
  isCreatorOnly,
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
import { eventItems } from "@/lib/event-view-model";
import {
  SORT_COLUMNS, failingRun, isEvent, matchesCreator, matchesSearch, matchesStatus, matchesTrigger,
  mergeAutomations, otherCreators, type Automation, type CreatorFilter, type SortKey, type StatusFilter, type TriggerFilter,
} from "@/lib/reminder-view-model";
import { useDemo, type ReminderItem } from "@/lib/state";
import { loadErrorText, orgResources, useOrgResource, warmHandlers } from "@/lib/org-data";
import { runPath } from "@/lib/run-link";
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
  const loading = (schedulesMissing && !syncError) || (eventsMissing && !eventList.error);

  const others = otherCreators(automations);
  const hasOwnerless = automations.some((item) => item.createdBy === null);
  const showCreatorFilter = others.length > 0 || hasOwnerless;

  /** Filters other than status determine the tab counts so switching status keeps the counts stable. */
  const narrowed = automations.filter((item) =>
    matchesTrigger(item, trigger) && matchesCreator(item, creatorFilter) && matchesSearch(item, searchQuery));
  const filtered = narrowed.filter((item) => matchesStatus(item, statusFilter));
  const filtersNarrowing = picked !== "all" || statusFilter !== "all" || creatorFilter !== "anyone" || searchQuery.trim().length > 0;

  const { sort, setSort, visible, start, total, page, pageCount, setPage } = useSortedPage({
    rows: filtered,
    columns: SORT_COLUMNS,
    resetKey: `${trigger}|${statusFilter}|${creatorFilter}|${searchQuery}`,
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
      if (result) router.push(runPath(item.id, result.occurrenceId));
    });
  };

  /** Bring a new event automation to the top of the list, where its row opens with the setup link. */
  const showCreated = (event: CreatedEvent) => {
    setCreated(event);
    clearFilters();
    storeView("list");
    setSort(null);
    void eventList.reload();
  };

  const clearFilters = () => {
    setPicked("all");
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

  const renderRow = (item: Automation) => {
    if (isEvent(item)) {
      return organizationId && <EventRow key={item.id} item={item} orgId={organizationId} setupUrl={created?.id === item.id ? created.setupUrl : undefined}
        onSetupUrl={(setupUrl) => setCreated({ id: item.id, setupUrl })} onChanged={eventList.reload} />;
    }
    const problem = lastRunProblem(item);
    return (
      <AutomationRow
        key={item.id}
        item={item}
        channel={item.channel}
        openProps={{ onClick: () => router.push(`/reminders/${item.id}`), ...warmHandlers(warm, `/reminders/${item.id}`) }}
        trigger={<>
          <Clock className="size-3.5 shrink-0 text-subtle-foreground" strokeWidth={1.7} aria-hidden />
          {describeSchedule(item.schedule, locale)}
          {/* Show the automation's time zone when it differs from the viewer's so distinct run times remain distinguishable. */}
          {item.timeZone !== userTimeZone ? <span className="text-subtle-foreground">{item.timeZone}</span> : null}
        </>}
        target={targetLabel(item)}
        status={<ReminderStatusPill item={item} />}
        problem={problem ? <span className={failingRun(item) ? "text-destructive" : undefined}>{problem}</span> : null}
        when={item.status === "active" && item.nextRunAt ? t("remindersNextRun", { time: formatAt(item.nextRunAt, item.timeZone) }) : null}
        actions={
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
        }
      />
    );
  };

  const sortId = (sort?.id as SortKey | undefined) ?? null;

  return (
    <div className="min-w-0 max-w-full space-y-6">
      <PageHeader
        title={t("remindersTitle")}
        actions={
          <>
            <Tabs value={view} onValueChange={(value) => storeView(value === "calendar" ? "calendar" : "list")}>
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
            {trigger !== "system" && <>
              <a href={`${localePrefix(locale)}/templates`} className="px-1 text-sm font-medium text-muted-foreground hover:text-foreground">
                {templateCopy[locale].browse}
              </a>
              <Button onClick={(event) => openForm({ kind: "create", trigger: trigger === "event" ? trigger : undefined }, event.currentTarget)}>
                <Plus />
                {t("remindersNewBtn")}
              </Button>
            </>}
          </>
        }
      />
      {syncError ? <PageLoadError message={t("syncError", { error: t(errorCopyKey(syncError)) })} onRetry={reloadWorkbench} /> : null}
      {eventList.error && trigger !== "schedule" && trigger !== "system" ? (
        <PageLoadError message={t("eventLoadError", { error: t(errorCopyKey(loadErrorText(eventList.error))) })} onRetry={() => void eventList.reload()} />
      ) : null}
      <ChannelsStaleBanner />

      <div className="space-y-4">
          <div className="flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:justify-between">
            <Select value={trigger} onValueChange={(value) => { if (value) pickTrigger(value as TriggerFilter); }}>
              <SelectTrigger className="h-[38px] max-w-full" aria-label={t("automationsTriggerLabel")}>
                <SelectValue>{t(TRIGGER_LABELS[trigger])}</SelectValue>
              </SelectTrigger>
              <SelectContent alignItemWithTrigger={false}>
                {TRIGGERS.map((value) => <SelectItem key={value} value={value}>{t(TRIGGER_LABELS[value])}</SelectItem>)}
              </SelectContent>
            </Select>
            {trigger !== "system" && <Tabs value={statusFilter} onValueChange={(value) => setStatusFilter((value as StatusFilter | null) ?? "all")}>
              <TabsList aria-label={t("remindersFilterStatusLabel")} className="max-w-full justify-start overflow-x-auto">
                {STATUS_FILTERS.map((value) => (
                  <TabsTrigger key={value} value={value} className="flex-none px-3 text-[13px]">
                    {t(STATUS_FILTER_LABELS[value])}
                    {loading ? null : <span className="tabular-nums">{narrowed.filter((item) => matchesStatus(item, value)).length}</span>}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>}
            {trigger !== "system" && <SearchInput
              wrapperClassName="w-full md:w-60"
              placeholder={t("remindersSearchPlaceholder")}
              value={searchQuery}
              onChange={(event) => setSearchQuery(event.target.value)}
            />}
          </div>
          {trigger !== "system" && <div className="-mt-1 flex flex-wrap items-center gap-2">
              {showCreatorFilter ? (
                <Select value={creatorFilter} onValueChange={(value) => setCreatorFilter((value as CreatorFilter | null) ?? "anyone")}>
                  <SelectTrigger className="h-[38px] min-w-40 max-w-full" aria-label={t("remindersFilterCreatorLabel")}>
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
  const creatorOnly = isCreatorOnly(item);
  const manage = item.canManage;

  return (
    <div className="flex items-center justify-end gap-0.5">
      {manage && !isCancelled ? (
        <Button
          variant="ghost"
          size="icon-sm"
          disabled={!isActive || !ready || creatorOnly || submitting}
          onClick={onRun}
          aria-label={t("remindersRunAria", { title: item.title })}
          title={creatorOnly ? t(privateChatNoteKey(item)) : !ready ? t("remindersRunRejectedChannel") : t("remindersActionSimulate")}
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
