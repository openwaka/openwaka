import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout } from "node:timers/promises";
import type { ChannelResolveSession, RouteHandlerArgs } from "eve/channels";
import {
  teamsChannel, teamsContinuationToken, type TeamsChannelConfig, type TeamsChannelState, type TeamsHandle,
  type TeamsInboundResult, type TeamsMessageActivity,
} from "eve/channels/teams";

import { z } from "zod";

import { retryPrivateCards, submitTeamsCard, teamsInteractionEvents } from "./teams-interactions";
import { admitTeamsMessage } from "./teams-member";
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

function validService(value: string) {
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && !url.port &&
    (url.hostname === "smba.trafficmanager.net" || url.hostname.endsWith(".botframework.com"));
}

function addressedToBot(activity: TeamsMessageActivity, target: TeamsHandle) {
  const { conversation, from, recipient, tenantId, scope } = activity;
  if (!tenantId?.trim() || (conversation.tenantId !== undefined && conversation.tenantId !== tenantId) ||
      activity.raw.channelId !== "msteams" || !activity.id.trim() || !target.conversationId.trim() ||
      !from.id.trim() || from.role?.toLowerCase() === "bot" || from.id === recipient.id ||
      activity.value || !activity.text.trim()) return false;
  if (!validService(activity.serviceUrl)) return false;
  if (scope === "personal") return conversation.conversationType === "personal" && !conversation.isGroup && !target.replyToActivityId;
  return (scope === "groupChat" || scope === "channel") && activity.isBotMentioned &&
    !!target.replyToActivityId;
}

// Retry only an explicit rate limit. An ambiguous network failure can mean the post succeeded.
const connectorFetch: typeof fetch = async (input, init) => {
  const response = await fetch(input, init);
  if (response.status !== 429 || init?.method !== "POST" || typeof init.body !== "string" ||
      typeof input !== "string" || !/\/v3\/conversations\/[^/]+\/activities(?:\/[^/]+)?$/.test(new URL(input).pathname) ||
      JSON.parse(init.body).type !== "message") return response;
  const header = response.headers.get("retry-after")?.trim();
  const delay = !header ? 1000 : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
  if (!Number.isFinite(delay) || delay > 30_000) return response;
  await response.body?.cancel();
  await setTimeout(Math.max(0, delay));
  return fetch(input, init);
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
// Use its existing Connector handle for a verified, personal installation event.
const privateUpdate = z.object({
  type: z.literal("conversationUpdate"), channelId: z.literal("msteams"), serviceUrl: z.string(),
  id: z.string().optional(), from: z.object({ id: z.string().min(1), aadObjectId: z.string().min(1) }),
  recipient: z.object({ id: z.string().min(1) }),
  conversation: z.object({ id: z.string().min(1), conversationType: z.literal("personal"),
    tenantId: z.string().optional(), isGroup: z.literal(false).optional() }),
  channelData: z.object({ tenant: z.object({ id: z.string().min(1) }) }),
  membersAdded: z.array(z.object({ id: z.string() })),
});

async function privateInstall(raw: unknown, channel: ReturnType<typeof teamsChannel>, resolve: ChannelResolveSession) {
  const data = privateUpdate.safeParse(raw).data;
  if (!data || !validService(data.serviceUrl) || !data.membersAdded.some(member => member.id === data.recipient.id)) return;
  const tenantId = data.channelData.tenant.id;
  if (data.conversation.tenantId && data.conversation.tenantId !== tenantId) return;
  const adapter = Reflect.get(channel, "adapter") as {
    state: TeamsChannelState;
    createAdapterContext(input: { state: TeamsChannelState }): { teams: TeamsHandle };
  };
  const { teams } = adapter.createAdapterContext({ state: {
    ...adapter.state, tenantId, conversationType: "personal", conversationId: data.conversation.id,
    bot: data.recipient, serviceUrl: data.serviceUrl, triggeringUser: data.from,
  } });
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
        context: ["Reply in concise Microsoft Teams Markdown. Avoid broad mentions."],
        idempotencyKey: activity.id,
      }));
      return null;
    },
    // Never let Eve publish private approval or sign-in prompts in a shared thread.
    events: {
      async "content.completed"({ data }, { channel }) {
        if (data.kind !== "text" || data.phase !== "reply" || data.interrupted ||
            typeof data.value !== "string" || !data.value.trim()) return;
        for (const part of replyParts(data.value)) await channel.thread.post(part);
      },
      async "turn.settled"({ data }, { channel }) {
        const notice = await turnFailureNotice(data);
        if (notice) await channel.thread.post(notice);
      },
      async "session.ended"({ data }, { channel }) {
        const notice = await turnFailureNotice(data, true);
        if (notice) await channel.thread.post(notice);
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
          if (raw?.type === "conversationUpdate") args.waitUntil(privateInstall(raw, channel, args.resolveSession));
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
