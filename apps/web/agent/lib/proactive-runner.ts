import { billingEnabled, db } from "@waka/db";
import { wallClock } from "@waka/db/reminder-schedule";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isLocale, LANGUAGE_NAMES } from "../../lib/locale";
import {
  chatInstalledAt, claimRoutine, dueRoutines, markRoutineDelivered, markRoutineStarted, pauseQuietRoutines, plannedAt, planRoutines, quietDecision, routineTeam,
  type RoutineKind, type RoutineState, type RoutineTeam,
} from "../../lib/proactive-updates";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { runBoundedTurn } from "./bounded-turn";
import { PROACTIVE_PROMPTS } from "./proactive-prompts";
import { webLookup } from "./proactive-web";
import { SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { slackRoutineChat } from "./slack-routine";
import type { SlackWebhookConnection } from "./slack-webhook";
import { fetchSlackDirectory } from "./team-directory";
import { hasTeamTasks, messageId, teamContext, teamLookup, type Person, type Room, type RoutineChat } from "./team-lookup";
import { markTeamsPlaceChecked, nextTeamsPlaces, SLACK_PLACE } from "./teams-history";
import { OPEN_MS, teamsRoutineChat, teamsRoutineLink, type TeamsLink } from "./teams-routine";

/** Routines run per tick, and at once. A tick has to finish within one function invocation. */
const TICK_LIMIT = 20;
const TICK_PARALLEL = 10;
const MAX_DELAY_MS = 60 * 60 * 1_000;
/** Two waves of runs and the lookups around them have to fit in 300 seconds. */
const TURN_TIMEOUT_MS = 120_000;
const SEND_TIMEOUT_MS = 15_000;
/** A check-in sends one message, to a channel or an admin. A discovery sends at most one channel post and five DMs. */
const TURN_LIMITS = { heartbeat: { steps: 20, costUsd: 0.4 }, workflow_discovery: { steps: 24, costUsd: 0.8 } };
const MAX_TEAMMATES = 5;
const message = z.string().trim().min(1).max(1_500);

/** Why a run ended as it did. A closed list: the model's own words can repeat a message, so they are not recorded. */
const REASONS = ["sent", "nothing_new", "resolved", "being_handled", "could_not_read", "not_sure"] as const;
const DAY_MS = 24 * 60 * 60 * 1_000;

export type RoutineOutcome = "delivered" | "silent" | "failed" | "no_activity" | "quiet" | "paused" | "no_channel" | "nothing_to_read" | "no_credits";

/** A proactive message never pings a whole channel, whatever the model or a message it read says. */
export function withoutBroadcast(text: string) {
  return text.replace(/<!(?:channel|here|everyone|subteam\^[A-Z0-9]+)(?:\|[^>]*)?>/gi, "").replace(/@(channel|here|everyone)\b/gi, "$1");
}

/** The admin who connected the chat app, or else the first admin Waka can message there. */
async function adminRecipient(team: RoutineTeam, chat: RoutineChat) {
  const admins = await db.query.member.findMany({
    where: { organizationId: team.id, role: "admin" }, orderBy: { createdAt: "asc" }, limit: 10,
    columns: { id: true, userId: true }, with: { user: { columns: { email: true } } },
  });
  admins.sort((a, b) => Number(b.userId === chat.installerId) - Number(a.userId === chat.installerId));
  return chat.admin(admins.map(({ id, user }) => ({ memberId: id, email: user.email })));
}

type Delivery = { to: "channel" | "dm" };

/**
 * The tools that deliver, with their limits. A slot is taken before the send: a send the chat app never confirmed may
 * have arrived, so it counts too.
 */
function deliveryTools(kind: RoutineKind, team: RoutineTeam, chat: RoutineChat, lookup: ReturnType<typeof teamLookup>) {
  const routine = team.proactiveRoutines.find(row => row.kind === kind);
  const delivered: Delivery[] = [];
  const recipients = new Set<string>();
  let channelPosts = 0, adminMessages = 0;
  const failed = { ok: false, error: "Delivery could not be confirmed. Do not send it again." };

  /** One unasked message per channel and day, from both routines together. */
  async function wroteToday(channelId: string) {
    const last = await chat.lastPostAt(channelId);
    const day = (at: Date) => { const { year, month, day } = wallClock(at, team.timeZone); return [year, month, day].join("-"); };
    return !!last && day(last) === day(new Date());
  }

  async function send(target: { room: Room } | { person: Person }, text: string, threadTs?: string) {
    try {
      const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
      const to = "person" in target ? target.person : undefined;
      const channelId = "person" in target ? await chat.openDm(target.person.id, signal) : target.room.id;
      // Scheduled turns always start with a row. If it disappeared, the team may have been deleted.
      if (routine) {
        const current = await db.query.proactiveRoutineState.findFirst({ where: { id: routine.id }, columns: { status: true } });
        if (current?.status !== "active") return { ok: false, error: "The routine was paused. Do not send any more messages." };
      }
      const ts = await chat.post({ channelId, threadTs, dm: !!to }, withoutBroadcast(text), signal);
      delivered.push({ to: to ? "dm" : "channel" });
      if (ts) await chat.remember(channelId, threadTs ?? ts, { kind, text, to }).catch(() => console.warn("Could not remember a proactive post"));
      return { ok: true };
    } catch {
      return failed;
    }
  }

  const postToChannel = tool({
    description: "Post one message in a public channel Setall has joined, or in one of its threads. Everyone in the channel can read it.",
    inputSchema: z.object({
      channel: z.string().max(100).describe("Channel ID or name."), text: message,
      threadTs: messageId.optional()
        .describe("Reply in the thread of this message. Set it whenever the post is about something people wrote. Read the thread with read_channel first, also when it has no replies yet."),
    }),
    async execute({ channel, text, threadTs }) {
      const known = await lookup.internalChannel(channel);
      if (!known) return { ok: false, error: "That channel is not available. Use a channel from list_channels." };
      if (threadTs && !lookup.threads.has(`${known.id}:${threadTs}`)) {
        return { ok: false, error: "Read that thread first, with read_channel and the ts of its first message. A thread you cannot read to the end is not one to reply in." };
      }
      if (threadTs && await chat.paused(known.id, threadTs)) {
        return { ok: false, error: "Someone paused Setall in that thread. Do not write about it, there or anywhere else." };
      }
      if (channelPosts + adminMessages >= 1) return { ok: false, error: "The channel message for this run is already used." };
      channelPosts++;
      const room = await wroteToday(known.id) ? "used" : await lookup.recheckChannel(known.id);
      if (!room || room === "used") {
        channelPosts--;
        return { ok: false, error: room ? "Setall already wrote in this channel today without being asked. Do not write there again today." : "That channel is no longer available." };
      }
      return send({ room }, text, threadTs);
    },
  });
  const messageAdmin = tool({
    description: "Send the check-in to a team admin in a DM, for something the whole channel does not need to see.",
    inputSchema: z.object({ text: message }),
    async execute({ text }) {
      if (channelPosts + adminMessages >= 1) return { ok: false, error: "The check-in for this run is already sent." };
      adminMessages++;
      const recipient = await adminRecipient(team, chat);
      if (!recipient) {
        adminMessages--;
        return { ok: false, error: "No admin of this team has an account here that Setall can message." };
      }
      return send({ person: recipient }, text);
    },
  });
  const messageTeammate = tool({
    description: `Send a DM about their own repeated work to one teammate whose messages you read. At most ${MAX_TEAMMATES} teammates, one message each.`,
    inputSchema: z.object({ userId: z.string().max(100), text: message }),
    async execute({ userId, text }) {
      if (!lookup.people.has(userId)) return { ok: false, error: "Message only teammates whose messages you have read in this run." };
      if (recipients.has(userId)) return { ok: false, error: "This teammate already has a message from this run." };
      if (recipients.size >= MAX_TEAMMATES) return { ok: false, error: "All teammate messages for this run are used." };
      recipients.add(userId);
      const person = await chat.teammate(userId).catch(() => null);
      if (!person) {
        recipients.delete(userId);
        return { ok: false, error: "This person is not a full member of the workspace." };
      }
      if (person === "stopped") {
        recipients.delete(userId);
        return { ok: false, error: "This person asked Setall not to write to them." };
      }
      return send({ person }, text);
    },
  });
  let reason: (typeof REASONS)[number] | undefined;
  const noAction = tool({
    description: "End the run without a message, or after the messages you sent.",
    inputSchema: z.object({
      reason: z.string().max(300),
      category: z.enum(REASONS).describe("The main reason. sent: you sent a message. nothing_new: nobody wrote about anything open. " +
        "resolved: what you found is answered or done. being_handled: someone is on it. could_not_read: you could not read what you needed. " +
        "not_sure: something may be open, but not clearly enough to write."),
    }),
    execute({ category }) {
      reason = category;
      return { ok: true };
    },
  });
  const tools: ToolSet = kind === "heartbeat"
    ? { post_to_channel: postToChannel, message_admin: messageAdmin, no_action: noAction }
    : { message_teammate: messageTeammate, post_to_channel: postToChannel, no_action: noAction };
  return { tools, delivered, reason: () => reason };
}

/** A run cannot read DMs, so it needs its own earlier messages to know what it already raised. */
function earlierPosts(kind: RoutineKind, posts: Awaited<ReturnType<RoutineChat["recentPosts"]>>) {
  if (!posts.length) return;
  const again = kind === "heartbeat" ? "Do not raise a matter again unless something new has happened since, such as another failed run."
    : "Do not propose the same work again, to the same person or anyone else.";
  return `Messages you already sent on your own, newest first. People may have answered where you cannot see it. ${again}\n` +
    posts.map(({ at, to, text }) => JSON.stringify({ sent: at.toISOString(), to: to ? `DM to ${to}` : "channel", text })).join("\n");
}

function runPrompt(kind: RoutineKind, team: RoutineTeam, chat: RoutineChat, context: string, posts: Awaited<ReturnType<RoutineChat["recentPosts"]>>, now: Date) {
  const language = isLocale(team.replyLanguage) ? `Write every message in ${LANGUAGE_NAMES[team.replyLanguage]}.`
    : "Write in the language the recipients use in the messages you read.";
  const since = kind === "heartbeat" && team.proactiveRoutines.find(row => row.kind === kind)?.lastRunAt;
  return [
    `Team: ${team.name}`, chat.about,
    `Now: ${now.toISOString()} (team time zone ${team.timeZone})`,
    since && `Previous check-in run: ${since.toISOString()}.`,
    // Saved Slack messages go back 24 hours. On a Monday that leaves out Friday afternoon.
    since && now.getTime() - since.getTime() > DAY_MS && "That is more than 24 hours ago. When a channel says that it shows only saved messages, " +
      "read the time before them with beforeTs, in the channel that matters most first. Do not take an unread stretch for a quiet one.",
    // One day of saved messages cannot show work that repeats on different days.
    kind === "workflow_discovery" && "When a channel says that it shows only saved messages, you see one day of it at most. That cannot show a rhythm: " +
      "read further back with beforeTs, first in the channel that looks most like repeated work.",
    earlierPosts(kind, posts), language, context,
  ].filter(Boolean).join("\n\n");
}

/** One model turn for a routine that is due. The caller has claimed the run. */
export async function runRoutineTurn(kind: RoutineKind, team: RoutineTeam, chat: RoutineChat, onStart?: () => Promise<void>, now = new Date()) {
  const lookup = teamLookup(team.id, chat);
  const delivery = deliveryTools(kind, team, chat, lookup);
  const limits = TURN_LIMITS[kind];
  let steps = 0, costUsd = 0;
  let result: Awaited<ReturnType<typeof runBoundedTurn>> | "failed";
  try {
    result = await runBoundedTurn({
      organizationId: team.id, instructions: PROACTIVE_PROMPTS[kind], prompt: runPrompt(kind, team, chat, await teamContext(team), await chat.recentPosts(kind), now),
      tools: { ...lookup.tools, ...lookup.taskTools, ...(kind === "heartbeat" && webLookup(lookup.read)), ...delivery.tools }, finalTools: ["no_action"],
      maxSteps: limits.steps, maxCostUsd: limits.costUsd, timeoutMs: TURN_TIMEOUT_MS, onStart,
      onStep(cost) {
        steps++;
        costUsd += cost;
      },
    });
  } catch (error) {
    // Anything already delivered stays delivered. The run is not repeated.
    console.warn("Proactive run stopped", { kind, error: error instanceof Error ? error.name : typeof error });
    result = "failed";
  }
  const outcome: RoutineOutcome = delivery.delivered.length ? "delivered"
    : result === "completed" ? "silent" : result === "failed" ? "failed" : "no_credits";
  const seen = { steps, cost_micros: Math.round(costUsd * 1_000_000), end_reason: delivery.reason() ?? (result === "completed" ? "unstated" : undefined), ...lookup.counts() };
  return { outcome, delivered: delivery.delivered, seen };
}

async function slackMemberCount(connection: SlackWebhookConnection) {
  const directory = await fetchSlackDirectory(connection.botToken, connection.slackTeamId, AbortSignal.timeout(SLACK_VERIFICATION_MS)).catch(() => null);
  return directory?.status === "ok" ? directory.users.length : null;
}

/**
 * The first place that can be opened. One that cannot, such as a Teams team Waka has left, counts as visited: otherwise
 * it would stay the next one and block the others.
 */
async function openPlace(kind: RoutineKind, team: RoutineTeam, teams: TeamsLink, connection: SlackWebhookConnection | null) {
  const signal = AbortSignal.timeout(OPEN_MS);
  for (const place of await nextTeamsPlaces(teams, kind, !!connection)) {
    if (place === SLACK_PLACE) return { chat: slackRoutineChat(team, connection!), place };
    // Out of time: the teams not tried yet keep their turn.
    if (signal.aborted) continue;
    const chat = await teamsRoutineChat(team, teams, place, signal).catch(() => null);
    if (chat) return { chat, place };
    await markTeamsPlaceChecked(teams, place, kind);
  }
  return null;
}

/**
 * Whether a run could find anything. Both routines look at what people write in channels, and Heartbeat also at the
 * latest runs of team tasks. A channel list that cannot be loaded is not an empty one.
 */
async function hasSomethingToRead(kind: RoutineKind, organizationId: string, chat: RoutineChat) {
  const channels = await chat.list().catch(() => null);
  return !channels || channels.length > 0 || (kind === "heartbeat" && await hasTeamTasks(organizationId));
}

export async function runDueRoutine(row: RoutineState, now = new Date()): Promise<RoutineOutcome | null> {
  const team = await routineTeam(row.organizationId);
  if (!team || !await claimRoutine(row, plannedAt(row.kind, row, team, now))) return null;
  if (row.nextEligibleAt && now.getTime() - row.nextEligibleAt.getTime() > MAX_DELAY_MS) return null;
  let delivered: Delivery[] = [], app: RoutineChat["app"] | undefined;
  let seen: Awaited<ReturnType<typeof runRoutineTurn>>["seen"] | undefined;
  const outcome = await (async (): Promise<RoutineOutcome> => {
    const slack = team.slackConnection && await slackConnectionForTeam(team.slackConnection.slackTeamId, true);
    const connection = slack?.organizationId === team.id ? slack : null;
    const teams = await teamsRoutineLink(team);
    if (!connection && !teams) return "no_channel";
    const lastActivityAt = team.lastHumanActivityAt;
    const quiet = await quietDecision({
      now, paid: !billingEnabled() || team.subscriptions.length > 0, installedAt: chatInstalledAt(team)!, lastActivityAt, state: row,
      // Teams does not say how many people an organization has.
      slackMembers: async () => connection && !teams ? slackMemberCount(connection) : null,
    });
    if (quiet === "wait") return "quiet";
    if (quiet !== "run") {
      await pauseQuietRoutines(team.id, quiet, now);
      return "paused";
    }
    if (row.kind === "heartbeat" && (!lastActivityAt || (row.lastRunAt && lastActivityAt <= row.lastRunAt))) return "no_activity";
    // A team can use both apps, but a run stays in one place, and the next one goes to another.
    const opened = teams ? await openPlace(row.kind, team, teams, connection) : connection && { chat: slackRoutineChat(team, connection), place: null };
    if (!opened) return "no_activity";
    const { chat, place } = opened;
    app = chat.app;
    if (!await hasSomethingToRead(row.kind, team.id, chat)) {
      if (teams && place) await markTeamsPlaceChecked(teams, place, row.kind);
      return "nothing_to_read";
    }
    const run = await runRoutineTurn(row.kind, team, chat, async () => {
      await markRoutineStarted(row.id, now, plannedAt(row.kind, { ...row, lastRunAt: now }, team, now));
      if (teams && place) await markTeamsPlaceChecked(teams, place, row.kind);
    }, now);
    ({ delivered, seen } = run);
    if (run.outcome === "delivered") await markRoutineDelivered(row, team.timeZone, now);
    return run.outcome;
  })();
  captureProductEvent("waka_system_routine_run", { orgId: team.id, source: "system", key: `${row.id}:${row.nextEligibleAt?.toISOString()}` }, {
    routine: row.kind, outcome, app,
    channel_posts: delivered.filter(item => item.to === "channel").length, dms: delivered.filter(item => item.to === "dm").length,
    ...seen,
  });
  return outcome;
}

export async function runProactiveTick(now = new Date()): Promise<void> {
  await planRoutines(now);
  const due = await dueRoutines(now, TICK_LIMIT);
  await Promise.all(Array.from({ length: Math.min(TICK_PARALLEL, due.length) }, async () => {
    for (let row = due.shift(); row; row = due.shift()) {
      await runDueRoutine(row, now).catch(error =>
        console.error("Proactive routine failed", { kind: row!.kind, error: error instanceof Error ? error.name : typeof error }));
    }
  }));
}
