import { db, listConnectionAccounts, tables } from "@waka/db";
import { and, eq, inArray } from "drizzle-orm";
import { scheduledSlackMember } from "../../agent/lib/slack-member";
import { captureProductEvent } from "../analytics/product-server";
import { getAutomationTemplate, listAutomationTemplates, localizeAutomationTemplate, type AutomationTemplate, type MemberTemplate } from "../automation-templates";
import { isLocale, requestLocale, type Locale } from "../locale";
import { slackConnectionForTeam, slackOpenUrl } from "../slack-connection";
import type { OrgActor } from "./org-context";

const cache = tables.chatStateCache;
const keyPrefix = "automation-template-install";

function installKey({ organizationId, userId }: OrgActor, { id, scope }: AutomationTemplate) {
  return `${organizationId}:${scope}:${scope === "personal" ? userId : "team"}:${id}`;
}

function templateLocale(request: Request) {
  const locale = new URL(request.url).searchParams.get("locale");
  return isLocale(locale) ? locale : requestLocale(request.headers) ?? "en";
}

export async function memberTemplates(actor: OrgActor, request: Request): Promise<MemberTemplate[]> {
  return localizedMemberTemplates(actor, templateLocale(request));
}

export async function localizedMemberTemplates(actor: OrgActor, locale: Locale): Promise<MemberTemplate[]> {
  const items = listAutomationTemplates(locale);
  const { organizationId, userId } = actor;
  const [installs, accounts, slack] = await Promise.all([
    db.select({ key: cache.cacheKey, at: cache.updatedAt }).from(cache)
      .where(and(eq(cache.keyPrefix, keyPrefix), inArray(cache.cacheKey, items.map(item => installKey(actor, item))))),
    listConnectionAccounts(organizationId, undefined, userId),
    db.query.slackConnection.findFirst({ where: { organizationId }, columns: { id: true } }),
  ]);
  const dates = new Map(installs.map(row => [row.key, row.at.toISOString()]));
  return items.map(item => {
    const installedAt = dates.get(installKey(actor, item)) ?? null;
    const missingTools = item.recommendedTools.filter(tool => tool === "slack" ? !slack :
      !accounts.some(account => account.provider === tool && account.status === "active" &&
        (item.scope === "personal" || account.scope === "team")));
    return { ...item, installed: installedAt !== null, installedAt, missingTools };
  });
}

// Reuse the scheduler's verified workspace identity. A directory failure must never block web setup.
async function linkedSlackUrl({ organizationId, userId }: OrgActor) {
  const workspace = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
  if (!workspace) return null;
  const [connection, member] = await Promise.all([
    slackConnectionForTeam(workspace.slackTeamId, true),
    db.query.member.findFirst({
      where: { organizationId, userId }, columns: { id: true }, with: { user: { columns: { email: true } } },
    }),
  ]);
  if (!member || connection?.organizationId !== organizationId) return null;
  const linked = await scheduledSlackMember(connection.botToken, workspace.slackTeamId, organizationId,
    member.user.email, undefined, AbortSignal.timeout(3000));
  return linked?.id === member.id ? slackOpenUrl(connection) : null;
}

export async function installTemplate(actor: OrgActor, request: Request, id: string, options: {
  rerun?: boolean; preferredChannel?: "web" | "slack";
}) {
  const definition = getAutomationTemplate(id);
  if (!definition) return null;
  const template = localizeAutomationTemplate(definition, templateLocale(request));
  const [inserted] = await db.insert(cache).values({
    keyPrefix, cacheKey: installKey(actor, template), value: "1", expiresAt: null,
  }).onConflictDoNothing().returning({ at: cache.updatedAt });
  const alreadyInstalled = !inserted && !options.rerun;
  const slackUrl = options.preferredChannel === "web" ? null : await linkedSlackUrl(actor).catch(() => null);
  const destination = slackUrl ? "slack" : "web";
  if (!alreadyInstalled) {
    captureProductEvent("waka_automation_template_started", { orgId: actor.organizationId, userId: actor.userId }, {
      category: template.category, scope: template.scope, rerun: !inserted, destination,
    });
  }
  const setupPrompt = template.setupPrompt;
  return { ok: true, alreadyInstalled, destination, slackUrl, setupPrompt, chatUrl: `/chat?prompt=${encodeURIComponent(setupPrompt)}` };
}
