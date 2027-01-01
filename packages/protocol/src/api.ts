/** Shared responses for web conversations, scheduled tasks and Slack invitations. */
import type { DocRequestAnswer, DocRequestNames, DocRequestState } from "./doc-access-copy";
import type { NextStepActionSetView } from "./next-step-actions";
import type { News } from "./news";

/**
 * `GET /eve/v1/web`: the member's own conversation with Setall, or with `?conversation={jobId}` the one about a job. With
 * `?watch={messageId}` also whether Setall still works on that message or has handled it.
 */
export type ChatHistory = {
  messages: {
    id: string;
    role: "user" | "assistant";
    /** Only the server's sign-in interaction is eligible for a native sign-in card. */
    metadata?: { at: string; issuedSignIn?: boolean };
    parts: ({ type: "text"; text: string } | { type: "file"; url: string; filename: string })[];
  }[];
  /** An unanswered request displaced by other messages. Its text is included only after the original leaves history. */
  openCard?: { id: string; text?: string; at?: string };
  /** The member's message that Setall works on now, and since when. Not while it waits for an answer. */
  running?: { messageId: string; elapsedMs: number };
  pending?: string[];
  handled?: string[];
};

/**
 * `metadata.job` of a job's first message in `POST /eve/v1/web`, whose `id` is the job's. Without a title, the message's
 * first line names the job. A `quiet` message is the page's own instruction, and history leaves it out.
 */
export type NewJob = { title?: string; service?: string; quiet?: boolean };

/**
 * `GET /api/orgs/{orgId}/jobs`: what Setall does for the member, and what teammates share with them. The latest come first.
 * Archived ones are left out. `?archived=1` returns only those, all of them in `mine`.
 */
export type JobList = { mine: Job[]; team: Job[] };
/**
 * `POST /api/orgs/{orgId}/jobs/search` with `{ q }`: the member's own conversations, also archived ones, whose title or kept
 * messages contain this text of up to 200 characters. At most 30, the latest first. `GET /api/orgs/{orgId}/jobs?q=` answers
 * the same for clients installed before it, and puts the text in the address, which hosts log.
 */
export type JobSearch = { items: JobMatch[] };
export type JobMatch = {
  /** The job's, or `chat` for the member's main chat. */
  id: string;
  /** The main chat has no title of its own, and goes by the name of the product here. */
  title: string;
  /** Plain text around the match in the latest message that has one. Null when only the title does. */
  excerpt: string | null;
  /** When that message was sent, or without one when something last happened in the conversation. */
  at: string;
};
/** Something Setall was given to do: a conversation of its own, a scheduled task, or both. */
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
  /** The teammate who gave it to Setall. Null for the member's own. */
  from: { name: string; image: string | null } | null;
  /** The scheduled task that runs it. */
  task: JobTask | null;
  /** How many scheduled tasks are cancelled when the member deletes it. */
  cancels: number;
  /** How Setall's latest reply in this conversation begins, or null for a task, a card or expired history. */
  reply: string | null;
  /** What Setall last wrote while the conversation waits for the member. */
  news: News | null;
  /** Why the last run failed outside this conversation. Null unless `state` is about that run. */
  problem: string | null;
  /** The member has a conversation about it, which they can rename, pin and archive. Without one there is only the task. */
  conversation?: true;
  /** Since when the member keeps the conversation at the top. The list is not sorted by it. */
  pinnedAt: string | null;
  /** Since when the conversation is archived. Null again once Setall writes there, and while something waits for the member's answer. */
  archivedAt: string | null;
};
/**
 * `PATCH /api/orgs/{orgId}/jobs/{jobId}`, with at least one field: how the member keeps their conversation. It answers with the
 * `Job`. A title is cut to 80 characters. It stays the member's own, so neither the task nor what teammates see changes.
 */
export type JobChange = { title?: string; pinned?: boolean; archived?: boolean };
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
  /** What Setall would write to the first new person. Null when nobody is new. */
  message: string | null;
  /** With `?groups`, smaller public channels and their members. */
  groups?: { id: string; name: string; people: string[] }[];
};
/** A `remindable` person got an invitation at least a day ago, and no reminder since. */
export type SlackPerson = { id: string; name: string; image: string | null; state: "joined" | "invited" | "new"; remindable?: boolean };
/** `POST /api/orgs/{orgId}/channels/slack/people` with `{ "ids": [...] }`. */
export type SlackInvitations = { sent: string[]; failed: string[] };

/*
 * What follows is read by the native client only. Every route checks its answer against the type here, so a change that would
 * break the client fails the type check. An answer may hold more, which the web pages read: those are deployed together with
 * the server. An installed client is not, so a field that it reads stays, here and above, for as long as installed clients read it.
 */

/** An answer on its way to becoming JSON, which writes dates as ISO text. */
export type Sent<Answer> = string extends Answer ? Answer | Date : Answer extends object ? { [Key in keyof Answer]: Sent<Answer[Key]> } : Answer;

/** `GET /api/auth/native-app/methods`: the ways to sign in that this server offers, and the pages the person agrees to. Needs no session. */
export type SignInMethods = { methods: SignInMethod[]; legal: { terms: string | null; privacy: string | null } };
/** What `/native-sign-in?method=` starts at once. */
export type SignInMethod = "slack" | "google" | "apple" | "microsoft" | "aisa" | "email";

/**
 * `GET /api/me/context?user`: the member, their teams, and the team this session works in. With `&goals` and `&activity` also
 * whether the console shows them those pages.
 */
export type MemberContext = {
  orgId: string | null;
  organizations: { id: string; name: string; role: string }[];
  user?: { name: string; image: string | null };
  /** The server can notify the app on an iPhone. */
  push?: true;
  goals?: true;
  activity?: true;
};

/**
 * `POST /api/orgs/{orgId}/reminders/{taskId}/runs/{runId}/resend`: what came of sending the result that a run kept once more.
 * `awaiting_approval` is a draft in Slack, `awaiting_reply` a notice on WhatsApp, and `unknown` may have arrived.
 */
export type Resent = { ok: true; status: "delivered" | "awaiting_approval" | "awaiting_reply" | "failed" | "unknown" };

/** `GET /eve/v1/web/requests`: what waits for the member in their private chats with Setall in other apps. */
export type WaitingRequests = {
  items: {
    key: string;
    /** The run of a scheduled task that asks. It is the last one in its job's results. */
    run?: string;
    platform: "telegram" | "whatsapp" | "imessage" | "slack" | "teams";
    text: string;
    /** Empty when only the request's own card can answer it. */
    options: { id: string; label: string }[];
  }[];
};

/** `POST /api/me/voice`: the words of a recording, empty when there were none. */
export type Transcript = { text: string };

/** `POST /api/me/push-device`: where Apple reaches the app on this phone. */
export type PushDevice = { platform: "ios"; token: string };

/** `PATCH /eve/v1/web/next-step`: what became of a suggested next message in the app. */
export type NextStepUse =
  | { action: "shown" | "dismissed" }
  | { action: "accepted"; method: "keyboard" | "touch" }
  /** `edited`: the member changed it first. */
  | { action: "sent"; edited: boolean };

/** Which surface displayed or clicked a next-step button on a shared web conversation. */
export type NextStepClient = "web" | "app";

/** `POST /eve/v1/web/next-step`: a suggested next message and 0–3 clickable follow-up buttons. */
export type NextStepReply = { suggestion: string | null; actionSet?: NextStepActionSetView | null };

/** `GET /eve/v1/web/next-step`: the active or settled-schedule action buttons for a conversation. */
export type NextStepStateReply = { actionSet: NextStepActionSetView | null };

/** `POST /eve/v1/web/next-step/shown`: records the first visible render of an open button set. */
export type NextStepShownRequest = { token: string; conversation?: string; client?: NextStepClient };

/** `POST /eve/v1/web/next-step/action`: claims and dispatches one clicked button. */
export type NextStepActionRequest = { token: string; index: number; conversation?: string; client?: NextStepClient };

/** `POST /eve/v1/web/next-step/action` (202): the dispatched message and updated button state. */
export type NextStepActionReply = { status: "dispatched"; messageId: string; text: string; actionSet: NextStepActionSetView | null };

/**
 * `POST /api/orgs/{orgId}/reminders`: the new task. With `platform: "slack"` it writes to the member's own Slack DM, and to a
 * channel with a `channelId`. A `firstResult` in Markdown goes to that DM at once, and `firstResultSent` says whether it did.
 */
export type NewTask = { reminder: Task; firstResultSent?: boolean };

/**
 * `GET /api/orgs/{orgId}/reminders`: the scheduled tasks that the member can see, the newest first. `PATCH …/{id}` with a `schedule`
 * or a `status` changes one, and `DELETE …/{id}` ends it for good.
 */
export type TaskList = {
  items: ScheduledTask[];
  /** Older finished tasks were left out. */
  hasMore: boolean;
  /** Where a new task can send its results. The team's Slack connection says whether Slack can have them too. */
  targets: { platform: "web" | "whatsapp" | "telegram" | "imessage" }[];
  /** With `?from=` and `?to=`, at most eight days apart: when each active task runs in that time. */
  upcoming?: { id: string; at: string[] }[];
};
export type ScheduledTask = Task & {
  /** What Setall does each time. */
  instruction: string;
  /** Where the times of its schedule count. */
  timeZone: string;
  channel: JobTask["channel"];
  /** Null for the creator's own WhatsApp chat. */
  chatId: string | null;
  chatType: string | null;
  mine: boolean;
  /** Null for a task made in a chat by someone Setall does not know. */
  createdBy: { id: string; name: string; image: string | null } | null;
  createdAt: string;
  nextRunAt: string | null;
  /** Its latest runs, the last one first. */
  runs: { id: string; status: string; reason: string | null; trigger: "schedule" | "manual"; runAt: string }[];
};
/** `POST /api/orgs/{orgId}/reminders/{taskId}/run`. `reused` is a run that was asked for in the last minute. */
export type TaskRunStarted = { ok: true; occurrenceId: string; reused: boolean; status: string };

/**
 * `GET /api/orgs/{orgId}/event-triggers`: the automations that start when something happens, as far as the member can see them. `PATCH
 * …/handlers/{id}` with a `status` pauses one or turns it on again, and `DELETE …/handlers/{id}` ends it for good.
 */
export type EventList = { items: EventAutomation[] };
export type EventAutomation = {
  id: string;
  title: string;
  /** What Setall does each time. */
  instruction: string;
  /** Which events it is for, in the words of whoever made it. */
  filterDescription: string | null;
  status: "active" | "paused";
  /** Null once the person has left Setall. */
  createdBy: ScheduledTask["createdBy"];
  createdAt: string;
  /** Its creator and admins. Nobody else may pause it. */
  canManage: boolean;
  /** `slack_dm` is the creator's own chat there, and `chat` a conversation in the app `deliveryPlatform`, one of `JobTask["channel"]`. */
  deliveryChannel: "web" | "slack_dm" | "chat";
  deliveryPlatform: string | null;
  lastRunAt: string | null;
  /** Its last run that has ended: `completed`, `failed` or, without anything to do for Setall, `skipped`. */
  lastRun: { status: string } | null;
  /** Why its last run failed. */
  lastError: string | null;
  source: EventSource;
};
/** What starts it. */
export type EventSource = {
  name: string;
  kind: "webhook" | "slack_channel" | "teams_channel" | "app";
  /** Without one, a source in Slack is every channel that Setall can read. */
  slackChannelId: string | null;
  /** The kind of event in an app. `web.page_changed` is a page that Setall reads every so often, with `{ url, everyMinutes }`. */
  appTriggerId: string | null;
  appTriggerConfig: Record<string, unknown> | null;
  /** The account that an app is read with. Null when it is gone. */
  connectionId: string | null;
  /** The app sends no events until the automation is turned on again. */
  missingSubscription: boolean;
  lastEventAt: string | null;
  /** When Setall last read the page. */
  lastCheckAt: string | null;
  /** Why no events come. */
  lastError: string | null;
};

/** `GET /api/orgs/{orgId}/activity`: what waits for the member. `PATCH` there with `{ id, change }` puts one away for them alone. */
export type Waiting = { waiting: WaitingItem[]; openRequests?: number };
export type WaitingItem = {
  id: string;
  /** `run` is a run of the member's own task that did not finish. */
  kind: "approval" | "question" | "run";
  source: "slack" | "teams" | "whatsapp" | "telegram" | "imessage" | "email" | "web" | "goal" | "task";
  /** The first line of the approval, the goal's title or the task's. */
  title: string;
  at: string | null;
  /** Where it is handled: a link to another app, or a path on this server. */
  url: string | null;
  href: string | null;
  room: string | null;
  /** What the goal asks. */
  question: string | null;
  run: { status: string; taskOutcome: string | null; reason: string | null } | null;
};
export type WaitingChange = "seen" | "dismiss" | "remove" | "undo";
/** `GET /api/orgs/{orgId}/activity/requests`: who asked to open a doc that the member may share. `POST /eve/v1/doc-access/decision` answers one. */
export type DocRequests = { received: { docId: string; memberId: string; title: string; name: string | null; state: string; at: string }[] };

/** `GET /api/orgs/{orgId}/goals`: the member's goals, and those shared with them. */
export type GoalList = { goals: Goal[] };
export type Goal = {
  id: string;
  title: string;
  state: "active" | "waiting" | "paused" | "done" | "stopped";
  mine: boolean;
  owner: { name: string };
  steps: { done: number; total: number };
  /** What it waits for. */
  waitingFor?: string | null;
  nextCheckAt: string | null;
  endedAt: string | null;
};

/** `GET /api/orgs/{orgId}/docs`: the docs the member can open, whose title has `query`. More of them follow from `nextOffset`. */
export type DocList = { items: (Doc & { creatorName: string | null })[]; nextOffset: number | null; total: number };
/**
 * `GET /api/orgs/{orgId}/workspace-files?space={team|personal}&path=workspace/…`: one part of a folder of the team's files, or of those
 * that only the member sees. The next part follows from `next`, and a part may be empty before the last one. Without storage nothing
 * is `available`. `GET …/workspace-files/download` with the path of a file returns its bytes.
 */
export type WorkspaceListing = { available: boolean; entries: WorkspaceEntry[]; next: string | null };
/** `path` is where a file is under the open folder, when its name alone does not say so. */
export type WorkspaceEntry = { name: string; path?: string; kind: "directory" | "file"; size: number | null; updatedAt: string | null };
/** `GET /api/docs/{docId}` */
export type Doc = { id: string; title: string; kind: "doc" | "site"; version: { createdAt: string } | null };
/**
 * `GET /eve/v1/doc-access/decision?doc={docId}&member={memberId}`: a teammate's request to open a doc, for whoever may share it, and
 * 404 for anyone else. `POST` there with `{ docId, memberId, decision }`, where `decision` is `allow` or `decline`, answers it.
 */
export type DocRequest = DocRequestNames & { state: DocRequestState };
/** What came of that answer. */
export type DocRequestReply = { state: DocRequestAnswer };

/**
 * `GET /api/orgs/{orgId}/skills`: the team's own skills, and those that come with Setall. `shadowed` says that Setall uses a team skill of
 * the same name instead.
 */
export type SkillList = {
  skills: { name: string; description: string; enabled: boolean }[];
  managed: { name: string; description: string; enabled: boolean; shadowed: boolean }[];
};
/** `GET /api/orgs/{orgId}/members` */
export type MemberList = { members: { id: string; userId: string; role: string; createdAt: string; user: { name: string; email: string; image: string | null } }[] };

/** `GET /api/orgs/{orgId}/invite-link`, and `POST` for a new one: what follows `/join/`, null while there is no link. For admins. */
export type InviteLink = { token: string | null };

/** `GET /api/orgs/{orgId}/channels/slack`: the team's Slack connection. */
export type SlackStatus = {
  configured: boolean;
  connected: boolean;
  workspaceName: string | null;
  connectedAt: string | null;
  canManage: boolean;
  /** Where an admin connects the workspace, a path on this server. */
  installUrl: string | null;
  openUrl: string | null;
};

/** `GET /api/orgs/{orgId}/channels/teams`: the team's Microsoft Teams connection. */
export type TeamsStatus = {
  configured: boolean;
  /** An admin has signed in to Microsoft. */
  connected: boolean;
  /** Teams has reported the installed app. */
  installed: boolean;
  canManage: boolean;
  chatUrl: string | null;
};

/** `GET /api/orgs/{orgId}/channels/whatsapp`: the member's own WhatsApp link. */
export type WhatsappLinkStatus = {
  available: boolean;
  linked: boolean;
  /** Whether only numbers from some countries can chat with AI, by Meta's terms. */
  regionRestricted: boolean;
  /** False for a linked number that cannot. */
  aiChatAvailable: boolean | null;
  /** ISO codes of the countries WhatsApp delivers none of our messages to now. For a linked member, their own number's country at most. */
  blockedCountries: string[];
  openUrl: string | null;
  /** When the open link expires. A link issued on another screen changes it. */
  pendingUntil: string | null;
};
/** `POST /api/orgs/{orgId}/channels/whatsapp`: a link that opens the chat with a code typed in, and the same link as a QR code. */
export type WhatsappLink = { link: string; qrImage: string; expiresAt: string };

/** `GET /api/orgs/{orgId}/connectors`: the services Setall can work in. */
export type ConnectorCatalog = {
  runtime: "ready" | "unconfigured";
  canManage: boolean;
  /** In the order to show them. */
  categories: { id: string; displayName: string; count: number }[];
  /** The most used first. */
  services: ConnectorService[];
};
export type ConnectorCounts = { active: number; reconnecting: number; expired: number };
export type ConnectorService = {
  service: string;
  displayName: string;
  iconUrl: string | null;
  description: string | null;
  searchAliases: string[];
  categoryIds: string[];
  /** All of them, then the same by who can use the account. */
  accounts: ConnectorCounts & Record<ConnectorAccount["accessScope"], ConnectorCounts>;
};
/** `GET /api/orgs/{orgId}/connectors/{service}/accounts`: how to connect a service, and the accounts the member can use. */
export type ConnectorDetail = {
  canManage: boolean;
  accounts: ConnectorAccount[];
  service: {
    displayName: string;
    modes: (ConnectorMethod | "setup_required" | "unavailable")[];
    apiKeyLabel: string | null;
    apiKeyDescription: string | null;
    apiKeyFields: ConnectorField[];
    customFields: ConnectorField[];
  };
};
export type ConnectorMethod = "oauth" | "api_key" | "custom";
export type ConnectorField = { key: string; label: string | null; required: boolean; secret: boolean; description: string | null };
export type ConnectorAccount = {
  id: string;
  label: string;
  accessScope: "personal" | "team" | "department" | "shared";
  /** The owner, when a teammate shares the account. */
  sharedBy: { name: string } | null;
  canManage: boolean;
  status: "active" | "reconnecting" | "expired";
  /** Null once that person's account is gone. */
  addedBy: { id: string; name: string } | null;
  addedAt: string;
};
/** `POST /api/orgs/{orgId}/connectors/{service}/oauth`: the sign-in to open in the browser. */
export type ConnectorSignIn = { authorizationUrl: string; connectionId: string };

/** `GET /api/orgs/{orgId}/mcp-servers`: the team's own MCP servers. An admin adds one with `POST { name, url }` and takes one away with `DELETE …/{id}`. */
export type McpServerList = { canManage: boolean; servers: { id: string; name: string; url: string; enabled: boolean; auth: { type: string; authorized?: boolean } }[] };
/** `GET /api/orgs/{orgId}/custom-apis`: the APIs the team described to Setall. */
export type CustomApiList = { canManage: boolean; apis: { id: string; name: string; baseUrl: string }[] };
/**
 * `GET /api/orgs/{orgId}/browser-sign-ins`: the websites Setall stays signed in to for the member. `DELETE …/{id}` signs it out of one.
 * `offered` says that an admin may let Setall use websites here, and `available` that one has.
 */
export type SignedInSites = { offered: boolean; available: boolean; signIns: { id: string; site: string; lastUsedAt: string }[] };

/** `GET /api/orgs/{orgId}/setup`: what the team has done to get Setall working. Reading it adds the free credits that a step has just earned. */
export type SetupState = {
  /** The chat apps that this server offers, and those the team or the member has connected. */
  apps?: string[];
  linked?: string[];
  /** The member can use a connected account, a custom API or an MCP server. */
  tools: boolean;
  /** The team has another member. */
  teammates: boolean;
  /** What brings the team free credits, in whole credits: `team` a teammate who joins. `unlockedAt` is null until it has. Null without the offer. */
  rewards: { stage: string; credits: number; unlockedAt: string | null }[] | null;
};

/** `GET /api/orgs/{orgId}/automation-templates`: work to give Setall, in the request's language. `setupPrompt` starts one. */
export type TemplateList = { items: { id: string; title: string; summary: string; suggestedCadence: string; setupPrompt: string; recommendedTools: string[] }[] };

/** `GET /api/me/deletion-preview`: what goes with the member's account, and how `DELETE /api/me` checks that it is them. */
export type AccountDeletion = {
  canDelete: boolean;
  /** Teams that would lose their only admin. */
  blockedOrgs: { id: string; name: string }[];
  billingBlockedOrgs: { id: string; name: string }[];
  /** Teams without anyone else. They are deleted too, and `acknowledgeOrgsToDelete` has to name them. */
  orgsToDelete: { id: string; name: string }[];
  verificationMode: "email_otp" | "password" | "fresh_whatsapp_session" | "fresh_session";
  sessionFresh: boolean;
};
