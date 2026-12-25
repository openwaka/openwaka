import { db, readImessageSettings, readWhatsappSettings, whatsappBindingView } from "@waka/db";
import { defineDynamic, defineTool, type ToolContext } from "eve/tools";
import { z } from "zod";

import { readOwnImessageBinding } from "../../lib/api/imessage-binding";
import { appBaseURL } from "../../lib/auth/origin";
import { isOrgAdminRole } from "../../lib/api/org-role";
import { canLinkChat, isTeamPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { slackConfigured } from "../../lib/chat-apps";
import { type ChatAppChannel } from "../../lib/connect-link";
import { withOrg } from "../../lib/org-link";
import { telegramBotToken, telegramBotUsername } from "../../lib/telegram-bot";
import { chatAppAuthKey, chatAppDisplayName, chatAppSignIn, finishedChatAppSignIn } from "../lib/chat-app-sign-in";
import { chatAudience, turnChatAudience } from "../lib/chat-audience";
import { memberLocale } from "../lib/connector-sign-in";
import { teamAdminsForOrg } from "../lib/runtime-capabilities";
import { memberScope, requireMember } from "../lib/tool-support";

const language = z.enum(["zh", "en", "pt-BR", "de"]).optional()
  .describe("Language the person is writing in right now; the connect card and instructions use it.");

// One-to-one chats only, checked below: the Telegram link does not ask who opens it.
const CHAT_APP_CONNECT_AUTHENTICATORS = new Set(["waka-web", "waka-slack", "waka-telegram", "waka-whatsapp"]);

function slackOpenUrl(connection: { slackTeamId: string; appId: string } | null): string | null {
  if (!connection) return null;
  const app = connection.appId.trim();
  const team = connection.slackTeamId.trim();
  if (!app || !team) return null;
  return `https://slack.com/app_redirect?${new URLSearchParams({ app, team })}`;
}

export function chatAppTools(canConnectSlack: boolean, env: NodeJS.ProcessEnv = process.env) {
  const channelSchema = canConnectSlack
    ? z.enum(["whatsapp", "telegram", "slack"])
    : z.enum(["whatsapp", "telegram"]);
  const imessage = readImessageSettings(env);
  const inputSchema = z.object({
    channel: imessage ? z.enum(["imessage", ...channelSchema.options] as const) : channelSchema,
    language,
  }).strict();

  async function runConnect(channel: ChatAppChannel | "imessage", chatLocale: "zh" | "en" | "pt-BR" | "de" | undefined, ctx: ToolContext) {
    const current = ctx.session.auth.current;
    if (ctx.session.schedule || !current || current.principalType !== "user" || current.attributes.eventRunId || current.attributes.scheduledSegmentId || current.attributes.scheduledOccurrenceId ||
        !CHAT_APP_CONNECT_AUTHENTICATORS.has(current.authenticator)) {
      return { ok: false as const, status: "unsupported_channel" as const, channel };
    }
    if ((await chatAudience(ctx.session.auth)).audience !== "direct") {
      return { ok: false as const, status: "direct_chat_required" as const, channel };
    }
    const { orgId, userId, memberId } = await requireMember(ctx.session.auth);
    if (!userId || !memberId) {
      return { ok: false as const, status: "unsupported_channel" as const, channel };
    }
    const member = await db.query.member.findFirst({
      where: { id: memberId, organizationId: orgId, userId },
      columns: { id: true, role: true },
      with: {
        user: { columns: { email: true, emailVerified: true } },
        telegramBinding: { columns: { boundAt: true } },
      },
    }).then((row) => row ?? null);
    if (!member) throw new Error("A current workspace member is required.");

    if (channel === "imessage") {
      const origin = appBaseURL(env);
      if (!imessage || !origin) return { ok: false, status: "not_configured", channel };
      if (!canLinkChat(member.user)) return { ok: false, status: "email_verification_required", channel };
      const binding = await readOwnImessageBinding({ organizationId: orgId, userId }, imessage);
      if (binding?.linked) return { ok: true, status: "already_connected", channel, openUrl: binding.openUrl };
      return { ok: true, status: "link_required", channel, openUrl: new URL(withOrg("/channels?connect=imessage", orgId), origin).href,
        note: "Give this private link to the requester. They send the code in Messages and confirm there." };
    }
    const locale = chatLocale ?? await memberLocale(userId);
    const getToken = ctx.getToken.bind(ctx);

    if (channel === "whatsapp") {
      const displayNumber = readWhatsappSettings(env)?.displayNumber ?? null;
      if (!displayNumber) {
        return { ok: false as const, status: "not_configured" as const, channel: "whatsapp" as const };
      }
      if (isTeamPlaceholderEmail(member.user.email)) {
        return {
          ok: false as const,
          status: "requires_web_account" as const,
          channel: "whatsapp" as const,
          message: "Ask the user to sign in to the Waka web console with the verified email matching their chat profile and join this team before linking WhatsApp.",
        };
      }
      if (!canLinkChat(member.user)) {
        return {
          ok: false as const,
          status: "email_verification_required" as const,
          channel: "whatsapp" as const,
          message: "Ask the user to verify their Waka email before linking WhatsApp.",
        };
      }
      const openUrlFor = (aiChatAvailable: boolean | null) => (aiChatAvailable !== false ? `https://wa.me/${displayNumber}` : null);
      const currentBinding = await whatsappBindingView(memberId, displayNumber);
      if (currentBinding.linked) {
        const finished = await finishedChatAppSignIn(getToken, { channel: "whatsapp", callId: ctx.callId });
        return {
          ok: true as const,
          status: finished ? "connected" as const : "already_connected" as const,
          channel: "whatsapp" as const,
          aiChatAvailable: currentBinding.aiChatAvailable,
          openUrl: openUrlFor(currentBinding.aiChatAvailable),
        };
      }
      const target = { orgId, userId, memberId, channel: "whatsapp" as const, locale, callId: ctx.callId };
      await ctx.getToken(chatAppSignIn(target, env), { authKey: chatAppAuthKey(target), displayName: chatAppDisplayName("whatsapp") });
      const refreshed = await whatsappBindingView(memberId, displayNumber);
      if (!refreshed.linked) {
        throw new Error("The WhatsApp link finished, but no linked account was found. Ask the user to try again.");
      }
      return {
        ok: true as const,
        status: "connected" as const,
        channel: "whatsapp" as const,
        aiChatAvailable: refreshed.aiChatAvailable,
        openUrl: openUrlFor(refreshed.aiChatAvailable),
      };
    }

    if (channel === "telegram") {
      if (!telegramBotToken(env)) {
        return { ok: false as const, status: "not_configured" as const, channel: "telegram" as const };
      }
      if (isTeamPlaceholderEmail(member.user.email)) {
        return {
          ok: false as const,
          status: "requires_web_account" as const,
          channel: "telegram" as const,
          message: "Ask the user to sign in to the Waka web console with the verified email matching their chat profile and join this team before linking Telegram.",
        };
      }
      const openUrl = async () => {
        const username = await telegramBotUsername().catch(() => null);
        return username ? `https://t.me/${username}` : null;
      };
      if (member.telegramBinding?.boundAt) {
        const finished = await finishedChatAppSignIn(getToken, { channel: "telegram", callId: ctx.callId });
        return {
          ok: true as const,
          status: finished ? "connected" as const : "already_connected" as const,
          channel: "telegram" as const,
          openUrl: await openUrl(),
        };
      }
      if (!canLinkChat(member.user)) {
        return {
          ok: false as const,
          status: "email_verification_required" as const,
          channel: "telegram" as const,
          message: "Verify your Waka email before linking Telegram. Sign in with an email code if available, or ask the operator to enable email codes.",
        };
      }
      const target = { orgId, userId, memberId, channel: "telegram" as const, locale, callId: ctx.callId };
      await ctx.getToken(chatAppSignIn(target, env), { authKey: chatAppAuthKey(target), displayName: chatAppDisplayName("telegram") });
      const refreshed = await db.query.telegramBinding.findFirst({
        where: { memberId },
        columns: { boundAt: true },
      }).then((row) => row ?? null);
      if (!refreshed?.boundAt) {
        throw new Error("The Telegram link finished, but no linked account was found. Ask the user to try again.");
      }
      return { ok: true as const, status: "connected" as const, channel: "telegram" as const, openUrl: await openUrl() };
    }

    // Slack: strictly Web chat + live team admin.
    if (current.authenticator !== "waka-web") {
      return { ok: false as const, status: "web_only" as const, channel: "slack" as const };
    }
    if (!isOrgAdminRole(member.role)) {
      return {
        ok: false as const,
        status: "admin_required" as const,
        channel: "slack" as const,
        teamAdmins: await teamAdminsForOrg(orgId),
      };
    }
    if (!slackConfigured(env)) {
      return { ok: false as const, status: "not_configured" as const, channel: "slack" as const };
    }
    const existing = await db.query.slackConnection.findFirst({
      where: { organizationId: orgId },
      columns: { slackTeamId: true, slackTeamName: true, appId: true },
    }).then((row) => row ?? null);
    if (existing) {
      const finished = await finishedChatAppSignIn(getToken, { channel: "slack", callId: ctx.callId });
      return {
        ok: true as const,
        status: finished ? "connected" as const : "already_connected" as const,
        channel: "slack" as const,
        workspaceName: existing.slackTeamName,
        openUrl: slackOpenUrl(existing),
      };
    }
    const target = { orgId, userId, memberId, channel: "slack" as const, locale, callId: ctx.callId };
    await ctx.getToken(chatAppSignIn(target, env), { authKey: chatAppAuthKey(target), displayName: chatAppDisplayName("slack") });
    const refreshed = await db.query.slackConnection.findFirst({
      where: { organizationId: orgId },
      columns: { slackTeamId: true, slackTeamName: true, appId: true },
    }).then((row) => row ?? null);
    if (!refreshed) {
      throw new Error("Slack authorization finished, but no connected workspace was found. Ask the user to try again.");
    }
    return {
      ok: true as const,
      status: "connected" as const,
      channel: "slack" as const,
      workspaceName: refreshed.slackTeamName,
      openUrl: slackOpenUrl(refreshed),
    };
  }

  return {
    connect_chat_app: defineTool({
      availableInSubagents: false,
      description: (imessage ? "For iMessage return a private setup link. " : "") + (canConnectSlack
        ? "Show a connect button in this chat to link the user's WhatsApp or Telegram account, or connect Slack for the team, and wait for it to finish. Pass language (the language the person is writing in)."
        : "Show a connect button in this chat to link the user's WhatsApp or Telegram account, and wait for it to finish. Pass language (the language the person is writing in)."),
      inputSchema,
      async execute(input, ctx) {
        return runConnect(input.channel, input.language, ctx);
      },
    }),
  };
}

export default defineDynamic(async (ctx) => {
  const current = ctx.session.auth.current;
  if (ctx.session.schedule || !current || current.principalType !== "user" || current.attributes.eventRunId || current.attributes.scheduledSegmentId || current.attributes.scheduledOccurrenceId) return null;
  if (!CHAT_APP_CONNECT_AUTHENTICATORS.has(current.authenticator)) return null;
  if ((await turnChatAudience(ctx)).audience !== "direct") return null;
  const scope = memberScope(ctx.session.auth);
  if (!scope?.memberId || !scope.userId) return null;
  const member = await db.query.member.findFirst({
    where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId },
    columns: { role: true },
  }).then((row) => row ?? null);
  if (!member) return null;
  const canConnectSlack = current.authenticator === "waka-web" && isOrgAdminRole(member.role);
  return chatAppTools(canConnectSlack, process.env);
});
