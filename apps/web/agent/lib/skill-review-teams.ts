import { db } from "@waka/db";
import type { TeamsHandle, TeamsInvokeActivity, TeamsMessageActivity } from "eve/channels/teams";
import { z } from "zod";

import { appBaseURL } from "../../lib/auth/origin";
import { acceptLanguageLocale, emailLocale } from "../../lib/locale";
import { withOrg } from "../../lib/org-link";
import { decisionProblem, SKILL_REVIEW_COPY } from "../../lib/skill-review-copy";
import { decideSkill, pendingSkillDraft, skillCards } from "./skill-review";
import { teamsSettledSkillCard, teamsSkillCard } from "./skill-review-cards";
import { validService } from "./teams-directory";
import { currentTeamsSender, teamsSender } from "./teams-member";

/** An admin's answer to a skill card in Teams. Only the admin the card was sent to can answer it, in the same private chat. */

const submission = z.object({
  wakaSkill: z.string().regex(/^[\w-]{1,64}$/), decision: z.enum(["publish", "return"]), revision: z.string().optional(), reason: z.string().optional(),
});

/** Without its saved record (it expired or was never saved), a card cannot be matched to an admin. Point the person to the page instead. */
async function sayExpired(activity: TeamsMessageActivity | TeamsInvokeActivity, target: TeamsHandle, tenantId: string, organizationId: string) {
  if (!await teamsSender(activity, target, tenantId)) return;
  const { locale } = activity.raw;
  const copy = SKILL_REVIEW_COPY[acceptLanguageLocale(typeof locale === "string" ? locale : null) ?? "en"];
  const base = appBaseURL()?.replace(/\/+$/, "");
  await target.sendActivity({ textFormat: "markdown", text: base ? `${copy.expired}\n\n[${copy.open}](${base}${withOrg("/skills", organizationId)})` : copy.expired })
    .catch(() => console.warn("Could not answer an old Teams skill card"));
}

export async function submitTeamsSkill(
  activity: TeamsMessageActivity | TeamsInvokeActivity, target: TeamsHandle, later: (task: Promise<unknown>) => void = () => undefined,
): Promise<boolean> {
  const wrapped = z.object({ action: z.object({ data: submission }) }).safeParse(activity.value).data;
  const data = wrapped?.action.data ?? submission.safeParse(activity.value).data;
  if (!data) return false;
  const { tenantId, recipient, conversation, replyToId } = activity;
  if (activity.scope !== "personal" || conversation.isGroup || !tenantId || !replyToId || !validService(activity.serviceUrl) || target.conversationId !== conversation.id) return true;
  const link = await db.query.teamsConnection.findFirst({ where: { teamsTenantId: tenantId, botId: recipient.id }, columns: { id: true, organizationId: true } });
  if (!link) return true;
  const card = (await skillCards(data.wakaSkill)).find(item => item.platform === "teams" && item.tenantId === tenantId && item.conversationId === conversation.id);
  if (!card) {
    await sayExpired(activity, target, tenantId, link.organizationId);
    return true;
  }
  if (!await currentTeamsSender(activity, target, { teamsTenantId: tenantId, teamsConnectionId: link.id, userId: card.userId })) return true;

  const locale = emailLocale(card.locale);
  const copy = SKILL_REVIEW_COPY[locale];
  const actor = { organizationId: link.organizationId, userId: card.userId };
  const refresh = (message: object) => target.request("/v3/conversations/" + encodeURIComponent(conversation.id) + "/activities/" + encodeURIComponent(replyToId),
    JSON.parse(JSON.stringify(message)), { method: "PUT" }).catch(() => console.warn("Could not update a Teams skill card"));
  const result = await decideSkill(actor, data.wakaSkill,
    data.decision === "publish" ? { action: "publish", revision: data.revision ?? "" } : { action: "return", reason: data.reason ?? "" }, "teams", later);
  if (result.submission && result.submission.status !== "pending") await refresh(teamsSettledSkillCard(result.submission, locale));
  else if (!result.ok) {
    if (result.error === "forbidden" || result.error === "not_found") await target.sendActivity(copy.adminOnly).catch(() => undefined);
    else {
      const draft = await pendingSkillDraft(actor, data.wakaSkill);
      if (draft) await refresh(teamsSkillCard(draft, actor.organizationId, locale, result.error === "reason_invalid" ? copy.reason : decisionProblem(result.error, locale)));
    }
  }
  return true;
}
