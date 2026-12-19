import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout } from "node:timers/promises";
import type { ChannelResolveSession, RouteHandlerArgs } from "eve/channels";
import {
  teamsChannel, teamsContinuationToken, type TeamsChannelConfig, type TeamsChannelContext, type TeamsChannelState, type TeamsHandle,
  type TeamsInboundResult, type TeamsMessageActivity,
} from "eve/channels/teams";

import { z } from "zod";

import { logEvent } from "../../lib/event-log";
import { retryPrivateCards, submitTeamsCard, teamsInteractionEvents } from "./teams-interactions";
import { stopTeamsTyping, teamsNotice, teamsTypingEvents } from "./teams-feedback";
import { admitTeamsMessage, teamsSender } from "./teams-member";
import { requireMember, type MemberAuth } from "./tool-support";
import { teamsHandle, teamsRetryCheck, validService, verifiedTeamsConversation } from "./teams-directory";
import { deliverTeamsRun, settleTeamsRun } from "./teams-scheduled";
import { turnFailureNotice } from "./turn-failure";

type Auth = NonNullable<NonNullable<TeamsInboundResult>["auth"]>;
type Admission = {
  auth: Auth;
  connectionId: string;
  memberId: string;
};

type Options = {
  credentials: NonNullable<TeamsChannelConfig["credentials"]>;
  // Resolve the active installation, membership and audience before starting a turn.
  admit?: (activity: TeamsMessageActivity, target: TeamsHandle, refuse: (text: string) => Promise<unknown>) => Promise<Admission | null>;
};

function addressedToBot(activity: TeamsMessageActivity, target: TeamsHandle) {
  const { conversation, from, recipient, tenantId, scope } = activity;
  if (!tenantId?.trim() || (conversation.tenantId !== undefined && conversation.tenantId !== tenantId) ||
      activity.raw.channelId !== "msteams" || !activity.id.trim() || !target.conversationId.trim() ||
      !from.id.trim() || from.role?.toLowerCase() === "bot" || from.id === recipient.id ||
      activity.value || !activity.text.trim()) return false;
  if (!validService(activity.serviceUrl)) return false;
  if (scope === "personal") return conversation.conversationType === "personal" && !conversation.isGroup && !target.replyToActivityId;
  return scope === conversation.conversationType && (scope === "groupChat" || scope === "channel") && activity.isBotMentioned &&
    !!target.replyToActivityId;
}

async function interactiveReply(auth: MemberAuth["current"], channel: TeamsChannelContext, text: string) {
  if (auth?.authenticator !== "waka-teams") return;
  const { teams, state } = channel;
  const allowed = async () => {
    const identity = await requireMember({ current: auth }).catch(() => null);
    if (!identity?.userId) return false;
    const current = await verifiedTeamsConversation(identity.orgId, identity.userId, auth.attributes, new AbortController().signal)
      .catch(() => undefined);
    return !!current && current.tenant === teams.tenantId && current.scope === teams.conversationType &&
      current.room === teams.conversationId.split(";messageid=")[0] && current.serviceUrl === teams.serviceUrl &&
      current.botId === state.bot?.id && auth.attributes.teamsReplyToId === (teams.replyToActivityId ?? "");
  };
  for (const part of replyParts(text)) {
    if (!await allowed()) return;
    await teamsRetryCheck.run(allowed, () => channel.thread.post(part));
  }
}

// Retry only an explicit rate limit. An ambiguous network failure can mean the post succeeded.
const connectorFetch: typeof fetch = async (input, init) => {
  const post = init?.method === "POST" && typeof init.body === "string" &&
    typeof input === "string" && /\/v3\/conversations\/[^/]+\/activities(?:\/[^/]+)?$/.test(new URL(input).pathname) &&
    JSON.parse(init.body).type === "message";
  if (!post) return fetch(input, { ...init, redirect: "error" });
  try {
    let response = await fetch(input, { ...init, redirect: "error" });
    if (response.status === 429) {
      const header = response.headers.get("retry-after")?.trim();
      const delay = !header ? 1000 : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
      if (Number.isFinite(delay) && delay <= 30_000) {
        await response.body?.cancel();
        await setTimeout(Math.max(0, delay));
        const allowed = teamsRetryCheck.getStore();
        if (allowed && !await allowed()) return new Response(null, { status: 403 });
        response = await fetch(input, { ...init, redirect: "error" });
      }
    }
    if (!response.ok) logEvent("channel.send_failed", { platform: "teams", reason: `http_${response.status}` }, "ERROR");
    return response;
  } catch (error) {
    logEvent("channel.send_failed", { platform: "teams", reason: "network" }, "ERROR");
    throw error;
  }
};

// Eve does not export its Teams text splitter. Keep UTF-8 posts within its 80 KiB limit.
function* replyParts(text: string) {
  const bytes = Buffer.from(text);
  for (let start = 0; start < bytes.length;) {
    let end = Math.min(bytes.length, start + 80 * 1024);
    while (end < bytes.length && (bytes[end]! & 0xc0) === 0x80) end--;
    yield bytes.toString("utf8", start, end);
    start = end;
  }
}

// Eve binds operations before onMessage can authorize the sender. Resolve the
// scoped address lazily, and only inside the admitted activity's async context.
const incoming = new AsyncLocalStorage<{ resolve: ChannelResolveSession; verifiedBody?: string }>();
const sessionAddress = new AsyncLocalStorage<string>();

function address() {
  const value = sessionAddress.getStore();
  if (!value) throw new Error("Teams operation requires an admitted member");
  return value;
}

// Eve verifies conversation updates but only forwards messages and invokes to hooks.
// Only a personal bot addition can recover cards. Shared welcomes never enroll
// the inviter, open a model session or contact individual members.
const installUpdate = z.object({
  type: z.enum(["conversationUpdate", "installationUpdate"]), channelId: z.literal("msteams"), serviceUrl: z.string(),
  action: z.string().optional(), id: z.string().optional(),
  from: z.object({ id: z.string().min(1), aadObjectId: z.string().optional(), role: z.string().optional() }),
  recipient: z.object({ id: z.string().min(1) }),
  conversation: z.object({ id: z.string().min(1), conversationType: z.enum(["personal", "channel", "groupChat"]),
    tenantId: z.string().optional(), isGroup: z.boolean().optional() }),
  channelData: z.object({ tenant: z.object({ id: z.string().min(1) }),
    settings: z.object({ backgroundInstall: z.boolean().optional() }).optional() }),
  membersAdded: z.array(z.object({ id: z.string() })).optional(),
});

async function installation(raw: unknown, channel: ReturnType<typeof teamsChannel>, resolve: ChannelResolveSession) {
  const data = installUpdate.safeParse(raw).data;
  if (!data || !validService(data.serviceUrl)) return;
  const tenantId = data.channelData.tenant.id;
  const scope = data.conversation.conversationType;
  const silent = data.channelData.settings?.backgroundInstall === true;
  if (data.conversation.tenantId && data.conversation.tenantId !== tenantId) return;
  if (data.type === "installationUpdate") {
    if (!silent || data.action !== "add") return;
  } else if (!data.membersAdded?.some(member => member.id === data.recipient.id)) return;
  if (scope === "personal" && (silent || data.conversation.isGroup)) return;
  if (!silent && (!data.from.aadObjectId || data.from.id === data.recipient.id ||
      (data.from.role && data.from.role.toLowerCase() !== "user"))) return;
  const teams = teamsHandle(channel, {
    tenantId, conversationType: scope, conversationId: data.conversation.id,
    bot: data.recipient, serviceUrl: data.serviceUrl, triggeringUser: data.from,
  });
  if (scope !== "personal") {
    await teamsNotice(teams, data.recipient.id, silent ? { kind: "silent" } : {
      kind: "hello", verified: async () => !!await teamsSender({ ...data, scope }, teams, tenantId).catch(() => null),
    });
    return;
  }
  await retryPrivateCards({
    ...data, id: data.id ?? "", type: "message", text: "", raw: data, tenantId,
    scope: "personal", attachments: [], isBotMentioned: false, mentions: [],
  }, teams, resolve);
}

// A new installation or another member in the same thread must not inherit a session.
export function teamsMessaging({ credentials, admit = admitTeamsMessage }: Options) {
  const verify = credentials.webhookVerifier;
  const channel = teamsChannel({
    credentials: verify ? {
      ...credentials,
      async webhookVerifier(request, body) {
        const result = await verify(request, body);
        const scope = incoming.getStore();
        if (scope && result) scope.verifiedBody = typeof result === "string" ? result : body;
        return result;
      },
    } : credentials,
    api: { fetch: connectorFetch },
    turnPolicy: "steer",
    async onInvoke(ctx, activity) {
      const resolve = incoming.getStore()?.resolve;
      if (resolve && validService(activity.serviceUrl)) await submitTeamsCard(activity, ctx, resolve);
    },
    async onMessage(ctx, activity) {
      const resolve = incoming.getStore()?.resolve;
      if (resolve && validService(activity.serviceUrl) && activity.scope === "personal") {
        if (activity.value) {
          await submitTeamsCard(activity, ctx, resolve);
          return null;
        }
        if (await retryPrivateCards(activity, ctx.teams, resolve)) return null;
      }
      if (!addressedToBot(activity, ctx.teams)) return null;
      const admission = await admit(activity, ctx.teams, text => ctx.thread.post(text));
      if (!admission) return null;
      const { auth, connectionId, memberId } = admission;
      if (!connectionId || !memberId || auth.attributes.memberId !== memberId) return null;

      // Teams can include an HTML representation of the message as an attachment.
      if (activity.text.trim().toLowerCase() === "help" &&
          activity.attachments.every(file => file.contentType === "text/html" && !file.contentUrl && !file.name)) {
        await teamsNotice(ctx.teams, activity.recipient.id, { kind: "help", installationId: connectionId, activityId: activity.id });
        return null;
      }

      // In group chats the reply anchor changes with each mention. Keep it in
      // Eve's delivery state, but only use an anchor for channel sessions.
      const token = teamsContinuationToken({
        tenantId: activity.tenantId,
        conversationId: ctx.teams.conversationId.split(";messageid=")[0]!,
        replyToActivityId: activity.scope === "channel" ? ctx.teams.replyToActivityId : null,
      });
      const key = JSON.stringify([token, connectionId, memberId, activity.from.id]);
      // Eve's automatic dispatch does not forward an activity idempotency key.
      await sessionAddress.run(key, () => ctx.send(activity.text, {
        auth: { ...auth, attributes: { ...auth.attributes, teamsConnectionId: connectionId, teamsUserId: activity.from.id, teamsAddress: key } },
        context: ["Reply in concise Microsoft Teams Markdown. Avoid broad mentions. This text pilot cannot receive or deliver files. Direct users to web chat for files. Approval cards go to the requester privately."],
        idempotencyKey: activity.id,
      }));
      return null;
    },
    // Never let Eve publish private approval or sign-in prompts in a shared thread.
    events: {
      ...teamsTypingEvents,
      async "content.completed"({ data }, { channel, session }) {
        if (data.kind !== "text" || data.phase !== "reply" || data.interrupted ||
            typeof data.value !== "string" || !data.value.trim()) return;
        const auth = session.auth.current;
        if (auth?.attributes.scheduledOccurrenceId || auth?.attributes.scheduledSegmentId) {
          return deliverTeamsRun(auth, channel.teams, replyParts(data.value));
        }
        await interactiveReply(auth, channel, data.value);
      },
      async "turn.settled"({ data }, { channel, session }) {
        stopTeamsTyping(channel.state);
        const auth = session.auth.current;
        if (auth?.attributes.scheduledOccurrenceId || auth?.attributes.scheduledSegmentId) {
          return settleTeamsRun(auth, channel.teams, data.outcome === "completed" ? null : data.error?.code ?? "eve_turn_cancelled");
        }
        const notice = await turnFailureNotice(data);
        if (notice) await interactiveReply(auth, channel, notice);
      },
      async "session.ended"({ data }, { channel, session }) {
        stopTeamsTyping(channel.state);
        const auth = session.auth.current;
        if (auth?.attributes.scheduledOccurrenceId || auth?.attributes.scheduledSegmentId) {
          if (data.outcome === "failed") await settleTeamsRun(auth, channel.teams, data.error?.code ?? "eve_session_failed");
          return;
        }
        const notice = await turnFailureNotice(data, true);
        if (notice) await interactiveReply(auth, channel, notice);
      },
      ...teamsInteractionEvents,
    },
    async onAnswers() { return null; },
  });

  const routes = channel.routes.map(route => {
    if (route.transport === "websocket") return route;
    return { ...route, async handler(request: Request, args: RouteHandlerArgs<TeamsChannelState>) {
      const scope: { resolve: ChannelResolveSession; verifiedBody?: string } = { resolve: args.resolveSession };
      const body = verify ? undefined : request.clone();
      try {
        const result = await incoming.run(scope, () => route.handler(request, {
          ...args,
          resolveSession: () => args.resolveSession(address()),
          from() {
            const source = () => args.from(address());
            return {
              create: options => source().create(options),
              send: (message, options) => source().send(message, options),
              respond: (answers, options) => source().respond(answers, options),
              cancel: options => source().cancel(options),
              compact: options => source().compact(options),
              clear: options => source().clear(options),
              end: options => source().end(options),
            };
          },
        }));
        if (result.ok) {
          const raw = await (body ?? new Response(scope.verifiedBody)).json().catch(() => null);
          if (raw?.type === "conversationUpdate" || raw?.type === "installationUpdate") {
            args.waitUntil(installation(raw, channel, args.resolveSession));
          }
        }
        return result;
      } finally {
        if (body && !body.bodyUsed) void body.body?.cancel().catch(() => undefined);
      }
    } };
  });
  // Proactive delivery must recheck the installation and intended audience.
  return { ...channel, routes, receive: undefined } satisfies typeof channel;
}
