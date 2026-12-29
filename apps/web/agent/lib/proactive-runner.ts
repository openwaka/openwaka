import { billingEnabled, db } from "@waka/db";
import { wallClock } from "@waka/db/reminder-schedule";
import { tool, type ToolSet } from "ai";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { slackMessagesStopped } from "../../lib/api/slack-invitations";
import { isLocale, LANGUAGE_NAMES } from "../../lib/locale";
import {
  claimRoutine, dueRoutines, markRoutineDelivered, markRoutineStarted, pauseQuietRoutines, plannedAt, planRoutines, quietDecision, routineTeam,
  type RoutineKind, type RoutineState, type RoutineTeam,
} from "../../lib/proactive-updates";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { runBoundedTurn } from "./bounded-turn";
import { PROACTIVE_PROMPTS } from "./proactive-prompts";
import { webLookup } from "./proactive-web";
import { lastProactivePostAt, recentProactivePosts, rememberProactivePost } from "./slack-proactive-cache";
import { SLACK_VERIFICATION_MS } from "./slack-channel-meta";
import { postSlackChannelMessage } from "./slack-external-review";
import { scheduledSlackMember, type SlackUser } from "./slack-member";
import { slackThreadActivity } from "./slack-thread-cache";
import { requestSlack, type SlackWebhookConnection } from "./slack-webhook";
import { fetchSlackDirectory, slackContact } from "./team-directory";
import { teamContext, teamLookup } from "./team-lookup";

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

export type RoutineOutcome = "delivered" | "silent" | "failed" | "no_activity" | "quiet" | "paused" | "no_channel" | "no_credits";

/** A proactive message never pings a whole channel, whatever the model or a message it read says. */
export function withoutBroadcast(text: string) {
  return text.replace(/<!(?:channel|here|everyone|subteam\^[A-Z0-9]+)(?:\|[^>]*)?>/gi, "").replace(/@(channel|here|everyone)\b/gi, "$1");
}

/** Opens the DM first: its channel ID is what a reply arrives with. */
async function openDm(connection: SlackWebhookConnection, slackUserId: string, signal: AbortSignal) {
  const opened = await requestSlack({ botToken: connection.botToken, signal }, "conversations.open", { users: slackUserId });
  const channelId = (opened.channel as { id?: unknown } | undefined)?.id;
  if (!opened.ok || typeof channelId !== "string" || !/^D[A-Z0-9]+$/.test(channelId)) throw new Error("slack_dm_unavailable");
  return channelId;
}

/** The admin who connected Slack, or else the first admin with an account in the workspace. Never one who asked Waka to stop. */
async function adminRecipient(team: RoutineTeam, connection: SlackWebhookConnection): Promise<string | null> {
  const admins = await db.query.member.findMany({
    where: { organizationId: team.id, role: "admin" }, orderBy: { createdAt: "asc" }, limit: 10,
    columns: { id: true, userId: true }, with: { user: { columns: { email: true } } },
  });
  const installer = team.slackConnection?.createdById;
  admins.sort((a, b) => Number(b.userId === installer) - Number(a.userId === installer));
  const signal = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  for (const admin of admins) {
    const person = await scheduledSlackMember(connection.botToken, connection.slackTeamId, team.id, admin.user.email, undefined, signal).catch(() => undefined);
    if (person?.id === admin.id && !await slackMessagesStopped({ organizationId: team.id, slackTeamId: connection.slackTeamId }, person.slackUserId)) return person.slackUserId;
  }
  return null;
}

type Delivery = { to: "channel" | "dm" };

/**
 * The tools that deliver, with their limits. A slot is taken before the send: a send Slack never confirmed may have
 * arrived, so it counts too.
 */
function deliveryTools(kind: RoutineKind, team: RoutineTeam, connection: SlackWebhookConnection, lookup: ReturnType<typeof teamLookup>) {
  const routine = team.proactiveRoutines.find(row => row.kind === kind);
  const delivered: Delivery[] = [];
  const recipients = new Set<string>();
  let channelPosts = 0, adminMessages = 0;
  const failed = { ok: false, error: "Delivery could not be confirmed. Do not send it again." };

  /** One unasked message per channel and day, from both routines together. */
  async function wroteToday(channelId: string) {
    const last = await lastProactivePostAt(connection.id, channelId);
    const day = (at: Date) => { const { year, month, day } = wallClock(at, team.timeZone); return [year, month, day].join("-"); };
    return !!last && day(last) === day(new Date());
  }

  async function send(to: Delivery["to"], target: string, text: string, threadTs?: string) {
    try {
      const signal = AbortSignal.timeout(SEND_TIMEOUT_MS);
      const channelId = to === "dm" ? await openDm(connection, target, signal) : target;
      // Scheduled turns always start with a row. If it disappeared, the team may have been deleted.
      if (routine) {
        const current = await db.query.proactiveRoutineState.findFirst({ where: { id: routine.id }, columns: { status: true } });
        if (current?.status !== "active") return { ok: false, error: "The routine was paused. Do not send any more messages." };
      }
      const ts = await postSlackChannelMessage(connection.botToken, channelId, withoutBroadcast(text), signal, threadTs);
      delivered.push({ to });
      if (ts) {
        await rememberProactivePost(connection.id, channelId, threadTs ?? ts, { kind, text, to: to === "dm" ? target : undefined })
          .catch(() => console.warn("Could not remember a proactive Slack post"));
      }
      return { ok: true };
    } catch {
      return failed;
    }
  }

  const postToChannel = tool({
    description: "Post one message in a public channel Waka has joined, or in one of its threads. Everyone in the channel can read it.",
    inputSchema: z.object({
      channel: z.string().max(100).describe("Channel ID or name."), text: message,
      threadTs: z.string().regex(/^\d+\.\d+$/).optional()
        .describe("Reply in the thread of this message. Set it whenever the post is about something people wrote. Read the thread with read_channel first, also when it has no replies yet."),
    }),
    async execute({ channel, text, threadTs }) {
      const known = await lookup.internalChannel(channel);
      if (!known) return { ok: false, error: "That channel is not available. Use a channel from list_channels." };
      if (threadTs && !lookup.threads.has(`${known.id}:${threadTs}`)) {
        return { ok: false, error: "Read that thread first, with read_channel and the ts of its first message. A thread you cannot read to the end is not one to reply in." };
      }
      if (threadTs && await slackThreadActivity(connection, known.id, threadTs) === "muted") {
        return { ok: false, error: "Someone paused Waka in that thread. Do not write about it, there or anywhere else." };
      }
      if (channelPosts + adminMessages >= 1) return { ok: false, error: "The channel message for this run is already used." };
      channelPosts++;
      const room = await wroteToday(known.id) ? "used" : await lookup.recheckChannel(known.id);
      if (!room || room === "used") {
        channelPosts--;
        return { ok: false, error: room ? "Waka already wrote in this channel today without being asked. Do not write there again today." : "That channel is no longer available." };
      }
      return send("channel", room.id, text, threadTs);
    },
  });
  const messageAdmin = tool({
    description: "Send the check-in to a team admin in a DM, for something the whole channel does not need to see.",
    inputSchema: z.object({ text: message }),
    async execute({ text }) {
      if (channelPosts + adminMessages >= 1) return { ok: false, error: "The check-in for this run is already sent." };
      adminMessages++;
      const recipient = await adminRecipient(team, connection);
      if (!recipient) {
        adminMessages--;
        return { ok: false, error: "No admin of this team has a Slack account Waka can message." };
      }
      return send("dm", recipient, text);
    },
  });
  const messageTeammate = tool({
    description: `Send a DM about their own repeated work to one teammate whose messages you read. At most ${MAX_TEAMMATES} teammates, one message each.`,
    inputSchema: z.object({ slackUserId: z.string().regex(/^[UW][A-Z0-9]+$/), text: message }),
    async execute({ slackUserId, text }) {
      if (!lookup.people.has(slackUserId)) return { ok: false, error: "Message only teammates whose messages you have read in this run." };
      if (recipients.has(slackUserId)) return { ok: false, error: "This teammate already has a message from this run." };
      if (recipients.size >= MAX_TEAMMATES) return { ok: false, error: "All teammate messages for this run are used." };
      recipients.add(slackUserId);
      const info = await requestSlack({ botToken: connection.botToken, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) }, "users.info", { user: slackUserId }).catch(() => null);
      if (!info?.ok || !slackContact(info.user as SlackUser, slackUserId, connection.slackTeamId)) {
        recipients.delete(slackUserId);
        return { ok: false, error: "This person is not a full member of the workspace." };
      }
      if (await slackMessagesStopped({ organizationId: team.id, slackTeamId: connection.slackTeamId }, slackUserId)) {
        recipients.delete(slackUserId);
        return { ok: false, error: "This person asked Waka not to write to them." };
      }
      return send("dm", slackUserId, text);
    },
  });
  const noAction = tool({
    description: "End the run without a message, or after the messages you sent.",
    inputSchema: z.object({ reason: z.string().max(300) }),
    execute: () => ({ ok: true }),
  });
  const tools: ToolSet = kind === "heartbeat"
    ? { post_to_channel: postToChannel, message_admin: messageAdmin, no_action: noAction }
    : { message_teammate: messageTeammate, post_to_channel: postToChannel, no_action: noAction };
  return { tools, delivered };
}

/** A run cannot read DMs, so it needs its own earlier messages to know what it already raised. */
function earlierPosts(kind: RoutineKind, posts: Awaited<ReturnType<typeof recentProactivePosts>>) {
  if (!posts.length) return;
  const again = kind === "heartbeat" ? "Do not raise a matter again unless something new has happened since, such as another failed run."
    : "Do not propose the same work again, to the same person or anyone else.";
  return `Messages you already sent on your own, newest first. People may have answered where you cannot see it. ${again}\n` +
    posts.map(({ at, to, text }) => JSON.stringify({ sent: at.toISOString(), to: to ? `DM to <@${to}>` : "channel", text })).join("\n");
}

function runPrompt(kind: RoutineKind, team: RoutineTeam, context: string, posts: Awaited<ReturnType<typeof recentProactivePosts>>, now: Date) {
  const language = isLocale(team.replyLanguage) ? `Write every message in ${LANGUAGE_NAMES[team.replyLanguage]}.`
    : "Write in the language the recipients use in the messages you read.";
  const since = kind === "heartbeat" && team.proactiveRoutines.find(row => row.kind === kind)?.lastRunAt;
  return [
    `Team: ${team.name}`,
    `Now: ${now.toISOString()} (team time zone ${team.timeZone})`,
    since && `Previous check-in run: ${since.toISOString()}.`,
    earlierPosts(kind, posts), language, context,
  ].filter(Boolean).join("\n\n");
}

/** One model turn for a routine that is due. The caller has claimed the run. */
export async function runRoutineTurn(kind: RoutineKind, team: RoutineTeam, connection: SlackWebhookConnection, onStart?: () => Promise<void>, now = new Date()) {
  const lookup = teamLookup({ connection });
  const delivery = deliveryTools(kind, team, connection, lookup);
  const limits = TURN_LIMITS[kind];
  let result: Awaited<ReturnType<typeof runBoundedTurn>> | "failed";
  try {
    result = await runBoundedTurn({
      organizationId: team.id, instructions: PROACTIVE_PROMPTS[kind], prompt: runPrompt(kind, team, await teamContext(team), await recentProactivePosts(connection.id, kind), now),
      tools: { ...lookup.tools, ...lookup.taskTools, ...(kind === "heartbeat" && webLookup(lookup.read)), ...delivery.tools }, finalTools: ["no_action"],
      maxSteps: limits.steps, maxCostUsd: limits.costUsd, timeoutMs: TURN_TIMEOUT_MS, onStart,
    });
  } catch (error) {
    // Anything already delivered stays delivered. The run is not repeated.
    console.warn("Proactive run stopped", { kind, error: error instanceof Error ? error.name : typeof error });
    result = "failed";
  }
  const outcome: RoutineOutcome = delivery.delivered.length ? "delivered"
    : result === "completed" ? "silent" : result === "failed" ? "failed" : "no_credits";
  return { outcome, delivered: delivery.delivered };
}

async function slackMemberCount(connection: SlackWebhookConnection) {
  const directory = await fetchSlackDirectory(connection.botToken, connection.slackTeamId, AbortSignal.timeout(SLACK_VERIFICATION_MS)).catch(() => null);
  return directory?.status === "ok" ? directory.users.length : null;
}

export async function runDueRoutine(row: RoutineState, now = new Date()): Promise<RoutineOutcome | null> {
  const team = await routineTeam(row.organizationId);
  if (!team || !await claimRoutine(row, plannedAt(row.kind, row, team, now))) return null;
  if (row.nextEligibleAt && now.getTime() - row.nextEligibleAt.getTime() > MAX_DELAY_MS) return null;
  let delivered: Delivery[] = [];
  const outcome = await (async (): Promise<RoutineOutcome> => {
    const slack = team.slackConnection;
    const connection = slack && await slackConnectionForTeam(slack.slackTeamId, true);
    if (!slack || connection?.organizationId !== team.id) return "no_channel";
    const lastActivityAt = team.lastHumanActivityAt;
    const quiet = await quietDecision({
      now, paid: !billingEnabled() || team.subscriptions.length > 0, installedAt: slack.createdAt, lastActivityAt, state: row,
      slackMembers: () => slackMemberCount(connection),
    });
    if (quiet === "wait") return "quiet";
    if (quiet !== "run") {
      await pauseQuietRoutines(team.id, quiet, now);
      return "paused";
    }
    if (row.kind === "heartbeat" && (!lastActivityAt || (row.lastRunAt && lastActivityAt <= row.lastRunAt))) return "no_activity";
    const run = await runRoutineTurn(row.kind, team, connection,
      () => markRoutineStarted(row.id, now, plannedAt(row.kind, { ...row, lastRunAt: now }, team, now)), now);
    delivered = run.delivered;
    if (run.outcome === "delivered") await markRoutineDelivered(row, team.timeZone, now);
    return run.outcome;
  })();
  captureProductEvent("waka_system_routine_run", { orgId: team.id, source: "system", key: `${row.id}:${row.nextEligibleAt?.toISOString()}` }, {
    routine: row.kind, outcome,
    channel_posts: delivered.filter(item => item.to === "channel").length, dms: delivered.filter(item => item.to === "dm").length,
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
