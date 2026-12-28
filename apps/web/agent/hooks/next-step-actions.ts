import { updateNextStepScheduleState } from "@waka/db";
import type { NextStepScheduleFailureReason } from "@waka/protocol/next-step-actions";
import { defineHook } from "eve/hooks";

import {
  NEXT_STEP_ACTION_MEMBER_ATTR,
  NEXT_STEP_ACTION_ORG_ATTR,
  NEXT_STEP_ACTION_TOKEN_ATTR,
} from "../lib/next-step-dispatch";
import { syncNextStepMessage } from "../lib/next-step-notify";

function actionTarget(attrs: Readonly<Record<string, unknown>> | undefined) {
  const token = attrs?.[NEXT_STEP_ACTION_TOKEN_ATTR];
  const orgId = attrs?.[NEXT_STEP_ACTION_ORG_ATTR];
  const memberId = attrs?.[NEXT_STEP_ACTION_MEMBER_ATTR];
  return typeof token === "string" && typeof orgId === "string" && typeof memberId === "string"
    ? { token, orgId, memberId } : null;
}

function failureReason(outcome: string, errorCode?: string): NextStepScheduleFailureReason {
  if (errorCode && /credit|balance|quota|payment/i.test(errorCode)) return "credits";
  if (outcome === "cancelled") return "stopped";
  return "error";
}

/**
 * Keeps a clicked schedule button's status accurate through confirmation cards, denials, stops, credit errors,
 * and turns that finish without saving a scheduled task. Never leaves the UI stuck on "Setting up…".
 */
export default defineHook({
  events: {
    async "interaction.opened"(_event, ctx) {
      const target = actionTarget(ctx.session.auth.current?.attributes);
      if (!target) return;
      const updated = await updateNextStepScheduleState(
        target.orgId, target.memberId, target.token,
        { status: "waiting_confirmation" },
        { onlyIfNotScheduled: true },
      ).catch(() => null);
      if (updated) await syncNextStepMessage(updated).catch(() => undefined);
    },
    async "interaction.settled"({ data }, ctx) {
      const target = actionTarget(ctx.session.auth.current?.attributes);
      if (!target || data.outcome !== "declined") return;
      const updated = await updateNextStepScheduleState(
        target.orgId, target.memberId, target.token,
        { status: "denied" },
        { onlyIfNotScheduled: true },
      ).catch(() => null);
      if (updated) await syncNextStepMessage(updated).catch(() => undefined);
    },
    async "turn.settled"({ data }, ctx) {
      const target = actionTarget(ctx.session.auth.current?.attributes);
      if (!target) return;
      const current = await updateNextStepScheduleState(
        target.orgId, target.memberId, target.token,
        data.outcome === "completed"
          ? { status: "failed", reason: "not_saved" }
          : { status: "failed", reason: failureReason(data.outcome, data.error?.code) },
        { onlyIfNotSettled: true },
      ).catch(() => null);
      if (current) await syncNextStepMessage(current).catch(() => undefined);
    },
  },
});
