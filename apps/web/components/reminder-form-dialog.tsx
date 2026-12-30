"use client";

import * as React from "react";
import { parseScheduleInput } from "@waka/db/reminder-schedule";
import { orgResources, useOrgResource } from "@/lib/org-data";
import { reminderCopy, reminderDestination, type ReminderRoom } from "@/lib/reminder-destination";
import Link from "next/link";
import { LoaderCircle, X } from "lucide-react";
import { toast } from "sonner";

import { WebhookDestination, canDeliver, useEventChoices, EventFields, NEW_EVENT_DRAFT, createWebhookAutomation, type CreatedEvent } from "@/components/event-form-fields";
import { MemberTemplates } from "@/components/automation-templates";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { templateCopy } from "@/lib/automation-template-copy";
import { TaskChannelLogo, isCreatorOnly, isRoomTask, privateChatNoteKey, useReminderCopy } from "@/components/reminder-parts";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { aisaPrice, aisaUnit } from "@/lib/aisa-price";
import { editedBudget, formatBudgetInput } from "@/lib/reminder-budget";
import { useMemberTimeZone } from "@/hooks/use-member-time-zone";
import { Button } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  HIGH_FREQUENCY_RUNS_PER_DAY,
  MIN_INTERVAL_MINUTES,
  cadenceOf,
  defaultOnceAt,
  duplicateOnceAt,
  formatClockIn,
  scheduleFromForm,
  scheduleRunsPerDay,
  weekdayLabel,
  type ScheduleCadence,
} from "@/lib/api/reminder-view-model";
import { errorCopyKey } from "@/lib/error-copy";
import type { TranslationKey } from "@/lib/i18n";
import { useDemo, type ReminderItem, type ReminderTarget } from "@/lib/state";

const CADENCES: ScheduleCadence[] = ["once", "daily", "workdays", "weekly", "monthly", "interval"];
const ALL_WEEKDAYS = [1, 2, 3, 4, 5, 6, 7];
const FIELD_LABEL = "text-[13px] font-medium text-foreground";
/** The server's title limits: a reminder's, and an event automation's. */
const TITLE_MAX = { schedule: 60, event: 100 };
const WARNING_BOX = "bg-warning-bg px-3 py-2.5 text-[13px] text-warning";

/** Only show the channel selector when creating or duplicating with at least two available delivery channels. */
export function shouldShowReminderTargetSelector(mode: ReminderFormMode, targets: readonly ReminderTarget[]): boolean {
  return mode.kind !== "edit" && targets.length >= 2;
}

/** Console creation and duplication always save a personal task running separately; edits keep existing settings. */
export function reminderFormSubmissionMeta(mode: ReminderFormMode) {
  if (mode.kind === "edit") {
    return {
      chatId: mode.item.chatId,
      visibility: mode.item.visibility,
      contextMode: mode.item.contextMode,
    };
  }
  return {
    chatId: null,
    visibility: "personal" as const,
    contextMode: "task" as const,
  };
}

/** Create or edit a task, or duplicate it as a new task owned by the current user. */
export type ReminderFormMode = { kind: "create"; trigger?: "event"; /** The side of the dialog it opens on. */ tab?: "templates" } | { kind: "edit"; item: ReminderItem } | { kind: "duplicate"; item: ReminderItem };

type FormErrors = { title?: string; instruction?: string; schedule?: string; script?: string; target?: string; aisaBudget?: string; save?: string };

/** What was typed and not saved yet. It is back when the same form opens again. */
type FormDraft = {
  title: string; instruction: string; trigger: "schedule" | "event"; event: typeof NEW_EVENT_DRAFT; cadence: ScheduleCadence; at: string; time: string;
  weekdays: number[]; dayOfMonth: number; everyMinutes: number; platform: ReminderTarget; aisaBudget: string;
};

const draftKey = (mode: ReminderFormMode) => mode.kind === "create" ? "create" : `${mode.kind}:${mode.item.id}`;

/** Map server error codes to form fields and messages. Any other is told above the buttons. */
function saveErrorField(code: string): { field: keyof FormErrors; key: TranslationKey } | null {
  if (code === "interval_too_short") return { field: "schedule", key: "remindersErrorIntervalTooShort" };
  if (code === "schedule_in_past") return { field: "schedule", key: "remindersErrorScheduleInPast" };
  if (code.startsWith("schedule_")) return { field: "schedule", key: "remindersErrorScheduleInvalid" };
  if (code === "title_required") return { field: "title", key: "remindersErrorTitleRequired" };
  if (code === "instruction_required") return { field: "instruction", key: "remindersErrorInstructionRequired" };
  if (code === "target_invalid") return { field: "target", key: "remindersErrorTargetInvalid" };
  if (code === "channel_not_connected") return { field: "target", key: "remindersRunRejectedChannel" };
  if (code === "aisa_budget_invalid") return { field: "aisaBudget", key: "remindersErrorAisaBudgetInvalid" };
  return null;
}

export function ReminderFormDialog({
  mode,
  onClose,
  onSaved,
  onEventCreated,
  finalFocus,
}: {
  /** Null when closed. */
  mode: ReminderFormMode | null;
  onClose: () => void;
  /** Called with the new task ID after creation or duplication, or the existing ID after an edit. */
  onSaved?: (id: string | null) => void;
  /** Called with a new event automation, whose webhook still needs its setup link opened. */
  onEventCreated?: (created: CreatedEvent) => void;
  finalFocus?: React.RefObject<HTMLElement | null>;
}) {
  // Keep the previous form visible during the closing animation. Mount a fresh form with the current task's state on each open.
  const [shown, setShown] = React.useState<{ mode: ReminderFormMode; key: number } | null>(null);
  if (mode && mode !== shown?.mode) setShown({ mode, key: (shown?.key ?? 0) + 1 });
  const drafts = React.useRef(new Map<string, FormDraft>());
  const titleRef = React.useRef<HTMLInputElement>(null);
  return (
    <Dialog
      open={mode !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <DialogContent className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] gap-4 overflow-y-auto p-6 sm:max-w-[520px] md:has-[form[data-event]]:max-w-[900px]" showCloseButton={false} finalFocus={finalFocus}
        // Typing comes first. A phone keeps its keyboard down until a field is chosen.
        initialFocus={() => window.matchMedia("(pointer: coarse)").matches ? null : titleRef.current}>
        {shown ? <ReminderFormBody key={shown.key} mode={shown.mode} drafts={drafts} titleRef={titleRef} onStartOver={() => { drafts.current.delete(draftKey(shown.mode)); setShown({ ...shown, key: shown.key + 1 }); }} onClose={onClose} onSaved={onSaved} onEventCreated={onEventCreated} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function ReminderFormBody({
  mode,
  drafts,
  titleRef,
  onStartOver,
  onClose,
  onSaved,
  onEventCreated,
}: {
  mode: ReminderFormMode;
  drafts: React.RefObject<Map<string, FormDraft>>;
  titleRef: React.RefObject<HTMLInputElement | null>;
  onStartOver: () => void;
  onClose: () => void;
  onSaved?: (id: string | null) => void;
  onEventCreated?: (created: CreatedEvent) => void;
}) {
  const { addReminder, updateReminder, state, organizationId } = useDemo();
  const targets = state.reminderTargets;
  const minIntervalMinutes = state.minIntervalMinutes;
  const isHobbyInterval = minIntervalMinutes > MIN_INTERVAL_MINUTES;
  const { locale, t, targetLabel } = useReminderCopy();
  const intervalTooShortMessage = t(
    isHobbyInterval ? "remindersErrorIntervalTooShortHobby" : "remindersErrorIntervalTooShort",
    { minutes: String(minIntervalMinutes) },
  );
  const userTimeZone = useMemberTimeZone();

  const editing = mode.kind === "edit" ? mode.item : null;
  const source = mode.kind !== "create" ? mode.item : null;
  // The budget field shows only once the task list has loaded, so nobody types an amount in the wrong unit.
  const pricing = state.aisaPricing ?? null;
  // Edit keeps existing values. A copy adds a title suffix and replaces past one-off times with the next default. New tasks use the defaults.
  const [initial] = React.useState(() => {
    const schedule = source?.schedule ?? null;
    const zone = editing?.timeZone ?? userTimeZone;
    const onceAt = schedule?.kind === "once" && schedule.at ? schedule.at : null;
    const copy = onceAt && mode.kind === "duplicate" ? duplicateOnceAt(onceAt, mode.item.timeZone, zone) : null;
    return {
      title: mode.kind === "duplicate" && source ? t("remindersCopyTitle", { title: source.title }).slice(0, 60) : (source?.title ?? ""),
      instruction: source?.instruction ?? "",
      cadence: source ? cadenceOf(schedule) : ("daily" as ScheduleCadence),
      at: copy?.at ?? onceAt ?? defaultOnceAt(zone),
      onceTimeZone: copy?.timeZone ?? zone,
      time: schedule?.time ?? "09:00",
      weekdays: schedule?.kind === "weekly" && schedule.weekdays?.length ? schedule.weekdays : [1],
      dayOfMonth: schedule?.dayOfMonth ?? 1,
      everyMinutes: schedule?.everyMinutes ?? 60,
      intervalStart: schedule?.kind === "interval" && editing ? (schedule.at ?? null) : null,
      aisaBudget: formatBudgetInput(source?.aisaBudgetMicros, pricing),
      // New tasks go to web chat; a copy keeps its source's chat app while that app is still a target.
      platform: (targets.find((target) => target !== "web" && target === source?.channel) ?? "web") as ReminderTarget,
    };
  });

  const key = draftKey(mode);
  const [draft] = React.useState(() => drafts.current.get(key));
  const [title, setTitle] = React.useState(draft?.title ?? initial.title);
  const [typedInstruction, setInstruction] = React.useState(draft?.instruction ?? initial.instruction);
  const firstTrigger = (mode.kind === "create" && mode.trigger) || "schedule";
  const [trigger, setTrigger] = React.useState<"schedule" | "event">(draft?.trigger ?? firstTrigger);
  const onEvent = trigger === "event";
  const [eventDraft, setEventDraft] = React.useState(draft?.event ?? NEW_EVENT_DRAFT);
  const { choices: destinations } = useEventChoices(onEvent, eventDraft.delivery.target === "teams");
  // A script reads the event itself, so its instruction only says what the script does.
  const onScript = onEvent && eventDraft.script;
  const [cadence, setCadence] = React.useState<ScheduleCadence>(draft?.cadence ?? initial.cadence);
  const [at, setAt] = React.useState(draft?.at ?? initial.at);
  const [time, setTime] = React.useState(draft?.time ?? initial.time);
  const [weekdays, setWeekdays] = React.useState<number[]>(draft?.weekdays ?? initial.weekdays);
  const [dayOfMonth, setDayOfMonth] = React.useState(draft?.dayOfMonth ?? initial.dayOfMonth);
  const [everyMinutes, setEveryMinutes] = React.useState(draft?.everyMinutes ?? initial.everyMinutes);
  const [intervalStart] = React.useState<string | null>(initial.intervalStart);
  const [platform, setPlatform] = React.useState<ReminderTarget>(draft?.platform ?? initial.platform);
  const [aisaBudget, setAisaBudget] = React.useState(draft?.aisaBudget ?? initial.aisaBudget);
  // Closing keeps what was typed. A choice of schedule alone is nothing to bring back.
  React.useEffect(() => {
    if (title === initial.title && typedInstruction === initial.instruction) drafts.current.delete(key);
    else drafts.current.set(key, { title, instruction: typedInstruction, trigger, event: eventDraft, cadence, at, time, weekdays, dayOfMonth, everyMinutes, platform, aisaBudget });
  }, [drafts, key, initial, title, typedInstruction, trigger, eventDraft, cadence, at, time, weekdays, dayOfMonth, everyMinutes, platform, aisaBudget]);
  const showAisaBudget = state.aisaEnabled || (source?.aisaBudgetMicros !== null && source?.aisaBudgetMicros !== undefined);
  const showTargetSelector = shouldShowReminderTargetSelector(mode, targets);
  const parsedBudgetPreview = editedBudget(aisaBudget, source?.aisaBudgetMicros, pricing);
  const [errors, setErrors] = React.useState<FormErrors>({});
  const [saving, setSaving] = React.useState(false);

  const formTimeZone = cadence === "once" ? initial.onceTimeZone : editing?.timeZone ?? userTimeZone;
  const draftSchedule = scheduleFromForm({ cadence, at, time, weekdays, dayOfMonth, everyMinutes, intervalStart });
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    const timer = window.setTimeout(() => setNow(new Date()), 60_000 - now.getTime() % 60_000);
    return () => window.clearTimeout(timer);
  }, [now]);
  const preview = parseScheduleInput(draftSchedule, formTimeZone, now, { minIntervalMinutes });
  const runTime = preview.ok ? `${formatClockIn(preview.nextRunAt, formTimeZone, locale, now)} (${formTimeZone})` : null;
  const shared = editing?.chatType === "group";
  const detail = useOrgResource(shared && organizationId ? orgResources.reminderRoom(organizationId, editing.id) : null);
  const access = detail.data?.reminder as { room?: ReminderRoom; instructionLocked?: boolean } | undefined;
  const room = access?.room;
  const destination = shared && !room ? targetLabel(editing)
    : reminderDestination(editing?.channel ?? platform, locale, room, editing && !editing.mine ? editing.createdBy?.name : null);
  const runsPerDay = scheduleRunsPerDay(draftSchedule);
  const highFrequency = runsPerDay > HIGH_FREQUENCY_RUNS_PER_DAY;

  // A teammate's channel task stays locked until the server confirms that this admin can open the channel.
  const checksRoom = !!editing && isCreatorOnly(editing) && isRoomTask(editing);
  const instructionLocked = checksRoom ? access?.instructionLocked !== false : !!editing && isCreatorOnly(editing);
  const instruction = instructionLocked ? initial.instruction : typedInstruction;
  const lockedNote = !instructionLocked || !editing ? null : !checksRoom ? privateChatNoteKey(editing) : access || detail.error ? "errorRoomAccess" : null;

  const cadenceLabel = (value: ScheduleCadence) =>
    t(
      value === "once"
        ? "remindersCadenceOnce"
        : value === "daily"
          ? "remindersCadenceDaily"
          : value === "workdays"
            ? "remindersCadenceWeekdays"
            : value === "weekly"
              ? "remindersCadenceWeekly"
              : value === "monthly"
                ? "remindersCadenceMonthly"
                : "remindersCadenceInterval",
    );

  const handleSave = (event: React.FormEvent) => {
    event.preventDefault();
    const next: FormErrors = {};
    const titleMax = TITLE_MAX[trigger];
    if (!title.trim() || Array.from(title.trim()).length > titleMax) next.title = t("remindersErrorTitleRequired", { max: titleMax });
    if (!instruction.trim() || Array.from(instruction.trim()).length > 2000) next.instruction = t(onScript ? "eventErrorPurpose" : "remindersErrorInstructionRequired");
    if (onEvent) {
      if (eventDraft.script && !eventDraft.scriptSource.trim()) next.script = t("eventErrorScript");
      if (!canDeliver(eventDraft.delivery, destinations)) next.target = t(eventDraft.delivery.target === "teams" ? "eventTeamsChoose" : eventDraft.delivery.target === "slack" && !eventDraft.delivery.channel ? "eventChooseChannel" : "eventTargetUnavailable");
      setErrors(next);
      if (Object.keys(next).length || saving || !organizationId) return;
      setSaving(true);
      void createWebhookAutomation(organizationId, title.trim(), instruction.trim(), eventDraft).then((created) => {
        setSaving(false);
        if (!created) {
          setErrors({ save: t("remindersNotCreated", { reason: t("errorGeneric") }) });
          return;
        }
        drafts.current.delete(key);
        toast.success(t("remindersToastCreated", { title: title.trim() }));
        onEventCreated?.(created);
        onClose();
      });
      return;
    }
    if (cadence === "once" && !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(at)) next.schedule = t("remindersErrorScheduleInvalid");
    if (cadence !== "once" && cadence !== "interval" && !/^\d{2}:\d{2}$/.test(time)) next.schedule = t("remindersErrorScheduleInvalid");
    if (cadence === "weekly" && weekdays.length === 0) next.schedule = t("remindersErrorWeekdaysRequired");
    if (cadence === "monthly" && (!Number.isInteger(dayOfMonth) || dayOfMonth < 1 || dayOfMonth > 31)) {
      next.schedule = t("remindersErrorScheduleInvalid");
    }
    if (cadence === "interval" && (!Number.isInteger(everyMinutes) || everyMinutes < minIntervalMinutes)) {
      next.schedule = intervalTooShortMessage;
    }
    const parsedBudget = showAisaBudget ? parsedBudgetPreview : { ok: true as const, micros: source?.aisaBudgetMicros ?? null };
    if (!parsedBudget.ok) next.aisaBudget = t(pricing ? "remindersErrorAisaBudgetCredits" : "remindersErrorAisaBudgetInvalid");
    function failed(phase: "validation" | "save", reason: string) {
      trackProductEvent("waka_schedule_save_failed", {
        org_id: organizationId, mode: mode.kind, phase, reason, schedule_kind: draftSchedule.kind,
      });
    }
    const [firstError] = Object.keys(next);
    if (firstError) {
      failed("validation", firstError);
      setErrors(next);
      return;
    }
    if (saving || !parsedBudget.ok) return;
    const draft = {
      title: title.trim(),
      instruction: instruction.trim(),
      schedule: !editing && cadence === "once" && formTimeZone === "UTC"
        ? { ...draftSchedule, at: at + "Z" }
        : draftSchedule,
      ...reminderFormSubmissionMeta(mode),
      ...(showAisaBudget && parsedBudget.micros !== editing?.aisaBudgetMicros ? { aisaBudgetMicros: parsedBudget.micros } : {}),
      platform: editing ? undefined : platform,
    };
    setSaving(true);
    setErrors({});
    const saved = editing ? updateReminder(editing.id, draft) : addReminder({ ...draft, entryPoint: mode.kind === "duplicate" ? "duplicate" : "form" });
    void saved
      .then((result) => {
        if (result.error) {
          // They left the channel while the form was open: ask again, which locks the field.
          if (result.error === "room_access_required") void detail.reload();
          const mapped = saveErrorField(result.error);
          failed("save", mapped?.field ?? "save");
          if (mapped) {
            setErrors({
              [mapped.field]: result.error === "interval_too_short" ? intervalTooShortMessage : t(mapped.key, { max: TITLE_MAX.schedule }),
            });
          } else setErrors({ save: t(editing ? "remindersNotSaved" : "remindersNotCreated", { reason: t(errorCopyKey(result.error)) }) });
          return;
        }
        drafts.current.delete(key);
        toast.success(t(editing ? "remindersToastSaved" : "remindersToastCreated", { title: draft.title }));
        onSaved?.(editing ? editing.id : (result.id ?? null));
        onClose();
      })
      .finally(() => setSaving(false));
  };

  const dialogTitle = editing ? "remindersDialogTitleEdit" : mode.kind === "duplicate" ? "remindersDialogTitleDuplicate" : "remindersDialogTitleNew";

  const copy = templateCopy[locale];
  const scheduleFields = (
    <>
      <div className="space-y-2">
        <div className="flex flex-col gap-3 sm:flex-row">
          <div className="flex min-w-0 flex-1 flex-col gap-2">
            <span className={FIELD_LABEL}>{t("remindersFieldType")}</span>
            <Select
              value={cadence}
              onValueChange={(value) => {
                if (!value || !CADENCES.includes(value as ScheduleCadence)) return;
                setCadence(value as ScheduleCadence);
                if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
              }}
            >
              <SelectTrigger className="w-full" aria-label={t("remindersFieldType")}>
                <SelectValue>{(value) => cadenceLabel((value as ScheduleCadence) ?? "daily")}</SelectValue>
              </SelectTrigger>
              <SelectContent>
                {CADENCES.map((value) => (
                  <SelectItem key={value} value={value}>
                    {cadenceLabel(value)}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {cadence === "once" ? (
            <div className="flex flex-col gap-2 sm:w-52">
              <label htmlFor="reminder-at" className={FIELD_LABEL}>
                {t("remindersFieldAt")}
              </label>
              <Input
                id="reminder-at"
                type="datetime-local"
                                value={at}
                aria-invalid={errors.schedule ? true : undefined}
                onChange={(event) => {
                  setAt(event.target.value);
                  if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
                }}
              />
            </div>
          ) : null}

          {cadence === "monthly" ? (
            <div className="flex flex-col gap-2 sm:w-28">
              <label htmlFor="reminder-day" className={FIELD_LABEL}>
                {t("remindersFieldDayOfMonth")}
              </label>
              <Input
                id="reminder-day"
                type="number"
                min={1}
                max={31}
                                value={dayOfMonth}
                aria-invalid={errors.schedule ? true : undefined}
                onChange={(event) => {
                  setDayOfMonth(Number(event.target.value));
                  if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
                }}
              />
            </div>
          ) : null}

          {cadence !== "once" && cadence !== "interval" ? (
            <div className="flex flex-col gap-2 sm:w-[148px]">
              <label htmlFor="reminder-time" className={FIELD_LABEL}>
                {t("remindersFieldTime")}
              </label>
              <Input
                id="reminder-time"
                type="time"
                                value={time}
                aria-invalid={errors.schedule ? true : undefined}
                onChange={(event) => {
                  setTime(event.target.value);
                  if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
                }}
              />
            </div>
          ) : null}

          {cadence === "interval" ? (
            <div className="flex flex-col gap-2 sm:w-52">
              <label htmlFor="reminder-every" className={FIELD_LABEL}>
                {t("remindersFieldEveryMinutes", { minutes: String(minIntervalMinutes) })}
              </label>
              <Input
                id="reminder-every"
                type="number"
                min={minIntervalMinutes}
                step={5}
                                value={everyMinutes}
                aria-invalid={errors.schedule ? true : undefined}
                onChange={(event) => {
                  setEveryMinutes(Number(event.target.value));
                  if (errors.schedule) setErrors((prev) => ({ ...prev, schedule: undefined }));
                }}
              />
            </div>
          ) : null}
        </div>

        {cadence === "weekly" ? (
          <div className="flex flex-wrap gap-1" role="group" aria-label={t("remindersFieldWeekdays")}>
            {ALL_WEEKDAYS.map((day) => {
              const on = weekdays.includes(day);
              return (
                <Button
                  key={day}
                  type="button"
                  size="sm"
                  variant={on ? "default" : "outline"}
                  aria-pressed={on}
                  className="px-2.5"
                  onClick={() => setWeekdays((prev) => (on ? prev.filter((d) => d !== day) : [...prev, day].sort((a, b) => a - b)))}
                >
                  {weekdayLabel(day, locale)}
                </Button>
              );
            })}
          </div>
        ) : null}

        {errors.schedule && <p role="alert" className="text-xs text-destructive">{errors.schedule}</p>}
        {cadence === "interval" && isHobbyInterval ? (
          <p className="text-xs text-muted-foreground">
            {t("remindersFieldEveryMinutesHobbyHint", { minutes: String(minIntervalMinutes) })}
          </p>
        ) : null}
        {highFrequency ? (
          <p role="status" className={WARNING_BOX}>
            {showAisaBudget && parsedBudgetPreview.ok && parsedBudgetPreview.micros && parsedBudgetPreview.micros > 0
              ? t("remindersWarnHighFrequencyWithBudget", {
                count: String(runsPerDay),
                daily: aisaPrice(runsPerDay * parsedBudgetPreview.micros, locale, pricing),
              })
              : t("remindersWarnHighFrequency", { count: String(runsPerDay) })}
          </p>
        ) : null}
      </div>

      {showTargetSelector ? (
        <div className="flex flex-col gap-2">
          <span id="reminder-target-label" className={FIELD_LABEL}>{t("remindersFieldTarget")}</span>
          <Select
            value={platform}
            onValueChange={(value) => {
              const target = targets.find((target) => target === value);
              if (!target) return;
              setPlatform(target);
              if (errors.target) setErrors((prev) => ({ ...prev, target: undefined }));
            }}
          >
            <SelectTrigger className="w-full" aria-labelledby="reminder-target-label">
              <SelectValue>
                {(value) => (
                  <span className="flex items-center gap-2">
                    <TaskChannelLogo channel={value as ReminderTarget} className="size-4" />
                    {targetLabel(newTarget(value as ReminderTarget))}
                  </span>
                )}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {targets.map((value) => (
                <SelectItem key={value} value={value}>
                  <span className="flex items-center gap-2">
                    <TaskChannelLogo channel={value} className="size-4" />
                    {targetLabel(newTarget(value))}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}
      {errors.target ? (
        <p role="alert" className={showTargetSelector ? "-mt-2 text-xs text-destructive" : "text-xs text-destructive"}>
          {errors.target}{" "}
          <Link href="/channels" className="font-medium text-foreground underline underline-offset-2">
            {t("remindersOpenBots")}
          </Link>
        </p>
      ) : null}
      {showAisaBudget ? (
        <div className="space-y-2">
          <label htmlFor="reminder-aisa-budget" className={FIELD_LABEL}>
            {t("remindersFieldAisaBudget", { unit: aisaUnit(locale, pricing) })}
          </label>
          <Input
            id="reminder-aisa-budget"
            type="number"
            inputMode={pricing ? "numeric" : "decimal"}
            min={0}
            step={pricing ? 1 : "any"}
            placeholder={state.aisaTurnLimitMicros === null ? undefined : t("remindersFieldAisaBudgetPlaceholder", { limit: aisaPrice(state.aisaTurnLimitMicros, locale, pricing) })}
            value={aisaBudget}
            aria-invalid={errors.aisaBudget ? true : undefined}
            onChange={(event) => {
              setAisaBudget(event.target.value);
              if (errors.aisaBudget) setErrors((prev) => ({ ...prev, aisaBudget: undefined }));
            }}
          />
          {errors.aisaBudget ? <p className="text-xs text-destructive">{errors.aisaBudget}</p> : null}
          <p className="text-xs text-muted-foreground">{t("remindersFieldAisaBudgetHint")}</p>
        </div>
      ) : null}
      <p aria-live="polite" className="text-[13px] leading-5 text-muted-foreground [overflow-wrap:anywhere]">
        {editing?.status === "paused" ? `${t("remindersStatusPaused")} (${formTimeZone})`
          : !runTime ? t("remindersFieldScheduleHint", { tz: formTimeZone })
          : editing ? t("remindersNextRun", { time: runTime }) : reminderCopy[locale].firstRun.replace("{time}", runTime)}
        {" → "}{destination}
      </p>
    </>
  );
  const form = (
        <form noValidate onSubmit={handleSave} data-event={onEvent || undefined} className="space-y-4">
          <div className={onEvent ? "grid gap-6 md:grid-cols-2" : undefined}>
          <div className="min-w-0 space-y-4">
          {mode.kind === "create" ? (
            <div className="space-y-2">
              <span className={`block ${FIELD_LABEL}`}>{t("automationsWhen")}</span>
              <Tabs value={trigger} onValueChange={(value) => {
                setTrigger(value === "event" ? "event" : "schedule");
                setErrors({});
              }}>
                {/* The longer choice wraps on a phone too narrow for both. */}
                <TabsList aria-label={t("automationsWhen")} className="max-w-full max-sm:group-data-[orientation=horizontal]/tabs:h-auto">
                  <TabsTrigger value="schedule" className="flex-none px-3 text-[13px] max-sm:h-auto max-sm:min-h-[30px] max-sm:self-stretch">{t("automationsOnSchedule")}</TabsTrigger>
                  <TabsTrigger value="event" className="flex-initial px-3 text-[13px] max-sm:h-auto max-sm:min-h-[30px] max-sm:whitespace-normal">Webhook</TabsTrigger>
                </TabsList>
              </Tabs>
            </div>
          ) : null}

          {draft ? (
            <p className="text-2sm text-muted-foreground">
              {t("remindersDraftBack")}{" "}
              <button type="button" onClick={onStartOver} className="rounded-xs font-medium text-foreground underline underline-offset-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring focus-visible:outline-solid">{t("remindersDraftDiscard")}</button>
            </p>
          ) : null}
          {onEvent && <p className="text-2sm text-muted-foreground">{t("eventAskInChat")}</p>}
          <div className="space-y-2">
            <label htmlFor="reminder-title" className={FIELD_LABEL}>
              {t("remindersFieldTitle")}
            </label>
            <Input
              ref={titleRef}
              id="reminder-title"
              placeholder={t(onEvent ? "eventTitlePlaceholder" : "remindersFieldTitlePlaceholder")}
              value={title}
              aria-invalid={errors.title ? true : undefined}
              onChange={(event) => {
                setTitle(event.target.value);
                if (errors.title) setErrors((prev) => ({ ...prev, title: undefined }));
              }}
            />
            {errors.title && <p className="text-xs text-destructive">{errors.title}</p>}
          </div>

          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-1">
              <label htmlFor="reminder-instruction" className={FIELD_LABEL}>
                {t(onScript ? "eventPurpose" : "remindersFieldInstruction")}
              </label>
              {onEvent && !onScript && !instruction.trim() && <button type="button" className="text-xs text-primary" onClick={() => {
                if (!title.trim()) setTitle(t("eventDemoTitle"));
                setInstruction(t("eventDemoInstruction"));
                setErrors(prev => ({ ...prev, title: undefined, instruction: undefined }));
              }}>{t("eventDemo")}</button>}
            </div>
            <Textarea
              id="reminder-instruction"
              placeholder={t(onScript ? "eventPurposePlaceholder" : onEvent ? "eventInstructionPlaceholder" : "remindersFieldInstructionPlaceholder")}
              value={instruction}
              disabled={instructionLocked}
              aria-invalid={errors.instruction ? true : undefined}
              onChange={(event) => {
                setInstruction(event.target.value);
                if (errors.instruction) setErrors((prev) => ({ ...prev, instruction: undefined }));
              }}
              rows={4}
              className="text-sm leading-normal"
            />
            {errors.instruction && <p className="text-xs text-destructive">{errors.instruction}</p>}
            {lockedNote ? <p className="text-xs text-muted-foreground">{t(lockedNote)}</p> : null}
          </div>

          {onEvent && !onScript && <p className="text-2sm text-muted-foreground">{t("eventTeamTools")}</p>}
          {onEvent ? <EventFields value={eventDraft} errors={errors} onChange={(next) => {
            setEventDraft(next);
            setErrors((prev) => ({ ...prev, script: undefined, target: undefined, instruction: next.script === eventDraft.script ? prev.instruction : undefined }));
          }} /> : scheduleFields}
          </div>
          {onEvent && <div className="min-w-0 space-y-4 border-t pt-4 md:border-t-0 md:border-l md:pt-0 md:pl-6">
            <WebhookDestination value={eventDraft.delivery} onChange={delivery => {
              setEventDraft({ ...eventDraft, delivery });
              setErrors(prev => ({ ...prev, target: undefined }));
            }} error={errors.target} />
            <p className="text-2sm text-muted-foreground">{t(onScript ? "eventAfterSave" : "eventAfterSaveAgent")}</p>
          </div>}
          </div>
          {errors.save ? <p role="alert" className="text-2sm text-destructive">{errors.save}</p> : null}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("cancel")}
            </Button>
            <Button type="submit" disabled={saving} focusableWhenDisabled>
              {saving ? <LoaderCircle aria-hidden className="animate-spin motion-reduce:animate-none" /> : null}
              {editing ? t("remindersSaveBtn") : t("remindersCreateBtn")}
            </Button>
          </DialogFooter>
        </form>
  );

  return (
    <>
        <div className="flex items-center gap-3">
          <DialogTitle className="flex-1">{t(dialogTitle)}</DialogTitle>
          <DialogClose render={<Button variant="ghost" size="icon-sm" className="-mr-1.5" aria-label={t("close")} />}>
            <X className="size-[18px]" />
          </DialogClose>
        </div>

        {mode.kind === "create" && organizationId ? (
          <Tabs defaultValue={mode.tab ?? "custom"} className="min-w-0 gap-4">
            <TabsList aria-label={t(dialogTitle)}>
              <TabsTrigger value="custom">{copy.custom}</TabsTrigger>
              <TabsTrigger value="templates">{copy.templates}</TabsTrigger>
            </TabsList>
            <TabsContent value="custom">{form}</TabsContent>
            <TabsContent value="templates">
              <MemberTemplates orgId={organizationId} locale={locale} onDone={onClose} />
            </TabsContent>
          </Tabs>
        ) : form}
    </>
  );
}

/** A new task's target as the label helper reads it: the creator's own conversation in that channel. */
function newTarget(channel: ReminderTarget) {
  return { channel, chatId: null, mine: true, createdBy: null };
}
