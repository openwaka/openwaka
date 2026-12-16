import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import type { ChannelEventContext, RouteHandlerArgs } from "eve/channels";
import {
  discordChannel, discordContinuationToken, type DiscordChannelState, type DiscordContext,
  type DiscordEventContext, type DiscordUser,
} from "eve/channels/discord";

import { recordAiReadiness } from "../../lib/ai-readiness";
import { discordOrigin } from "../../lib/discord-api";
import { resolveDiscordChannelPolicy } from "../../lib/discord-channel-policy";
import { discordBindingForGuildUser, discordBindingsForUser, discordConnectionForGuild } from "../../lib/discord-connection";
import { readDiscordSettings } from "../../lib/discord-config";
import { withWebhookEvent } from "../../lib/event-log";
import { isDiscordChannelEnabled } from "../../lib/feature-flags";
import { isLocale } from "../../lib/locale";
import { chatAudience, discordNeedsReview } from "../lib/chat-audience";
import { creditNotice } from "../lib/credit-notice";
import { discordDestination, discordDm, discordMessage, discordSettings } from "../lib/discord-api";
import { linkedDiscordMember } from "../lib/discord-auth";
import { consumeDailyExternalTurn } from "../lib/discord-external-quota";
import {
  discardDiscordTurn, handleDiscordReviewAction, hasDiscordReview, markExternalDiscordTurn, reviewDiscordReply,
} from "../lib/discord-external-review";
import { claimPublicDiscordRefusal, DISCORD_REFUSAL } from "../lib/discord-refusal";
import { deliverFinalReply } from "../lib/final-reply";
import { finishScheduledRun } from "../lib/scheduled-result";
import { scheduledSessionAddress } from "../lib/scheduled-run";
import { memberScope, record, requireMember } from "../lib/tool-support";
import { turnFailureNotice } from "../lib/turn-failure";
import { memberAuth } from "../lib/whatsapp-auth";

type Context = ChannelEventContext<DiscordEventContext>;
type State = DiscordChannelState & { review?: boolean; reviewId?: string };
type Sender = { user: DiscordUser; channelId: string; guildId?: string; roles: readonly unknown[]; explicitlyAddressed?: boolean };

async function authenticate({ discord }: DiscordContext, sender: Sender, kind: "message" | "command" | "answer") {
  const { user, guildId, channelId } = sender;
  if (user.isBot) return null;
  const discordUserId = user.id;
  const base = { discordUserId, discordThreadId: channelId };
  const accepted = async (auth: ReturnType<typeof memberAuth>, ephemeral = false) => {
    if (kind === "message") await discord.startTyping();
    return { auth, ...(guildId && { startThread: true }), ...(kind === "command" && { ephemeral }) };
  };
  if (!guildId) {
    const bindings = await discordBindingsForUser(discordUserId);
    for (const link of bindings) {
      if (!await isDiscordChannelEnabled({ team: { id: link.organizationId } })) continue;
      const member = await linkedDiscordMember(link.organizationId, link.memberId);
      if (member) return accepted(memberAuth("waka-discord", member, {
        ...base, discordChannelId: channelId, discordIsDm: "true", discordBoundAt: link.boundAt.toISOString(),
      }));
    }
    if (!bindings.length && kind !== "answer" && await isDiscordChannelEnabled()) {
      await discord.sendChannelMessage(DISCORD_REFUSAL.dmUnlinked.en);
    }
    return null;
  }

  const connection = await discordConnectionForGuild(guildId, true);
  if (!connection || !await isDiscordChannelEnabled({ team: { id: connection.organizationId } })) return null;
  const orgId = connection.organizationId;
  const dest = await discordDestination(guildId, channelId);
  const policy = await resolveDiscordChannelPolicy(orgId, guildId, dest.channelId, dest.detectedScope);
  if (!policy.enabled) return null;
  const refusal = async (reason: keyof typeof DISCORD_REFUSAL) => {
    if (kind !== "answer" && (reason !== "paused" || sender.explicitlyAddressed !== false) &&
        await claimPublicDiscordRefusal(orgId, dest.channelId, channelId)) {
      const team = await db.query.organization.findFirst({ where: { id: orgId }, columns: { replyLanguage: true } });
      await discord.sendChannelMessage(DISCORD_REFUSAL[reason][isLocale(team?.replyLanguage) ? team.replyLanguage : "en"]);
    }
    return null;
  };
  if (policy.channelScope === "external" && !policy.workspaceAllowExternal) return refusal("paused");
  const attrs = { ...base, discordChannelId: dest.channelId, discordGuildId: guildId, discordConnectionId: connection.id };
  const binding = await discordBindingForGuildUser(guildId, discordUserId);
  if (binding) {
    if (binding.organizationId !== orgId) return null;
    const member = await linkedDiscordMember(orgId, binding.memberId);
    if (!member) return null;
    return accepted(memberAuth("waka-discord", member, {
      ...attrs, discordBoundAt: binding.boundAt.toISOString(),
    }), policy.threadReplyMode === "preview");
  }
  if (policy.channelScope !== "external" || !policy.allowExternalPrompt) return refusal("membersOnly");
  if (policy.allowedRoleIds?.length && !policy.allowedRoleIds.some(role => sender.roles.includes(role))) return refusal("roleRequired");
  if (kind !== "answer" && !await consumeDailyExternalTurn(orgId)) return refusal("quotaExceeded");
  return accepted(memberAuth("waka-discord", { orgId, userId: null, memberId: null }, { ...attrs, discordExternalSender: "true" }));
}

async function deliveryRoom(ctx: Context) {
  const { session, channel } = ctx;
  const auth = session.auth.current;
  if (auth?.authenticator !== "waka-discord" || auth.attributes.discordThreadId !== channel.discord.channelId ||
      auth.attributes.discordGuildId !== channel.discord.guildId) return;
  const room = await chatAudience(session.auth);
  return room.teamAllowed ? room : undefined;
}

async function deliver(ctx: Context, text: string, turnId: string) {
  const { session, channel } = ctx;
  const state = channel.state as State;
  const segment = session.auth.current?.attributes.scheduledSegmentId;
  const scheduled = typeof segment === "string";
  const room = await deliveryRoom(ctx);
  if (!room) {
    await discardDiscordTurn(ctx, turnId);
    if (scheduled) await finishScheduledRun(segment, "discord_destination_unavailable");
    return;
  }
  state.review ||= discordNeedsReview(room, scheduled) || await hasDiscordReview(session, turnId);
  if (state.review) {
    state.reviewId = await reviewDiscordReply(ctx, text, room.discordRecipient);
    if (scheduled) await finishScheduledRun(segment, state.reviewId ? null : "discord_preview_failed");
    return;
  }
  if (text) {
    try {
      await deliverFinalReply("discord", () => channel.discord.post(text));
      if (scheduled) await finishScheduledRun(segment, null);
    } catch {
      if (scheduled) await finishScheduledRun(segment, "discord_send_failed");
    }
  }
}

async function failure(ctx: Context, text: string | null) {
  if (!text) return;
  const room = await deliveryRoom(ctx);
  if (!room) return;
  if (room.audience === "external" || (ctx.channel.state as State).review) {
    if (room.discordRecipient) await discordDm(room.discordRecipient.discordUserId)
      .then(dm => discordMessage(dm, { content: text })).catch(() => console.warn("Discord private notice failed"));
    return;
  }
  await ctx.channel.discord.post(text);
}

const bridge = discordChannel({
  credentials: {
    applicationId: () => discordSettings().applicationId,
    botToken: () => discordSettings().botToken,
    publicKey: () => discordSettings().publicKey,
  },
  api: { apiBaseUrl: discordOrigin() + "/api/v10" },
  turnPolicy: "queue",
  gateway: {
    async onMessage(ctx, message) {
      if (!message.addressed) return null;
      const roles = record(message.raw.member)?.roles;
      const mentions = message.raw.mentions;
      const botId = discordSettings().applicationId;
      const explicitlyAddressed = (Array.isArray(mentions) && mentions.some(user => record(user)?.id === botId)) ||
        record(record(message.raw.referenced_message)?.author)?.id === botId;
      return authenticate(ctx, { ...message, user: message.author, explicitlyAddressed, roles: Array.isArray(roles) ? roles : [] }, "message");
    },
  },
  async onCommand(ctx, interaction) {
    if (interaction.applicationId !== discordSettings().applicationId ||
        (!interaction.guildId && interaction.channelType !== undefined && interaction.channelType !== 1)) return null;
    return authenticate(ctx, { ...interaction, roles: interaction.member?.roles ?? [] }, "command");
  },
  async onAnswers(ctx, interaction) {
    if (interaction.applicationId !== discordSettings().applicationId || interaction.user.isBot ||
        (!interaction.guildId && interaction.channelType !== undefined && interaction.channelType !== 1)) return null;
    if (await handleDiscordReviewAction(interaction)) return null;
    if (!interaction.guildId && interaction.messageId) {
      const [row] = await db.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache
        WHERE key_prefix = 'openwaka:discord-prompt' AND cache_key = ${interaction.messageId} AND expires_at > now()`, "objects");
      if (row) {
        const { auth, dm } = JSON.parse(row.value);
        if (auth.attributes.discordUserId !== interaction.user.id || dm !== interaction.channelId) return null;
        await requireMember({ current: auth });
        return { auth };
      }
    }
    return authenticate(ctx, { ...interaction, roles: interaction.member?.roles ?? [] }, "answer");
  },
  events: {
    async "turn.started"({ data }, ctx) {
      const { session, channel } = ctx;
      const state = channel.state as State;
      state.reviewId = undefined;
      // Preserve Eve's thread ownership lookup while isolating actual sessions by requester.
      if (state.guildId && state.channelId && state.conversationId === "channel") {
        channel.continuation?.alias(discordContinuationToken({ channelId: state.channelId, conversationId: "channel" }));
      }
      const room = await deliveryRoom(ctx);
      state.review = !room || discordNeedsReview(room, !!session.auth.current?.attributes.scheduledOccurrenceId);
      const scope = memberScope(session.auth);
      if (state.review && scope) {
        await markExternalDiscordTurn(scope.orgId, session.id, data.turnId, room?.discordRecipient?.userId ?? scope.userId);
      }
    },
    async "content.completed"({ data, scope }, ctx) {
      if (data.kind !== "text" || data.phase !== "reply" || typeof data.value !== "string" || !data.value.trim() || data.interrupted) return;
      await deliver(ctx, data.value, scope?.turnId ?? ctx.session.turn.id);
    },
    async "turn.settled"({ data }, ctx) {
      const state = ctx.channel.state as State;
      const segment = ctx.session.auth.current?.attributes.scheduledSegmentId;
      if (data.outcome === "completed") {
        if (!state.reviewId && await hasDiscordReview(ctx.session, data.turnId)) await deliver(ctx, "", data.turnId);
        state.reviewId = undefined;
        if (typeof segment === "string") await finishScheduledRun(segment, null);
        await recordAiReadiness(null).catch(() => console.warn("Could not clear AI Gateway readiness"));
        return;
      }
      await discardDiscordTurn(ctx, data.turnId, state.reviewId);
      if (typeof segment === "string") {
        await finishScheduledRun(segment, data.error?.code ?? "eve_turn_cancelled");
        return;
      }
      await failure(ctx, await creditNotice(data, memberScope(ctx.session.auth), { view: ctx.view, sessionId: ctx.session.id }) ??
        await turnFailureNotice(data));
    },
    async "session.ended"({ data }, ctx) {
      const segment = ctx.session.auth.current?.attributes.scheduledSegmentId;
      if (typeof segment === "string") {
        if (data.outcome === "failed") await finishScheduledRun(segment, "discord_send_failed");
        return;
      }
      if (data.outcome === "failed") await discardDiscordTurn(ctx, ctx.session.turn.id, (ctx.channel.state as State).reviewId);
      await failure(ctx, await turnFailureNotice(data, true));
    },
  },
});

// Keep Eve's native button, select, modal and sign-in renderers. For reviewed turns redirect
// the prompt and its final edit to the requester's DM, retaining the original guild identity.
type PromptContext = DiscordEventContext & { session: Context["session"] };
type PromptHandler = (event: { data: { interactionId: string } }, ctx: PromptContext) => Promise<void>;
const adapter = Reflect.get(bridge, "adapter") as Record<"interaction.opened" | "interaction.settled", PromptHandler>;
for (const key of ["interaction.opened", "interaction.settled"] as const) {
  const native = adapter[key];
  adapter[key] = async (event, ctx) => {
    const auth = ctx.session.auth.current;
    const room = await chatAudience(ctx.session.auth);
    if (!room.teamAllowed) return;
    if (!(ctx.state as State).review && !discordNeedsReview(room)) return native(event, ctx);
    if (!room.discordRecipient || !auth) return;
    (ctx.state as State).review = true;
    const dm = await discordDm(room.discordRecipient.discordUserId);
    return native(event, { ...ctx, discord: {
      ...ctx.discord, channelId: dm, guildId: undefined,
      async post(body) {
        const id = await discordMessage(dm, typeof body === "string" ? { content: body } : body);
        await db.execute(sql`INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
          VALUES ('openwaka:discord-prompt', ${id}, ${JSON.stringify({ auth, dm })}, now() + interval '24 hours')`);
        ctx.continuation?.alias(discordContinuationToken({ channelId: dm, conversationId: id }));
        return { id, channelId: dm, raw: null };
      },
    } });
  };
}

function addressFor(address: string, attrs: Record<string, unknown>) {
  return JSON.stringify([address, attrs.orgId, attrs.memberId ?? attrs.discordConnectionId, attrs.discordUserId, attrs.discordBoundAt]);
}

const routes = bridge.routes.map(route => {
  if (route.transport === "websocket") return route;
  return { ...route, handler: withWebhookEvent("discord", async (request, args: RouteHandlerArgs<DiscordChannelState>) => {
    if (!readDiscordSettings()) return new Response("Discord is not configured", { status: 503 });
    return route.handler(request, {
      ...args,
      from(address) {
        return {
          ...args.from(address),
          send(message, options) {
            const attrs = options.auth?.attributes;
            const target = options.state?.channelId;
            if (!attrs || !target) throw new Error("Discord session identity missing");
            // Eve creates a thread after onMessage and can fall back to the parent on permission failure.
            const auth = { ...options.auth!, attributes: { ...attrs, discordThreadId: target } };
            return args.from(addressFor(address, attrs)).send(message, { ...options, auth });
          },
        };
      },
    });
  }) };
});

export default {
  ...bridge, routes,
  async receive(input, ctx) {
    const auth = input.auth;
    if (!auth?.attributes.scheduledOccurrenceId || input.target.channelId !== auth.attributes.discordThreadId) {
      throw new Error("discord_destination_unavailable");
    }
    await requireMember({ current: auth });
    return bridge.receive!(input, {
      ...ctx, from(address) {
        const target = ctx.from(scheduledSessionAddress("discord", address, auth));
        return { ...target, send: (message, options) => target.send(message, {
          ...options, state: { ...options.state, guildId: typeof auth.attributes.discordGuildId === "string" ? auth.attributes.discordGuildId : null },
        }) };
      },
    });
  },
} satisfies typeof bridge;
