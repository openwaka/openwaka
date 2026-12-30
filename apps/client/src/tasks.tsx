import { batch, cleanup, signal, Text, untracked, View } from "nsh";
import { AlertDialog, Button, ContextMenu } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { NewTask, ScheduledTask, TaskList, TaskRunStarted } from "../../../packages/protocol/src/api";
import type { Locale } from "../../../packages/protocol/src/locale";
import { MORNING, updateOf } from "../../../packages/protocol/src/morning-updates";
import { CHAT_APPS, runProblemText } from "../../../packages/protocol/src/run-problem";
import { dayStart, momentText } from "./clock";
import type { ConnectorsState } from "./connectors";
import { dayName, refusalText, scheduleText, timeText, type Jobs } from "./jobs";
import {
  Act, Badge, contextLook, ContextChoices, Entry, Failed, Find, IconAct, Labeled, lined, Listing, Modal, MoreMenu, Nothing, PartIcon, Pick, Screen, Segments, Skeleton, TimeInput, Write, type Choice, type Tone,
} from "./page-parts";
import { asSchedule, asWhen, EVERY_DAY, TouchTime, WhenPanel, WherePanel } from "./schedule";
import { Logo } from "./services";
import { api, get, language, myTeam, teamPath, whileOpen } from "./session";
import { Face, Icon, onOpening, RIPPLE, Trouble, wide, type Back } from "./ui";
import { PickDialog } from "./updates";

const REFRESH_MS = 30_000;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** More runs of one task on one day are shown as one. */
const DAY_RUNS = 3;
/** The server's limits (packages/db/src/reminder-management.ts). */
const TITLE_MAX = 60;
const ASK_MAX = 2_000;

/** The Monday of the week that `at` is in, on this device. */
const monday = (at: Date) => dayStart(at, -((at.getDay() + 6) % 7));

/** The scheduled tasks that the member can see. `onChange` follows what the member did to one. */
export function createTasks(onChange: () => void) {
  const list = signal<TaskList | null>(null);
  const failed = signal(false);
  /** The task whose change the server did not take, and why. */
  const unsaved = signal<{ id: string; text: string } | null>(null);
  /** The tasks that the member started just now. */
  const starting = signal<string[]>([]);
  /** The Monday of the week that the calendar shows, and null while the list shows. */
  const week = signal<Date | null>(null);
  /** When the active tasks run in the week that begins at `from`. */
  const planned = signal<{ from: number; of: NonNullable<TaskList["upcoming"]> } | null>(null);
  let turn = 0;
  let closed = false;

  async function load() {
    const mine = ++turn;
    const from = untracked(week);
    const query = from ? `?${new URLSearchParams({ from: from.toISOString(), to: dayStart(from, 7).toISOString() })}` : "";
    const next = await teamPath(`reminders${query}`).then((path) => get<TaskList>(path)).catch(() => null);
    // A later answer, such as that of another week, counts instead.
    if (closed || mine !== turn) return;
    batch(() => {
      failed.set(!next);
      if (!next) return;
      list.set(next);
      if (from) planned.set({ from: from.getTime(), of: next.upcoming ?? [] });
    });
  }

  function show(next: Date | null) {
    week.set(next);
    void load();
  }

  const refuse = (id: string, text: string) => {
    unsaved.set({ id, text });
    Haptics.notification("error");
  };

  /** Changes a task, or with no `body` ends it for good. */
  async function save(task: ScheduledTask, body?: Record<string, unknown>) {
    unsaved.set(null);
    const response = await teamPath(`reminders/${task.id}`).then((path) => api(path, { method: body ? "PATCH" : "DELETE", body })).catch(() => null);
    if (!response?.ok) refuse(task.id, await refusalText(response));
    await load();
    onChange();
    return Boolean(response?.ok);
  }

  async function setActive(task: ScheduledTask, active: boolean) {
    // A member may pause a team's task, but only its creator or an admin may turn it on again.
    if (!active && !task.canManage) {
      const { action } = await AlertDialog.show({
        title: t("job.pause_title", { title: task.title }), description: t("job.pause_body"),
        actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "pause", label: t("job.pause") }],
      });
      if (action !== "pause") return;
    }
    await save(task, { status: active ? "active" : "paused" });
  }

  async function remove(task: ScheduledTask) {
    const { action } = await AlertDialog.show({
      title: t("job.delete_title", { title: task.title }), description: t("tasks.delete_body"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "delete", label: t("tasks.delete"), role: "destructive" }],
    });
    if (action === "delete") await save(task);
  }

  /** Runs a task now, besides its times. */
  async function run(task: ScheduledTask) {
    if (starting().includes(task.id)) return;
    batch(() => { unsaved.set(null); starting.update((ids) => [...ids, task.id]); });
    const response = await teamPath(`reminders/${task.id}/run`).then((path) => api(path, { method: "POST" })).catch(() => null);
    const begun = response?.ok ? await response.json().catch(() => null) as TaskRunStarted | null : null;
    if (!begun) {
      const { error } = await response?.json().catch(() => null) as { error?: string } | null ?? {};
      refuse(task.id, error === "channel_not_connected" ? runProblemText(error, task.channel, t("common.language") as Locale) : t("tasks.run_failed"));
    } else Haptics.notification("success");
    await load();
    starting.update((ids) => ids.filter((id) => id !== task.id));
    onChange();
  }

  /** Creates a task. Gives what went wrong, or null. */
  async function add(task: Record<string, unknown>) {
    const response = await teamPath("reminders").then((path) => api(path, { method: "POST", body: task })).catch(() => null);
    const made = response?.ok ? await response.json().catch(() => null) as NewTask | null : null;
    const why = made ? null : await refusalText(response);
    await load();
    onChange();
    return why;
  }

  const find = (id: string) => list()?.items.find((task) => task.id === id) ?? null;
  cleanup(() => { closed = true; });

  return { list, failed, unsaved, starting, week, planned, load, show, save, setActive, remove, run, add, find };
}

export type Tasks = ReturnType<typeof createTasks>;

const lives = ({ status }: ScheduledTask) => status === "active" || status === "paused";
const latest = ({ runs }: ScheduledTask) => runs[0] ?? null;
const running = (task: ScheduledTask) => ["pending", "running"].includes(latest(task)?.status ?? "");
const wentWrong = (status: string) => status === "failed" || status === "missed";
/** In the creator's own chat in another app. Only they can have it run now (`isPrivateChat` in apps/web/components/reminder-parts.tsx). */
const inOwnChat = (task: ScheduledTask) => task.chatId !== null && task.channel !== "web" && (task.chatType !== "group" || task.channel === "slack" || task.channel === "teams");
const canRun = (task: ScheduledTask) => task.canManage && task.status === "active" && (task.mine || !inOwnChat(task));
/** Anyone may pause a task that runs for the team. Only its creator or an admin may turn it on again. */
const canSwitch = (task: ScheduledTask) => lives(task) && (task.canManage || task.status === "active" && task.visibility === "org");

function stateOf(task: ScheduledTask): { text: string; tone: Tone } {
  if (task.status === "paused") return { text: t("tasks.is_paused"), tone: "quiet" };
  if (task.status !== "active") return { text: t("tasks.is_done"), tone: "quiet" };
  return wentWrong(latest(task)?.status ?? "") ? { text: t("tasks.is_failing"), tone: "bad" } : { text: t("tasks.is_active"), tone: "good" };
}

/** When it runs. The place its times belong to stands with them when the person is somewhere else. */
function whenText(task: ScheduledTask) {
  const text = scheduleText(task.schedule);
  const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return !text || task.schedule?.kind === "interval" || !here || task.timeZone === here ? text : `${text} (${task.timeZone.split("/").at(-1)!.replace(/_/g, " ")})`;
}

/** Where its results go. */
function whereText(task: ScheduledTask, room: string | null) {
  if (task.channel === "web") return t("tasks.web");
  if (room) return `#${room}`;
  const app = CHAT_APPS[task.channel];
  return task.mine && task.chatType !== "group" ? t("tasks.only_you", { app }) : app;
}

/** The dialogs of one task. */
type Asking = { task: ScheduledTask; about: "when" | "where" | "who" };

/**
 * The tasks that Waka does by itself at their times. `onTemplates` opens the page of morning updates, which a wide window shows
 * over this one. `canPost` lets results go to channels.
 */
export function TasksPage(props: {
  back: Back | null; tasks: Tasks; jobs: Jobs; connectors: ConnectorsState; inSlack: boolean; canPost: boolean;
  onOpenTask: (taskId: string) => void; onTemplates: () => void;
}) {
  const { tasks, jobs } = props;
  const show = signal<"scheduled" | "finished">("scheduled");
  const status = signal<"all" | "active" | "paused">("all");
  const query = signal("");
  const dialog = signal<"new" | "updates" | null>(null);
  const asking = signal<Asking | null>(null);
  const busy = signal(false);
  whileOpen(REFRESH_MS, () => void tasks.load());
  // Nobody needs the runs of a week that no calendar shows.
  cleanup(() => tasks.week.set(null));

  const room = (task: ScheduledTask) => jobs.all().find((job) => job.task?.id === task.id)?.task?.room ?? null;
  const all = () => tasks.list()?.items ?? [];
  const shown = () => all().filter((task) => show() === "scheduled" ? lives(task) : task.status === "completed");
  /** Nothing is counted before the tasks are here. */
  const count = (of?: "active" | "paused") => tasks.list() ? shown().filter((task) => !of || task.status === of).length : undefined;
  const found = () => {
    const words = query().trim().toLowerCase();
    return shown().filter((task) => (show() === "finished" || status() === "all" || task.status === status())
      && [task.title, task.instruction, task.createdBy?.name ?? "", whereText(task, room(task))].some((text) => text.toLowerCase().includes(words)));
  };
  const clear = () => batch(() => { query.set(""); status.set("all"); });
  const templates = () => wide() ? dialog.set("updates") : props.onTemplates();
  const added = (id: string) => all().some((task) => task.mine && lives(task) && updateOf(task.instruction)?.id === id);

  /** Its results can still move to the member's own Slack chat. Those that a channel reads stay with the team. */
  const canMoveToMe = (task: ScheduledTask) => props.inSlack && task.channel !== "slack" && task.visibility !== "org";
  const canMove = (task: ScheduledTask) => task.mine && task.canManage && lives(task) && (props.canPost || canMoveToMe(task));
  /** Only its creator decides who sees it. What a Teams room reads cannot become theirs alone. */
  const canShare = (task: ScheduledTask) => task.mine && task.canManage && lives(task) && !(task.visibility === "org" && task.channel === "teams" && task.chatType === "group");

  const choices = (task: ScheduledTask): Choice[] => [
    { id: "open", label: t("tasks.open"), onPress: () => props.onOpenTask(task.id) },
    ...(canRun(task) ? [{ id: "run", label: t("tasks.run"), onPress: () => void tasks.run(task) }] : []),
    ...(canSwitch(task) ? [{ id: "switch", label: t(task.status === "active" ? "job.pause" : "job.resume"), onPress: () => void tasks.setActive(task, task.status !== "active") }] : []),
    // Days of the month and hours change in words, in the task's own conversation.
    ...(task.canManage && lives(task) ? [{ id: "when", label: t("tasks.when"), onPress: () => asWhen(task.schedule) ? asking.set({ task, about: "when" }) : props.onOpenTask(task.id) }] : []),
    ...(canMove(task) ? [{ id: "where", label: t("tasks.where"), onPress: () => asking.set({ task, about: "where" }) }] : []),
    ...(canShare(task) ? [{ id: "who", label: t("tasks.who"), onPress: () => asking.set({ task, about: "who" }) }] : []),
    ...(task.canManage && lives(task) ? [{ id: "delete", label: t("tasks.delete"), danger: true, onPress: () => void tasks.remove(task) }] : []),
  ];

  /** Saves what a dialog asked. The dialog goes either way, and the row says what went wrong. */
  async function save(body: Record<string, unknown>) {
    const about = asking();
    if (!about || busy()) return;
    busy.set(true);
    await tasks.save(about.task, body);
    batch(() => { busy.set(false); asking.set(null); });
  }

  return (
    <Screen
      testID="tasks"
      title={t("tasks.title")}
      back={props.back}
      actions={
        <>
          <Segments
            label={t("tasks.view")}
            items={[{ value: "list", text: t("tasks.list") }, { value: "calendar", text: t("tasks.calendar") }]}
            value={tasks.week() ? "calendar" : "list"}
            onChange={(view) => tasks.show(view === "calendar" ? monday(new Date()) : null)}
          />
          <Act look="plain" label={t("tasks.templates")} onPress={templates} class={wide() ? "px-[18px]" : ""} />
          <Act look="solid" icon="plus" label={t("tasks.new")} onPress={() => dialog.set("new")} />
        </>
      }
    >
      <If
        when={tasks.week()}
        else={
          <>
            <View class={`gap-2.5 pb-4 ${wide() ? "flex-row items-center pt-7" : "pt-4"}`}>
              <View class="flex-row flex-wrap items-center gap-2.5">
                <Pick testID="show" label={t("tasks.show")} class="w-[145px]" items={[{ value: "scheduled", title: t("tasks.scheduled") }, { value: "finished", title: t("tasks.finished") }]} value={show()} onChange={show.set} />
                <If when={show() === "scheduled"}>
                  <Segments
                    label={t("tasks.status")}
                    items={[{ value: "all", text: t("tasks.all"), count: count() }, { value: "active", text: t("tasks.active"), count: count("active") }, { value: "paused", text: t("tasks.paused"), count: count("paused") }]}
                    value={status()}
                    onChange={status.set}
                  />
                </If>
              </View>
              <If when={wide()}><View class="flex-1" /></If>
              <Find label={t("tasks.search")} value={query()} onChange={query.set} class={wide() ? "w-80 shrink" : ""} />
            </View>
            <If when={tasks.list()} else={<If when={tasks.failed()} else={<Skeleton />}><Failed onRetry={() => void tasks.load()} /></If>}>
              <If
                when={found().length}
                else={
                  <If
                    when={shown().length}
                    else={
                      <If when={show() === "scheduled"} else={<Nothing title={t("tasks.finished_empty")} />}>
                        <Nothing title={t("tasks.empty")} about={t("tasks.empty_about")}>
                          <Act label={t("tasks.templates")} onPress={templates} />
                          <Act look="solid" icon="plus" label={t("tasks.new")} onPress={() => dialog.set("new")} />
                        </Nothing>
                      </If>
                    }
                  >
                    <Nothing title={t("tasks.none")}><Act label={t("tasks.clear")} onPress={clear} /></Nothing>
                  </If>
                }
              >
                <Listing testID="task-list">
                  <Each of={found()} key={(task) => task.id}>
                    {(task, index) => (
                      <TaskRow
                        task={task()} room={room(task())} class={lined(index())} choices={choices(task())} starting={tasks.starting().includes(task().id)}
                        trouble={tasks.unsaved()?.id === task().id ? tasks.unsaved()!.text : null}
                        onRun={() => void tasks.run(task())} onOpen={() => props.onOpenTask(task().id)}
                      />
                    )}
                  </Each>
                </Listing>
                <If when={show() === "finished" && tasks.list()?.hasMore}><Text class="px-1 pt-3 text-[13px] leading-5 text-muted-foreground">{t("tasks.older")}</Text></If>
              </If>
            </If>
          </>
        }
      >
        {(from) => <Calendar tasks={tasks} from={from()} onOpenTask={props.onOpenTask} />}
      </If>

      <NewTaskDialog open={dialog() === "new"} tasks={tasks} inSlack={props.inSlack} onClose={() => dialog.set(null)} />
      <PickDialog open={dialog() === "updates"} state={props.connectors} inSlack={props.inSlack} added={added} onAdd={tasks.add} onClose={() => dialog.set(null)} />
      <WhenPanel
        open={asking()?.about === "when"} when={asWhen(asking()?.task.schedule) ?? { time: MORNING, weekdays: EVERY_DAY }} busy={busy()} onClose={() => asking.set(null)}
        // A new time also turns a paused one on again.
        onSave={(when) => void save({ schedule: asSchedule(when), status: "active" })}
        onOff={asking()?.task.status === "active" ? () => void save({ status: "paused" }) : undefined}
      />
      <WherePanel
        open={asking()?.about === "where"} note={asking() ? scheduleText(asking()!.task.schedule) : ""} mine={asking() ? canMoveToMe(asking()!.task) : false} rooms={props.canPost} busy={busy()}
        onClose={() => asking.set(null)} onPick={(channel) => void save({ platform: "slack", channelId: channel?.id })}
      />
      <WhoDialog task={asking()?.about === "who" ? asking()!.task : null} busy={busy()} onClose={() => asking.set(null)} onSave={(body) => void save(body)} />
    </Screen>
  );
}

function TaskRow(props: { task: ScheduledTask; room: string | null; class: string; choices: Choice[]; starting: boolean; trouble: string | null; onRun: () => void; onOpen: () => void }) {
  const state = () => stateOf(props.task);
  const next = () => {
    if (props.starting || running(props.task)) return t("tasks.running");
    return props.task.status === "active" && props.task.nextRunAt ? t("tasks.next", { when: momentText(props.task.nextRunAt) }) : null;
  };
  const row = () => (
    <View testID="task" class={`flex-row items-center hover:bg-muted/50 ${wide() ? "min-h-[73px] pr-[19px]" : "min-h-[84px] pr-2"} ${props.class}`}>
      <Button accessibilityLabel={props.task.title} onPress={props.onOpen} android={RIPPLE} class={`shrink flex-1 flex-row gap-3.5 self-stretch py-3 active:opacity-70 focus-visible:ring-2 focus-visible:ring-link ${wide() ? "items-center pl-5" : "items-start pl-4"}`}>
        <If when={props.task.createdBy} else={<View class="h-8 w-8 items-center justify-center rounded-full bg-accent"><PartIcon name="calendarDays" size={16} class="tint-muted-foreground" /></View>}>
          {(person) => <Face round name={person().name} image={person().image} size={32} />}
        </If>
        <View class="shrink flex-1 gap-[5px]">
          <Text class={`font-medium text-foreground ${wide() ? "truncate text-sm leading-[21px]" : "text-base leading-[22px]"}`}>{props.task.title}</Text>
          <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
            <Badge text={state().text} tone={state().tone} />
            <Text class="text-[13px] leading-5 text-muted-foreground">{whenText(props.task)}</Text>
            <View class="flex-row items-center gap-1.5">
              <If when={props.task.channel !== "web"} else={<Icon name="messageCircle" size={14} class="tint-muted-foreground" />}><Logo bare service={props.task.channel} size={14} /></If>
              <Text class="text-[13px] leading-5 text-muted-foreground">{whereText(props.task, props.room)}</Text>
            </View>
            <If when={next()}><Text class="text-[13px] leading-5 text-muted-foreground">{next()}</Text></If>
          </View>
          <Trouble class="text-[13px] leading-5" text={props.trouble} />
        </View>
      </Button>
      <View class="flex-row items-center gap-2.5 pl-3">
        <If when={wide() && canRun(props.task)}><IconAct icon="play" label={t("tasks.run")} about={props.task.title} disabled={props.starting || running(props.task)} onPress={props.onRun} /></If>
        <MoreMenu about={props.task.title} choices={props.choices} />
      </View>
    </View>
  );
  return <ContextMenu {...contextLook()} trigger={row()}><ContextChoices of={props.choices} /></ContextMenu>;
}

/** What the calendar shows at one time: one run of a task, or `count` of them on that day. */
type Slot = { task: ScheduledTask; at: string; count: number; past: boolean; bad: boolean };

/** What ran and what will run in a week, by day. */
function weekOf(tasks: ScheduledTask[], planned: NonNullable<TaskList["upcoming"]>, from: Date): Slot[][] {
  const days = DAYS.map((): Slot[] => []);
  for (const task of tasks) {
    const slots: Slot[] = [
      ...task.runs.map(({ runAt, status }) => ({ task, at: runAt, count: 1, past: true, bad: wentWrong(status) })),
      ...(planned.find(({ id }) => id === task.id)?.at ?? []).map((at) => ({ task, at, count: 1, past: false, bad: false })),
    ];
    for (const day of DAYS) {
      const [start, end] = [dayStart(from, day).getTime(), dayStart(from, day + 1).getTime()];
      const own = slots.filter(({ at }) => Date.parse(at) >= start && Date.parse(at) < end).sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
      if (own.length > DAY_RUNS) days[day]!.push({ ...own[0]!, count: own.length, past: own.every(({ past }) => past), bad: own.some(({ bad }) => bad) });
      else days[day]!.push(...own);
    }
  }
  return days.map((slots) => slots.sort((a, b) => Date.parse(a.at) - Date.parse(b.at)));
}

/** The week with what ran and what will: seven columns, and on a phone one day under another. */
function Calendar(props: { tasks: Tasks; from: Date; onOpenTask: (taskId: string) => void }) {
  const { tasks } = props;
  const ready = () => tasks.list() !== null && tasks.planned()?.from === props.from.getTime();
  const days = () => ready() ? weekOf(tasks.list()!.items, tasks.planned()!.of, props.from) : [];
  const empty = () => days().every((slots) => !slots.length);
  const date = (day: number, format: Intl.DateTimeFormatOptions) => dayStart(props.from, day).toLocaleDateString(language(), format);
  const range = () => `${date(0, { month: "short", day: "numeric" })} – ${date(6, { month: "short", day: "numeric", year: "numeric" })}`;
  const today = (day: number) => dayStart(props.from, day).getTime() === dayStart(new Date()).getTime();
  const move = (weeks: number) => tasks.show(dayStart(props.from, weeks * 7));
  const slot = (of: Slot) => {
    const at = new Date(of.at);
    return (
      <Button
        testID="slot"
        onPress={() => props.onOpenTask(of.task.id)}
        class={`gap-0.5 rounded-[8px] px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-link ${of.bad ? "bg-destructive/10 hover:bg-destructive/15" : of.past ? "bg-muted hover:bg-accent" : "bg-pale/70 hover:bg-pale"}`}
      >
        <Text class={`text-xs leading-4 ${of.bad ? "text-destructive" : "text-muted-foreground"}`}>{of.count > 1 ? t("tasks.week_runs", { count: of.count }) : timeText(`${at.getHours()}:${at.getMinutes()}`)}</Text>
        <Text class={`text-[13px] font-medium leading-[18px] ${of.past ? "text-muted-foreground" : "text-foreground"}`}>{of.task.title}</Text>
      </Button>
    );
  };
  return (
    <View class="gap-4 pt-7">
      <View class="flex-row items-center gap-1">
        <Text role="header" class="shrink flex-1 text-base font-semibold text-foreground">{range()}</Text>
        <Act look="plain" label={t("tasks.week_now")} disabled={props.from.getTime() === monday(new Date()).getTime()} onPress={() => tasks.show(monday(new Date()))} />
        <IconAct icon="chevronLeft" label={t("tasks.week_before")} onPress={() => move(-1)} />
        <IconAct icon="chevronRight" label={t("tasks.week_after")} onPress={() => move(1)} />
      </View>
      <If when={ready()} else={<If when={tasks.failed()} else={<Skeleton />}><Failed onRetry={() => void tasks.load()} /></If>}>
        <If
          when={wide()}
          else={
            <If when={!empty()} else={<Nothing title={t("tasks.week_empty")} />}>
              <Listing testID="week">
                <Each of={DAYS.filter((day) => days()[day]?.length)} key={(day) => day}>
                  {(day, index) => (
                    <View class={`flex-row gap-3 px-4 py-3 ${lined(index())}`}>
                      <View class="w-12"><Text class={`text-[13px] font-medium leading-[18px] ${today(day()) ? "text-link" : "text-muted-foreground"}`}>{date(day(), { weekday: "short" })}</Text><Text class={`text-lg font-semibold ${today(day()) ? "text-link" : "text-foreground"}`}>{date(day(), { day: "numeric" })}</Text></View>
                      <View class="shrink flex-1 gap-1.5"><Each of={days()[day()] ?? []}>{(of) => slot(of())}</Each></View>
                    </View>
                  )}
                </Each>
              </Listing>
            </If>
          }
        >
          <Listing testID="week" class="min-h-[420px] flex-row">
            <Each of={DAYS} key={(day) => day}>
              {(day) => (
                <View class={`flex-1 ${day() ? "border-l border-border/80" : ""}`}>
                  <View class="flex-row items-baseline gap-1.5 border-b border-border/80 px-2.5 py-2.5">
                    <Text class={`text-[13px] font-medium ${today(day()) ? "text-link" : "text-muted-foreground"}`}>{date(day(), { weekday: "short" })}</Text>
                    <Text class={`text-sm font-semibold ${today(day()) ? "text-link" : "text-foreground"}`}>{date(day(), { day: "numeric" })}</Text>
                  </View>
                  <View class="gap-1.5 p-1.5"><Each of={days()[day()] ?? []}>{(of) => slot(of())}</Each></View>
                </View>
              )}
            </Each>
          </Listing>
          <If when={empty()}><Text class="text-center text-sm text-muted-foreground">{t("tasks.week_empty")}</Text></If>
        </If>
      </If>
    </View>
  );
}

/** How often a new task runs: every day, on weekdays, or on one day of the week. */
const REPEATS = [{ value: "daily", days: EVERY_DAY }, { value: "weekdays", days: [1, 2, 3, 4, 5] }, ...EVERY_DAY.map((day) => ({ value: String(day), days: [day] }))];

/** Asks what Waka should do, how often, and where the result goes. */
function NewTaskDialog(props: { open: boolean; tasks: Tasks; inSlack: boolean; onClose: () => void }) {
  const title = signal("");
  const ask = signal("");
  const repeats = signal("daily");
  const time = signal(MORNING);
  const to = signal("web");
  const busy = signal(false);
  const refused = signal<string | null>(null);
  /** The wheels or the clock of a phone are out. */
  const turning = signal(false);
  onOpening(() => props.open, () => batch(() => {
    title.set(""); ask.set(""); repeats.set("daily"); time.set(MORNING); to.set(props.inSlack ? "slack" : "web"); refused.set(null); turning.set(false);
  }));

  const places = () => [
    ...(props.inSlack ? [{ value: "slack", title: CHAT_APPS.slack }] : []),
    { value: "web", title: t("tasks.web") },
    ...(props.tasks.list()?.targets ?? []).flatMap(({ platform }) => platform === "web" ? [] : [{ value: platform, title: CHAT_APPS[platform] }]),
  ];
  const ready = () => Boolean(title().trim() && ask().trim());

  async function create() {
    if (!ready() || busy()) return;
    batch(() => { busy.set(true); refused.set(null); });
    const days = REPEATS.find(({ value }) => value === repeats())!.days;
    const why = await props.tasks.add({ title: title().trim(), instruction: ask().trim(), schedule: asSchedule({ time: time(), weekdays: days }), platform: to() });
    Haptics.notification(why ? "error" : "success");
    batch(() => { busy.set(false); refused.set(why); });
    if (!why) props.onClose();
  }

  const often = () => (
    <Labeled label={t("tasks.repeats")} class={wide() ? "flex-1" : ""}>
      <Pick
        testID="repeats"
        label={t("tasks.repeats")}
        items={REPEATS.map(({ value }) => ({ value, title: value === "daily" || value === "weekdays" ? t(`tasks.${value}`) : t("tasks.weekly", { day: dayName(Number(value)) }) }))}
        value={repeats()}
        onChange={repeats.set}
      />
    </Labeled>
  );
  return (
    <Modal
      open={props.open}
      title={t("tasks.new")}
      onClose={props.onClose}
      foot={
        <>
          <Act label={t("common.cancel")} onPress={props.onClose} />
          <Act look="solid" label={t("tasks.create")} disabled={!ready() || busy()} onPress={() => void create()} />
        </>
      }
    >
      <View class="gap-4">
        <Write testID="title" label={t("tasks.name")} hint={t("tasks.name_hint")} value={title()} max={TITLE_MAX} onChange={title.set} />
        <Write testID="instruction" tall label={t("tasks.ask")} hint={t("tasks.ask_hint")} value={ask()} max={ASK_MAX} onChange={ask.set} />
        <If
          when={wide()}
          else={
            <>
              {often()}
              <Labeled label={t("tasks.time")}>
                <Button testID="time" accessibilityLabel={t("tasks.time")} accessibilityValue={{ text: timeText(time()) }} onPress={() => turning.update((on) => !on)} class="h-11 flex-row items-center justify-between rounded-[12px] border border-[#d6d6d6] bg-card px-3.5 active:bg-muted dark:border-border">
                  <Text class={`text-base ${turning() ? "text-link" : "text-foreground"}`}>{timeText(time())}</Text>
                  <Icon name="clock" size={18} class="tint-muted-foreground" />
                </Button>
                <If when={turning()}><TouchTime time={untracked(time)} onChange={time.set} /></If>
              </Labeled>
            </>
          }
        >
          <View class="flex-row gap-3">
            {often()}
            <Labeled label={t("tasks.time")} class="flex-1"><TimeInput label={t("tasks.time")} value={time()} onChange={time.set} /></Labeled>
          </View>
        </If>
        <Labeled label={t("tasks.to")}><Pick testID="to" label={t("tasks.to")} items={places()} value={to()} onChange={to.set} /></Labeled>
        <Trouble class="text-sm leading-5" text={refused()} />
      </View>
    </Modal>
  );
}

/** Asks who can see a task. One that becomes the member's alone works with their own accounts, so they first read what it does. */
function WhoDialog(props: { task: ScheduledTask | null; busy: boolean; onClose: () => void; onSave: (body: Record<string, unknown>) => void }) {
  const who = signal<ScheduledTask["visibility"]>("personal");
  const ask = signal("");
  onOpening(() => props.task !== null, () => batch(() => { who.set(props.task!.visibility); ask.set(props.task!.instruction); }));
  const checks = () => props.task?.visibility === "org" && who() === "personal";
  return (
    <Modal
      open={props.task !== null}
      title={t("tasks.who")}
      note={props.task?.title}
      width={440}
      onClose={props.onClose}
      foot={
        <>
          <Act label={t("common.cancel")} onPress={props.onClose} />
          <Act
            look="solid"
            label={t("tasks.save")}
            disabled={props.busy || who() === props.task?.visibility || checks() && !ask().trim()}
            onPress={() => props.onSave({ visibility: who(), ...(checks() && { instruction: ask().trim() }) })}
          />
        </>
      }
    >
      <View class="gap-4">
        <Listing>
          <Entry title={t("tasks.who_me")} detail={t("tasks.who_me_about")} chosen={who() === "personal"} onPress={() => who.set("personal")} />
          <Entry class={lined(1)} title={myTeam()?.name ?? ""} detail={t("tasks.who_team_about")} chosen={who() === "org"} onPress={() => who.set("org")} />
        </Listing>
        <If when={checks()}>
          <Write testID="check" tall label={t("tasks.who_check")} hint={t("tasks.ask_hint")} value={ask()} max={ASK_MAX} onChange={ask.set} />
        </If>
      </View>
    </Modal>
  );
}
