import { AsyncLocalStorage } from "node:async_hooks";
import { setTimeout } from "node:timers/promises";
import type { RouteHandlerArgs } from "eve/channels";
import {
  teamsChannel, teamsContinuationToken, type TeamsChannelConfig, type TeamsChannelState, type TeamsHandle,
  type TeamsInboundResult, type TeamsMessageActivity,
} from "eve/channels/teams";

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

function addressedToBot(activity: TeamsMessageActivity, target: TeamsHandle) {
  const { conversation, from, recipient, tenantId, scope } = activity;
  if (!tenantId?.trim() || (conversation.tenantId !== undefined && conversation.tenantId !== tenantId) ||
      activity.raw.channelId !== "msteams" || !activity.id.trim() || !target.conversationId.trim() ||
      !from.id.trim() || from.role?.toLowerCase() === "bot" || from.id === recipient.id ||
      activity.value || !activity.text.trim()) return false;
  const url = URL.parse(activity.serviceUrl);
  if (!url || url.protocol !== "https:" || url.username || url.password || url.search || url.hash || url.port ||
      !(url.hostname === "smba.trafficmanager.net" || url.hostname.endsWith(".botframework.com"))) return false;

  if (scope === "personal") return !conversation.isGroup && !target.replyToActivityId;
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
const sessionAddress = new AsyncLocalStorage<string>();

function address() {
  const value = sessionAddress.getStore();
  if (!value) throw new Error("Teams operation requires an admitted member");
  return value;
}

// A new installation or another member in the same thread must not inherit a session.
export function teamsMessaging({ credentials, admit = admitTeamsMessage }: Options) {
  const channel = teamsChannel({
    credentials,
    api: { fetch: connectorFetch },
    turnPolicy: "steer",
    async onMessage(ctx, activity) {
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
        auth: { ...auth, attributes: { ...auth.attributes, teamsConnectionId: connectionId, teamsUserId: activity.from.id } },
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
      async "interaction.opened"() {},
      async "interaction.settled"() {},
    },
    async onAnswers() { return null; },
  });

  const routes = channel.routes.map(route => {
    if (route.transport === "websocket") return route;
    return { ...route, handler(request: Request, args: RouteHandlerArgs<TeamsChannelState>) {
      return route.handler(request, {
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
      });
    } };
  });
  // Proactive delivery must recheck the installation and intended audience.
  return { ...channel, routes, receive: undefined } satisfies typeof channel;
}
