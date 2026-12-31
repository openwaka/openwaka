import { listReadyMcpServers } from "../mcp-oauth-lock";
import { db, isCurrentImessageLink, isCurrentWhatsappLink, listConnectionAccounts, readImessageSettings, readWhatsappSettings, tables, webThreadId } from "@waka/db";

import { WEB_CHAT_INTRO } from "@waka/protocol/web-chat";
import { and, eq, gt, isNull, or, sql } from "drizzle-orm";

import { configuredChatApps, slackConfigured } from "../chat-apps";
import { isTeamApp, type SetupChatApp } from "../setup-progress";
import { teamsOffered } from "../teams-config";
import type { OrgActor } from "./org-context";
import { claimStarterRewards } from "./starter-rewards";
import { isMemberCustomToolsAllowed } from "./team-settings";

/** Whether the team has a connected account, custom API or MCP server this member can use now. */
async function hasReadyTool(organizationId: string, userId: string, memberId?: string): Promise<boolean> {
  const allowPersonal = memberId ? await isMemberCustomToolsAllowed(organizationId) : false;
  const ownerMemberId = allowPersonal ? memberId : undefined;
  const [accounts, mcpServers, api] = await Promise.all([
    listConnectionAccounts(organizationId, undefined, userId),
    listReadyMcpServers(organizationId, ownerMemberId ? { ownerMemberId } : undefined),
    db.query.customApi.findFirst({
      where: {
        organizationId,
        enabled: true,
        credentialsSealed: { isNotNull: true },
        ...(ownerMemberId ? { OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId }] } : { ownerMemberId: { isNull: true } }),
      },
      columns: { id: true },
    }),
  ]);
  return accounts.some((account) => account.status === "active") || mcpServers.length > 0 || Boolean(api);
}

/** Web chat history records messages even when the turn did not create a billing row. */
async function hasTriedWebChat(memberId: string) {
  const history = tables.chatStateLists;
  const [message] = await db.select({ seq: history.seq }).from(history).where(and(
    eq(history.keyPrefix, "web"),
    eq(history.listKey, "msg-history:" + webThreadId(memberId)),
    or(isNull(history.expiresAt), gt(history.expiresAt, new Date())),
    sql`${history.value}::jsonb #>> '{author,userId}' = ${memberId}`,
    sql`${history.value}::jsonb #>> '{author,isMe}' = 'false'`,
    sql`trim(${history.value}::jsonb ->> 'text') IS DISTINCT FROM ${WEB_CHAT_INTRO}`,
  )).limit(1);
  return Boolean(message);
}

/**
 * What the setup page shows as done for the signed-in member, read fresh on each request:
 * - `apps`: chat apps this team can use, Slack and Microsoft Teams first; `linked`: Slack or Teams connected to the team, or
 *   the member's own WhatsApp, Telegram or iMessage linked;
 * - `tools`: the team has a connected account, custom API or MCP server the member can use;
 * - `teammates`: the team has another member;
 * - `tried`: the member has made a task of any kind or sent Waka a message;
 * - `rewards`: the team's starter credits by stage, granted here when a step has just unlocked one.
 */
export async function readSetupProgress(actor: OrgActor) {
  const { organizationId, userId } = actor;
  const [member, slack, teams, withTeams, tried, others] = await Promise.all([
    db.query.member.findFirst({
      where: { organizationId, userId },
      columns: { id: true },
      with: {
        whatsappBinding: { columns: { waUserId: true, teamNumber: true } },
        telegramBinding: { columns: { boundAt: true } },
        imessageBinding: { columns: { handle: true, line: true } },
      },
    }),
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    teamsOffered(organizationId),
    db.query.reminder.findFirst({ where: { organizationId, createdByUserId: userId }, columns: { id: true } })
      .then((task) => task ?? db.query.message.findFirst({ where: { organizationId, createdByUserId: userId, role: "user" }, columns: { id: true } })),
    db.query.member.findFirst({ where: { organizationId, userId: { ne: userId } }, columns: { id: true } }),
  ]);
  const tools = await hasReadyTool(organizationId, userId, member?.id);
  const apps: SetupChatApp[] = [
    ...(slackConfigured() ? ["slack" as const] : []), ...(withTeams ? ["teams" as const] : []), ...configuredChatApps(),
  ];
  const linked = apps.filter((app) => {
    switch (app) {
      case "slack": return Boolean(slack);
      case "teams": return Boolean(teams);
      case "whatsapp": return isCurrentWhatsappLink(member?.whatsappBinding, readWhatsappSettings()?.displayNumber ?? null);
      case "telegram": return Boolean(member?.telegramBinding?.boundAt);
      case "imessage": return isCurrentImessageLink(member?.imessageBinding, readImessageSettings()?.line ?? null);
    }
  });
  const rewards = await claimStarterRewards(organizationId, userId, (stage) =>
    stage === "slack" ? apps.some(isTeamApp) : stage === "chat_app" ? apps.some((app) => !isTeamApp(app)) : true);
  return {
    apps,
    linked,
    tools,
    teammates: Boolean(others),
    tried: Boolean(tried) || (member ? await hasTriedWebChat(member.id) : false),
    rewards,
  };
}
