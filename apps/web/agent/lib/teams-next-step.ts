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
import type { TeamsHandle, TeamsInvokeActivity } from "eve/channels/teams";
import type { SessionView } from "eve/events";
import { z } from "zod";

import { isNextStepEnabled } from "../../lib/api/team-settings";
import { isLocale, type Locale } from "../../lib/locale";
import { usesModelEndpoint } from "../../lib/model-endpoint";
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
  syncNextStepMessage,
  teamsNextStepOpenCard,
  teamsNextStepRetiredCard,
} from "./next-step-notify";
import { pressedData, pressLocale } from "./teams-card-press";
import { teamsChecked } from "./teams-channel-members";
import { validService, verifyRoom } from "./teams-directory";
import { teamsSender } from "./teams-member";
import { memberScope, type MemberAuth } from "./tool-support";


const nextStepPressSchema = z.object({
  wakaNextStep: z.string().min(8).max(128),
  index: z.number().int().min(0).max(5),
});

const teamsNextStepConversationKey = (tenantId: string, conversationId: string) =>
  `${tenantId}:${conversationId}`;

function invokeMessage(message: string) {
  return {
    statusCode: 200,
    type: "application/vnd.microsoft.activity.message",
    value: message,
  };
}

/**
 * Offer 1–3 clickable Adaptive Card (`Action.Execute`) buttons after a completed Teams reply that did substantive work.
 * Skips external rooms, scheduled runs, unmentioned follows, failed turns, and teams with the switch off.
 */
export async function offerTeamsNextStepActions(params: {
  sessionId: string;
  turnId: string;
  auth: MemberAuth;
  view: SessionView;
  tenantId: string;
  serviceUrl: string;
  conversationId: string;
  conversationType: string;
  postCard: (card: object) => Promise<{ id?: string } | null>;
  checkRoom?: () => Promise<{ value?: unknown }>;
}): Promise<void> {
  const current = params.auth.current;
  const scope = memberScope(params.auth);
  if (!current || !scope?.userId || !scope.memberId) return;
  if (current.attributes.teamsExternalFingerprint || current.attributes.scheduledOccurrenceId || current.attributes.scheduledSegmentId || current.attributes.teamsFollow === "true") {
    return;
  }
  if (usesModelEndpoint(process.env)) return;
  if (!await isNextStepEnabled(scope.orgId)) return;
  if (billingEnabled() && (await readAvailableCredits(scope.orgId)).available <= BigInt(0)) return;

  // Verify room still has no external participants before posting buttons.
  const checked = params.checkRoom
    ? await params.checkRoom()
    : await teamsChecked(() => verifyRoom(scope.orgId, scope.userId!, current.attributes));
  if (!checked.value) return;

  const turnMeta = inspectTurnForNextStep(params.view, params.turnId);
  if (!turnMeta.didWork || turnMeta.hasFailure) return;

  const turns = conversationTurnsFromView(params.view);
  if (!turns.length) return;

  const user = await db.query.user.findFirst({ where: { id: scope.userId }, columns: { name: true, locale: true } });
  const locale: Locale = isLocale(user?.locale) ? user.locale : "en";
  const requesterName = user?.name?.trim() || "the requester";
  const conversationKey = teamsNextStepConversationKey(params.tenantId, params.conversationId);

  const generated = await writeNextStepResult(turns, params.auth, { sessionId: params.sessionId, turnId: params.turnId }, {
    channel: "teams",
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
    requesterName,
    locale,
    channel: "teams",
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

  const posted = await params.postCard(teamsNextStepOpenCard(token, generated.actions, locale)).catch(() => null);
  if (posted?.id) {
    await attachNextStepMessageRef(scope.orgId, scope.memberId, "teams", conversationKey, token, {
      channel: "teams",
      tenantId: params.tenantId,
      serviceUrl: params.serviceUrl,
      conversationId: params.conversationId,
      activityId: posted.id,
      conversationType: params.conversationType,
    }).catch(() => undefined);
    trackNextStepActionsShown(saved);
  }
}

/** Retire active open buttons when the requester sends a new message in this Teams conversation. */
export async function retireTeamsNextStepActions(
  orgId: string, memberId: string, tenantId: string, conversationId: string,
): Promise<void> {
  const retired = await retireActiveNextStepActions(orgId, memberId, "teams", teamsNextStepConversationKey(tenantId, conversationId)).catch(() => null);
  if (retired) await retireChannelNextStepMessage(retired).catch(() => undefined);
}

/**
 * Handle a Teams `Action.Execute` invoke click on a next-step button.
 * Returns `{ handled: false }` if the invoke belongs to another card type;
 * otherwise returns `{ handled: true, response }` where `response` is a Teams Universal Action invoke payload
 * visible ONLY to the clicker (while requester clicks also PUT-update the card globally for everyone in the room).
 */
export async function handleTeamsNextStepInvoke(params: {
  activity: TeamsInvokeActivity;
  target: TeamsHandle;
  attachSession: RouteHandlerArgs<unknown>["attachSession"];
  waitUntil: RouteHandlerArgs<unknown>["waitUntil"];
}): Promise<{ handled: false } | { handled: true; response: ReturnType<typeof invokeMessage> }> {
  const { activity, target, attachSession, waitUntil } = params;
  const data = pressedData(activity, nextStepPressSchema);
  if (!data) return { handled: false };

  const fallbackLocale = pressLocale(activity);
  const { tenantId, recipient, conversation, replyToId } = activity;
  if (!tenantId || !validService(activity.serviceUrl) || target.conversationId !== conversation.id) {
    return { handled: true, response: invokeMessage(NEXT_STEP_COPY[fallbackLocale].expired) };
  }

  const link = await db.query.teamsConnection.findFirst({
    where: { teamsTenantId: tenantId, botId: recipient.id },
    columns: { id: true, organizationId: true },
  });
  if (!link) return { handled: true, response: invokeMessage(NEXT_STEP_COPY[fallbackLocale].expired) };

  const stored = await findNextStepActionSetByToken(link.organizationId, data.wakaNextStep);
  const replaceWithRetired = (locale: Locale) => {
    if (!replyToId) return;
    waitUntil(
      target.request(
        `/v3/conversations/${encodeURIComponent(conversation.id)}/activities/${encodeURIComponent(replyToId)}`,
        JSON.parse(JSON.stringify(teamsNextStepRetiredCard(locale))),
        { method: "PUT" },
      ).catch(() => undefined),
    );
  };

  if (!stored || stored.status === "retired") {
    const loc = stored?.locale ?? fallbackLocale;
    replaceWithRetired(loc);
    return { handled: true, response: invokeMessage(NEXT_STEP_COPY[loc].expired) };
  }

  const locale = stored.locale;
  const copy = NEXT_STEP_COPY[locale];

  // Check requester identity first (Teams user ID + Entra AAD object ID when present).
  const expectedTeamsUserId = stored.auth.attributes.teamsUserId;
  const expectedAadId = stored.auth.attributes.teamsAadObjectId;
  const isRequester =
    activity.from.id === expectedTeamsUserId &&
    (!expectedAadId || !activity.from.aadObjectId || activity.from.aadObjectId === expectedAadId);
  if (!isRequester) {
    // Private to clicker ONLY: do not modify the card and do not post publicly to the room.
    return { handled: true, response: invokeMessage(copy.requesterOnly(stored.requesterName)) };
  }

  // Re-verify clicker is still an internal tenant member and no outsiders joined the room.
  const sender = await teamsSender(activity, target, tenantId).catch(() => null);
  const checked = sender ? await teamsChecked(() => verifyRoom(stored.orgId, stored.userId, stored.auth.attributes)) : { value: undefined, unanswered: false };
  if (!checked.value) {
    replaceWithRetired(locale);
    return { handled: true, response: invokeMessage(copy.expired) };
  }

  const result = await dispatchNextStepClick({
    orgId: stored.orgId,
    memberId: stored.memberId,
    token: stored.token,
    actionIndex: data.index,
    attachSession,
    afterSend: async (record) => {
      await syncNextStepMessage(record).catch(() => undefined);
    },
    // Teams does not reload prior channel/DM conversation history into a fresh session automatically;
    // retire cleanly and tell the requester immediately instead of ignoring the click or acting blind.
    onSessionGone: async () => false,
  });

  if (result.status === "already_handled" || result.status === "expired") {
    return { handled: true, response: invokeMessage(copy.expired) };
  }
  if (result.status === "failed") {
    return { handled: true, response: invokeMessage(copy.actionFailed) };
  }
  return {
    handled: true,
    response: invokeMessage(result.action.kind === "schedule" ? copy.scheduleActionAck : copy.promptActionAck),
  };
}
