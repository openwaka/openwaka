import { db, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";

import { slackConfigured } from "../chat-apps";
import { teamsOffered } from "../teams-config";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

/**
 * When the two required setup steps start to apply: teams created at or after this time. Null leaves setup a guide that
 * never blocks, which is the default, and is also how an unreadable value behaves.
 */
export function setupRequiredFrom(env: NodeJS.ProcessEnv = process.env): Date | null {
  const value = env.WAKA_SETUP_REQUIRED_FROM?.trim();
  if (!value) return null;
  const from = new Date(value);
  if (!Number.isNaN(from.getTime())) return from;
  console.warn("WAKA_SETUP_REQUIRED_FROM is not a date, so setup blocks no one");
  return null;
}

const SETUP_COMPLETED_PREFIX = "openwaka:setup-completed";
const SETUP_COMPLETED_EXPIRES = new Date("2100-01-01T00:00:00.000Z");

/** Records that a team has already cleared required setup, so disconnecting its last tool later never re-blocks setup. */
export async function markSetupCompleted(organizationId: string) {
  await db.insert(tables.chatStateCache).values({
    keyPrefix: SETUP_COMPLETED_PREFIX,
    cacheKey: organizationId,
    value: "1",
    expiresAt: SETUP_COMPLETED_EXPIRES,
  }).onConflictDoNothing({ target: [tables.chatStateCache.keyPrefix, tables.chatStateCache.cacheKey] });
}

export async function recordSetupCompletedBeforeDisconnect(organizationId: string) {
  const [slack, teams] = await Promise.all([
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
  ]);
  if (slack || teams) await markSetupCompleted(organizationId);
}

/**
 * Whether this admin still has to add Waka to Slack or Microsoft Teams and connect a tool before the rest of the console
 * opens. Only admins can do the first step, so members never wait on it, and neither does a team that is offered neither app.
 *
 * It must not come back for a team that got past it. A configured API, account or MCP server counts, even
 * one that expired or that this admin cannot use, unlike the setup page's Done mark (`readSetupProgress`). A team that has
 * already completed setup or whose admin has used web chat stays past setup even after disconnecting the last tool.
 */
export async function setupRequired({ organizationId, userId, role }: OrgActor): Promise<boolean> {
  const from = setupRequiredFrom();
  if (!from || !isOrgAdminRole(role)) return false;
  // Approved teams start in chat, where their first task supplies the next step.
  if (await db.query.earlyAccessApplication.findFirst({
    where: { organizationId, claimedAt: { isNotNull: true } }, columns: { id: true },
  })) return false;
  const organization = await db.query.organization.findFirst({
    where: { id: organizationId, createdAt: { gte: from } }, columns: { id: true },
  });
  if (!organization || !(slackConfigured() || await teamsOffered(organizationId))) return false;
  const [completed, slack, teams, account, mcpServer, api] = await Promise.all([
    db.select({ cacheKey: tables.chatStateCache.cacheKey }).from(tables.chatStateCache).where(and(
      eq(tables.chatStateCache.keyPrefix, SETUP_COMPLETED_PREFIX),
      eq(tables.chatStateCache.cacheKey, organizationId),
    )).limit(1),
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    db.query.teamsConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
    // Without a label it is a first sign-in that has not finished.
    db.query.connection.findFirst({ where: { organizationId, accountLabel: { isNotNull: true } }, columns: { id: true } }),
    db.query.mcpServer.findFirst({ where: { organizationId }, columns: { id: true } }),
    db.query.customApi.findFirst({ where: { organizationId, credentialsSealed: { isNotNull: true } }, columns: { id: true } }),
  ]);
  if (completed.length > 0) return false;
  if ((slack || teams) && (account || mcpServer || api)) {
    await markSetupCompleted(organizationId).catch(() => {});
    return false;
  }
  return !await db.query.message.findFirst({
    where: { organizationId, createdByUserId: userId, role: "user", chat: { platform: "web" } }, columns: { id: true },
  });
}
