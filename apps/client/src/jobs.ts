import { batch, cleanup, localeSettings, signal } from "nsh";
import { AlertDialog } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { Job, JobDetail, JobList, JobResult, JobTask, NewJob, Resent, TaskSchedule } from "../../../packages/protocol/src/api";
import type { News } from "../../../packages/protocol/src/news";
import { notifies } from "./notify";
import { api, get, language, randomId, teamPath, whileOpen } from "./session";

const REFRESH_MS = 20_000;

/** A job that begins now: its first message, and what the server keeps about it. */
export type Start = NewJob & { text: string };
/** The job whose conversation is open. `start` is set until its first message is on its way. */
export type OpenJob = Pick<Job, "id" | "title" | "service"> & { start?: Start };

/** A new job of the member's, which exists on the server from its first message on. */
export const newJob = (start: Start): OpenJob => ({
  id: randomId(24), title: start.title ?? start.text.split("\n")[0]!.slice(0, 80), service: start.service ?? null, start,
});

/** What Waka does for the member, and what their teammates share with them. */
export function createJobs() {
  const list = signal<JobList | null>(null);
  const failed = signal(false);
  /** The job whose change the server did not take, and why. */
  const unsaved = signal<{ id: string; text: string } | null>(null);
  let closed = false;

  async function load() {
    try {
      const next = await get<JobList>(await teamPath("jobs"));
      if (!closed) batch(() => { list.set(next); failed.set(false); });
    } catch {
      if (!closed) failed.set(true);
    }
  }

  const all = () => [...list()?.mine ?? [], ...list()?.team ?? []];
  const find = (id: string) => all().find((job) => job.id === id) ?? null;
  const patch = (id: string, change: (job: Job) => Job) => list.update((current) => {
    const apply = (jobs: Job[]) => jobs.map((job) => job.id === id ? change(job) : job);
    return current && { mine: apply(current.mine), team: apply(current.team) };
  });

  /** What its task sent elsewhere, and its latest settings. Null when it is gone or cannot be read. */
  const read = async (id: string) => get<JobDetail>(await teamPath(`jobs/${id}`)).catch(() => null);

  async function save(job: Job, method: "PATCH" | "DELETE", path: string, body?: unknown) {
    unsaved.set(null);
    const response = await teamPath(path).then((full) => api(full, { method, body })).catch(() => null);
    if (!response?.ok) {
      unsaved.set({ id: job.id, text: await refusalText(response) });
      Haptics.notification("error");
    }
    await load();
    return Boolean(response?.ok);
  }

  /** Changes when, where or whether its task runs. */
  const change = (job: Job, body: Record<string, unknown>) => save(job, "PATCH", `reminders/${job.task!.id}`, body);

  async function setActive(job: Job, active: boolean) {
    // A member may pause a team's task, but only its creator or an admin may turn it on again.
    if (!active && !job.task!.canManage) {
      const { action } = await AlertDialog.show({
        title: t("job.pause_title", { title: job.title }), description: t("job.pause_body"),
        actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "pause", label: t("job.pause") }],
      });
      if (action !== "pause") return false;
    }
    const status = active ? "active" : "paused";
    patch(job.id, (current) => ({ ...current, state: active ? "idle" : "paused", task: current.task && { ...current.task, status } }));
    return change(job, { status });
  }

  /** Whether it is gone. Its conversation and its task go together. */
  async function remove(job: Job) {
    const { action } = await AlertDialog.show({
      title: t("job.delete_title", { title: job.title }), description: t(job.task ? "job.delete_task" : "job.delete_body"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "delete", label: t("job.delete"), role: "destructive" }],
    });
    return action === "delete" && save(job, "DELETE", `jobs/${job.id}`);
  }

  /** Sends the result that a run of its task kept once more. Gives what the member should know, or null when it arrived. */
  async function resend(job: Job, run: string) {
    const response = await teamPath(`reminders/${job.task!.id}/runs/${run}/resend`).then((path) => api(path, { method: "POST" })).catch(() => null);
    const sent = response?.ok ? await response.json().catch(() => null) as Resent | null : null;
    // Without an answer nobody knows whether it was sent.
    const status = response && !response.ok ? "failed" : sent?.status ?? "unknown";
    Haptics.notification(status === "delivered" ? "success" : status === "failed" ? "error" : "warning");
    await load();
    return status === "delivered" ? null : t(RESENT[status]);
  }

  whileOpen(REFRESH_MS, () => void load(), notifies);
  cleanup(() => { closed = true; });

  return { list, failed, unsaved, all, find, load, read, change, setActive, remove, resend };
}

export type Jobs = ReturnType<typeof createJobs>;

/** Why the server did not take a change to a task, and what the member can do. */
export async function refusalText(response: Response | null) {
  const { error = "" } = await response?.json().catch(() => null) as { error?: string } | null ?? {};
  if (error.startsWith("slack_channel_")) return t("where.refused");
  if (error === "slack_member_unavailable") return t("where.no_member");
  if (error === "slack_missing_scope") return t("where.no_scope");
  return t(error === "slack_unavailable" ? "where.no_answer" : "common.save_failed");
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
export const dayName = (day: number, weekday: "long" | "short" | "narrow" = "long") =>
  new Intl.DateTimeFormat(language(), { weekday, timeZone: "UTC" }).format(new Date(Date.UTC(2024, 0, day)));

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

const APPS = { slack: "Slack", teams: "Teams", whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage" };
const appOf = (name: string) => APPS[name as keyof typeof APPS] as string | undefined;

/** Where a task's results go. Empty for the job's own conversation. */
export function placeText(task: JobTask) {
  if (task.channel === "web") return "";
  return task.room ? `#${task.room}` : APPS[task.channel];
}

export const taskText = (task: JobTask) => [scheduleText(task.schedule), placeText(task)].filter(Boolean).join(t("common.comma"));

/** Only the member sees a job, unless its task belongs to the team. */
export const isPrivate = (job: Job) => !job.from && job.task?.visibility !== "org";

/** What a row of the home page says under the job's name, and whether it waits for the member. */
export function stateText(job: Job): { text: string; calls: boolean } {
  if (job.state === "asks") return { text: t("job.asks"), calls: true };
  if (job.state === "ready") return { text: t("job.ready"), calls: true };
  if (job.state === "working") return { text: t("job.working"), calls: false };
  if (job.state === "failed") return { text: t("job.failed"), calls: true };
  if (job.state === "paused") return { text: t("job.paused"), calls: false };
  return { text: job.task ? taskText(job.task) : job.reply ?? t("job.done"), calls: false };
}

/** Why a run brought no result, by the server's code (docs/scheduled-tasks.md). */
function problemText(code: string, channel: JobTask["channel"]) {
  // The code of a problem with an app starts with the app's name.
  const named = appOf(code.split("_")[0]!);
  const app = named ?? appOf(channel) ?? "";
  switch (code) {
    case "missed": return t("run.missed");
    case "channel_not_connected": case "whatsapp_not_linked": case "telegram_not_linked": case "imessage_not_linked": return t("run.link", { app });
    case "slack_task_audience_unavailable": case "teams_recipient_unavailable": return t("run.room", { app });
    case "whatsapp_window_closed": return t("run.window");
    case "credits_exhausted": return t("run.credits");
    case "approval_required": return t("run.approval");
    default: return named ? t("run.unsent", { app }) : t("run.failed");
  }
}

/** Why the job's last run brought no result, or where it asks the member. */
export const runText = ({ problem }: JobResult, channel: JobTask["channel"]) =>
  problem ? problemText(problem.code, channel) : channel === "web" ? t("run.asks_chat") : t("decision.elsewhere", { app: APPS[channel] });

/** What a notification says about a job that waits for the member. */
export const newsText = (job: Job): News =>
  job.news ?? { title: job.title, body: job.task && job.problem !== null ? problemText(job.problem, job.task.channel) : stateText(job).text };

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
