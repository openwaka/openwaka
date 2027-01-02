import { batch, cleanup, signal, Text, untracked, View, type JSX } from "nsh";
import { Button as Press } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button, DropdownMenuItem, Field, FieldDescription, FieldLabel, Input, Select, Textarea, Tooltip, type InputRef, type TextareaRef } from "nsh-ui";

import type { EventAutomation, EventList, NewTask, ScheduledTask, TaskList, TaskRunStarted } from "../../../packages/protocol/src/api";
import type { Locale } from "../../../packages/protocol/src/locale";
import { MORNING, updateOf } from "../../../packages/protocol/src/morning-updates";
import { CHAT_APPS, runProblemText } from "../../../packages/protocol/src/run-problem";
import { dayStart, momentText } from "./clock";
import { confirm } from "./confirm";
import type { ConnectorsState } from "./connectors";
import { EventDetails, eventDeleteText, eventLast, eventNotice, eventPlace, eventProblem, eventRefusal, isEvent, startsText, type Automation } from "./events";
import { dayName, refusalText, scheduleText, timeText, type Jobs } from "./jobs";
import { box, ButtonMenu, FieldButton, Form, HoldMenu, IconAct, lasting, MoreMenu, PartIcon, Pick, Segments, State, type Choice, type PartIconName, type Tone } from "./page-parts";
import { Choices, Nothing, WaitingRows } from "./places-ui";
import { createPull } from "./pull";
import { asSchedule, asWhen, EVERY_DAY, TimeInput, WhenPanel, WherePanel, type When } from "./schedule";
import { Logo } from "./services";
import { api, get, language, myTeam, openLink, teamPath, webPage, whileOpen } from "./session";
import { Blank, Card, Chip, dense, divided, Face, Filters, FOCUS, FOCUS_IN, Icon, IconButton, onOpening, Page, pageWidth, Panel, RIPPLE, SearchField, TAGGED_ROW, TextButton, Trouble, wide, type Back } from "./ui";
import { PickDialog } from "./updates";

const REFRESH_MS = 30_000;
const DAYS = [0, 1, 2, 3, 4, 5, 6];
/** More runs of one task on one day are shown as one. */
const DAY_RUNS = 3;
/** A phone has a search over this many tasks. Fewer fit on its screen. */
const MANY = 8;
/** The server's limits (packages/db/src/reminder-management.ts). */
const TITLE_MAX = 60;
const ASK_MAX = 2_000;

/** The Monday of the week that `at` is in, on this device. */
const monday = (at: Date) => dayStart(at, -((at.getDay() + 6) % 7));

/**
 * Which answers to one list count. A slow one still does while the page asks again every so often, unless a later one was faster. `anew` is
 * for when what is on its way has become wrong, as after a change, and leaves all of that out.
 */
function inTurn() {
  let asked = 0;
  let from = 1;
  return (anew = false) => {
    const mine = ++asked;
    if (anew) from = mine;
    return { late: () => mine < from, take: () => { from = mine + 1; } };
  };
}

/** The automations that the member can see. `onChange` follows what the member did to one with a schedule. */
export function createTasks(onChange: (taskId?: string) => void) {
  /** Those with a schedule. */
  const list = signal<TaskList | null>(null);
  const failed = signal(false);
  /** Those that start with an event. They are read on their own, so one list that fails leaves the other. */
  const events = signal<EventAutomation[] | null>(null);
  const eventsFailed = signal(false);
  /** The server took a change to one of them, and then did not give the list again. */
  const behind = signal(false);
  const eventsBehind = signal(false);
  /** The one whose change the server did not take, and why. */
  const unsaved = signal<{ id: string; text: string } | null>(null);
  /** Those that the member started just now, and those whose change is on its way. */
  const starting = signal<string[]>([]);
  const changing = signal<string[]>([]);
  /** The Monday of the week that the calendar shows, and null while the list shows. */
  const week = signal<Date | null>(null);
  /** When the active tasks run in the week that begins at `from`. An older server does not say it, and then this has only the next run of each (`next`). */
  const planned = signal<{ from: number; of: NonNullable<TaskList["upcoming"]>; next: boolean } | null>(null);
  const ask = inTurn();
  const askEvents = inTurn();
  let closed = false;

  /** Gives whether the list is here, and null when this answer does not count. */
  async function load(anew = false) {
    const answer = ask(anew);
    const from = untracked(week);
    const query = from ? `?${new URLSearchParams({ from: from.toISOString(), to: dayStart(from, 7).toISOString() })}` : "";
    const next = await teamPath(`reminders${query}`).then((path) => get<TaskList>(path)).catch(() => null);
    if (closed || answer.late()) return null;
    batch(() => {
      failed.set(!next);
      if (!next) return;
      answer.take();
      behind.set(false);
      list.set(next);
      if (from) planned.set({
        from: from.getTime(), next: !next.upcoming,
        of: next.upcoming ?? next.items.flatMap(({ id, status, nextRunAt }) => status === "active" && nextRunAt ? [{ id, at: [nextRunAt] }] : []),
      });
    });
    return Boolean(next);
  }

  async function loadEvents(anew = false) {
    const answer = askEvents(anew);
    const response = await teamPath("event-triggers").then((path) => api(path)).catch(() => null);
    // An older server has none, and says that it does not know the address.
    const next = response?.status === 404 ? [] : response?.ok ? (await response.json().catch(() => null) as EventList | null)?.items ?? null : null;
    if (closed || answer.late()) return null;
    batch(() => {
      eventsFailed.set(!next);
      if (!next) return;
      answer.take();
      eventsBehind.set(false);
      events.set(next);
    });
    return Boolean(next);
  }

  /** Reads a list again after the server took a change. */
  async function follow(event = false) {
    if (await (event ? loadEvents(true) : load(true)) === false) (event ? eventsBehind : behind).set(true);
  }

  function show(next: Date | null) {
    week.set(next);
    void load(true);
  }

  /** Shows at once what the server made of one, or with null that it is gone. So the row is right also when the list does not come again. */
  function put(item: Automation, now: Partial<Automation> | null) {
    const apply = <T extends Automation>(items: T[]) => now ? items.map((one) => one.id === item.id ? { ...one, ...now } : one) : items.filter(({ id }) => id !== item.id);
    batch(() => {
      if (isEvent(item)) return events.update((items) => items && apply(items));
      list.update((current) => current && { ...current, items: apply(current.items) });
      // The calendar reads again when it runs.
      planned.set(null);
    });
  }

  const refuse = (id: string, text: string) => {
    unsaved.set({ id, text });
    Haptics.notification("error");
  };

  /** Changes one, or with no `body` ends it for good. Gives what went wrong, or null. */
  async function change(item: Automation, body?: Record<string, unknown>) {
    const event = isEvent(item);
    const done = () => changing.update((ids) => ids.filter((id) => id !== item.id));
    batch(() => { unsaved.set(null); changing.update((ids) => [...ids, item.id]); });
    const response = await teamPath(`${event ? "event-triggers/handlers" : "reminders"}/${item.id}`).then((path) => api(path, { method: body ? "PATCH" : "DELETE", body })).catch(() => null);
    let why: string | null = null;
    if (response?.ok) {
      const { handler, reminder } = await response.json().catch(() => null) as { handler?: Partial<EventAutomation>; reminder?: Partial<ScheduledTask> } | null ?? {};
      // Its runs are only in the list.
      const { runs: _, ...task } = reminder ?? {};
      batch(() => { put(item, body ? { ...(body.status ? { status: body.status } : {}), ...(event ? handler : task) } as Partial<Automation> : null); done(); });
      void follow(event);
    } else {
      const otherwise = body ? undefined : "tasks.delete_failed";
      why = event ? await eventRefusal(response, item, body?.status === "active", otherwise) : await refusalText(response, otherwise);
      await (event ? loadEvents(true) : load(true));
      done();
    }
    if (!event) onChange(item.id);
    return why;
  }

  /** The same from a row, which says what went wrong. */
  async function save(item: Automation, body?: Record<string, unknown>) {
    const why = await change(item, body);
    if (why) refuse(item.id, why);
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
      await load(true);
    } else {
      Haptics.notification("success");
      if (!begun.reused) put(task, { runs: [{ id: begun.occurrenceId, status: begun.status, reason: null, trigger: "manual", runAt: new Date().toISOString() }, ...task.runs] });
      await follow();
    }
    starting.update((ids) => ids.filter((id) => id !== task.id));
    onChange(task.id);
  }

  /** Creates a task. Gives what went wrong, or null. */
  async function add(task: Record<string, unknown>) {
    const response = await teamPath("reminders").then((path) => api(path, { method: "POST", body: task })).catch(() => null);
    const made = response?.ok ? await response.json().catch(() => null) as NewTask | null : null;
    const why = made ? null : await refusalText(response, "tasks.create_failed");
    await (made ? follow() : load(true));
    onChange();
    return why;
  }

  const find = (id: string) => list()?.items.find((task) => task.id === id) ?? null;
  cleanup(() => { closed = true; });

  return { list, failed, behind, events, eventsFailed, eventsBehind, unsaved, starting, changing, week, planned, load, loadEvents, show, change, refuse, save, run, add, find };
}

export type Tasks = ReturnType<typeof createTasks>;

const lives = ({ status }: Automation) => status === "active" || status === "paused";
const latest = ({ runs }: ScheduledTask) => runs[0] ?? null;
const running = (task: ScheduledTask) => ["pending", "running"].includes(latest(task)?.status ?? "");
const wentWrong = (status: string) => status === "failed" || status === "missed";
/** Why the last run of one that is active brought no result. */
function problemOf(task: ScheduledTask) {
  const run = task.status === "active" ? latest(task) : null;
  return run && wentWrong(run.status) ? runProblemText(run.status === "missed" ? "missed" : run.reason ?? "", task.channel, t("common.language") as Locale) : null;
}
/** In the creator's own chat in another app. Only they can have it run now (`isPrivateChat` in apps/web/components/reminder-parts.tsx). */
const inOwnChat = (task: ScheduledTask) => task.chatId !== null && task.channel !== "web" && (task.chatType !== "group" || task.channel === "slack" || task.channel === "teams");
const canRun = (task: ScheduledTask) => task.canManage && task.status === "active" && (task.mine || !inOwnChat(task));
/** Anyone may pause a task that runs for the team. Only its creator or an admin may turn it on again. */
const canSwitch = (task: ScheduledTask) => lives(task) && (task.canManage || task.status === "active" && task.visibility === "org");

function stateOf(item: Automation): { text: string; tone: Tone } {
  if (item.status === "paused") return { text: t("tasks.is_paused"), tone: "quiet" };
  if (item.status !== "active") return { text: t("tasks.is_done"), tone: "quiet" };
  return (isEvent(item) ? eventProblem(item) : problemOf(item)) ? { text: t("tasks.is_failing"), tone: "bad" } : { text: t("tasks.is_active"), tone: "good" };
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

/** The newest first, whatever starts it. */
const newest = (a: Automation, b: Automation) => Date.parse(b.createdAt) - Date.parse(a.createdAt);

/**
 * What Setall does by itself, at its times or when something happens. `onTemplates` opens the page of morning updates, which a wide window shows
 * over this one. `canPost` lets results go to channels.
 */
export function TasksPage(props: {
  back: Back | null; tasks: Tasks; jobs: Jobs; connectors: ConnectorsState; inSlack: boolean; canPost: boolean;
  onOpenTask: (taskId: string) => void; onTemplates: () => void;
}) {
  const { tasks, jobs } = props;
  const trigger = signal<"all" | "schedule" | "event">("all");
  const status = signal<"all" | "active" | "paused" | "finished">("all");
  const query = signal("");
  const dialog = signal<"new" | "updates" | null>(null);
  const asking = signal<Asking | null>(null);
  const asked = lasting(asking);
  const busy = signal(false);
  /** Why the server did not take what the open dialog asked for. */
  const refused = signal<string | null>(null);
  const about = (what: Asking["about"], task: ScheduledTask) => batch(() => { refused.set(null); asking.set({ task, about: what }); });
  const read = () => Promise.all([tasks.load(), tasks.loadEvents()]);
  whileOpen(REFRESH_MS, () => void read());
  const pull = createPull(read, () => tasks.failed() && Boolean(tasks.list()) || tasks.eventsFailed() && Boolean(tasks.events()));
  // Nobody needs the runs of a week that no calendar shows.
  cleanup(() => tasks.week.set(null));

  const room = (task: ScheduledTask) => jobs.ofTask(task.id)?.task?.room ?? null;
  /** The lists that the server did not give, and of which nothing is known from before. */
  const noTasks = () => !tasks.list() && tasks.failed();
  const noEvents = () => !tasks.events() && tasks.eventsFailed();
  /** One that would show here is still on its way. The other does not wait for it. */
  const waits = () => trigger() !== "event" && !tasks.list() && !tasks.failed() || trigger() !== "schedule" && !tasks.events() && !tasks.eventsFailed();
  const all = () => [...tasks.list()?.items ?? [], ...tasks.events() ?? []].sort(newest);
  const shown = () => all().filter((item) => trigger() === "all" || isEvent(item) === (trigger() === "event"));
  const matches = (item: Automation, of: ReturnType<typeof status>) => of === "all" ? lives(item) : item.status === (of === "finished" ? "completed" : of);
  /** Nothing is counted before all of them are here. */
  const count = (of: ReturnType<typeof status>) => tasks.list() && tasks.events() ? shown().filter((item) => matches(item, of)).length : undefined;
  const words = (item: Automation) => isEvent(item) ? [startsText(item), eventPlace(item).text, item.source.name] : [whereText(item, room(item))];
  const found = () => {
    const asked = query().trim().toLowerCase();
    return shown().filter((item) => matches(item, status()) && [item.title, item.instruction, item.createdBy?.name ?? "", ...words(item)].some((text) => text.toLowerCase().includes(asked)));
  };
  /** Why the list has nothing to show. Null while one of the two is missing, which may hold what the member looks for. */
  const empty = () => {
    if (noTasks() || noEvents()) return null;
    if (status() === "finished") return all().some((item) => matches(item, "finished")) ? "filtered" : "finished";
    return all().some(lives) ? "filtered" : "first";
  };
  /** A member may pause a team's task, but only its creator or an admin may turn it on again. So the app asks first. */
  async function flip(task: Automation) {
    if (task.status === "active" && !task.canManage && !await confirm({ title: t("job.pause_title", { title: task.title }), about: t("job.pause_body"), yes: t("job.pause"), mild: true })) return;
    void tasks.save(task, { status: task.status === "active" ? "paused" : "active" });
  }
  async function remove(task: Automation) {
    if (await confirm({ title: t("job.delete_title", { title: task.title }), about: isEvent(task) ? eventDeleteText(task) : t("tasks.delete_body"), yes: t("tasks.delete") })) void tasks.save(task);
  }
  const clear = () => batch(() => { query.set(""); status.set("all"); trigger.set("all"); });
  const templates = () => wide() ? dialog.set("updates") : props.onTemplates();
  const added = (id: string) => (tasks.list()?.items ?? []).some((task) => task.mine && lives(task) && updateOf(task.instruction)?.id === id);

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
    ...(task.canManage && lives(task) ? [{ id: "when", label: t("tasks.when"), onPress: () => asWhen(task.schedule) ? about("when", task) : props.onOpenTask(task.id) }] : []),
    ...(canMove(task) ? [{ id: "where", label: t("tasks.where"), onPress: () => about("where", task) }] : []),
    ...(canShare(task) ? [{ id: "who", label: t("tasks.who"), onPress: () => about("who", task) }] : []),
    ...(task.canManage && lives(task) ? [{ id: "delete", label: t("tasks.delete"), danger: true, onPress: () => void remove(task) }] : []),
  ];

  /** What starts one, what it does and where its results go changes in the console. */
  const eventChoices = (item: EventAutomation): Choice[] => item.canManage ? [
    { id: "switch", label: t(item.status === "active" ? "job.pause" : "job.resume"), onPress: () => void flip(item) },
    { id: "web", label: t("connectors.console"), onPress: () => openLink(webPage("/reminders")) },
    { id: "delete", label: t("tasks.delete"), danger: true, onPress: () => void remove(item) },
  ] : [];

  /** Saves what a dialog asked. It stays with what was chosen, and says so, when that did not work. */
  async function save(body: Record<string, unknown>) {
    const open = asking();
    if (!open || busy()) return;
    batch(() => { busy.set(true); refused.set(null); });
    const why = await tasks.change(open.task, body);
    batch(() => {
      busy.set(false);
      // The member may have closed it meanwhile.
      if (asking() !== open) { if (why) tasks.refuse(open.task.id, why); }
      else if (why) { refused.set(why); Haptics.notification("error"); }
      else asking.set(null);
    });
  }
  /** Where a task's results go now, as `WherePanel` knows it. */
  const place = (task: ScheduledTask) => task.channel === "slack" ? room(task) ?? (task.chatType === "group" ? undefined : null) : undefined;

  const views = () => (
    <Segments
      label={t("tasks.view")}
      items={[{ value: "list", text: t("tasks.list") }, { value: "calendar", text: t("tasks.calendar") }]}
      value={tasks.week() ? "calendar" : "list"}
      onChange={(view) => tasks.show(view === "calendar" ? monday(new Date()) : null)}
    />
  );
  const browse = () => <Button variant="ghost" onPress={templates} class={dense() ? "px-3" : "h-auto min-h-12 px-3"} labelClass={dense() ? "" : "text-[15px] font-semibold text-link"}>{t("tasks.templates")}</Button>;
  const create = () => dialog.set("new");
  /** Without events all have the same trigger. */
  const triggers = () => (
    <If when={tasks.events()?.length || trigger() !== "all"}>
      <Select
        triggerTestID="trigger" accessibilityLabel={t("tasks.trigger")} class="w-[180px]" cover={false}
        items={[{ value: "all", title: t("tasks.any_trigger") }, { value: "schedule", title: t("tasks.on_schedule") }, { value: "event", title: t("tasks.on_event") }]}
        value={trigger()} onChange={({ value }) => trigger.set(value === "schedule" || value === "event" ? value : "all")}
      />
    </If>
  );
  const states = () => (
    <Segments
      label={t("tasks.status")}
      items={[
        { value: "all", text: t("tasks.all"), count: count("all") }, { value: "active", text: t("tasks.active"), count: count("active") },
        { value: "paused", text: t("tasks.paused"), count: count("paused") }, { value: "finished", text: t("tasks.finished"), count: count("finished") },
      ]}
      value={status()}
      onChange={status.set}
    />
  );
  /** Whoever is searching keeps the field while the list gets shorter. */
  const many = () => all().length >= MANY || Boolean(query());
  const search = (look = "") => <SearchField testID="find" label={t("tasks.search")} value={query()} onChange={query.set} class={look} />;
  /** Room beside the name for everything, and for the two views. */
  const roomy = () => wide() && pageWidth() >= 900;
  const fits = () => wide() && pageWidth() >= 640;
  /** A narrow window has no room for the words of an action beside the name, which is a long one in German. */
  const actions = () => (
    <If
      when={wide()}
      else={<Button iconOnly shape="round" accessibilityLabel={t("tasks.new")} onPress={create} class={dense() ? "" : "h-11 w-11"}><Icon name="plus" size={dense() ? 18 : 22} class="tint-primary-foreground" /></Button>}
    >
      <If when={fits()}>{views()}</If>
      <If when={roomy()}>{browse()}</If>
      <Button iconOnly={!fits()} accessibilityLabel={t("tasks.new")} tooltip={fits() ? undefined : <Tooltip>{t("tasks.new")}</Tooltip>} onPress={create}>
        <Icon name="plus" size={16} class="tint-primary-foreground" /><If when={fits()}>{t("tasks.new")}</If>
      </Button>
      <If when={!roomy()}>
        <ButtonMenu button={<Button testID="more-tasks" variant="outline" iconOnly icon="ellipsis" class={FOCUS} accessibilityLabel={t("tasks.more")} />}>
          <DropdownMenuItem onSelect={templates}>{t("tasks.templates")}</DropdownMenuItem>
        </ButtonMenu>
      </If>
    </If>
  );
  /** What a computer has under the name, whatever scrolls. A calendar has nothing to filter. */
  const bar = () => {
    if (!dense()) return undefined;
    if (tasks.week()) return fits() ? undefined : <View class="flex-row flex-wrap items-center gap-2">{views()}<If when={!wide()}>{browse()}</If></View>;
    return <Filters search={search()}><If when={!fits()}>{views()}</If><If when={!wide()}>{browse()}</If>{triggers()}{states()}</Filters>;
  };
  return (
    <Page testID="tasks" title={t("tasks.title")} back={props.back} actions={actions()} bar={bar()} pull={pull}>
      <If when={!dense() && !wide()}><View class="items-start pt-4">{views()}</View></If>
      <If when={tasks.behind() && tasks.list() || tasks.eventsBehind()}><Missing text={t("tasks.behind")} onRetry={read} /></If>
      <If
        when={tasks.week()}
        else={
          <>
            <If when={!dense()}>
              <If when={wide()} else={<View class="gap-2.5 pb-4 pt-2.5"><If when={many()}>{search()}</If><View class="items-start">{states()}</View></View>}>
                <View class="flex-row items-center gap-2.5 pb-4 pt-7">{states()}<View class="flex-1" /><If when={many()}>{search("w-80 shrink")}</If></View>
              </If>
            </If>
            <If when={!noTasks() || !noEvents()} else={<Blank text={t("common.load_failed")} onRetry={() => void read()} />}>
              <If when={noTasks() && trigger() !== "event"}><Missing text={t("tasks.missing")} onRetry={tasks.load} /></If>
              <If when={noEvents() && trigger() !== "schedule"}><Missing text={t("events.missing")} onRetry={tasks.loadEvents} /></If>
              <If
                when={found().length}
                else={
                  <If when={!waits()}>
                    <If when={empty() === "first"}>
                      <Nothing title={t("tasks.empty")} about={t("tasks.empty_about")}>
                        <Button onPress={create}>{t("tasks.new")}</Button>
                        <Button variant="outline" onPress={templates}>{t("tasks.templates")}</Button>
                      </Nothing>
                    </If>
                    <If when={empty() === "finished"}><Nothing title={t("tasks.finished_empty")} /></If>
                    <If when={empty() === "filtered"}><Nothing title={t("tasks.none")}><Chip label={t("tasks.clear")} onPress={clear} /></Nothing></If>
                  </If>
                }
              >
                <Card testID="task-list">
                  <Each of={found()} key={(item) => item.id}>
                    {(item, index) => {
                      const now = () => ({ class: divided(index()), changing: tasks.changing().includes(item().id), trouble: tasks.unsaved()?.id === item().id ? tasks.unsaved()!.text : null });
                      // No ID goes from one kind to the other.
                      const event = () => item() as EventAutomation;
                      const task = () => item() as ScheduledTask;
                      return isEvent(untracked(item))
                        ? <EventRow item={event()} choices={eventChoices(event())} {...now()} />
                        : <TaskRow task={task()} room={room(task())} choices={choices(task())} starting={tasks.starting().includes(task().id)} {...now()} onRun={() => void tasks.run(task())} onOpen={() => props.onOpenTask(task().id)} />;
                    }}
                  </Each>
                </Card>
                <If when={status() === "finished" && tasks.list()?.hasMore}><Text class="px-1 pt-3 text-[13px] leading-5 text-muted-foreground">{t("tasks.older")}</Text></If>
              </If>
              <If when={waits()}><WaitingRows loose round tagged rows={found().length ? 1 : undefined} class={found().length ? "mt-3" : undefined} /></If>
            </If>
          </>
        }
      >
        {(from) => <Calendar tasks={tasks} from={from()} onOpenTask={props.onOpenTask} />}
      </If>
      {/* Without any task the page offers them itself. */}
      <If when={!dense() && !wide() && all().some(lives)}><View class="items-center pt-3">{browse()}</View></If>

      <NewTaskDialog open={dialog() === "new"} tasks={tasks} inSlack={props.inSlack} onClose={() => dialog.set(null)} />
      <PickDialog open={dialog() === "updates"} state={props.connectors} inSlack={props.inSlack} added={added} onAdd={tasks.add} onClose={() => dialog.set(null)} />
      <WhenPanel
        open={asking()?.about === "when"} name={asked()?.task.title} resumes={asked()?.task.status === "paused"} when={asWhen(asked()?.task.schedule) ?? { time: MORNING, weekdays: EVERY_DAY }} busy={busy()} trouble={refused()} onClose={() => asking.set(null)}
        // A new time also turns a paused one on again.
        onSave={(when) => void save({ schedule: asSchedule(when), status: "active" })}
        onOff={asked()?.task.status === "active" ? () => void save({ status: "paused" }) : undefined}
      />
      <WherePanel
        open={asking()?.about === "where"} note={asked() ? [asked()!.task.title, whereText(asked()!.task, room(asked()!.task))].join(" · ") : ""} now={asked() ? place(asked()!.task) : undefined} app={asked()?.task.channel === "web" ? t("tasks.web") : undefined}
        mine={asked() ? canMoveToMe(asked()!.task) : false} rooms={props.canPost} busy={busy()} trouble={refused()}
        onClose={() => asking.set(null)} onPick={(channel) => void save({ platform: "slack", channelId: channel?.id })}
      />
      <WhoPanel open={asking()?.about === "who"} task={asked()?.task ?? null} busy={busy()} trouble={refused()} onClose={() => asking.set(null)} onSave={(body) => void save(body)} />
    </Page>
  );
}

/** Says that one of the two lists is not here, or may be old. What there is shows under it. */
function Missing(props: { text: string; onRetry: () => Promise<unknown> }) {
  const busy = signal(false);
  const retry = async () => { busy.set(true); await props.onRetry(); busy.set(false); };
  return (
    <View testID="missing" class="flex-row items-center justify-between gap-3 px-1 pb-3">
      <Text role="alert" class={`shrink leading-5 text-muted-foreground ${dense() ? "text-[13px]" : "text-sm"}`}>{props.text}</Text>
      <TextButton label={t("common.retry")} busy={busy()} onPress={() => void retry()} />
    </View>
  );
}

/** What both kinds of row have from the page. */
type RowProps = { class: string; choices: Choice[]; changing: boolean; trouble: string | null };

/**
 * One automation, whatever starts it: who made it, how it is, what starts it, where its results go, and `side`, its next or last run.
 * `why` says what is wrong with it, and `note` what to do. `open` is for a row that opens in place.
 */
function Row(props: RowProps & {
  item: Automation; icon: PartIconName; starts: string; place: { channel: ScheduledTask["channel"]; text: string }; side: string | null; why: string | null; note?: string | null;
  open?: boolean; onOpen: () => void; act?: JSX.Element; under?: JSX.Element;
}) {
  const state = () => stateOf(props.item);
  const small = () => `shrink leading-5 text-muted-foreground ${dense() ? "text-[13px]" : "text-sm"}`;
  /** Says whether a row that opens in place is open. A phone has it beside the name, and leaves its width to the words. */
  const arrow = () => <If when={props.open !== undefined}><Icon name={props.open ? "chevronDown" : "chevronRight"} size={16} class="tint-muted-foreground" /></If>;
  const row = () => (
    <View testID="task" class={`flex-row items-center hover:bg-row-hover ${props.changing ? "opacity-60" : ""} ${dense() ? `${TAGGED_ROW} pr-5` : "min-h-[84px] pr-2"}`}>
      <Press accessibilityLabel={props.item.title} expanded={props.open} onPress={props.onOpen} android={RIPPLE} class={`shrink flex-1 flex-row gap-3.5 self-stretch active:opacity-70 ${FOCUS_IN} ${dense() ? "items-center py-2.5 pl-5" : "items-start py-3 pl-4"}`}>
        <If when={props.item.createdBy} else={<View class="h-8 w-8 items-center justify-center rounded-full bg-accent"><PartIcon name={isEvent(props.item) ? "zap" : "calendarDays"} size={16} class="tint-muted-foreground" /></View>}>
          {(person) => <Face round name={person().name} image={person().image} size={32} />}
        </If>
        <View class="shrink flex-1 gap-[5px]">
          <View class="flex-row items-center gap-1">
            <Text class={`shrink text-foreground ${dense() ? "truncate text-sm font-medium leading-[21px]" : "text-base font-semibold leading-[22px]"}`}>{props.item.title}</Text>
            <If when={!dense()}>{arrow()}</If>
          </View>
          <View class="flex-row flex-wrap items-center gap-x-2.5 gap-y-1">
            <State text={state().text} tone={state().tone} />
            {/* On a computer what went wrong takes the place of the rest, so the buttons under the pointer stay where they are. */}
            <If when={dense() && props.trouble} else={
              <>
                <View class="shrink flex-row items-start gap-1.5">
                  <View class="h-5 justify-center"><PartIcon name={props.icon} size={14} class={props.icon === "zap" ? "tint-link" : "tint-muted-foreground"} /></View>
                  <Text class={small()}>{props.starts}</Text>
                </View>
                <View class="shrink flex-row items-center gap-1.5">
                  <If when={props.place.channel !== "web"} else={<Icon name="messageCircle" size={14} class="tint-muted-foreground" />}><Logo bare service={props.place.channel} size={14} /></If>
                  <Text class={small()}>{props.place.text}</Text>
                </View>
                <If when={props.side}><Text class={small()}>{props.side}</Text></If>
              </>
            }>
              <Trouble class="shrink leading-5" text={props.trouble} />
            </If>
          </View>
          <If when={props.why} else={<If when={props.note}><Text class={`text-pretty ${small()}`}>{props.note}</Text></If>}><Text class={`text-pretty leading-5 text-destructive ${dense() ? "text-[13px]" : "text-sm"}`}>{props.why}</Text></If>
          <If when={!dense()}><Trouble text={props.trouble} /></If>
        </View>
        {/* Where a row with a schedule has "Run now". */}
        <If when={dense() && props.open !== undefined}><View class="h-8 w-8 items-center justify-center">{arrow()}</View></If>
      </Press>
      <View class={`flex-row items-center ${dense() ? "gap-3.5 pl-3.5" : "gap-2 pl-3"}`}>
        {props.act}
        {/* Whoever may do nothing to it still finds the rest of the row where the others have it. */}
        <If when={props.choices.length} else={<View class={dense() ? "w-8" : "w-11"} />}><MoreMenu about={props.item.title} choices={props.choices} disabled={props.changing} /></If>
      </View>
    </View>
  );
  return <View class={props.class}><HoldMenu title={props.item.title} choices={props.changing ? [] : props.choices}>{row()}</HoldMenu>{props.under}</View>;
}

function TaskRow(props: RowProps & { task: ScheduledTask; room: string | null; starting: boolean; onRun: () => void; onOpen: () => void }) {
  const next = () => {
    if (props.starting || running(props.task)) return t("tasks.running");
    return props.task.status === "active" && props.task.nextRunAt ? t("tasks.next", { when: momentText(props.task.nextRunAt) }) : null;
  };
  return (
    <Row
      item={props.task} class={props.class} choices={props.choices} changing={props.changing} trouble={props.trouble} icon="clock" starts={whenText(props.task)}
      place={{ channel: props.task.channel, text: whereText(props.task, props.room) }} side={next()} why={problemOf(props.task)} onOpen={props.onOpen}
      act={<If when={wide() && canRun(props.task)}><IconAct icon="play" label={t("tasks.run")} about={props.task.title} disabled={props.starting || props.changing || running(props.task)} onPress={props.onRun} /></If>}
    />
  );
}

/** It has no conversation to go to, so it opens in place. */
function EventRow(props: RowProps & { item: EventAutomation }) {
  const open = signal(false);
  return (
    <Row
      item={props.item} class={props.class} choices={props.choices} changing={props.changing} trouble={props.trouble} icon="zap" starts={startsText(props.item)}
      place={eventPlace(props.item)} side={eventLast(props.item)} why={eventProblem(props.item)} note={eventNotice(props.item)} open={open()} onOpen={() => open.update((now) => !now)}
      under={<If when={open()}><EventDetails item={props.item} /></If>}
    />
  );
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
  /** Room for the seven days side by side. */
  const columns = () => wide() && pageWidth() >= 640;
  /** Takes a function, and the rows keep their place, or each reading of the tasks would make every slot again, also one that is being pressed. */
  const slot = (of: () => Slot) => {
    const at = () => new Date(of().at);
    return (
      <Press
        testID="slot"
        onPress={() => props.onOpenTask(of().task.id)}
        tooltip={dense() ? <Tooltip>{of().task.title}</Tooltip> : undefined}
        class={`gap-0.5 rounded-md px-2 py-1.5 ${dense() ? "" : "active:opacity-70"} focus-visible:ring-2 focus-visible:ring-link ${of().bad ? "bg-destructive/10 hover:bg-destructive/15" : of().past ? "bg-muted hover:bg-accent" : "bg-pale/70 hover:bg-pale"}`}
      >
        <Text class={`text-xs leading-4 ${of().bad ? "text-destructive" : "text-muted-foreground"}`}>{of().count > 1 ? t("tasks.week_runs", { count: of().count }) : timeText(`${at().getHours()}:${at().getMinutes()}`)}</Text>
        <Text class={`text-[13px] font-medium leading-[18px] ${dense() ? "line-clamp-2" : ""} ${of().past ? "text-muted-foreground" : "text-foreground"}`}>{of().task.title}</Text>
      </Press>
    );
  };
  return (
    <View class={`gap-4 ${dense() ? "" : "pt-7"}`}>
      <View class="flex-row items-center gap-1">
        <Text role="header" class="shrink flex-1 text-base font-semibold text-foreground">{range()}</Text>
        <Button variant="ghost" size="sm" class={dense() ? "" : "h-auto min-h-11"} labelClass={dense() ? "" : "text-[15px]"} disabled={props.from.getTime() === monday(new Date()).getTime()} onPress={() => tasks.show(monday(new Date()))}>{t("tasks.week_now")}</Button>
        <IconButton icon="chevronLeft" label={t("tasks.week_before")} onPress={() => move(-1)} />
        <IconButton icon="chevronRight" label={t("tasks.week_after")} onPress={() => move(1)} />
      </View>
      <If when={ready()} else={<If when={tasks.failed()} else={<WaitingRows loose tagged />}><Blank text={t("common.load_failed")} onRetry={() => void tasks.load()} /></If>}>
        <If
          when={columns()}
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
        <If when={note() && (columns() || !empty())}><Text class="text-center text-sm text-muted-foreground">{note()}</Text></If>
      </If>
    </View>
  );
}

/** How often a new task runs: every day, on weekdays, or on one day of the week. */
const REPEATS = [{ value: "daily", days: EVERY_DAY }, { value: "weekdays", days: [1, 2, 3, 4, 5] }, ...EVERY_DAY.map((day) => ({ value: String(day), days: [day] }))];

/** Asks what Setall should do, how often, and where the result goes. */
function NewTaskDialog(props: { open: boolean; tasks: Tasks; inSlack: boolean; onClose: () => void }) {
  const title = signal("");
  const ask = signal("");
  const when = signal<When>({ time: MORNING, weekdays: EVERY_DAY });
  const to = signal("web");
  const busy = signal(false);
  const refused = signal<string | null>(null);
  let name: InputRef | undefined;
  let words: TextareaRef | undefined;
  /** A phone asks for the days and the time in the panel that changes them later, too. */
  const timing = signal(false);
  const empty = () => batch(() => { title.set(""); ask.set(""); when.set({ time: MORNING, weekdays: EVERY_DAY }); });
  // What was written stays until Setall has it, also when the dialog was closed meanwhile.
  onOpening(() => props.open, () => batch(() => {
    if (!title() && !ask()) { empty(); to.set(props.inSlack ? "slack" : "web"); }
    refused.set(null); timing.set(false);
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
    const why = await props.tasks.add({ title: title().trim(), instruction: ask().trim(), schedule: asSchedule(when()), platform: to() });
    Haptics.notification(why ? "error" : "success");
    batch(() => { busy.set(false); refused.set(why); if (!why) empty(); });
    if (!why) props.onClose();
  }

  return (
    <Panel open={props.open} title={t("tasks.new_title")} onClose={props.onClose}>
      <Form action={t("tasks.create")} ready={ready()} busy={busy()} onAction={() => void create()} onClose={props.onClose}>
        <Field>
          <FieldLabel>{t("tasks.name")}</FieldLabel>
          <Input ref={name} testID="title" accessibilityLabel={t("tasks.name")} placeholder={t("tasks.name_hint")} maxLength={TITLE_MAX} value={title()} onChange={({ value }) => title.set(value)} onSubmit={() => void create()} class={box()} />
          <If when={title().length >= TITLE_MAX}><FieldDescription>{t("tasks.name_max", { count: TITLE_MAX })}</FieldDescription></If>
        </Field>
        <Field>
          <FieldLabel>{t("tasks.ask")}</FieldLabel>
          <Textarea
            ref={words} testID="instruction" accessibilityLabel={t("tasks.ask")} placeholder={t("tasks.ask_hint")} maxLength={ASK_MAX} value={ask()} onChange={({ value }) => ask.set(value)}
            class={`max-h-40 min-h-20 ${dense() ? "" : "rounded-[14px] px-4"}`}
          />
        </Field>
        <If
          when={dense()}
          else={
            <Field>
              <FieldLabel>{t("tasks.schedule")}</FieldLabel>
              <FieldButton testID="time" label={t("tasks.schedule")} text={scheduleText(asSchedule(when()))} icon="clock" onPress={() => { name?.blur(); words?.blur(); timing.set(true); }} />
            </Field>
          }
        >
          <View class="flex-row gap-3">
            <Field class="flex-1">
              <FieldLabel>{t("tasks.repeats")}</FieldLabel>
              <Pick
                testID="repeats" label={t("tasks.repeats")}
                items={REPEATS.map(({ value }) => ({ value, title: value === "daily" || value === "weekdays" ? t(`tasks.${value}`) : t("tasks.weekly", { day: dayName(Number(value)) }) }))}
                value={REPEATS.find(({ days }) => days.join() === when().weekdays.join())?.value ?? "daily"}
                onChange={(next) => when.update((now) => ({ ...now, weekdays: REPEATS.find(({ value }) => value === next)!.days }))}
              />
            </Field>
            <Field class="flex-1"><FieldLabel>{t("tasks.time")}</FieldLabel><TimeInput value={when().time} onChange={(time) => when.update((now) => ({ ...now, time }))} /></Field>
          </View>
        </If>
        <Field><FieldLabel>{t("tasks.to")}</FieldLabel><Pick testID="to" label={t("tasks.to")} items={places()} value={to()} onChange={to.set} /></Field>
        <Trouble text={refused()} />
      </Form>
      <If when={!dense()}><WhenPanel open={timing()} when={when()} onClose={() => timing.set(false)} onSave={(next) => batch(() => { when.set(next); timing.set(false); })} /></If>
    </Panel>
  );
}

/** Asks who can see a task. One that becomes the member's alone works with their own accounts, so they first read what it does. */
function WhoPanel(props: { open: boolean; task: ScheduledTask | null; busy: boolean; trouble: string | null; onClose: () => void; onSave: (body: Record<string, unknown>) => void }) {
  const who = signal<ScheduledTask["visibility"]>("personal");
  const ask = signal("");
  onOpening(() => props.open, () => batch(() => { who.set(props.task!.visibility); ask.set(props.task!.instruction); }));
  const checks = () => props.task?.visibility === "org" && who() === "personal";
  return (
    <Panel open={props.open} title={t("tasks.who")} note={props.task?.title} onClose={props.onClose}>
      <Form
        action={t("tasks.save")} ready={who() !== props.task?.visibility && (!checks() || Boolean(ask().trim()))} busy={props.busy} onClose={props.onClose}
        onAction={() => props.onSave({ visibility: who(), ...(checks() && { instruction: ask().trim() }) })}
      >
        <Choices<ScheduledTask["visibility"]>
          label={t("tasks.who")}
          disabled={props.busy}
          options={[{ value: "personal", title: t("tasks.who_me"), about: t("tasks.who_me_about") }, { value: "org", title: myTeam()?.name ?? "", about: t("tasks.who_team_about") }]}
          value={who()}
          onChange={who.set}
        />
        <If when={checks()}>
          <Field>
            <FieldLabel>{t("tasks.who_check")}</FieldLabel>
            <Textarea testID="check" accessibilityLabel={t("tasks.who_check")} maxLength={ASK_MAX} value={ask()} onChange={({ value }) => ask.set(value)} class={`max-h-40 min-h-20 ${dense() ? "" : "rounded-[14px] px-4"}`} />
          </Field>
        </If>
        <Trouble text={props.trouble} />
      </Form>
    </Panel>
  );
}
