import { batch, cleanup, computed, localeSettings, signal } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { dismissToast } from "nsh-ui";

import type { Job, JobChange, JobDetail, JobList, JobResult, JobTask, NewJob, Resent, TaskSchedule } from "../../../packages/protocol/src/api";
import type { Locale } from "../../../packages/protocol/src/locale";
import type { News } from "../../../packages/protocol/src/news";
import { CHAT_APPS, runProblemText } from "../../../packages/protocol/src/run-problem";
import { confirm } from "./confirm";
import { note, noteOn } from "./notes";
import { notifies } from "./notify";
import { api, get, language, myTeam, randomId, teamPath, whileOpen } from "./session";

const REFRESH_MS = 20_000;

/** A job that begins now: its first message, and what the server keeps about it. Without `text` the member writes that message. */
export type Start = NewJob & { text: string };
/** The job whose conversation is open. `start` is set until its first message is on its way. */
export type OpenJob = Pick<Job, "id" | "title" | "service"> & { start?: Start };

/** A new job of the member's, which exists on the server from its first message on. */
export const newJob = (start: Start): OpenJob => ({
  id: randomId(24), title: start.title ?? start.text.split("\n")[0]!.slice(0, 80), service: start.service ?? null, start,
});

/** A conversation that waits for its first message. It is in no list before that, and gets its title from it. */
export const emptyJob = (): OpenJob => ({ id: randomId(24), title: "", service: null, start: { text: "" } });

/** How the member wants to keep a conversation, until the server has answered. */
type Keeping = { job: Job; change: JobChange; at: string };
const keptAs = (job: Job, { change: { title, pinned, archived }, at }: Keeping): Job => ({
  ...job,
  ...(title !== undefined && { title }),
  ...(pinned !== undefined && { pinnedAt: pinned ? at : null }),
  ...(archived !== undefined && { archivedAt: archived ? at : null }),
});

/** Adds conversations where the server will put them, the latest first. */
const byTime = (jobs: Job[], more: Job[]) => more.length ? [...jobs, ...more].sort((one, other) => other.at.localeCompare(one.at)) : jobs;

/** How long the way back from an archived conversation stays. */
const UNDO_MS = 8_000;

/** What Setall does for the member, and what their teammates share with them. */
export function createJobs() {
  /** What the server said last: the list, and what the member has archived. */
  const heard = signal<JobList | null>(null);
  const away = signal<Job[]>([]);
  /** What the member has changed since. The pages show both together, so that a change is there at once and gone again when refused. */
  const keeping = signal<Keeping[]>([]);
  const asKept = (jobs: Job[]) => jobs.map((job) => keeping().reduce((now, one) => one.job.id === job.id ? keptAs(now, one) : now, job));
  const both = computed(() => {
    const now = heard();
    if (!now) return null;
    const known = new Set([...now.mine, ...now.team].map(({ id }) => id));
    const mine = asKept(now.mine), team = asKept(now.team), rest = asKept(away().filter(({ id }) => !known.has(id)));
    const back = rest.filter((job) => !job.archivedAt);
    const here = (jobs: Job[], more: Job[]) => byTime(jobs.filter((job) => !job.archivedAt), more);
    return {
      list: { mine: here(mine, back.filter(({ from }) => !from)), team: here(team, back.filter(({ from }) => from)) },
      archived: byTime([], [...mine, ...team, ...rest].filter(({ archivedAt }) => archivedAt)),
    };
  });
  const list = () => both()?.list ?? null;
  /** What the member archived, the latest first. */
  const archived = () => both()?.archived ?? [];
  /** The conversations in the order of a page: what the member pinned, their own, and what teammates share. */
  const groups = computed(() => {
    const { mine, team } = list() ?? { mine: [], team: [] };
    const loose = (job: Job) => !job.pinnedAt;
    return { pinned: [...mine, ...team].filter((job) => job.pinnedAt).sort((one, other) => other.pinnedAt!.localeCompare(one.pinnedAt!)), mine: mine.filter(loose), team: team.filter(loose) };
  });
  const failed = signal(false);
  /** The job whose change the server did not take, and why. */
  const unsaved = signal<{ id: string; text: string } | null>(null);
  let closed = false;
  /** How many changes the server has answered. A list that was on its way meanwhile may be older than them. */
  let answered = 0;
  /** The archive could not be read, so it is read again with the next list. */
  let missed = false;

  async function load(): Promise<void> {
    const before = answered;
    try {
      const next = await get<JobList>(await teamPath("jobs"));
      if (closed) return;
      if (before !== answered) return load();
      const now = new Set([...next.mine, ...next.team].map(({ id }) => id));
      const first = !heard();
      const gone = [...heard()?.mine ?? [], ...heard()?.team ?? []].some(({ id, conversation }) => conversation && !now.has(id));
      batch(() => { heard.set(next); away.update((jobs) => jobs.filter(({ id }) => !now.has(id))); failed.set(false); });
      // One that left the list may have been archived on another device. A server without the archive says nothing about pins.
      if (gone || missed || first && (!now.size || keeps())) void loadArchived();
    } catch {
      if (!closed) failed.set(true);
    }
  }

  async function loadArchived(): Promise<void> {
    const before = answered;
    const next = await teamPath("jobs?archived=1").then((path) => get<JobList>(path)).catch(() => null);
    if (closed) return;
    missed = !next;
    if (!next) return;
    if (before !== answered) return loadArchived();
    // An older server answers with the ordinary list.
    away.set(next.mine.filter(({ archivedAt }) => archivedAt));
  }

  const all = () => { const { pinned, mine, team } = groups(); return [...pinned, ...mine, ...team]; };
  const find = (id: string) => all().find((job) => job.id === id) ?? archived().find((job) => job.id === id) ?? null;
  /** The conversation about a scheduled task, also when the member archived it, or the task itself while they have not talked about it. */
  const ofTask = (id: string) => [...all(), ...archived()].find((job) => job.id === id || job.task?.id === id) ?? null;
  /** The server lets the member keep their conversations as they like, and search them. */
  const keeps = () => [...all(), ...archived()].some(({ pinnedAt }) => pinnedAt !== undefined);
  const patch = (id: string, change: (job: Job) => Job) => {
    const apply = (jobs: Job[]) => jobs.map((job) => job.id === id ? change(job) : job);
    batch(() => { heard.update((current) => current && { mine: apply(current.mine), team: apply(current.team) }); away.update(apply); });
  };
  /** Puts a conversation where the server says it belongs now. */
  const place = (job: Job) => batch(() => {
    const others = (jobs: Job[]) => jobs.filter(({ id }) => id !== job.id);
    away.update((jobs) => job.archivedAt ? [job, ...others(jobs)] : others(jobs));
    const { mine, team } = heard() ?? { mine: [], team: [] };
    if (job.archivedAt) heard.set({ mine: others(mine), team: others(team) });
    else if ([...mine, ...team].some(({ id }) => id === job.id)) patch(job.id, () => job);
    else heard.set(job.from ? { mine, team: byTime(team, [job]) } : { mine: byTime(mine, [job]), team });
  });

  /** What its task sent elsewhere, and its latest settings. Null when it is gone or cannot be read. */
  const read = async (id: string) => get<JobDetail>(await teamPath(`jobs/${id}`)).catch(() => null);

  /** Reads what the server made of a change to a conversation or its task. The list does not have an archived one. */
  const reload = (job: Job | null) => Promise.all([load(), archived().some(({ id }) => id === job?.id) && loadArchived()]);
  /** A task was changed, run or deleted on another page. */
  function taskChanged(id?: string) {
    answered++;
    void reload(id ? ofTask(id) : null);
  }

  async function save(job: Job, method: "PATCH" | "DELETE", path: string, body?: unknown) {
    unsaved.set(null);
    const response = await teamPath(path).then((full) => api(full, { method, body })).catch(() => null);
    if (!response?.ok) {
      unsaved.set({ id: job.id, text: await refusalText(response) });
      Haptics.notification("error");
    }
    answered++;
    await reload(job);
    return Boolean(response?.ok);
  }

  /** What the member has deleted since the app started. A search that ran before may still have it. */
  const deleted = signal<string[]>([]);

  /** What waits to be sent about each conversation, so that two changes reach the server in their order. */
  const lines = new Map<string, Promise<unknown>>();

  /** Renames, pins or archives the member's conversation. It shows at once, and goes back when the server refuses. Gives what the server made of it. */
  async function keep(job: Job, change: JobChange) {
    const mine: Keeping = { job, change, at: new Date().toISOString() };
    keeping.update((all) => [...all, mine]);
    const before = lines.get(job.id);
    const sent = (async () => {
      await before;
      const response = await teamPath(`jobs/${job.id}`).then((path) => api(path, { method: "PATCH", body: change })).catch(() => null);
      return response?.ok ? await response.json().catch(() => null) as Job | null : null;
    })();
    lines.set(job.id, sent);
    const answer = await sent;
    if (lines.get(job.id) === sent) lines.delete(job.id);
    batch(() => {
      answered++;
      keeping.update((all) => all.filter((one) => one !== mine));
      if (answer) place(answer);
    });
    if (!answer) Haptics.notification("error");
    return answer;
  }
  const refuse = (id?: string) => void note(t("common.save_failed"), { id, kind: "error", duration: UNDO_MS });
  const keepOrSay = async (job: Job, change: JobChange) => { if (!await keep(job, change)) refuse(); };
  const rename = (job: Job, title: string) => keepOrSay(job, { title });
  const pin = (job: Job, pinned: boolean) => keepOrSay(job, { pinned });
  const unarchive = (job: Job) => keepOrSay(job, { archived: false });

  /** The note with the way back. It belongs to this team, so it goes when the member moves to another one. */
  let offered = "";
  cleanup(() => { if (offered) dismissToast(offered); });

  /** Puts a conversation away at once, and offers the way back for a moment. */
  async function archive(job: Job) {
    const id = offered = `archived:${job.id}`;
    let undone = false;
    void keep(job, { archived: true }).then((answer) => {
      if (undone) return;
      if (!answer) refuse(id);
      // Something has begun to wait for the member's answer in it, so it stays.
      else if (!answer.archivedAt) dismissToast(id);
    });
    const { action } = await noteOn((title) => t("job.archived", { title }), job.title, { id, action: { id: "undo", label: t("activity.undo") }, duration: UNDO_MS });
    if (action !== "undo") return;
    undone = true;
    await unarchive(job);
  }

  /** Changes when, where or whether its task runs. */
  const change = (job: Job, body: Record<string, unknown>) => save(job, "PATCH", `reminders/${job.task!.id}`, body);

  async function setActive(job: Job, active: boolean) {
    unsaved.set(null);
    // A member may pause a team's task, but only its creator or an admin may turn it on again.
    if (!active && !job.task!.canManage) {
      if (!await confirm({ title: t("job.pause_title", { title: job.title }), about: t("job.pause_body"), yes: t("job.pause"), mild: true })) return false;
    }
    const status = active ? "active" : "paused";
    patch(job.id, (current) => ({ ...current, state: active ? "idle" : "paused", task: current.task && { ...current.task, status } }));
    return change(job, { status });
  }

  /** Whether it is gone, its task and the member's conversation about it together. With `talk` only that conversation goes, and a teammate's job stays. */
  async function remove(job: Job, talk: boolean) {
    // Whoever says no to the question is not told about an earlier failure.
    unsaved.set(null);
    const about = t(talk ? "job.delete_talk_body" : job.task ? "job.delete_task" : "job.delete_body");
    if (!await confirm({ title: t("job.delete_title", { title: job.title }), about, yes: t(talk ? "job.delete_talk" : "job.delete") }) || !await save(job, "DELETE", `jobs/${job.id}`)) return false;
    batch(() => { deleted.update((ids) => [...ids, job.id]); away.update((jobs) => jobs.filter(({ id }) => id !== job.id)); });
    return true;
  }

  /** Sends the result that a run of its task kept once more. Gives what the member should know, or null when it arrived. */
  async function resend(job: Job, run: string): Promise<Unsent | null> {
    const response = await teamPath(`reminders/${job.task!.id}/runs/${run}/resend`).then((path) => api(path, { method: "POST" })).catch(() => null);
    const sent = response?.ok ? await response.json().catch(() => null) as Resent | null : null;
    // Without an answer nobody knows whether it was sent.
    const status = response && !response.ok ? "failed" : sent?.status ?? "unknown";
    Haptics.notification(status === "delivered" ? "success" : status === "failed" ? "error" : "warning");
    await reload(job);
    return status === "delivered" ? null : { text: t(RESENT[status]), failed: status === "failed" };
  }

  whileOpen(REFRESH_MS, () => void load(), notifies);
  cleanup(() => { closed = true; });

  return { heard, list, groups, archived, deleted, keeps, failed, unsaved, all, find, ofTask, taskChanged, load, loadArchived, read, change, rename, pin, archive, unarchive, setActive, remove, resend };
}

export type Jobs = ReturnType<typeof createJobs>;

/** Why the server did not take what the member did to a task, and what they can do. `otherwise` is for when it does not say. */
export async function refusalText(response: Response | null, otherwise: "common.save_failed" | "tasks.create_failed" | "tasks.delete_failed" = "common.save_failed") {
  const { error = "" } = await response?.json().catch(() => null) as { error?: string } | null ?? {};
  if (error.startsWith("slack_channel_")) return t("where.refused");
  if (error === "slack_member_unavailable") return t("where.no_member");
  if (error === "slack_missing_scope") return t("where.no_scope");
  return t(error === "slack_unavailable" ? "where.no_answer" : otherwise);
}

/** How to write the time of the day: in the member's language, and with the hours their device counts. */
const clock = () => ({ timeZone: "UTC", hour: "numeric", minute: "2-digit", hourCycle: localeSettings().hourCycle }) as const;

/** A wall time in words. */
export function timeText(time: string) {
  const [hour = 0, minute = 0] = time.split(":").map(Number);
  return new Date(Date.UTC(2024, 0, 1, hour, minute)).toLocaleTimeString(language(), clock());
}

/** The half of the day an hour is in, as a 12-hour clock names it. */
export const halfText = (hour: number) =>
  new Intl.DateTimeFormat(language(), { hour: "numeric", hourCycle: "h12", timeZone: "UTC" }).formatToParts(new Date(Date.UTC(2024, 0, 1, hour))).find(({ type }) => type === "dayPeriod")?.value ?? "";

/** A weekday's name. Weekdays run from 1, Monday, to 7. */
export function dayName(day: number, weekday: "long" | "short" | "narrow" = "long") {
  const name = new Intl.DateTimeFormat(language(), { weekday, timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, day)));
  // Portuguese writes its weekdays small, but not a letter that stands alone.
  return weekday === "narrow" ? name.toLocaleUpperCase(language()) : name;
}

/** When a task runs. */
export function scheduleText(schedule: TaskSchedule | null) {
  if (!schedule) return "";
  const time = timeText(schedule.time ?? "0:00");
  if (schedule.kind === "weekly") {
    const days = schedule.weekdays ?? [];
    if (days.length === 7) return t("schedule.daily", { time });
    if (days.join() === "1,2,3,4,5") return t("schedule.weekdays", { time });
    return t("schedule.weekly", { days: days.map((day) => dayName(day, days.length > 1 ? "short" : "long")).join(t("common.list")), time });
  }
  if (schedule.kind === "monthly") return t("schedule.monthly", { day: schedule.dayOfMonth ?? "", time });
  if (schedule.kind === "once") {
    // Wall time in the task's own time zone, so format it without moving it.
    const at = new Date(`${(schedule.at ?? "").slice(0, 16)}Z`);
    return Number.isNaN(at.getTime()) ? "" : t("schedule.once", {
      at: at.toLocaleString(language(), { month: "short", day: "numeric", ...clock() }),
    });
  }
  const minutes = schedule.everyMinutes ?? 0;
  if (minutes === 60) return t("schedule.hourly");
  return minutes % 60 === 0 ? t("schedule.hours", { count: minutes / 60 }) : t("schedule.minutes", { count: minutes });
}

/** Where a task's results go. Empty for the job's own conversation. */
export function placeText(task: JobTask) {
  if (task.channel === "web") return "";
  return task.room ? `#${task.room}` : CHAT_APPS[task.channel];
}

export const taskText = (task: JobTask) => [scheduleText(task.schedule), placeText(task)].filter(Boolean).join(t("common.comma"));

/** Only the member sees a job, unless its task belongs to the team. */
export const isPrivate = (job: Job) => !job.from && job.task?.visibility !== "org";
export const seenText = (job: Job | null | undefined) => job && !isPrivate(job) ? t("job.team_sees", { team: myTeam()?.name ?? "" }) : t("job.only_you");

/** What a row of the home page says under the job's name, and whether it waits for the member. */
export function stateText(job: Job): { text: string; calls: boolean } {
  if (job.state === "asks") return { text: t("job.asks"), calls: true };
  if (job.state === "ready") return { text: t("job.ready"), calls: true };
  if (job.state === "working") return { text: t("job.working"), calls: false };
  if (job.state === "failed") return { text: t("job.failed"), calls: true };
  if (job.state === "paused") return { text: t("job.paused"), calls: false };
  return { text: job.task ? taskText(job.task) : job.reply ?? t("job.done"), calls: false };
}

const problemText = (code: string, channel: JobTask["channel"]) => runProblemText(code, channel, t("common.language") as Locale);

/** Why the job's last run brought no result, or where it asks the member. */
export const runText = ({ problem }: JobResult, channel: JobTask["channel"]) =>
  problem ? problemText(problem.code, channel) : channel === "web" ? t("run.asks_chat") : t("decision.elsewhere", { app: CHAT_APPS[channel] });

/** What a notification says about a job that waits for the member. */
export const newsText = (job: Job): News =>
  job.news ?? { title: job.title, body: job.task && job.problem !== null ? problemText(job.problem, job.task.channel) : stateText(job).text };

/** What the member should know about a result that was sent again and did not arrive, or not yet. */
export type Unsent = { text: string; failed: boolean };
/** What came of sending a result again, unless it arrived. */
const RESENT = { awaiting_approval: "run.review", awaiting_reply: "run.reply", failed: "face.failed", unknown: "run.unsure" } as const;

/** How long ago, as short as it gets. */
export function agoText(at: string) {
  const minutes = Math.max(0, Math.floor((Date.now() - Date.parse(at)) / 60_000));
  if (minutes < 1) return t("ago.now");
  if (minutes < 60) return t("ago.minutes", { count: minutes });
  if (minutes < 60 * 24) return t("ago.hours", { count: Math.floor(minutes / 60) });
  if (minutes < 60 * 24 * 7) return t("ago.days", { count: Math.floor(minutes / 60 / 24) });
  return new Date(at).toLocaleDateString(language(), { month: "short", day: "numeric" });
}
