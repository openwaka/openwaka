import { listReadyMcpServers } from "../mcp-oauth-lock";
import { db, isCurrentImessageLink, isCurrentWhatsappLink, listConnectionAccounts, readImessageSettings, readWhatsappSettings } from "@waka/db";

import { configuredChatApps, slackConfigured, type ChatAppId } from "../chat-apps";
import type { OrgActor } from "./org-context";

/**
 * What the setup page shows as done for the signed-in member, read fresh on each request:
 * - `apps`: chat apps this deployment offers, Slack first; `linked`: Slack connected to the team, or the member's own
 *   WhatsApp, Telegram or iMessage linked;
 * - `tools`: the team has a connected account or MCP server the member can use;
 * - `routine`: the member has an active repeating task (a one-off task does not count);
 * - `teammates`: the team has another member.
 */
export async function readSetupProgress(actor: OrgActor) {
  const { organizationId, userId } = actor;
  const [member, slack, accounts, mcpServers, routine, others] = await Promise.all([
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
    listConnectionAccounts(organizationId, undefined, userId),
    listReadyMcpServers(organizationId),
    db.query.reminder.findFirst({ where: { organizationId, createdByUserId: userId, status: "active", kind: { ne: "once" } }, columns: { id: true } }),
    db.query.member.findFirst({ where: { organizationId, userId: { ne: userId } }, columns: { id: true } }),
  ]);
  const apps: ChatAppId[] = [...(slackConfigured() ? ["slack" as const] : []), ...configuredChatApps()];
  const linked = apps.filter((app) => {
    switch (app) {
      case "slack": return Boolean(slack);
      case "whatsapp": return isCurrentWhatsappLink(member?.whatsappBinding, readWhatsappSettings()?.displayNumber ?? null);
      case "telegram": return Boolean(member?.telegramBinding?.boundAt);
      case "imessage": return isCurrentImessageLink(member?.imessageBinding, readImessageSettings()?.line ?? null);
    }
  });
  return {
    apps,
    linked,
    tools: accounts.some(account => account.status === "active") || mcpServers.length > 0,
    routine: Boolean(routine),
    teammates: Boolean(others),
  };
}
