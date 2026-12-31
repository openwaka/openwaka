import { db, type NextStepMessageRef, type StoredNextStepActionSet } from "@waka/db";
import type { Locale } from "@waka/protocol/locale";
import { formatScheduleStateText, NEXT_STEP_COPY, type NextStepAction } from "@waka/protocol/next-step-actions";
import type { TeamsOutboundActivity } from "eve/channels/teams";

import { appBaseURL } from "../../lib/auth/origin";
import { withOrg } from "../../lib/org-link";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { readTeamsSettings } from "../../lib/teams-config";
import { requestSlack } from "./slack-webhook";
import { adaptiveCard, linkAction, runs } from "./teams-approval-card";
import { installedTeamsHandle, validService } from "./teams-directory";

export const SLACK_NEXT_STEP_ACTION_PREFIX = "waka_next_step:";
const TEAMS_NEXT_STEP_VERB = "waka.next_step";

export function nextStepTaskUrl(orgId: string, taskId: string, env: Record<string, string | undefined> = process.env): string | null {
  const base = appBaseURL(env);
  if (!base || !/^https?:\/\//i.test(base)) return null;
  try {
    const resolved = new URL(withOrg(`/reminders/${taskId}`, orgId), base).href;
    return /^https?:\/\//i.test(resolved) ? resolved : null;
  } catch {
    return null;
  }
}

export const slackButtonLabel = (action: NextStepAction) => [...action.label].slice(0, 75).join("");

/** Build Slack Block Kit blocks for an open set of next-step buttons. */
export function slackNextStepOpenMessage(token: string, actions: readonly NextStepAction[], locale: Locale): { text: string; blocks: Record<string, unknown>[] } {
  const copy = NEXT_STEP_COPY[locale];
  return {
    text: copy.cardPrompt,
    blocks: [
      {
        type: "actions",
        block_id: `waka_next_step_${token.slice(0, 12)}`,
        elements: actions.map((action, index) => ({
          type: "button",
          action_id: `${SLACK_NEXT_STEP_ACTION_PREFIX}${index}`,
          text: { type: "plain_text", text: slackButtonLabel(action), emoji: true },
          value: JSON.stringify({ t: token, i: index }),
        })),
      },
    ],
  };
}

/** Build Slack Block Kit message after a button is clicked or updated with schedule state. */
export function slackNextStepSettledMessage(record: StoredNextStepActionSet, isRoom: boolean): { text: string; blocks: Record<string, unknown>[] } {
  const locale = record.locale;
  const copy = NEXT_STEP_COPY[locale];
  const chosen = typeof record.chosenIndex === "number" ? record.actions[record.chosenIndex] : undefined;
  const lines: string[] = [];
  if (chosen && isRoom) lines.push(copy.chose(record.requesterName, chosen.label));
  if (record.scheduleState) {
    let line = formatScheduleStateText(record.scheduleState, locale);
    if (record.scheduleState.status === "scheduled") {
      const url = nextStepTaskUrl(record.orgId, record.scheduleState.taskId);
      if (url) line += ` <${url}|${copy.viewOrCancel}>`;
    }
    lines.push(line);
  } else if (chosen && !isRoom) {
    lines.push(chosen.label);
  }
  const text = lines.join("\n") || copy.expired;
  return {
    text,
    blocks: [{ type: "context", elements: [{ type: "mrkdwn", text }] }],
  };
}

/** Build Slack retired message (buttons removed when requester writes something else or buttons expire). */
export function slackNextStepRetiredMessage(locale: Locale): { text: string; blocks: Record<string, unknown>[] } {
  const text = NEXT_STEP_COPY[locale].expired;
  return { text, blocks: [{ type: "context", elements: [{ type: "mrkdwn", text }] }] };
}

/** Build Teams Adaptive Card (version 1.5 with Action.Execute) for open next-step buttons. */
export function teamsNextStepOpenCard(token: string, actions: readonly NextStepAction[], locale: Locale): TeamsOutboundActivity {
  const copy = NEXT_STEP_COPY[locale];
  return adaptiveCard({
    body: [runs({ text: copy.cardPrompt, isSubtle: true })],
    actions: actions.map((action, index) => ({
      type: "Action.Execute",
      verb: TEAMS_NEXT_STEP_VERB,
      title: [...action.label].slice(0, 60).join(""),
      data: { wakaNextStep: token, index },
    })),
  });
}

/** Build Teams Adaptive Card after a button is clicked or schedule state updates. */
export function teamsNextStepSettledCard(record: StoredNextStepActionSet, isRoom: boolean): TeamsOutboundActivity {
  const locale = record.locale;
  const copy = NEXT_STEP_COPY[locale];
  const chosen = typeof record.chosenIndex === "number" ? record.actions[record.chosenIndex] : undefined;
  const body: object[] = [];
  if (chosen && isRoom) body.push(runs({ text: copy.chose(record.requesterName, chosen.label) }));
  let actions: object[] = [];
  if (record.scheduleState) {
    body.push(runs({ text: formatScheduleStateText(record.scheduleState, locale) }));
    if (record.scheduleState.status === "scheduled") {
      const url = nextStepTaskUrl(record.orgId, record.scheduleState.taskId);
      if (url) actions = linkAction({ title: copy.viewOrCancel, url });
    }
  } else if (chosen && !isRoom) {
    body.push(runs({ text: chosen.label, isSubtle: true }));
  }
  if (!body.length) body.push(runs({ text: copy.expired, isSubtle: true }));
  return adaptiveCard({ body, ...(actions.length ? { actions } : {}) });
}

/** Build Teams retired card (no buttons left). */
export function teamsNextStepRetiredCard(locale: Locale): TeamsOutboundActivity {
  return adaptiveCard({ body: [runs({ text: NEXT_STEP_COPY[locale].expired, isSubtle: true })] });
}

async function updateSlackMessage(ref: Extract<NextStepMessageRef, { channel: "slack" }>, payload: { text: string; blocks: Record<string, unknown>[] }) {
  const connection = await slackConnectionForTeam(ref.teamId, true);
  if (!connection) return;
  await requestSlack(connection, "chat.update", {
    channel: ref.channelId,
    ts: ref.ts,
    text: payload.text,
    blocks: payload.blocks,
  }).catch(() => console.warn("Could not update Slack next-step buttons"));
}

async function updateTeamsCard(orgId: string, ref: Extract<NextStepMessageRef, { channel: "teams" }>, card: TeamsOutboundActivity) {
  const settings = readTeamsSettings();
  if (!settings || !validService(ref.serviceUrl)) return;
  const link = await db.query.teamsConnection.findFirst({
    where: { organizationId: orgId, teamsTenantId: ref.tenantId },
    columns: { botId: true },
  });
  if (!link?.botId) return;
  const handle = installedTeamsHandle(settings, {
    tenantId: ref.tenantId,
    conversationId: ref.conversationId,
    conversationType: ref.conversationType as "personal" | "channel" | "groupChat",
    serviceUrl: ref.serviceUrl,
    bot: { id: link.botId },
  }, AbortSignal.timeout(5_000));
  await handle.request(
    `/v3/conversations/${encodeURIComponent(ref.conversationId)}/activities/${encodeURIComponent(ref.activityId)}`,
    JSON.parse(JSON.stringify(card)),
    { method: "PUT" },
  ).catch(() => console.warn("Could not update Teams next-step card"));
}

/** Sync a settled/updated action set's Slack message or Teams card (no-op for web). */
export async function syncNextStepMessage(record: StoredNextStepActionSet): Promise<void> {
  const ref = record.messageRef;
  if (!ref) return;
  if (ref.channel === "slack") {
    const isRoom = !ref.channelId.startsWith("D");
    const payload = record.status === "retired"
      ? slackNextStepRetiredMessage(record.locale)
      : slackNextStepSettledMessage(record, isRoom);
    await updateSlackMessage(ref, payload);
  } else if (ref.channel === "teams") {
    const isRoom = ref.conversationType !== "personal";
    const card = record.status === "retired"
      ? teamsNextStepRetiredCard(record.locale)
      : teamsNextStepSettledCard(record, isRoom);
    await updateTeamsCard(record.orgId, ref, card);
  }
}

/** Strip buttons from a retired Slack or Teams message when the requester sends a new message. */
export async function retireChannelNextStepMessage(record: StoredNextStepActionSet): Promise<void> {
  const ref = record.messageRef;
  if (!ref) return;
  if (ref.channel === "slack") {
    await updateSlackMessage(ref, slackNextStepRetiredMessage(record.locale));
  } else if (ref.channel === "teams") {
    await updateTeamsCard(record.orgId, ref, teamsNextStepRetiredCard(record.locale));
  }
}

