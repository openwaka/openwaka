import { collectScopedMemoryKeys, db, deleteJobConversations, isJobId, jobOfThread, memberPhotoUrl, queuePrivateStorageCleanup, transaction, webThreadId, type Database } from "@waka/db";
import { canManageReminder, isOwnedBy, visibleReminderWhere } from "@waka/db/reminder-management";
import { runInProgress, runNotSent } from "@waka/db/turn-outcome";
import type { Job, JobChange, JobDetail, JobList, JobSearch } from "@waka/protocol/api";
import { z } from "zod";

import { readableSlackSource } from "../../agent/lib/slack-event-access";
import { readTeamsDestination } from "../../agent/lib/teams-scheduled";
import { reasonParts } from "../channel-view";
import { captureProductEvent } from "../analytics/product-server";
import { searchMessages } from "../job-search";
import { jobTitle } from "../job-title";
import {
  archivedSince, conversationPath, conversationState, historyStart, keepJob, mayStillWork, oneLine, readJob, readJobs, readNews, readReplies, shownTitle,
  type JobRecord, type JobTurn,
} from "../jobs";
import { listStoppedRequests, removeStoppedRequest } from "../stopped-requests";
import { clearWaitingApprovals } from "../waiting-approvals";
import { flushPrivateStorageCleanup } from "./blob-runtime";
import type { OrgActor } from "./org-context";
import { cancelReminderForOrg, loadReminderRuns, toReminderView, withRelations, type ReminderRunView } from "./reminders-api";

const UNFINISHED = ["active", "paused"];
/** How many of a task's sent results the app shows, and among how many of its last runs it looks for them. */
const RESULTS_SHOWN = 10;
const RUNS_READ = 50;
const QUERY_CHARS = 200;

const memberIdOf = async ({ organizationId, userId }: OrgActor) =>
  (await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } }))?.id ?? null;

type TaskFilter = NonNullable<NonNullable<Parameters<typeof db.query.reminder.findMany>[0]>["where"]>;

/** Tasks that this member can see. A cancelled one runs nothing any more. */
const visibleTasks = (actor: OrgActor, which: TaskFilter) => db.query.reminder.findMany({
  where: { AND: [visibleReminderWhere(actor), which, { status: { ne: "cancelled" } }] }, with: withRelations(actor.organizationId),
});
type Task = Awaited<ReturnType<typeof visibleTasks>>[number];

/** Something Waka was given to do: the conversation about it, the task that runs it, or both. `tasks` are all that belong to it. */
type Found = { id: string; record: JobRecord | null; task: Task | null; tasks: Task[] };

/** The tasks that go when this job is deleted: the member's own, and without a conversation any that they manage. */
const endingWith = (actor: OrgActor, { record, tasks }: Pick<Found, "record" | "tasks">) =>
  tasks.filter((task) => record ? isOwnedBy(actor, task.createdByUserId) : canManageReminder(actor, task));

/**
 * A task belongs to the job that names it, or else to the one whose conversation gets its results. Any other task is a job
 * of its own. The member's conversation about a teammate's task has that task's ID.
 */
function jobsOf(memberId: string, records: Map<string, JobRecord>, tasks: Task[]): Found[] {
  const named = new Map([...records].map(([id, { taskId }]) => [taskId, id]));
  const owned = new Map<string, Task[]>();
  for (const task of tasks) {
    const here = jobOfThread(task.chat?.channelId);
    const id = named.get(task.id) ?? (here?.memberId === memberId && records.has(here.jobId) ? here.jobId : task.id);
    owned.set(id, [...owned.get(id) ?? [], task]);
  }
  const rank = (task: Task, record: JobRecord) => (task.id === record.taskId ? 2 : 0) + (UNFINISHED.includes(task.status) ? 1 : 0);
  // A task that another job names can still send its results to this conversation, and ends with it.
  const belongs = (id: string, record: JobRecord) => (task: Task) =>
    task.id === id || task.id === record.taskId || task.chat?.channelId === webThreadId(memberId, id);
  return [
    ...[...records].map(([id, record]) => ({
      id, record, tasks: tasks.filter(belongs(id, record)),
      task: owned.get(id)?.sort((a, b) => rank(b, record) - rank(a, record) || b.createdAt.getTime() - a.createdAt.getTime())[0] ?? null,
    })),
    ...[...owned].flatMap(([id, [task]]) => records.has(id) ? [] : [{ id, record: null, task: task!, tasks: [task!] }]),
  ];
}

/** The ID of the Slack or Teams channel that a task sends to. */
const roomIdOf = ({ chat }: Task) =>
  chat?.platform === "slack" ? chat.channelId.split(":")[0] : chat?.platform === "teams" ? readTeamsDestination(chat.channelId)?.room : undefined;

/**
 * The names of these channels, by their ID, as far as this member may know them. Slack's come with the check that the member
 * may read the channel, which keeps its answer for five minutes. Teams' come from the member's own listeners: a name that
 * only somebody else's listener knows can be a private channel's.
 */
async function roomNames({ organizationId }: OrgActor, memberId: string, tasks: Task[]) {
  const names = new Map<string, string>();
  const roomsIn = (platform: "slack" | "teams") => new Set(tasks.flatMap((task) => task.chat?.platform === platform ? roomIdOf(task) ?? [] : []));
  const listeners = roomsIn("teams").size === 0 ? [] : await db.query.eventSource.findMany({
    where: { organizationId, ownerMemberId: memberId, kind: "teams_channel" }, columns: { name: true, teamsChannelId: true },
  });
  for (const { name, teamsChannelId } of listeners) if (teamsChannelId) names.set(teamsChannelId, name);
  await Promise.all([...roomsIn("slack")].map(async (id) => {
    // The check takes anything else, such as a direct message, for the name of a channel to look up.
    if (!/^[CG][A-Z0-9]+$/.test(id)) return;
    const source = await readableSlackSource(organizationId, memberId, id, undefined, { useCache: true }).catch(() => null);
    const name = source?.name.replace(/^#/, "");
    // It gives the ID when Slack did not name the channel.
    if (name && name !== id) names.set(id, name);
  }));
  return names;
}

const endOf = (run: ReminderRunView) => new Date(Date.parse(run.runAt) + (run.durationMs ?? 0)).toISOString();

/** How a run stands for this member. One that stopped to ask waits for the creator of its task, and still runs for everyone else. */
function runState(actor: OrgActor, task: Task, { status, runAt }: ReminderRunView): Job["state"] {
  if (status === "awaiting_continuation") return isOwnedBy(actor, task.createdByUserId) ? "asks" : "working";
  // A run is unknown from its start until its end is confirmed.
  if (runInProgress(status) || (status === "unknown" && mayStillWork(runAt))) return "working";
  return runNotSent(status) ? "failed" : "idle";
}

const titleOf = ({ id, record, task }: Found) => shownTitle(id, record, task);

/** What the app says of Waka's words in these conversations: how a reply begins, for jobs without a task, and what is new where the member is needed. */
async function readWords(memberId: string, found: Found[]) {
  const waiting = found.flatMap((job) => job.record && ["asks", "ready", "failed"].includes(conversationState(job.record)) ? [{ id: job.id, title: titleOf(job), record: job.record }] : []);
  const [replies, news] = await Promise.all([readReplies(memberId, found.flatMap(({ id, task }) => task ? [] : [id])), readNews(memberId, waiting)]);
  return { replies, news };
}

/** Why a run failed, as a code that the app has words for. Empty when nothing is known. */
const problemOf = ({ status, reason }: ReminderRunView) => status === "missed" ? status : reasonParts(reason).code;

function toJob(actor: OrgActor, job: Found, away: ReminderRunView | undefined, names: Map<string, string>, { replies, news }: Awaited<ReturnType<typeof readWords>>): Job {
  const { id, record, task } = job;
  const view = task && toReminderView(actor, task);
  const ran = task && away ? runState(actor, task, away) : null;
  const events: (Pick<Job, "state" | "at"> & Partial<Pick<Job, "news" | "problem">>)[] = [
    ...(task ? [{ state: "idle" as const, at: task.createdAt.toISOString() }] : []),
    ...(record ? [{ state: conversationState(record), at: record.at, news: news.get(id) }] : []),
    ...(away && ran ? [{ state: ran, at: endOf(away), ...(ran === "failed" && { problem: problemOf(away) }) }] : []),
  ].sort((a, b) => a.at.localeCompare(b.at));
  const last = events.at(-1)!;
  const urgent = ["asks", "working", "ready"].flatMap((state) => events.find((event) => event.state === state) ?? [])[0];
  const now: (typeof events)[number] = urgent ?? (task?.status === "paused" ? { ...last, state: "paused", news: null, problem: null } : last);
  return {
    id,
    title: titleOf(job),
    service: record?.service ?? null,
    state: now.state,
    at: last.at,
    // The person who made a team's task may have left.
    from: task && !isOwnedBy(actor, task.createdByUserId) ? { name: task.createdBy?.name ?? "", image: task.createdBy ? memberPhotoUrl(task.createdBy.id, task.createdBy.image) : null } : null,
    task: view && {
      id: view.id, status: view.status, visibility: view.visibility, canManage: view.canManage, schedule: view.schedule,
      channel: view.channel, room: names.get(roomIdOf(task) ?? "") ?? null,
    },
    cancels: endingWith(actor, job).filter(({ status }) => UNFINISHED.includes(status)).length,
    reply: replies.get(id) ?? null,
    news: now.news ?? null,
    problem: now.problem ?? null,
    ...(record && { conversation: true as const }),
    pinnedAt: record?.pinnedAt ?? null,
    // Whatever waits for the member's answer has to be found.
    archivedAt: record && now.state !== "asks" ? archivedSince(record) : null,
  };
}

/** The task's last run, unless it was in the job's own conversation. The record already tells how that one went. */
function runElsewhere(memberId: string, { id, record, task }: Found, { runs, threads }: Awaited<ReturnType<typeof loadReminderRuns>>) {
  const run = task ? runs.get(task.id)?.[0] : undefined;
  return run && !(record && threads.get(run.id) === webThreadId(memberId, id)) ? run : undefined;
}

/** The member's conversations, and the tasks they can see. */
async function findJobs(actor: OrgActor, memberId: string) {
  const records = await readJobs(memberId);
  const named = [...records.values()].flatMap(({ taskId }) => taskId ?? []);
  return jobsOf(memberId, records, await visibleTasks(actor, { OR: [{ status: { in: UNFINISHED } }, { id: { in: named } }] }));
}

async function toJobs(actor: OrgActor, memberId: string, found: Found[]) {
  const tasks = found.flatMap(({ task }) => task ?? []);
  const [runs, names, words] = await Promise.all([loadReminderRuns(tasks, 1), roomNames(actor, memberId, tasks), readWords(memberId, found)]);
  return found.map((job) => toJob(actor, job, runElsewhere(memberId, job, runs), names, words));
}

export async function listJobs(actor: OrgActor, { archived = false } = {}): Promise<JobList> {
  const memberId = await memberIdOf(actor);
  if (!memberId) return { mine: [], team: [] };
  const jobs = (await toJobs(actor, memberId, await findJobs(actor, memberId)))
    .filter(({ archivedAt }) => (archivedAt !== null) === archived).sort((a, b) => b.at.localeCompare(a.at));
  if (archived) return { mine: jobs, team: [] };
  // A conversation about a teammate's task stays with that task for as long as the team has it.
  const shared = ({ from, task }: Job) => from !== null && task?.visibility === "org" && UNFINISHED.includes(task.status);
  return { mine: jobs.filter((job) => !job.from || (job.conversation && !shared(job))), team: jobs.filter(shared) };
}

/** The member's own conversations that contain this text. Null when it is too long. */
export async function searchJobs(actor: OrgActor, text: string): Promise<JobSearch | null> {
  const query = oneLine(text), memberId = await memberIdOf(actor);
  if (query.length > QUERY_CHARS) return null;
  if (!query || !memberId) return { items: [] };
  const conversations = (await findJobs(actor, memberId)).flatMap((job) => job.record ? [{ id: job.id, title: titleOf(job), record: job.record }] : []);
  return { items: await searchMessages(memberId, conversations, query) };
}

/** One job that the member has a conversation about, or a task they can see, with every task that belongs to it. */
async function findJob(actor: OrgActor, jobId: string) {
  const memberId = isJobId(jobId) ? await memberIdOf(actor) : null;
  if (!memberId) return null;
  const record = await readJob(memberId, jobId);
  const tasks = await visibleTasks(actor, { OR: [
    { id: { in: record?.taskId ? [jobId, record.taskId] : [jobId] } },
    { chat: { platform: "web", channelId: webThreadId(memberId, jobId) } },
  ] });
  const job = jobsOf(memberId, new Map(record ? [[jobId, record]] : []), tasks).find(({ id }) => id === jobId);
  return job ? { ...job, memberId, tasks } : null;
}

export async function getJob(actor: OrgActor, jobId: string): Promise<JobDetail | null> {
  const job = await findJob(actor, jobId);
  if (!job) return null;
  const { memberId, task } = job;
  const tasks = task ? [task] : [], threadId = webThreadId(memberId, jobId);
  const [runs, names, words, since] = await Promise.all([
    loadReminderRuns(tasks, RUNS_READ, [], actor.userId), roomNames(actor, memberId, tasks), readWords(memberId, [job]), historyStart(threadId),
  ]);
  // A run ends after its reply is in the conversation, so one that ended before the oldest message there is not in it any more.
  const inHistory = (run: ReminderRunView) => runs.threads.get(run.id) === threadId && since !== null && endOf(run) >= since;
  const last = runElsewhere(memberId, job, runs);
  const state = task && last && runState(actor, task, last);
  const shown = (runs.runs.get(task?.id ?? "") ?? []).filter((run) => run === last && (state === "failed" || state === "asks") ||
    (run.messages.length || run.files.length) && !inHistory(run));
  return {
    ...toJob(actor, job, last, names, words),
    results: shown.slice(0, RESULTS_SHOWN).reverse().map((run) => ({
      id: run.id, at: endOf(run), status: run.status, text: run.messages.join("\n\n"), files: run.files,
      ...(run === last && state === "failed" && { problem: { code: problemOf(run), canResend: Boolean(run.canResend) && canManageReminder(actor, task!) } }),
    })),
  };
}

const jobChange = z.strictObject({
  title: z.string().transform((title) => jobTitle(oneLine(title))).pipe(z.string().min(1)), pinned: z.boolean(), archived: z.boolean(),
}).partial().refine((change) => Object.keys(change).length > 0) satisfies z.ZodType<JobChange>;

/** Rename, pin or archive the member's conversation about a job. A task without one has nothing that the member could keep. `turn` is where they said so. */
export async function changeJob(actor: OrgActor, jobId: string, body: unknown, turn?: JobTurn): Promise<{ ok: true; job: Job } | { ok: false; error: "invalid_input" | "not_found" }> {
  const parsed = jobChange.safeParse(body);
  if (!parsed.success) return { ok: false, error: "invalid_input" };
  const memberId = isJobId(jobId) ? await memberIdOf(actor) : null;
  const found = memberId && await keepJob(memberId, jobId, parsed.data, turn) ? await findJob(actor, jobId) : null;
  if (!found) return { ok: false, error: "not_found" };
  const { title, pinned, archived } = parsed.data;
  for (const change of [title !== undefined && "rename", pinned !== undefined && (pinned ? "pin" : "unpin"), archived !== undefined && (archived ? "archive" : "restore")]) {
    if (change) captureProductEvent("waka_job_changed", { orgId: actor.organizationId, userId: actor.userId, source: actor.source }, { change });
  }
  const [job] = await toJobs(actor, found.memberId, [found]);
  return { ok: true, job: job! };
}

/**
 * What Waka has to know to talk about a job's task: the task, whether its results go to this conversation, and its last run
 * that sent a text. Null for a job without a task, and `gone` when the task it had was cancelled or is no longer visible.
 */
export async function jobTask(actor: OrgActor, jobId: string) {
  const job = await findJob(actor, jobId);
  if (!job?.task) return job?.record?.taskId ? "gone" as const : null;
  const { memberId, task } = job;
  const { runs } = await loadReminderRuns([task], RUNS_READ, [], actor.userId);
  return { task, here: task.chat?.channelId === webThreadId(memberId, jobId), result: runs.get(task.id)?.find(({ messages }) => messages.length) ?? null };
}

/** Task memory belongs to the old chat, so read its keys before moving the tasks to the main chat. */
async function jobTaskMemoryKeys(tx: Database, organizationId: string, memberId: string, threadId: string) {
  const tasks = await tx.query.reminder.findMany({
    where: { organizationId, chat: { organizationId, platform: "web", threadRootId: memberId, channelId: threadId } },
    columns: { id: true, chatId: true },
    with: { chat: { columns: { id: true, platform: true, channelId: true } } },
  });
  const chats = tasks.flatMap(({ chat }) => chat ?? []);
  return collectScopedMemoryKeys({ orgId: organizationId, memberIds: [], slackTeamIds: [], slackChannelIds: [], reminders: tasks, chats });
}

/**
 * Delete the member's conversation about a job, and cancel their own tasks that belong to it. A teammate's task goes on, also
 * when an admin deletes a conversation about it. An admin without one cancels the task itself.
 */
export async function deleteJob(actor: OrgActor, jobId: string): Promise<{ ok: true } | { ok: false; error: "not_found" | "forbidden" }> {
  const job = await findJob(actor, jobId);
  if (!job) return { ok: false, error: "not_found" };
  const { memberId, record } = job, ending = endingWith(actor, job);
  if (!record && !ending.length) return { ok: false, error: "forbidden" };
  // First, so that no run starts in the conversation while it is deleted.
  for (const task of ending) if (UNFINISHED.includes(task.status)) await cancelReminderForOrg(actor, task.id);
  const threadId = webThreadId(memberId, jobId);
  const cleanupIds = await transaction(async (tx) => {
    const memoryKeys = await jobTaskMemoryKeys(tx, actor.organizationId, memberId, threadId);
    await deleteJobConversations(tx, actor.organizationId, memberId, jobId);
    return queuePrivateStorageCleanup(tx, { memoryKeys });
  });
  await flushPrivateStorageCleanup(cleanupIds);
  const owner = { orgId: actor.organizationId, userId: actor.userId }, url = conversationPath(threadId);
  await clearWaitingApprovals({ ...owner, url });
  for (const request of (await listStoppedRequests(owner)).own) if (request.url === url) await removeStoppedRequest(request.key);
  return { ok: true };
}
