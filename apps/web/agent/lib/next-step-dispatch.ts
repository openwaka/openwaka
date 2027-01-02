import {
  claimNextStepAction,
  releaseNextStepAction,
  retireNextStepActionByToken,
  type StoredNextStepActionSet,
} from "@waka/db";
import { formatMinuteOfDay, type NextStepAction, type NextStepScheduleAction } from "@waka/protocol/next-step-actions";
import { SessionStrandedError, type RouteHandlerArgs } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import { SessionNotActiveError } from "eve/sessions";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { CONTINUED_RUN } from "./continued-run";
import { CONTINUED_REQUEST } from "./stopped-requests";
import { syncNextStepMessage } from "./next-step-notify";

export const NEXT_STEP_ACTION_TOKEN_ATTR = "nextStepActionToken";
export const NEXT_STEP_ACTION_ORG_ATTR = "nextStepActionOrgId";
export const NEXT_STEP_ACTION_MEMBER_ATTR = "nextStepActionMemberId";
export const NEXT_STEP_ACTION_AUTH_ATTRS = [
  NEXT_STEP_ACTION_TOKEN_ATTR,
  NEXT_STEP_ACTION_ORG_ATTR,
  NEXT_STEP_ACTION_MEMBER_ATTR,
] as const;

type AttachSessionFn = RouteHandlerArgs<unknown>["attachSession"];

/** Strip per-message attributes carried by the original turn so the button turn starts cleanly. */
const ONE_MESSAGE = new Set([
  "webMessageId", "webDeviceId", "webAudience", "webIntroduction", "webAnswers", "webModelCommand", "webGoalRequest", "webGoalAnswer",
  "slackModelCommand", "slackPrompt", "slackFollow", "teamsFollow", "continuesRun",
  CONTINUED_RUN, CONTINUED_REQUEST,
  NEXT_STEP_ACTION_TOKEN_ATTR, NEXT_STEP_ACTION_ORG_ATTR, NEXT_STEP_ACTION_MEMBER_ATTR,
]);
const isOneMessageAttr = (key: string) => ONE_MESSAGE.has(key) || /^(?:always|batch|budget)[A-Z]/.test(key);

const isSessionGoneError = (error: unknown) =>
  SessionStrandedError.is(error) || (error instanceof SessionNotActiveError && !error.retryable);

/** Build the prompt text dispatched to Waka when a user clicks a next-step button. */
function buildNextStepDispatchMessage(action: NextStepAction): string {
  if (action.kind === "prompt") return action.message;
  return buildScheduleDispatchMessage(action);
}

function buildScheduleDispatchMessage(action: NextStepScheduleAction): string {
  const s = action.schedule;
  const scheduleDesc = s.kind === "weekly"
    ? `kind="weekly", weekdays=${JSON.stringify(s.weekdays)}, time="${formatMinuteOfDay(s.minuteOfDay)}", timeZone="${s.timeZone}"`
    : s.kind === "monthly"
      ? `kind="monthly", dayOfMonth=${s.dayOfMonth}, time="${formatMinuteOfDay(s.minuteOfDay)}", timeZone="${s.timeZone}"`
      : `kind="interval", everyMinutes=${s.everyMinutes}, timeZone="${s.timeZone}"`;
  const spendLine = action.requiresSpendConfirm
    ? "The previous turn used paid AIsa data lookups, so you MUST pass an appropriate `aisaBudgetUsd` on `schedule_task` so the member sees and confirms the per-run spend cap."
    : "";
  return [
    action.message,
    "",
    `[Next-step schedule button clicked by the member. Call schedule_task using EXACTLY these locked parameters: ${scheduleDesc}, delivering to this current conversation (do not set slackChannel or teamsRoom). Write a clear concise title and complete self-contained instruction based on the task we just did. Do not change the schedule or destination. ${spendLine}]`,
  ].join("\n").trim();
}

function cleanButtonAuth(record: StoredNextStepActionSet, action: NextStepAction, issuer?: string): SessionAuthContext {
  const attrs = Object.fromEntries(
    Object.entries(record.auth.attributes).filter((entry): entry is [string, string] => !isOneMessageAttr(entry[0]) && typeof entry[1] === "string"),
  );
  return {
    authenticator: record.auth.authenticator,
    principalId: record.auth.principalId,
    principalType: record.auth.principalType as SessionAuthContext["principalType"],
    ...(issuer && { issuer }),
    attributes: {
      ...attrs,
      ...(action.kind === "schedule" ? {
        [NEXT_STEP_ACTION_TOKEN_ATTR]: record.token,
        [NEXT_STEP_ACTION_ORG_ATTR]: record.orgId,
        [NEXT_STEP_ACTION_MEMBER_ATTR]: record.memberId,
      } : {}),
    },
  };
}

export function trackNextStepActionsShown(
  record: Pick<StoredNextStepActionSet, "orgId" | "userId" | "token" | "channel" | "actions">,
  client?: "web" | "app",
): void {
  captureProductEvent("waka_next_step_action", {
    orgId: record.orgId,
    userId: record.userId,
    source: "agent",
    key: `shown:${record.token}`,
  }, {
    action: "shown",
    channel: record.channel,
    ...(record.channel === "web" ? { client: client ?? "web" } : {}),
    has_schedule: record.actions.some(a => a.kind === "schedule"),
    count: record.actions.length,
  });
}

export function trackNextStepActionClicked(
  record: Pick<StoredNextStepActionSet, "orgId" | "userId" | "token" | "channel" | "clickedClient">,
  kind: NextStepAction["kind"],
  clickId = record.token,
): void {
  captureProductEvent("waka_next_step_action", {
    orgId: record.orgId,
    userId: record.userId,
    source: "agent",
    key: `clicked:${clickId}`,
  }, {
    action: "clicked",
    channel: record.channel,
    ...(record.channel === "web" ? { client: record.clickedClient ?? "web" } : {}),
    kind,
  });
}

export function trackNextStepScheduleCreated(
  record: Pick<StoredNextStepActionSet, "orgId" | "userId" | "token" | "channel" | "clickedClient">,
): void {
  captureProductEvent("waka_next_step_action", {
    orgId: record.orgId,
    userId: record.userId,
    source: "agent",
    key: `schedule_created:${record.token}`,
  }, {
    action: "schedule_created",
    channel: record.channel,
    ...(record.channel === "web" ? { client: record.clickedClient ?? "web" } : {}),
  });
}

export type DispatchNextStepResult =
  | { status: "dispatched"; record: StoredNextStepActionSet; action: NextStepAction }
  | { status: "already_handled" }
  | { status: "expired" }
  | { status: "failed" };

/**
 * Atomically claim a next-step button and dispatch its message into the original Eve session.
 * - Duplicate/concurrent clicks return `already_handled`.
 * - Ended/stranded sessions invoke `onSessionGone`; if that returns false (cannot recover context), the set is retired and `expired` is returned.
 * - Transient dispatch errors release the claim so the member can click again.
 */
export type DispatchedDelivery = { sessionId: string; deliveryId: string };

export async function dispatchNextStepClick(params: {
  orgId: string;
  memberId: string;
  token: string;
  actionIndex: number;
  client?: "web" | "app";
  /** Who clicked, where a chat binds its members by issuer. Verified for this click, never read from the stored set. */
  issuer?: string;
  attachSession: AttachSessionFn;
  onSessionGone?: (ctx: { record: StoredNextStepActionSet; action: NextStepAction; message: string; auth: SessionAuthContext; idempotencyKey: string }) => Promise<boolean>;
  afterSend?: (record: StoredNextStepActionSet, action: NextStepAction, delivery: DispatchedDelivery) => Promise<void>;
}): Promise<DispatchNextStepResult> {
  const claimed = await claimNextStepAction(params.orgId, params.memberId, params.token, params.actionIndex, undefined, undefined, params.client);
  if (!claimed) return { status: "already_handled" };

  const { record, action, claimId } = claimed;
  const auth = cleanButtonAuth(record, action, params.issuer);
  const message = buildNextStepDispatchMessage(action);
  const idempotencyKey = `next-step-action:${record.token}`;

  try {
    const delivery = await params.attachSession(record.sessionId).send(message, { auth, turnPolicy: "queue", idempotencyKey });
    await params.afterSend?.(record, action, delivery).catch(() => undefined);
    trackNextStepActionClicked(record, action.kind);
    return { status: "dispatched", record, action };
  } catch (error) {
    if (isSessionGoneError(error)) {
      if (params.onSessionGone) {
        try {
          const recovered = await params.onSessionGone({ record, action, message, auth, idempotencyKey });
          if (recovered) {
            trackNextStepActionClicked(record, action.kind);
            return { status: "dispatched", record, action };
          }
        } catch {
          await releaseNextStepAction(params.orgId, params.memberId, params.token, claimId).catch(() => undefined);
          return { status: "failed" };
        }
      }
      await retireNextStepActionByToken(params.orgId, params.memberId, params.token).catch(() => undefined);
      await syncNextStepMessage({ ...record, status: "retired" }).catch(() => undefined);
      return { status: "expired" };
    }
    await releaseNextStepAction(params.orgId, params.memberId, params.token, claimId).catch(() => undefined);
    return { status: "failed" };
  }
}
