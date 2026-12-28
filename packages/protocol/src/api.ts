/** Shared responses for web conversations, scheduled tasks and Slack invitations. */
import type { News } from "./news";

/**
 * `GET /eve/v1/web`: the member's own conversation with Waka, or with `?conversation={jobId}` the one about a job. With
 * `?watch={messageId}` also whether Waka still works on that message or has handled it.
 */
export type ChatHistory = {
  messages: {
    id: string;
    role: "user" | "assistant";
    metadata?: { at: string };
    parts: ({ type: "text"; text: string } | { type: "file"; url: string; filename: string })[];
  }[];
  /** The member's message that Waka works on now, and since when. Not while it waits for an answer. */
  running?: { messageId: string; elapsedMs: number };
  pending?: string[];
  handled?: string[];
};

/**
 * `metadata.job` of a job's first message in `POST /eve/v1/web`, whose `id` is the job's. Without a title, the message's
 * first line names the job. A `quiet` message is the page's own instruction, and history leaves it out.
 */
export type NewJob = { title?: string; service?: string; quiet?: boolean };

/** `GET /api/orgs/{orgId}/jobs`: what Waka does for the member, and what teammates share with them. The latest come first. */
export type JobList = { mine: Job[]; team: Job[] };
/** Something Waka was given to do: a conversation of its own, a scheduled task, or both. */
export type Job = {
  /** Also names its conversation: `id` in `POST /eve/v1/web`, and `?conversation=` in that route's other methods. */
  id: string;
  title: string;
  /** The service it is about, such as `gmail`. */
  service: string | null;
  /** `asks` waits for the member's answer. `ready` holds something new that they have not opened. */
  state: "idle" | "working" | "asks" | "ready" | "failed" | "paused";
  /** When something last happened in it. */
  at: string;
  /** The teammate who gave it to Waka. Null for the member's own. */
  from: { name: string; image: string | null } | null;
  /** The scheduled task that runs it. */
  task: JobTask | null;
  /** How Waka's latest reply in this conversation begins, or null for a task, a card or expired history. */
  reply: string | null;
  /** What Waka last wrote while the conversation waits for the member. */
  news: News | null;
  /** Why the last run failed outside this conversation. Null unless `state` is about that run. */
  problem: string | null;
};
export type JobTask = Pick<Task, "id" | "status" | "visibility" | "canManage" | "schedule"> & {
  channel: "web" | "slack" | "teams" | "whatsapp" | "telegram" | "imessage";
  /** The name of the Slack or Teams channel, without `#`, when known and visible to the member. */
  room: string | null;
};
/** `GET /api/orgs/{orgId}/jobs/{jobId}` */
export type JobDetail = Job & { results: JobResult[] };
/** `text` is Markdown, and empty when the run sent nothing. */
export type JobResult = {
  id: string; at: string; status: string; text: string; files: string[];
  problem?: { code: string; canResend: boolean };
};
type Task = {
  id: string;
  title: string;
  status: string;
  visibility: "personal" | "org";
  canManage: boolean;
  schedule: TaskSchedule | null;
};
/** Wall times in the task's own time zone: `at` is YYYY-MM-DDTHH:MM and `time` is HH:MM. Weekdays run from 1, Monday, to 7. */
export type TaskSchedule = {
  kind: "once" | "weekly" | "monthly" | "interval";
  at?: string;
  time?: string;
  weekdays?: number[];
  dayOfMonth?: number;
  everyMinutes?: number;
};

/** `GET /api/orgs/{orgId}/channels/slack/join`: the workspace's public channels. */
export type SlackChannels = { channels: SlackChannel[]; missingScope: boolean };
export type SlackChannel = { id: string; name: string; isMember: boolean; isExternal: boolean; people: number | null };
/** `POST /api/orgs/{orgId}/channels/slack/join`: what came of each channel, by its ID. */
export type SlackJoin = { joined: string[]; alreadyIn: string[]; failed: { id: string }[]; missingScope: boolean };

/** `GET /api/orgs/{orgId}/channels/slack/people`: the workspace's full members other than the admin who asks. */
export type SlackPeople = {
  people: SlackPerson[];
  /** What Waka would write to the first new person. Null when nobody is new. */
  message: string | null;
  /** With `?groups`, smaller public channels and their members. */
  groups?: { id: string; name: string; people: string[] }[];
};
/** A `remindable` person got an invitation at least a day ago, and no reminder since. */
export type SlackPerson = { id: string; name: string; image: string | null; state: "joined" | "invited" | "new"; remindable?: boolean };
/** `POST /api/orgs/{orgId}/channels/slack/people` with `{ "ids": [...] }`. */
export type SlackInvitations = { sent: string[]; failed: string[] };
