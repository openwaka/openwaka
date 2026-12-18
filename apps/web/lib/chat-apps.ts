import { db, readImessageSettings, readWhatsappSettings } from "@waka/db";

import { readSlackSettings } from "./slack-config";
import { teamsConfigured } from "./teams-config";
import { telegramBotToken } from "./telegram-bot";

export { teamsConfigured };

export type ChatAppId = "whatsapp" | "telegram" | "imessage" | "slack" | "teams";

export type SetupChatAppId = Exclude<ChatAppId, "teams">;

export function slackConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  return Boolean(readSlackSettings(env));
}

/** Personal chat apps the deployment's environment sets up. Server only. */
export function configuredChatApps(env: NodeJS.ProcessEnv = process.env): SetupChatAppId[] {
  const apps: SetupChatAppId[] = [];
  if (readWhatsappSettings(env)) apps.push("whatsapp");
  if (telegramBotToken(env)) apps.push("telegram");
  if (readImessageSettings(env)) apps.push("imessage");
  return apps;
}

/** Chat apps a member can use in the team: the configured ones, plus connected team channels. */
export function teamChatApps(slackConnected: boolean, env: NodeJS.ProcessEnv = process.env, teamsConnected = false): ChatAppId[] {
  const configured: ChatAppId[] = configuredChatApps(env);
  if (slackConnected) configured.push("slack");
  if (teamsConnected && teamsConfigured(env)) configured.push("teams");
  return configured;
}

export async function connectedChatApps(organizationId: string | null) {
  const slack = organizationId && await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }).then((row) => row ?? null);
  const teams = organizationId && teamsConfigured() && await db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } });
  return teamChatApps(Boolean(slack), process.env, Boolean(teams));
}

const NAMES: Record<ChatAppId, string> = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage", slack: "Slack", teams: "Microsoft Teams" };

export function chatAppName(id: ChatAppId) {
  return NAMES[id];
}
