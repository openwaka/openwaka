import { needsFreshReview } from "./approval-follow-up";
import { approvedGoal, billingEnabled, parseWebThreadId, type ConnectionAccount, type ToolPolicyMode } from "@waka/db";
import { experimental_decide as decide } from "ai";
import { defineState } from "eve/context";
import type { ToolContext } from "eve/tools";

import type { Locale } from "../../lib/locale";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { BULK_RECIPIENTS, connectorNeedsApproval, needsHumanReview, protectedEffect, recognizedSend } from "./connector-approval";
import { connectorReach, recipients, type SlackLookup } from "./connector-reach";
import { actionKind, reasonCopy, reviewableConnectorInput, type ReviewReason } from "./connector-approval-copy";
import { connectorFingerprint } from "./connector-batch";
import { ASKED_MIN, PERMANENT_MAX, OUTWARD_MAX, OUTWARD_SURE, READ_ONLY_MIN, connectorDecisionState, connectorQuestions, mcpReadOnlyQuestion, type DecisionCall } from "./connector-decision";
import { isGoalWake } from "./goal-auth";
import { heardInStep, heardState, wordsOf } from "./heard";
import { memberScope, record, type MemberAuth } from "./tool-support";
import { costMicros, recordTurnCharge } from "./turn-credits";

const MODEL = "typesafe-ai/jev";
/** An installation without the AI Gateway has no decision model at all. */
const hasDecisionModel = () => !usesModelEndpoint(process.env) && Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL);

export type DecisionContext = Pick<ToolContext, "callId" | "session" | "abortSignal">;
type Verdict = "approved" | "ask" | "fallback_auto" | "fallback_ask" | { reason: ReviewReason };
type Target = { account: ConnectionAccount; project?: SlackLookup["project"] | null } | { server: string } | { reaches: string; people?: number; send?: boolean };
type JudgeOptions = {
  /** Someone who manages the account or API set this tool to Auto. Only whether the person asked for this call is still open. */
  allowed?: boolean;
  /** Asked from a workflow tool's step. */
  inStep?: boolean;
};

// Approval policies and execute receive the same callId, but only a person's approval supplies ctx.approval.
// Keep only this turn's digests and verdicts in Eve's checkpoint, including a failed lookup.
const decisions = defineState("waka.connector.decisions", () => ({ turn: "", calls: {} as Record<string, Verdict> }));

async function stateFor(ctx: DecisionContext, call: DecisionCall, inStep: boolean) {
  const { session } = ctx;
  const current = session.auth.current, scope = memberScope(session.auth);
  if (!current || !scope?.userId || !scope.memberId || session.parent || current.attributes.webIntroduction) return null;
  const { webThreadId, slackThreadId, goalId } = current.attributes;
  const web = current.authenticator === "waka-web";
  const thread = web ? webThreadId : current.authenticator === "waka-slack" ? slackThreadId : undefined;
  const goal = typeof thread === "string" && (!web || parseWebThreadId(thread)?.conversation)
    ? await approvedGoal({ organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId }, web ? "web" : "slack", thread,
      typeof goalId === "string" ? goalId : undefined) : undefined;
  if (goal === null || (goalId && !goal)) return null;
  const heard = inStep ? await heardInStep(session.id, ctx.abortSignal) : heardState.get();
  const messages = wordsOf(heard, scope.userId, goal?.createdAt);
  // Channel context is absent from heardState. Add only the question for this answer to the local copy.
  if (call.reminderQuestion && messages?.at(-1)?.from === "owner" && heard.people[scope.userId]?.at(-1)?.id === session.turn?.id) {
    messages.splice(-1, 0, { from: "waka", text: call.reminderQuestion });
  }
  return messages && connectorDecisionState(call, messages, goal);
}

async function review(ctx: DecisionContext, call: DecisionCall, catalog: Record<string, unknown>, rawId: string, target: Target, allowed = false, key?: string, inStep = false): Promise<Verdict> {
  const start = performance.now(), goal = isGoalWake(ctx.session.auth.current);
  const own = "reaches" in target ? target : undefined;
  const ordinary = "account" in target && !connectorNeedsApproval(catalog, rawId, call.input);
  let verdict: Verdict = ordinary ? "fallback_auto" : "fallback_ask";
  let reach = "none", asked: number | null = null, permanent: number | null = null, outward: number | null = null, readOnly: number | null = null, failed: string | null = null;
  try {
    if (allowed && !hasDecisionModel()) return verdict = "fallback_auto";
    const listed = !ordinary && !own && needsHumanReview(catalog, rawId, call.input);
    if (listed && !allowed) {
      reach = "unknown";
      const kind = actionKind(rawId, catalog);
      const effect = protectedEffect(catalog, rawId) ?? (kind === "payment" ? "money" : kind === "publish" || kind === "share" ? kind : undefined);
      if (effect) return verdict = { reason: effect };
      const count = recipients(call.input).length;
      if (count >= BULK_RECIPIENTS) return verdict = { reason: "bulk" };
      if (!count && (kind === "draft" || kind === "reply" || kind === "email" || kind === "message")) return verdict = { reason: "unknown" };
      return verdict = "ask";
    }
    const scope = memberScope(ctx.session.auth);
    if (!scope?.userId || !reviewableConnectorInput({ actionId: call.action, input: call.input })) return verdict = ordinary || allowed ? "fallback_auto" : "ask";
    const signal = AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(5000)]);
    const audience = own ? { reach: "inside", text: own.reaches, count: own.people ?? 0, comment: false } as const : await connectorReach(catalog, rawId, call.input, scope.orgId, scope.userId,
      "account" in target && target.project ? { account: target.account, project: target.project, signal } : undefined);
    reach = audience.reach;
    if (!ordinary) {
      const bulk = audience.count >= BULK_RECIPIENTS;
      if (!allowed) {
        if (bulk) return verdict = { reason: "bulk" };
        if (reach === "outside" || (reach === "unknown" && !audience.comment)) return verdict = { reason: reach };
      }
      // Auto is never stricter than no setting, so both send an ordinary message to colleagues when the check is unavailable.
      if (!goal && !listed && !bulk && reach === "inside" && (own ? own.send : "account" in target && recognizedSend(catalog, rawId))) {
        verdict = "fallback_auto";
      }
    }
    if (!ctx.session.turn) return verdict;
    const state = await stateFor({ ...ctx, abortSignal: signal }, { ...call, reach: audience.text }, inStep);
    if (!state) return verdict = ordinary || allowed ? "fallback_auto" : "ask";
    if (!hasDecisionModel()) return verdict;
    const checkReadOnly = Boolean(call.hints && call.hints.destructiveHint !== true);
    const questions: Partial<typeof connectorQuestions & { readOnly: typeof mcpReadOnlyQuestion }> = ordinary ? { outward: connectorQuestions.outward }
      : checkReadOnly ? { ...connectorQuestions, readOnly: mcpReadOnlyQuestion }
      : allowed ? { asked: connectorQuestions.asked }
      : connectorQuestions;
    // Eve's own decide leaves out the cost, which the team pays. It would also keep a private conversation out of the gateway's transcripts.
    const { answers, usage, providerMetadata } = await decide({
      model: MODEL, questions, state, maxRetries: 0, abortSignal: signal, telemetry: { isEnabled: false },
      providerOptions: { gateway: { tags: ["connector-approval"], transcripts: false } },
    });
    if (billingEnabled()) await recordTurnCharge({
      auth: ctx.session.auth, sessionId: ctx.session.id, turnId: ctx.session.turn.id, chargeId: "connector-decision:" + key,
      costMicrosUsd: costMicros(Number(record(providerMetadata?.gateway)?.cost ?? 0), 1_000_000),
      model: { id: MODEL, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, cachedInputTokens: 0 },
    });
    asked = answers.asked?.probability ?? null;
    permanent = answers.permanent?.probability ?? null;
    outward = answers.outward?.probability ?? null;
    readOnly = answers.readOnly?.probability ?? null;
    if (ordinary) return outward === null ? verdict : verdict = outward >= OUTWARD_SURE ? { reason: "outward" } : "approved";
    const safeReadOnly = checkReadOnly && readOnly !== null && readOnly >= READ_ONLY_MIN
      && outward !== null && outward <= OUTWARD_MAX && permanent !== null && permanent <= PERMANENT_MAX;
    if (allowed) {
      if (asked !== null && asked >= ASKED_MIN) return verdict = "approved";
      if (safeReadOnly) return verdict = "approved";
      return asked === null ? verdict : verdict = { reason: "unrequested" };
    }
    if (outward !== null && outward > OUTWARD_MAX) return verdict = { reason: "outward" };
    if (permanent !== null && permanent > PERMANENT_MAX) return verdict = { reason: "permanent" };
    if (safeReadOnly) return verdict = "approved";
    return asked === null ? verdict : verdict = asked >= ASKED_MIN ? "approved" : { reason: "unrequested" };
  } catch (error) {
    failed = error instanceof Error ? error.name : "unknown";
    return verdict;
  } finally {
    console.info(JSON.stringify({ event: "connector.decision", service: call.service, action: call.hints || call.service === "custom_api" ? "custom" : call.action,
      asked, permanent, outward, ...(readOnly !== null && { readOnly }), reach, decidedBy: asked === null && outward === null ? "code" : "model",
      outcome: typeof verdict === "object" ? "ask" : verdict, reason: typeof verdict === "object" ? verdict.reason : null,
      ms: Math.round(performance.now() - start), failed, source: goal ? "goal" : "chat" }));
  }
}

/** Whether the person asked for this call and, unless its tool is set to Auto, whether it stays inside the company and can be undone. Only for an `ownChat`. */
export async function judgeCall(ctx: DecisionContext, call: DecisionCall, catalog: Record<string, unknown>, rawId: string, target: Target, { allowed = false, inStep }: JudgeOptions = {}) {
  const turn = ctx.session.turn?.id;
  if (!turn) return review(ctx, call, catalog, rawId, target, allowed);
  // Waka's own tools tell the model the time. The minute may change between the check and the run, and that is still the same call.
  const keyed = call.service === "waka" ? { ...call, input: { ...call.input, currentTime: null } } : call;
  const keyFor = (allowed: boolean) => connectorFingerprint([ctx.callId, ctx.session.auth.current?.principalId, rawId, keyed, allowed],
    "account" in target ? target.account : "server" in target ? target.server : "waka");
  const key = keyFor(allowed);
  // A workflow step cannot use Eve's state. It decides once, right before it runs the call.
  if (inStep) return review(ctx, call, catalog, rawId, target, allowed, key, inStep);
  if (needsFreshReview(turn, ctx.callId)) return "ask";
  const saved = decisions.get();
  // Always approve on this call's own card sets the tool to Auto. The stricter check from before that still holds for the call.
  const earlier = saved.turn === turn && (saved.calls[key] ?? (allowed && saved.calls[keyFor(false)]));
  if (earlier) return earlier;
  const verdict = await review(ctx, call, catalog, rawId, target, allowed, key);
  decisions.update(current => ({ turn, calls: { ...(current.turn === turn && current.calls), [key]: verdict } }));
  return verdict;
}

export type OwnCall = Pick<DecisionCall, "action" | "input" | "reminderQuestion"> & {
  /** An explicit provider override still requires an affirmative verdict. */
  requireExplicitRequest?: boolean;
  description: string;
  /** Who gets it. Only an explicit provider override can allow external effects here. */
  reaches: string;
  /** How many people it affects, when that can reach the limit for one action. */
  people?: number;
  /** A message to colleagues. Like a connector's, it runs when the check itself is unavailable. */
  send?: boolean;
  /** Asked from a workflow tool's step. */
  inStep?: boolean;
};

/** A member's own chat, or a check of their goal: only there can their words show what they asked for. */
export function ownChat(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  return Boolean(memberScope(auth)?.userId) && !attrs?.eventRunId && !attrs?.webParticipant &&
    (!(attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId) || isGoalWake(auth.current));
}

/**
 * Whether a call to a team's own MCP server or REST API needs a card. Nobody at Waka knows these tools, so outside a read only the
 * team's setting or the person's own words clear a call. `judged` calls run without a card when the check finds that they were asked for.
 */
export function customToolDecision(auth: MemberAuth, { chosen, defaultMode, read, external, askFirst = false }: {
  chosen?: ToolPolicyMode | null; defaultMode: "ask" | "auto"; read: boolean; external: boolean; askFirst?: boolean;
}) {
  const mode = chosen ?? defaultMode, allowed = chosen === "auto";
  const judged = mode === "auto" && !read && !external && !askFirst && ownChat(auth);
  // Without a chat of their own there is no check: a tool set to Auto runs, and one that nobody set asks.
  return { off: mode === "off", ask: askFirst || mode === "ask" || (!read && (external || judged || !allowed)), judged, allowed };
}

/**
 * Whether a change by one of Waka's own tools runs without a card. Otherwise why it asks, when there is a reason to show.
 * Ask again right before running it: the answer is kept for the turn.
 */
export async function checkOwnTool(ctx: DecisionContext, { reaches, people, send, inStep, requireExplicitRequest, ...call }: OwnCall): Promise<"approved" | { reason?: ReviewReason }> {
  if (!ownChat(ctx.session.auth)) return {};
  const verdict = await judgeCall(ctx, { service: "waka", kind: "write", ...call }, {}, call.action, { reaches, people, send }, { inStep, allowed: requireExplicitRequest });
  if (verdict === "approved" || (!requireExplicitRequest && verdict === "fallback_auto")) return "approved";
  return typeof verdict === "object" ? verdict : {};
}

/** The card of one of Waka's own tools, with why it asks. */
export const withReason = (prompt: string, reason: ReviewReason | undefined, locale: Locale) =>
  reason ? prompt + "\n\n" + reasonCopy[reason][locale] : prompt;
