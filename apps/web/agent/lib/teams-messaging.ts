import { setTimeout } from "node:timers/promises";
import type { RouteHandlerArgs } from "eve/channels";
import {
  teamsChannel, type TeamsChannelConfig, type TeamsChannelState, type TeamsHandle,
  type TeamsInboundResult, type TeamsMessageActivity,
} from "eve/channels/teams";

type Auth = NonNullable<NonNullable<TeamsInboundResult>["auth"]>;
type Admission = {
  auth: Auth;
  connectionId: string;
  memberId: string;
};

type Options = {
  credentials: NonNullable<TeamsChannelConfig["credentials"]>;
  // Resolve the active installation, membership and audience before starting a turn.
  admit: (activity: TeamsMessageActivity, target: TeamsHandle) => Promise<Admission | null>;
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
    !!target.replyToActivityId && (!activity.replyToId || activity.replyToId === target.replyToActivityId);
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

// Eve supplies the tenant, conversation and root activity in its continuation token.
// A new installation or another member in the same thread must not inherit a session.
export function teamsMessaging({ credentials, admit }: Options) {
  const channel = teamsChannel({
    credentials,
    api: { fetch: connectorFetch },
    turnPolicy: "steer",
    async onMessage(ctx, activity) {
      if (!addressedToBot(activity, ctx.teams)) return null;
      const admission = await admit(activity, ctx.teams);
      if (!admission) return null;
      const { auth, connectionId, memberId } = admission;
      if (!connectionId || !memberId || auth.attributes.memberId !== memberId) return null;

      // Eve's automatic dispatch does not forward an activity idempotency key.
      await ctx.send(activity.text, {
        auth: { ...auth, attributes: { ...auth.attributes, teamsConnectionId: connectionId, teamsUserId: activity.from.id } },
        context: ["Reply in concise Microsoft Teams Markdown. Avoid broad mentions."],
        idempotencyKey: activity.id,
      });
      return null;
    },
    // Never let Eve publish private approval or sign-in prompts in a shared thread.
    events: {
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
        from(token) {
          return {
            ...args.from(token),
            send(message, options) {
              const attrs = options.auth?.attributes;
              if (!attrs?.teamsConnectionId || !attrs.memberId || !attrs.teamsUserId) {
                throw new Error("Teams delivery requires an admitted member");
              }
              const address = JSON.stringify([token, attrs.teamsConnectionId, attrs.memberId, attrs.teamsUserId]);
              return args.from(address).send(message, options);
            },
          };
        },
      });
    } };
  });
  return { ...channel, routes } satisfies typeof channel;
}
