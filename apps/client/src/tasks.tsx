import { batch, cleanup, signal, Text, untracked, View } from "nsh";
import { Button as Press } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button, ContextMenu, Field, FieldContent, FieldDescription, FieldLabel, FieldTitle, Input, RadioGroup, RadioGroupItem, Select, Textarea } from "nsh-ui";

import type { NewTask, ScheduledTask, TaskList, TaskRunStarted } from "../../../packages/protocol/src/api";
import type { Locale } from "../../../packages/protocol/src/locale";
import { MORNING, updateOf } from "../../../packages/protocol/src/morning-updates";
import { CHAT_APPS, runProblemText } from "../../../packages/protocol/src/run-problem";
import { dayStart, momentText } from "./clock";
import { confirm } from "./confirm";
import type { ConnectorsState } from "./connectors";
import { dayName, refusalText, scheduleText, timeText, type Jobs } from "./jobs";
import { Choices, Form, IconAct, lasting, MoreMenu, Nothing, PartIcon, Segments, State, WaitingRows, type Choice, type Tone } from "./page-parts";
import { asSchedule, asWhen, EVERY_DAY, TimeInput, TouchTime, WhenPanel, WherePanel } from "./schedule";
import { Logo } from "./services";
import { api, get, language, myTeam, teamPath, whileOpen } from "./session";
import { Blank, Card, Chip, Cta, dense, divided, Face, Icon, IconButton, onOpening, Page, Panel, RIPPLE, SearchField, Trouble, wide, type Back } from "./ui";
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
  /** When the active tasks run in the week that begins at `from`. An older server does not say it, and then this has only the next run of each (`next`). */
  const planned = signal<{ from: number; of: NonNullable<TaskList["upcoming"]>; next: boolean } | null>(null);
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
      if (from) planned.set({
        from: from.getTime(), next: !next.upcoming,
        of: next.upcoming ?? next.items.flatMap(({ id, status, nextRunAt }) => status === "active" && nextRunAt ? [{ id, at: [nextRunAt] }] : []),
      });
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

  return { list, failed, unsaved, starting, week, planned, load, show, save, run, add, find };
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
  const asked = lasting(asking);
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
  /** A member may pause a team's task, but only its creator or an admin may turn it on again. So the app asks first. */
  async function flip(task: ScheduledTask) {
    if (task.status === "active" && !task.canManage && !await confirm({ title: t("job.pause_title", { title: task.title }), about: t("job.pause_body"), yes: t("job.pause"), mild: true })) return;
    void tasks.save(task, { status: task.status === "active" ? "paused" : "active" });
  }
  async function remove(task: ScheduledTask) {
    if (await confirm({ title: t("job.delete_title", { title: task.title }), about: t("tasks.delete_body"), yes: t("tasks.delete") })) void tasks.save(task);
  }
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
    ...(canSwitch(task) ? [{ id: "switch", label: t(task.status === "active" ? "job.pause" : "job.resume"), onPress: () => void flip(task) }] : []),
    // Days of the month and hours change in words, in the task's own conversation.
    ...(task.canManage && lives(task) ? [{ id: "when", label: t("tasks.when"), onPress: () => asWhen(task.schedule) ? asking.set({ task, about: "when" }) : props.onOpenTask(task.id) }] : []),
    ...(canMove(task) ? [{ id: "where", label: t("tasks.where"), onPress: () => asking.set({ task, about: "where" }) }] : []),
    ...(canShare(task) ? [{ id: "who", label: t("tasks.who"), onPress: () => asking.set({ task, about: "who" }) }] : []),
    ...(task.canManage && lives(task) ? [{ id: "delete", label: t("tasks.delete"), danger: true, onPress: () => void remove(task) }] : []),
  ];

  /** Saves what a dialog asked. The dialog goes either way, and the row says what went wrong. */
  async function save(body: Record<string, unknown>) {
    const about = asking();
    if (!about || busy()) return;
    busy.set(true);
    await tasks.save(about.task, body);
    batch(() => { busy.set(false); asking.set(null); });
  }

  const views = () => (
    <Segments
      label={t("tasks.view")}
      items={[{ value: "list", text: t("tasks.list") }, { value: "calendar", text: t("tasks.calendar") }]}
      value={tasks.week() ? "calendar" : "list"}
      onChange={(view) => tasks.show(view === "calendar" ? monday(new Date()) : null)}
    />
  );
  const browse = () => <Button variant="ghost" onPress={templates} class="px-3" labelClass={dense() ? "" : "text-[15px] font-semibold text-link"}>{t("tasks.templates")}</Button>;
  const create = () => dialog.set("new");
  const kinds = () => (
    <Select
      triggerTestID="show" accessibilityLabel={t("tasks.show")} class="w-[145px]" cover={false}
      items={[{ value: "scheduled", title: t("tasks.scheduled") }, { value: "finished", title: t("tasks.finished") }]}
      value={show()} onChange={({ value }) => show.set(value === "finished" ? "finished" : "scheduled")}
    />
  );
  const states = () => (
    <If when={show() === "scheduled"}>
      <Segments
        label={t("tasks.status")}
        items={[{ value: "all", text: t("tasks.all"), count: count() }, { value: "active", text: t("tasks.active"), count: count("active") }, { value: "paused", text: t("tasks.paused"), count: count("paused") }]}
        value={status()}
        onChange={status.set}
      />
    </If>
  );
  const search = (look: string) => <SearchField testID="find" label={t("tasks.search")} value={query()} onChange={query.set} class={look} />;
  /** A narrow window has room for one action beside the name. */
  const actions = () => (
    <If
      when={wide()}
      else={<Button iconOnly shape="round" accessibilityLabel={t("tasks.new")} onPress={create} class={dense() ? "" : "h-11 w-11"}><Icon name="plus" size={dense() ? 18 : 22} class="tint-primary-foreground" /></Button>}
    >
      {views()}
      {browse()}
      <Button onPress={create}><Icon name="plus" size={16} class="tint-primary-foreground" />{t("tasks.new")}</Button>
    </If>
  );
  return (
    <Page testID="tasks" title={t("tasks.title")} back={props.back} actions={actions()}>
      <If when={!wide()}><View class="flex-row flex-wrap items-center gap-2 pt-4">{views()}{browse()}</View></If>
      <If
        when={tasks.week()}
        else={
          <>
            <If when={wide()} else={<View class="gap-2.5 py-4"><View class="flex-row items-center gap-2.5">{kinds()}{search("flex-1")}</View>{states()}</View>}>
              <View class="flex-row items-center gap-2.5 pb-4 pt-7">{kinds()}{states()}<View class="flex-1" />{search("w-80 shrink")}</View>
            </If>
            <If when={tasks.list()} else={<If when={tasks.failed()} else={<WaitingRows />}><Blank text={t("common.load_failed")} onRetry={() => void tasks.load()} /></If>}>
              <If
                when={found().length}
                else={
                  <If
                    when={shown().length}
                    else={
                      <If when={show() === "scheduled"} else={<Nothing title={t("tasks.finished_empty")} />}>
                        <Nothing title={t("tasks.empty")} about={t("tasks.empty_about")}>
                          <Button variant="outline" onPress={templates}>{t("tasks.templates")}</Button>
                        </Nothing>
                      </If>
                    }
                  >
                    <Nothing title={t("tasks.none")}><Chip label={t("tasks.clear")} onPress={clear} /></Nothing>
                  </If>
                }
              >
                <Card testID="task-list">
                  <Each of={found()} key={(task) => task.id}>
                    {(task, index) => (
                      <TaskRow
                        task={task()} room={room(task())} class={divided(index())} choices={choices(task())} starting={tasks.starting().includes(task().id)}
                        trouble={tasks.unsaved()?.id === task().id ? tasks.unsaved()!.text : null}
                        onRun={() => void tasks.run(task())} onOpen={() => props.onOpenTask(task().id)}
                      />
                    )}
                  </Each>
                </Card>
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
        open={asking()?.about === "when"} when={asWhen(asked()?.task.schedule) ?? { time: MORNING, weekdays: EVERY_DAY }} busy={busy()} onClose={() => asking.set(null)}
        // A new time also turns a paused one on again.
        onSave={(when) => void save({ schedule: asSchedule(when), status: "active" })}
        onOff={asked()?.task.status === "active" ? () => void save({ status: "paused" }) : undefined}
      />
      <WherePanel
        open={asking()?.about === "where"} note={asked() ? scheduleText(asked()!.task.schedule) : ""} mine={asked() ? canMoveToMe(asked()!.task) : false} rooms={props.canPost} busy={busy()}
        onClose={() => asking.set(null)} onPick={(channel) => void save({ platform: "slack", channelId: channel?.id })}
      />
      <WhoPanel open={asking()?.about === "who"} task={asked()?.task ?? null} busy={busy()} onClose={() => asking.set(null)} onSave={(body) => void save(body)} />
    </Page>
  );
}

function TaskRow(props: { task: ScheduledTask; room: string | null; class: string; choices: Choice[]; starting: boolean; trouble: string | null; onRun: () => void; onOpen: () => void }) {
  const state = () => stateOf(props.task);
  const next = () => {
    if (props.starting || running(props.task)) return t("tasks.running");
    return props.task.status === "active" && props.task.nextRunAt ? t("tasks.next", { when: momentText(props.task.nextRunAt) }) : null;
  };
  const small = () => `shrink leading-5 text-muted-foreground ${dense() ? "text-[13px]" : "text-sm"}`;
  const row = () => (
    <View testID="task" class={`flex-row items-center hover:bg-row-hover ${dense() ? "min-h-[73px] pr-5" : "min-h-[84px] pr-2"} ${props.class}`}>
      <Press accessibilityLabel={props.task.title} onPress={props.onOpen} android={RIPPLE} class={`shrink flex-1 flex-row gap-3.5 self-stretch py-3 active:opacity-70 focus-visible:ring-2 focus-visible:ring-link ${dense() ? "items-center pl-5" : "items-start pl-4"}`}>
        <If when={props.task.createdBy} else={<View class="h-8 w-8 items-center justify-center rounded-full bg-accent"><PartIcon name="calendarDays" size={16} class="tint-muted-foreground" /></View>}>
          {(person) => <Face round name={person().name} image={person().image} size={32} />}
        </If>
        <View class="shrink flex-1 gap-[5px]">
          <Text class={`text-foreground ${dense() ? "truncate text-sm font-medium leading-[21px]" : "text-base font-semibold leading-[22px]"}`}>{props.task.title}</Text>
          <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
            <State text={state().text} tone={state().tone} />
            <Text class={small()}>{whenText(props.task)}</Text>
            <View class="shrink flex-row items-center gap-1.5">
              <If when={props.task.channel !== "web"} else={<Icon name="messageCircle" size={14} class="tint-muted-foreground" />}><Logo bare service={props.task.channel} size={14} /></If>
              <Text class={small()}>{whereText(props.task, props.room)}</Text>
            </View>
            <If when={next()}><Text class={small()}>{next()}</Text></If>
          </View>
          <Trouble text={props.trouble} />
        </View>
      </Press>
      <View class={`flex-row items-center pl-3 ${dense() ? "gap-3.5" : "gap-2"}`}>
        <If when={wide() && canRun(props.task)}><IconAct icon="play" label={t("tasks.run")} about={props.task.title} disabled={props.starting || running(props.task)} onPress={props.onRun} /></If>
        <MoreMenu about={props.task.title} choices={props.choices} />
      </View>
    </View>
  );
  return <ContextMenu contentClass="min-w-52" trigger={row()}><Choices of={props.choices} /></ContextMenu>;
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
  /** What there is to say about the week as a whole. */
  const note = () => tasks.planned()?.next ? t("tasks.week_next") : empty() ? t("tasks.week_empty") : null;
  const date = (day: number, format: Intl.DateTimeFormatOptions) => dayStart(props.from, day).toLocaleDateString(language(), format);
  const range = () => `${date(0, { month: "short", day: "numeric" })} – ${date(6, { month: "short", day: "numeric", year: "numeric" })}`;
  const today = (day: number) => dayStart(props.from, day).getTime() === dayStart(new Date()).getTime();
  const move = (weeks: number) => tasks.show(dayStart(props.from, weeks * 7));
  /** Takes a function, and the rows keep their place, or each reading of the tasks would make every slot again, also one that is being pressed. */
  const slot = (of: () => Slot) => {
    const at = () => new Date(of().at);
    return (
      <Press
        testID="slot"
        onPress={() => props.onOpenTask(of().task.id)}
        class={`gap-0.5 rounded-md px-2 py-1.5 focus-visible:ring-2 focus-visible:ring-link ${of().bad ? "bg-destructive/10 hover:bg-destructive/15" : of().past ? "bg-muted hover:bg-accent" : "bg-pale/70 hover:bg-pale"}`}
      >
        <Text class={`text-xs leading-4 ${of().bad ? "text-destructive" : "text-muted-foreground"}`}>{of().count > 1 ? t("tasks.week_runs", { count: of().count }) : timeText(`${at().getHours()}:${at().getMinutes()}`)}</Text>
        <Text class={`text-[13px] font-medium leading-[18px] ${of().past ? "text-muted-foreground" : "text-foreground"}`}>{of().task.title}</Text>
      </Press>
    );
  };
  return (
    <View class="gap-4 pt-7">
      <View class="flex-row items-center gap-1">
        <Text role="header" class="shrink flex-1 text-base font-semibold text-foreground">{range()}</Text>
        <Button variant="ghost" size="sm" disabled={props.from.getTime() === monday(new Date()).getTime()} onPress={() => tasks.show(monday(new Date()))}>{t("tasks.week_now")}</Button>
        <IconButton icon="chevronLeft" label={t("tasks.week_before")} onPress={() => move(-1)} />
        <IconButton icon="chevronRight" label={t("tasks.week_after")} onPress={() => move(1)} />
      </View>
      <If when={ready()} else={<If when={tasks.failed()} else={<WaitingRows />}><Blank text={t("common.load_failed")} onRetry={() => void tasks.load()} /></If>}>
        <If
          when={wide()}
          else={
            <If when={!empty()} else={<Nothing title={note() ?? ""} />}>
              <Card testID="week">
                <Each of={DAYS.filter((day) => days()[day]?.length)} key={(day) => day}>
                  {(day, index) => (
                    <View class={`flex-row gap-3 px-4 py-3 ${divided(index())}`}>
                      <View class="w-12"><Text class={`text-[13px] font-medium leading-[18px] ${today(day()) ? "text-link" : "text-muted-foreground"}`}>{date(day(), { weekday: "short" })}</Text><Text class={`text-lg font-semibold ${today(day()) ? "text-link" : "text-foreground"}`}>{date(day(), { day: "numeric" })}</Text></View>
                      <View class="shrink flex-1 gap-1.5"><Each of={days()[day()] ?? []} key="index">{(of) => slot(of)}</Each></View>
                    </View>
                  )}
                </Each>
              </Card>
            </If>
          }
        >
          <Card testID="week" class="min-h-[420px] flex-row">
            <Each of={DAYS} key={(day) => day}>
              {(day) => (
                <View class={`flex-1 ${day() ? "border-l border-divider" : ""}`}>
                  <View class="flex-row items-baseline gap-1.5 border-b border-divider px-2.5 py-2.5">
                    <Text class={`text-[13px] font-medium ${today(day()) ? "text-link" : "text-muted-foreground"}`}>{date(day(), { weekday: "short" })}</Text>
                    <Text class={`text-sm font-semibold ${today(day()) ? "text-link" : "text-foreground"}`}>{date(day(), { day: "numeric" })}</Text>
                  </View>
                  <View class="gap-1.5 p-1.5"><Each of={days()[day()] ?? []} key="index">{(of) => slot(of)}</Each></View>
                </View>
              )}
            </Each>
          </Card>
        </If>
        <If when={note() && (wide() || !empty())}><Text class="text-center text-sm text-muted-foreground">{note()}</Text></If>
      </If>
    </View>
  );
}

/** How often a new task runs: every day, on weekdays, or on one day of the week. */
const REPEATS = [{ value: "daily", days: EVERY_DAY }, { value: "weekdays", days: [1, 2, 3, 4, 5] }, ...EVERY_DAY.map((day) => ({ value: String(day), days: [day] }))];

/** A phone's fields are as tall as those of its other pages. */
const box = () => dense() ? "" : "h-[50px] rounded-[14px] px-4";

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

  return (
    <Panel open={props.open} title={t("tasks.new")} onClose={props.onClose}>
      <Form action={t("tasks.create")} ready={ready()} busy={busy()} onAction={() => void create()} onClose={props.onClose}>
        <Field>
          <FieldLabel>{t("tasks.name")}</FieldLabel>
          <Input testID="title" accessibilityLabel={t("tasks.name")} placeholder={t("tasks.name_hint")} maxLength={TITLE_MAX} value={title()} onChange={({ value }) => title.set(value)} onSubmit={() => void create()} class={box()} />
        </Field>
        <Field>
          <FieldLabel>{t("tasks.ask")}</FieldLabel>
          <Textarea
            testID="instruction" accessibilityLabel={t("tasks.ask")} placeholder={t("tasks.ask_hint")} maxLength={ASK_MAX} value={ask()} onChange={({ value }) => ask.set(value)}
            class={`max-h-40 min-h-20 ${dense() ? "" : "rounded-[14px] px-4"}`}
          />
        </Field>
        <View class={dense() ? "flex-row gap-3" : "gap-4"}>
          <Field class={dense() ? "flex-1" : ""}>
            <FieldLabel>{t("tasks.repeats")}</FieldLabel>
            <Select
              triggerTestID="repeats" class="w-full" accessibilityLabel={t("tasks.repeats")} cover={false} triggerClass={box()}
              items={REPEATS.map(({ value }) => ({ value, title: value === "daily" || value === "weekdays" ? t(`tasks.${value}`) : t("tasks.weekly", { day: dayName(Number(value)) }) }))}
              value={repeats()} onChange={({ value }) => { if (value) repeats.set(value); }}
            />
          </Field>
          <Field class={dense() ? "flex-1" : ""}>
            <FieldLabel>{t("tasks.time")}</FieldLabel>
            <If
              when={dense()}
              else={
                <>
                  <Press testID="time" accessibilityLabel={t("tasks.time")} accessibilityValue={{ text: timeText(time()) }} onPress={() => turning.update((on) => !on)} class={`flex-row items-center justify-between border border-input bg-card active:bg-muted ${box()}`}>
                    <Text class={`text-base ${turning() ? "text-link" : "text-foreground"}`}>{timeText(time())}</Text>
                    <Icon name="clock" size={18} class="tint-muted-foreground" />
                  </Press>
                  <If when={turning()}><TouchTime time={untracked(time)} onChange={time.set} /></If>
                </>
              }
            >
              <TimeInput value={time()} onChange={time.set} />
            </If>
          </Field>
        </View>
        <Field>
          <FieldLabel>{t("tasks.to")}</FieldLabel>
          <Select triggerTestID="to" class="w-full" accessibilityLabel={t("tasks.to")} cover={false} triggerClass={box()} items={places()} value={to()} onChange={({ value }) => { if (value) to.set(value); }} />
        </Field>
        <Trouble text={refused()} />
      </Form>
    </Panel>
  );
}

/** Asks who can see a task. One that becomes the member's alone works with their own accounts, so they first read what it does. */
function WhoPanel(props: { open: boolean; task: ScheduledTask | null; busy: boolean; onClose: () => void; onSave: (body: Record<string, unknown>) => void }) {
  const who = signal<ScheduledTask["visibility"]>("personal");
  const ask = signal("");
  onOpening(() => props.open, () => batch(() => { who.set(props.task!.visibility); ask.set(props.task!.instruction); }));
  const checks = () => props.task?.visibility === "org" && who() === "personal";
  const card = (value: ScheduledTask["visibility"], name: string, about: string) => (
    <FieldLabel>
      <Field orientation="horizontal">
        <FieldContent><FieldTitle>{name}</FieldTitle><FieldDescription class="font-normal">{about}</FieldDescription></FieldContent>
        <RadioGroupItem value={value} accessibilityLabel={name} />
      </Field>
    </FieldLabel>
  );
  return (
    <Panel open={props.open} title={t("tasks.who")} note={props.task?.title} onClose={props.onClose}>
      <Form
        action={t("tasks.save")} ready={who() !== props.task?.visibility && (!checks() || Boolean(ask().trim()))} busy={props.busy} onClose={props.onClose}
        onAction={() => props.onSave({ visibility: who(), ...(checks() && { instruction: ask().trim() }) })}
      >
        <RadioGroup accessibilityLabel={t("tasks.who")} value={who()} onChange={({ value }) => who.set(value === "org" ? "org" : "personal")}>
          {card("personal", t("tasks.who_me"), t("tasks.who_me_about"))}
          {card("org", myTeam()?.name ?? "", t("tasks.who_team_about"))}
        </RadioGroup>
        <If when={checks()}>
          <Field>
            <FieldLabel>{t("tasks.who_check")}</FieldLabel>
            <Textarea testID="check" accessibilityLabel={t("tasks.who_check")} maxLength={ASK_MAX} value={ask()} onChange={({ value }) => ask.set(value)} class={`max-h-40 min-h-20 ${dense() ? "" : "rounded-[14px] px-4"}`} />
          </Field>
        </If>
      </Form>
    </Panel>
  );
}
