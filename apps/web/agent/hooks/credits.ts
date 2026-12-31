import { billingEnabled, db, joinGoalStart, readAvailableCredits, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";

import { call, calls, delivery, reply, runs } from "eve/events";
import { defineHook, type HookContext } from "eve/hooks";

import { ensureStarterGrants } from "../../lib/billing/starter-grants";
import { logEvent } from "../../lib/event-log";
import { finishStoppedRequest } from "../../lib/stopped-requests";
import { waitForVideo } from "../lib/aisa-video-delivery";
import { automatedTurn } from "../lib/chat-audience";
import { admitContinued, settleContinued } from "../lib/continue-stopped-requests";
import { memberScope, record, requireMember } from "../lib/tool-support";
import { goalMayRun, pauseGoalWithNotice, settleGoalStart } from "../lib/goals";
import { finishScheduledRun } from "../lib/scheduled-result";
import { goalReplyAuth, isGoalWake } from "../lib/goal-auth";
import { creditBlocked } from "../lib/product-events";
import { calledOff, forgetAnswered, rememberStoppedRequest, supersedeStopped } from "../lib/stopped-requests";
import { turnDimensions } from "../lib/turn-events";
import {
  acquireOrRenewLowBalanceLease,
  aisaCreditHoldId,
  chargeAnchorId,
  costMicros,
  LOW_BALANCE_BUSY_MESSAGE,
  LOW_BALANCE_LEASE_THRESHOLD_MICROS,
  markSilentTurn,
  recordAisaCallCharge,
  recordTurnCharge,
  releaseAisaCredits,
  releaseLowBalanceLease,
} from "../lib/turn-credits";

/** `heldByJobs`: the team still has credits, but unsettled jobs hold all of them. */
async function cancelForCredits(ctx: HookContext, turnId?: string, heldByJobs = false) {
  const auth = ctx.session.auth.current;
  const segmentId = auth?.attributes.scheduledSegmentId;
  if (isGoalWake(auth) && !heldByJobs) {
    // Every later wake would fail the same way. One notice says how to continue, so no failure notice follows.
    const { orgId, goalId } = auth!.attributes as Record<string, string>;
    await pauseGoalWithNotice(orgId, goalId, "credits");
    await finishScheduledRun(String(segmentId), "credits_exhausted");
  } else if (typeof segmentId === "string") {
    // Channel settlement records the failure and lets only the winning update send the notice.
    await db.update(tables.message).set({ error: "credits_exhausted" }).where(and(eq(tables.message.id, segmentId), eq(tables.message.status, "unknown")));
  }
  logEvent("turn.failed", { ...turnDimensions(ctx.session.auth.current), reason: "credits_exhausted" }, "ERROR");
  creditBlocked(ctx.session.auth.current, turnId && ctx.session.id + ":" + turnId, heldByJobs ? "held_by_pending_jobs" : "exhausted");
  if (turnId) {
    const video = await waitForVideo(ctx, turnId).catch(() => {
      console.warn("Could not save the interrupted video destination");
      return false;
    });
    if (!video && !heldByJobs) await rememberStoppedRequest(ctx, turnId);
  }
  ctx.cancel(heldByJobs ? "The team's remaining credits are held by tasks still in progress or scheduled posts." : "The team has run out of credits.");
}

async function cancelForLowBalanceContention(ctx: HookContext, turnId?: string) {
  const segmentId = ctx.session.auth.current?.attributes.scheduledSegmentId;
  if (typeof segmentId === "string") {
    await db.update(tables.message).set({ error: "low_balance_busy" }).where(and(eq(tables.message.id, segmentId), eq(tables.message.status, "unknown")));
  }
  logEvent("turn.failed", { ...turnDimensions(ctx.session.auth.current), reason: "low_balance_busy" }, "WARN");
  creditBlocked(ctx.session.auth.current, turnId && ctx.session.id + ":" + turnId, "low_balance_busy");
  ctx.cancel(LOW_BALANCE_BUSY_MESSAGE);
}

/** A subagent works inside its parent's turn, so it uses that turn's low-balance lease. Only the parent releases it. */
function leaseOwner({ session: { id, parent } }: HookContext, turnId: string) {
  return parent ? { sessionId: parent.sessionId, turnId: parent.turn.id } : { sessionId: id, turnId };
}

export default defineHook({
  events: {
    async "turn.started"(event, ctx) {
      if (!await goalMayRun(ctx.session.auth)) {
        ctx.cancel("The goal is no longer active.");
        return;
      }
      const scope = memberScope(ctx.session.auth);
      if (!scope) return;
      try {
        await requireMember(ctx.session.auth);
      } catch (error) {
        logEvent("turn.failed", { ...turnDimensions(ctx.session.auth.current), reason: "membership_revoked" }, "ERROR");
        ctx.cancel(error instanceof Error ? error.message : "A current workspace member is required.");
        return;
      }
      if (!billingEnabled()) return;
      const turnId = event?.data?.turnId;
      if (turnId && !ctx.session.parent) {
        const { cause } = event.data;
        const message = "deliveryId" in cause ? delivery(ctx.view, cause.deliveryId) : undefined;
        // Before the credits are read, because a person can call their request off without any.
        if (await calledOff(ctx, message, turnId)) {
          ctx.cancel("The person called off the request that waited for credits.");
          return;
        }
        if (!await admitContinued(ctx, message, turnId)) return;
      }
      const { parent } = ctx.session;
      if (turnId && parent && !isGoalWake(ctx.session.auth.current)) {
        // A subagent has its own anchor. Its work belongs to the goal that the turn above it started.
        await joinGoalStart(scope.orgId, [chargeAnchorId(ctx.session.auth, parent.sessionId, parent.turn.id)!], chargeAnchorId(ctx.session.auth, ctx.session.id, turnId)!);
      }
      await ensureStarterGrants(scope.orgId, scope.userId, "agent");
      if (turnId) {
        const lease = await acquireOrRenewLowBalanceLease({
          orgId: scope.orgId,
          ...leaseOwner(ctx, turnId),
        });
        if (lease.status === "exhausted") {
          await cancelForCredits(ctx, turnId, lease.heldByJobs);
          return;
        }
        if (lease.status === "busy") {
          await cancelForLowBalanceContention(ctx, turnId);
          return;
        }
        await supersedeStopped(ctx, turnId).catch(() => console.warn("Could not clear a request that waited for credits"));
        return;
      }
      const credits = await readAvailableCredits(scope.orgId);
      if (credits.available > BigInt(0)) return;

      await cancelForCredits(ctx, turnId, credits.balance > BigInt(0));
    },
    // A message can also join a continuation that already runs.
    async "delivery.consumed"({ data }, ctx) {
      if (billingEnabled() && await calledOff(ctx, delivery(ctx.view, data.deliveryId), data.turnId)) {
        ctx.cancel("The person called off the request that Setall continued.");
      }
    },
    async "model.requested"({ data }, ctx) {
      const auth = goalReplyAuth(ctx.session.auth, ctx.view, data.owner && "turnId" in data.owner ? data.owner.turnId : undefined);
      const continuing = !!(isGoalWake(auth.current) && ctx.view && data.owner && "turnId" in data.owner &&
        runs(ctx.view, { turnId: data.owner.turnId }).some(run => run.outcome === "completed"));
      if (!await goalMayRun(auth, continuing)) {
        ctx.cancel("The goal is no longer active.");
        return;
      }
      const scope = memberScope(ctx.session.auth);
      if (!scope) return;
      // Membership can end mid-turn (removal or account deletion); stop before the next paid model call.
      try {
        await requireMember(auth);
      } catch (error) {
        logEvent("turn.failed", { ...turnDimensions(ctx.session.auth.current), reason: "membership_revoked" }, "ERROR");
        ctx.cancel(error instanceof Error ? error.message : "A current workspace member is required.");
        return;
      }
      if (!billingEnabled() || !("turnId" in data.owner)) return;
      const lease = await acquireOrRenewLowBalanceLease({
        orgId: scope.orgId,
        ...leaseOwner(ctx, data.owner.turnId),
      });
      if (lease.status === "exhausted") await cancelForCredits(ctx, data.owner.turnId, lease.heldByJobs);
      else if (lease.status === "busy") await cancelForLowBalanceContention(ctx, data.owner.turnId);
    },
    async "usage.recorded"({ data, scope }, ctx) {
      const turnId = scope?.turnId;
      if (!billingEnabled() || data.kind !== "model" || !turnId || !data.owner || !("runId" in data.owner)) return;
      const { runId } = data.owner;
      const run = runs(ctx.view).find(run => run.runId === runId);
      const modelId = run?.modelId;
      const charge = await recordTurnCharge({
        auth: ctx.session.auth, sessionId: ctx.session.id, turnId,
        chargeId: "model:" + runId, costMicrosUsd: costMicros(data.usage.costUsd, 1_000_000),
        model: modelId ? {
          id: modelId, inputTokens: data.usage.inputTokens, cachedInputTokens: data.usage.cacheReadTokens, outputTokens: data.usage.outputTokens,
        } : undefined,
      });
      if (!charge) return;
      // Eve has streamed the reply but has not yet added it to model history. Cancelling here loses it.
      if (!ctx.session.parent && !automatedTurn(ctx.session.auth) && !ctx.session.auth.current?.attributes.eventRunId &&
          run?.outcome === "completed" && run.finishReason === "stop" &&
          reply(ctx.view, turnId).some(part => part.runId === runId && !part.interrupted) &&
          !calls(ctx.view, { runId }).length) return;
      if (charge.after <= BigInt(0)) {
        await cancelForCredits(ctx, turnId);
        return;
      }
      const member = memberScope(ctx.session.auth);
      if (!member) return;
      // What is left to spend excludes the credits unsettled jobs hold.
      const { available } = await readAvailableCredits(member.orgId);
      if (available <= BigInt(0)) {
        await cancelForCredits(ctx, turnId, true);
        return;
      }
      if (available <= LOW_BALANCE_LEASE_THRESHOLD_MICROS) {
        const lease = await acquireOrRenewLowBalanceLease({
          orgId: member.orgId,
          ...leaseOwner(ctx, turnId),
        });
        if (lease.status === "exhausted") await cancelForCredits(ctx, turnId, lease.heldByJobs);
        else if (lease.status === "busy") await cancelForLowBalanceContention(ctx, turnId);
      }
    },
    async "call.settled"({ data }, ctx) {
      if (!billingEnabled()) return;
      const observed = call(ctx.view, data.callId);
      if (observed?.name !== "aisa_run") return;
      const scope = memberScope(ctx.session.auth);
      try {
        if (!observed.turnId || (data.outcome !== "completed" && data.outcome !== "interrupted" && data.outcome !== "abandoned")) return;
        const output = record(observed.output);
        const billedMicros = output && "billedMicros" in output ? output.billedMicros : output?.spentMicros;
        const { exhausted } = await recordAisaCallCharge({
          auth: ctx.session.auth,
          sessionId: ctx.session.id,
          turnId: observed.turnId,
          callId: data.callId,
          billedMicros,
        });
        if (exhausted && data.outcome === "completed") await cancelForCredits(ctx, observed.turnId);
      } finally {
        // The charge is recorded (or the call never billed): free the credits aisa_run held for this batch.
        if (scope) await releaseAisaCredits({ orgId: scope.orgId, holdId: aisaCreditHoldId(ctx.session.id, data.callId) });
      }
    },
    async "turn.paused"(event, ctx) {
      const scope = memberScope(ctx.session.auth);
      const turnId = event?.data?.turnId;
      if (!billingEnabled() || !scope || !turnId || ctx.session.parent) return;
      await releaseLowBalanceLease({ orgId: scope.orgId, sessionId: ctx.session.id, turnId });
      // An answer can take long, so the team's next stopped request does not wait for it.
      await finishStoppedRequest(ctx.session.id, turnId);
    },
    async "turn.settled"(event, ctx) {
      const scope = memberScope(ctx.session.auth);
      const turnId = event?.data?.turnId;
      if (!billingEnabled() || !scope || !turnId || ctx.session.parent) return;
      await releaseLowBalanceLease({ orgId: scope.orgId, sessionId: ctx.session.id, turnId });
      const silent = calls(ctx.view, { name: "no_reply" }).some(silence => silence.turnId === turnId && silence.state === "completed");
      if (silent) await markSilentTurn(ctx.session.auth, ctx.session.id, turnId);
      await settleGoalStart(ctx.session.auth, chargeAnchorId(ctx.session.auth, ctx.session.id, turnId)!);
      try {
        await forgetAnswered(ctx, turnId);
        if (event.data.outcome === "completed" && !silent) await supersedeStopped(ctx, turnId, true);
        await settleContinued(ctx, event.data);
      } catch {
        console.warn("Could not settle a request that credits stopped");
      }
    },
  },
});
