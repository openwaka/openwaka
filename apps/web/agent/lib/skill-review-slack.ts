import { db } from "@waka/db";

import { isOrgAdminRole } from "../../lib/api/org-role";
import { skillSubmissionSummary } from "../../lib/api/skill-submissions";
import { emailLocale, type Locale } from "../../lib/locale";
import { SKILL_REVIEW_COPY, skillOutcome } from "../../lib/skill-review-copy";
import { memberLocale } from "./connector-sign-in";
import { decideSkill, pendingSkillDraft } from "./skill-review";
import { SKILL_ACTIONS, slackFileView, slackNoticeView, slackReturnView, slackSettledSkillCard, slackSkillCard } from "./skill-review-cards";
import { resolveSlackMember } from "./slack-member";
import { requestSlack, type slackWebhookPayload, type SlackWebhookConnection } from "./slack-webhook";

/** An admin's answer to a skill card in Slack: publish, return with a reason typed in a form, or open one of its files. */

type Payload = NonNullable<ReturnType<typeof slackWebhookPayload>["payload"]>;
type Later = (task: Promise<unknown>) => void;

function parsed(value: string | undefined): { id?: string; revision?: string; path?: string } {
  try { return JSON.parse(value ?? "{}") ?? {}; } catch { return {}; }
}

/** The person who clicked, as a current admin of this team. The buttons name a draft and never grant access to it. */
async function clickingAdmin(payload: Payload, connection: SlackWebhookConnection) {
  const slackUserId = payload.user?.id;
  if (!slackUserId || payload.team?.id !== connection.slackTeamId) return null;
  const member = await resolveSlackMember(slackUserId, connection.slackTeamId, false, true);
  if (member?.orgId !== connection.organizationId) return null;
  const [row, locale] = await Promise.all([
    db.query.member.findFirst({ where: { id: member.memberId, organizationId: member.orgId }, columns: { role: true } }), memberLocale(member.userId),
  ]);
  return { organizationId: member.orgId, userId: member.userId, isAdmin: isOrgAdminRole(row?.role), locale: emailLocale(locale) };
}

export async function handleSkillAction(payload: Payload, connection: SlackWebhookConnection, later: Later) {
  const action = payload.actions?.[0];
  const { id, revision, path } = parsed(action?.value);
  if (!action?.action_id || !id) return;
  const { botToken } = connection;
  const { trigger_id } = payload;
  const channel = payload.channel?.id;
  const ts = payload.message?.ts;
  // Slack accepts a form for three seconds after the click, so open it first and fill it in.
  const opened = action.action_id === SKILL_ACTIONS.publish || !trigger_id ? null
    : await requestSlack({ botToken }, "views.open", { trigger_id, view: slackNoticeView("Waka", "…", "en") });
  const viewId = (opened?.view as { id?: unknown } | undefined)?.id;
  const show = (view: Record<string, unknown>) => requestSlack({ botToken }, "views.update", { view_id: viewId, view });

  const admin = await clickingAdmin(payload, connection);
  const locale: Locale = admin?.locale ?? "en";
  const copy = SKILL_REVIEW_COPY[locale];
  const refresh = (card: Record<string, unknown>) => channel?.startsWith("D") && ts ? requestSlack({ botToken }, "chat.update", { channel, ts, ...card }) : undefined;
  if (!admin?.isAdmin) {
    if (typeof viewId === "string") await show(slackNoticeView(copy.return, copy.adminOnly, locale));
    else if (channel?.startsWith("D")) await requestSlack({ botToken }, "chat.postMessage", { channel, text: copy.adminOnly });
    return;
  }
  if (action.action_id === SKILL_ACTIONS.publish) {
    const result = await decideSkill(admin, id, { action: "publish", revision: revision ?? "" }, "slack", later);
    if (result.submission && result.submission.status !== "pending") return refresh(slackSettledSkillCard(result.submission, locale));
    const draft = await pendingSkillDraft(admin, id);
    if (draft) await refresh(slackSkillCard(draft, locale, !result.ok && result.error === "skill_changed" ? copy.changed : copy.failed));
    return;
  }
  const submission = await skillSubmissionSummary(admin.organizationId, id);
  if (!submission || typeof viewId !== "string") return;
  const outcome = skillOutcome(submission, locale);
  if (outcome) {
    await Promise.all([show(slackNoticeView(submission.name, outcome, locale)), refresh(slackSettledSkillCard(submission, locale))]);
  } else if (action.action_id === SKILL_ACTIONS.return) await show(slackReturnView(submission, locale));
  else if (path) {
    const draft = await pendingSkillDraft(admin, id);
    if (draft) await show(slackFileView(draft, path, locale));
  }
}

/** The return form. Slack closes it on an empty answer and shows a problem in its place. */
export async function submitSkillReturn(payload: Payload, connection: SlackWebhookConnection, later: Later): Promise<Response> {
  const { view } = payload;
  const { id } = parsed(view?.private_metadata);
  if (!id) return new Response(null);
  const admin = await clickingAdmin(payload, connection);
  const locale: Locale = admin?.locale ?? "en";
  const copy = SKILL_REVIEW_COPY[locale];
  const notice = (text: string) => Response.json({ response_action: "update", view: slackNoticeView(copy.return, text, locale) });
  if (!admin?.isAdmin) return notice(copy.adminOnly);
  const reason = view?.state?.values?.reason?.reason?.value ?? "";
  if (!reason.trim()) return Response.json({ response_action: "errors", errors: { reason: copy.reason } });
  const result = await decideSkill(admin, id, { action: "return", reason }, "slack", later);
  if (result.ok) return new Response(null);
  return notice(result.submission ? skillOutcome(result.submission, locale) ?? copy.failed : copy.failed);
}
