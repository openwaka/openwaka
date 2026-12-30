import {
  attachNextStepMessageRef,
  billingEnabled,
  db,
  findNextStepActionSetByToken,
  generateNextStepToken,
  readAvailableCredits,
  retireActiveNextStepActions,
  saveNextStepActionSet,
} from "@waka/db";
import { NEXT_STEP_COPY } from "@waka/protocol/next-step-actions";
import type { RouteHandlerArgs } from "eve/channels";
import type { SessionView } from "eve/events";
import { z } from "zod";

import { isNextStepEnabled } from "../../lib/api/team-settings";
import { isLocale, type Locale } from "../../lib/locale";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { chatAudience, verifiedInteractiveChat } from "./chat-audience";
import {
  conversationTurnsFromView,
  inspectTurnForNextStep,
  writeNextStepResult,
} from "./next-step";
import {
  dispatchNextStepClick,
  trackNextStepActionsShown,
} from "./next-step-dispatch";
import {
  retireChannelNextStepMessage,
  SLACK_NEXT_STEP_ACTION_PREFIX,
  slackNextStepOpenMessage,
  slackNextStepRetiredMessage,
  syncNextStepMessage,
} from "./next-step-notify";
import { slackSessionAddress, slackThreadTarget } from "./slack-auth";
import { resolveSlackMember } from "./slack-member";
import { slackTeamLocale } from "./slack-follow";
import { postSlackResponseNotice } from "./slack-sign-in";
import { fetchSlack, requestSlack, type SlackWebhookConnection } from "./slack-webhook";
import { isExternalSlackSender, memberScope, type MemberAuth } from "./tool-support";

export { SLACK_NEXT_STEP_ACTION_PREFIX };

const slackActionPayload = z.object({ t: z.string().min(8).max(128), i: z.number().int().min(0).max(5) });

const slackNextStepConversationKey = (teamId: string, channelId: string, threadTs: string) =>
  `${teamId}:${channelId}:${threadTs}`;

async function memberInfo(userId: string, orgId: string): Promise<{ name: string; locale: Locale }> {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { name: true, locale: true } });
  const fallbackLocale = await slackTeamLocale(orgId);
  return {
    name: user?.name?.trim() || "the requester",
    locale: isLocale(user?.locale) ? user.locale : fallbackLocale,
  };
}

/**
 * Offer 1–3 clickable next-step buttons after a completed Slack reply that performed substantive work.
 * Skips external rooms, scheduled/event runs, quiet follows, failed turns, and teams with the switch off.
 */
export async function offerSlackNextStepActions(params: {
  sessionId: string;
  turnId: string;
  auth: MemberAuth;
  view: SessionView;
  teamId: string;
  channelId: string;
  threadTs: string;
  internal: boolean;
  postMessage: (msg: { text: string; blocks: Record<string, unknown>[] }) => Promise<{ ts?: string } | null>;
}): Promise<void> {
  const current = params.auth.current;
  const scope = memberScope(params.auth);
  if (!current || !scope?.userId || !scope.memberId) return;
  if (!params.internal || isExternalSlackSender(params.auth)) return;
  if (current.attributes.scheduledOccurrenceId || current.attributes.scheduledSegmentId || current.attributes.eventRunId) return;
  if (usesModelEndpoint(process.env)) return;
  if (!await isNextStepEnabled(scope.orgId)) return;
  if (billingEnabled() && (await readAvailableCredits(scope.orgId)).available <= BigInt(0)) return;

  const turnMeta = inspectTurnForNextStep(params.view, params.turnId);
  if (!turnMeta.didWork || turnMeta.hasFailure) return;

  const turns = conversationTurnsFromView(params.view);
  if (!turns.length) return;

  const conversationKey = slackNextStepConversationKey(params.teamId, params.channelId, params.threadTs);
  const { name, locale } = await memberInfo(scope.userId, scope.orgId);

  const generated = await writeNextStepResult(turns, params.auth, { sessionId: params.sessionId, turnId: params.turnId }, {
    channel: "slack",
    conversationKey,
    orgId: scope.orgId,
    memberId: scope.memberId,
    userId: scope.userId,
    locale,
    allowSuggestion: false,
    allowActions: true,
    usedPaidData: turnMeta.usedPaidData,
    hasFailure: turnMeta.hasFailure,
  }).catch(() => null);
  if (!generated || !generated.actions.length) return;

  const token = generateNextStepToken();
  const saved = await saveNextStepActionSet({
    token,
    orgId: scope.orgId,
    memberId: scope.memberId,
    userId: scope.userId,
    requesterName: name,
    locale,
    channel: "slack",
    conversationKey,
    replyId: `${params.sessionId}:${params.turnId}`,
    sessionId: params.sessionId,
    auth: {
      authenticator: current.authenticator,
      principalId: current.principalId,
      principalType: current.principalType,
      attributes: current.attributes,
    },
    actions: generated.actions,
  });
  const posted = await params.postMessage(slackNextStepOpenMessage(token, generated.actions, locale)).catch(() => null);
  if (posted?.ts) {
    await attachNextStepMessageRef(scope.orgId, scope.memberId, "slack", conversationKey, token, {
      channel: "slack",
      teamId: params.teamId,
      channelId: params.channelId,
      ts: posted.ts,
      threadTs: params.threadTs,
    }).catch(() => undefined);
    trackNextStepActionsShown(saved);
  }
}

/** Retire active open buttons when the requester sends a new message in this Slack thread/DM. */
export async function retireSlackNextStepActions(
  orgId: string, memberId: string, teamId: string, channelId: string, threadTs: string,
): Promise<void> {
  const retired = await retireActiveNextStepActions(orgId, memberId, "slack", slackNextStepConversationKey(teamId, channelId, threadTs)).catch(() => null);
  if (retired) await retireChannelNextStepMessage(retired).catch(() => undefined);
}

/** Handle a Slack `block_actions` click on a next-step button. */
export async function handleSlackNextStepAction(params: {
  actionValue: string;
  userId: string;
  teamId: string;
  channelId: string;
  messageTs?: string;
  responseUrl?: string;
  connection: SlackWebhookConnection;
  args: RouteHandlerArgs<unknown>;
}): Promise<void> {
  const { connection, userId, teamId, channelId, responseUrl, args } = params;
  const fallbackLocale = await slackTeamLocale(connection.organizationId);
  const tellEphemeral = async (text: string) => {
    if (responseUrl) await postSlackResponseNotice(responseUrl, text, fetchSlack).catch(() => undefined);
  };
  const stripMessage = async (locale: Locale) => {
    if (!params.messageTs) return;
    const retired = slackNextStepRetiredMessage(locale);
    await requestSlack(connection, "chat.update", { channel: channelId, ts: params.messageTs, text: retired.text, blocks: retired.blocks }).catch(() => undefined);
  };

  let parsedRaw: unknown;
  try { parsedRaw = JSON.parse(params.actionValue); } catch { return; }
  const parsed = slackActionPayload.safeParse(parsedRaw).data;
  if (!parsed || teamId !== connection.slackTeamId) return;

  const stored = await findNextStepActionSetByToken(connection.organizationId, parsed.t);
  if (!stored || stored.status === "retired") {
    await stripMessage(stored?.locale ?? fallbackLocale);
    await tellEphemeral(NEXT_STEP_COPY[stored?.locale ?? fallbackLocale].expired);
    return;
  }

  const member = await resolveSlackMember(userId, teamId, false, true);
  if (!member || member.memberId !== stored.memberId || member.orgId !== stored.orgId) {
    await tellEphemeral(NEXT_STEP_COPY[stored.locale].requesterOnly(stored.requesterName));
    return;
  }

  // Re-verify membership and room audience (no outsiders joined since buttons were shown).
  const currentAuth = {
    current: {
      authenticator: stored.auth.authenticator,
      principalId: stored.auth.principalId,
      principalType: stored.auth.principalType as "user",
      attributes: Object.fromEntries(
        Object.entries(stored.auth.attributes).filter((e): e is [string, string] => typeof e[1] === "string"),
      ),
    },
  };
  const ok = await verifiedInteractiveChat({ id: stored.sessionId, auth: currentAuth }, undefined, () => chatAudience(currentAuth)).catch(() => false);
  if (!ok) {
    await stripMessage(stored.locale);
    await tellEphemeral(NEXT_STEP_COPY[stored.locale].expired);
    return;
  }

  const result = await dispatchNextStepClick({
    orgId: stored.orgId,
    memberId: stored.memberId,
    token: stored.token,
    actionIndex: parsed.i,
    attachSession: args.attachSession,
    afterSend: async (record) => {
      await syncNextStepMessage(record).catch(() => undefined);
    },
    onSessionGone: async ({ record, message, auth, idempotencyKey }) => {
      const slackThread = typeof auth.attributes.slackThreadId === "string" ? auth.attributes.slackThreadId : null;
      if (!slackThread) return false;
      const target = slackThreadTarget(slackThread);
      if (!target.channelId) return false;
      const address = slackSessionAddress(slackThread, connection, auth.attributes);
      await args.from(address).send(message, { auth, turnPolicy: "queue", idempotencyKey });
      await syncNextStepMessage(record).catch(() => undefined);
      return true;
    },
  });

  if (result.status === "already_handled" || result.status === "expired") {
    await tellEphemeral(NEXT_STEP_COPY[stored.locale].expired);
  } else if (result.status === "failed") {
    await tellEphemeral(NEXT_STEP_COPY[stored.locale].actionFailed);
  }
}
