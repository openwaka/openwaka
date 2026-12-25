import type { TeamsHandle } from "eve/channels/teams";
import { z } from "zod";

import { appBaseURL } from "../../lib/auth/origin";
import { emailLocale } from "../../lib/locale";
import { withOrg } from "../../lib/org-link";
import { decisionProblem, SKILL_REVIEW_COPY } from "../../lib/skill-review-copy";
import { decideSkill, pendingSkillDraft, skillCards } from "./skill-review";
import { teamsSettledSkillCard, teamsSkillCard } from "./skill-review-cards";
import { pressedData, pressLocale, privatePress, type TeamsPress } from "./teams-card-press";
import { currentTeamsSender, teamsSender } from "./teams-member";

/** An admin's answer to a skill card in Teams. Only the admin the card was sent to can answer it, in the same private chat. */

const submission = z.object({
  wakaSkill: z.string().regex(/^[\w-]{1,64}$/), decision: z.enum(["publish", "return"]), revision: z.string().optional(), reason: z.string().optional(),
});

/** Without its saved record (it expired or was never saved), a card cannot be matched to an admin. Point the person to the page instead. */
async function sayExpired(activity: TeamsPress, target: TeamsHandle, tenantId: string, organizationId: string) {
  if (!await teamsSender(activity, target, tenantId)) return;
  const copy = SKILL_REVIEW_COPY[pressLocale(activity)];
  const base = appBaseURL()?.replace(/\/+$/, "");
  await target.sendActivity({ textFormat: "markdown", text: base ? `${copy.expired}\n\n[${copy.open}](${base}${withOrg("/skills", organizationId)})` : copy.expired })
    .catch(() => console.warn("Could not answer an old Teams skill card"));
}

export async function submitTeamsSkill(
  activity: TeamsPress, target: TeamsHandle, later: (task: Promise<unknown>) => void = () => undefined,
): Promise<boolean> {
  const data = pressedData(activity, submission);
  if (!data) return false;
  const press = await privatePress(activity, target);
  if (!press) return true;
  const { tenantId, link, replaceCard: refresh } = press;
  const card = (await skillCards(data.wakaSkill)).find(item => item.platform === "teams" && item.tenantId === tenantId && item.conversationId === activity.conversation.id);
  if (!card) {
    await sayExpired(activity, target, tenantId, link.organizationId);
    return true;
  }
  if (!await currentTeamsSender(activity, target, { teamsTenantId: tenantId, teamsConnectionId: link.id, userId: card.userId })) return true;

  const locale = emailLocale(card.locale);
  const copy = SKILL_REVIEW_COPY[locale];
  const actor = { organizationId: link.organizationId, userId: card.userId };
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
