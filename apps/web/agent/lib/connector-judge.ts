import { approvedGoal, billingEnabled, parseWebThreadId, type ConnectionAccount } from "@waka/db";
import { experimental_decide as decide } from "ai";
import { defineState } from "eve/context";
import { sessions } from "eve/server";
import type { ToolContext } from "eve/tools";

import { readApprovalMode } from "../../lib/api/team-settings";
import type { Locale } from "../../lib/locale";
import { usesModelEndpoint } from "../../lib/model-endpoint";
import { BULK_RECIPIENTS, defaultConnectorToolPolicy, needsHumanReview, protectedEffect, recognizedSend } from "./connector-approval";
import { connectorReach, recipients, type SlackLookup } from "./connector-reach";
import { actionKind, reasonCopy, reviewableConnectorInput, type ReviewReason } from "./connector-approval-copy";
import { connectorFingerprint } from "./connector-batch";
import { ASKED_MIN, PERMANENT_MAX, DESTRUCTIVE_MAX, OUTWARD_MAX, OUTWARD_SURE, connectorDecisionState, connectorQuestions, type DecisionCall, type DecisionMessage } from "./connector-decision";
import { COLLEAGUE_FIRST, isGoalWake, MESSAGE_FIRST } from "./goal-auth";
import { messageText, nameWaka } from "./message-text";
import { typedCommand } from "./skill-command";
import { commentRun, memberScope, record } from "./tool-support";
import { costMicros, recordTurnCharge } from "./turn-credits";

const MODEL = "typesafe-ai/jev";
/** How many of the person's own last turns the model sees in an ordinary chat. */
const TURNS = 6;
/** How long to look for more of those turns once some are found. The model needs the rest of the decision's five seconds. */
const OLDER_TURNS_MS = 2500;

export type DecisionContext = Pick<ToolContext, "callId" | "session" | "abortSignal">;
type Verdict = "approved" | "ask" | "fallback_auto" | "fallback_ask" | { reason: ReviewReason };
type Target = { account: ConnectionAccount; project?: SlackLookup["project"] | null } | { server: string } | { reaches: string; people?: number; send?: boolean };

// Approval policies and execute receive the same callId, but only a person's approval supplies ctx.approval.
// Keep only this turn's digests and verdicts in Eve's checkpoint, including a failed lookup.
const decisions = defineState("waka.connector.decisions", () => ({ turn: "", calls: {} as Record<string, Verdict> }));

/** The live view discards prior turns. Read only attributed deliveries, answers and final text replies
 * from Eve's recorded conversation. A schedule's own delivery is the wake instruction, never the owner.
 *
 * Reading a long conversation in full takes longer than a decision may. Start at its last lines and go further back only while
 * the person's own last turns, or the goal's start, are missing. */
async function transcript(ctx: DecisionContext, userId: string, since?: Date, lines = 500): Promise<DecisionMessage[]> {
  const people = new Set<string>(), checks = new Set<string>(), responses = new Set<string>();
  const turns = new Map<string, DecisionMessage[]>(), replies = new Map<string, string>();
  let firstLine: number | undefined, firstTime = 0;
  for await (const event of sessions.attach(ctx.session.id).stream({ startIndex: -lines, follow: false, signal: ctx.abortSignal })) {
    firstLine ??= event.meta.position.line;
    // Streamed text has no time of its own. Eve gives it the time of the line before, or 1970 when the read starts there.
    firstTime ||= Date.parse(event.meta.at);
    if (since && !(Date.parse(event.meta.at) > since.getTime())) continue;
    if (event.type === "delivery.admitted") {
      const { principal, source, deliveryId, reply } = event.data;
      if (principal?.type !== "user" || principal.id !== userId || !source || !("channel" in source) || source.hook || reply) continue;
      if (principal.issuer?.startsWith("goal:")) checks.add(deliveryId);
      else if (!source.scheduleId && !principal.issuer?.startsWith("scheduled:")) people.add(deliveryId);
    } else if (event.type === "turn.started") {
      const { turnId, follows, cause } = event.data;
      if (follows === null) turns.clear();
      if (since && "deliveryId" in cause && checks.has(cause.deliveryId)) turns.set(turnId, []);
    } else if (event.type === "delivery.consumed") {
      const { deliveryId, turnId, parts } = event.data;
      if (!people.has(deliveryId)) continue;
      const first = parts[0];
      if (first?.kind !== "text" || first.text.startsWith("[Files attached in web chat]")) continue;
      // A Slack delivery may include older messages from other speakers before the current content.
      const text = nameWaka(typedCommand(messageText([first])), [first]);
      if (!text || text.includes("<slack_message") || text.includes("They did not write this message and will not see it")) continue;
      turns.set(turnId, [...turns.get(turnId) ?? [], { from: "owner", text }]);
    } else if (event.type === "response.submitted" && people.has(event.data.deliveryId)) {
      responses.add(event.data.responseId);
    } else if (event.type === "interaction.settled") {
      const { response, cause } = event.data;
      const turnId = event.scope?.turnId;
      if (!turnId || !cause || !("responseId" in cause) || !responses.has(cause.responseId) || typeof response?.text !== "string") continue;
      // The web channel can withdraw a question on the owner's behalf when a new message arrives.
      const text = response.text.split("[Files attached in web chat]")[0].trim();
      if (!text || text === MESSAGE_FIRST || text === COLLEAGUE_FIRST) continue;
      turns.set(turnId, [...turns.get(turnId) ?? [], { from: "owner", text: typedCommand(text) }]);
    } else if (event.type === "content.completed") {
      const { kind, phase, partId, value } = event.data;
      if (kind === "text" && phase === "reply" && typeof value === "string") replies.set(partId, value);
    } else if (event.type === "turn.settled") {
      const messages = turns.get(event.data.turnId);
      for (const id of event.data.reply ?? []) {
        const text = replies.get(id);
        if (text) messages?.push({ from: "waka", text });
      }
      replies.clear();
    }
  }
  ctx.abortSignal.throwIfAborted();
  // One turn more than needed, because a message can arrive before the turn that takes it up.
  const complete = since ? firstTime > 0 && firstTime <= since.getTime() : turns.size > TURNS;
  const own = [...turns.values()].slice(since ? 0 : -TURNS).flat();
  if (!firstLine || complete) return own;
  if (since || !own.length) return transcript(ctx, userId, since, lines * 4);
  // Lines from before Eve 1.24 do not say who wrote them, and Eve re-reads all of them for one that is asked for.
  // Without them the model sees fewer turns, but a read that never ends would ask the person about every action.
  return transcript({ ...ctx, abortSignal: AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(OLDER_TURNS_MS)]) }, userId, since, lines * 4)
    .catch(error => { if (ctx.abortSignal.aborted) throw error; return own; });
}

async function stateFor(ctx: DecisionContext, call: DecisionCall) {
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
  return connectorDecisionState(call, await transcript(ctx, scope.userId, goal?.createdAt), goal);
}

async function review(ctx: DecisionContext, call: DecisionCall, catalog: Record<string, unknown>, rawId: string, target: Target, key?: string): Promise<Verdict> {
  const start = performance.now(), goal = isGoalWake(ctx.session.auth.current);
  const own = "reaches" in target ? target : undefined;
  const ordinary = "account" in target && defaultConnectorToolPolicy(catalog, rawId, call.input) === "auto";
  let verdict: Verdict = ordinary ? "fallback_auto" : "fallback_ask";
  let reach = "none", asked: number | null = null, permanent: number | null = null, outward: number | null = null, readMs: number | null = null, failed: string | null = null;
  try {
    if (!ordinary && !own && needsHumanReview(catalog, rawId, call.input)) {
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
    if (!scope?.userId || !reviewableConnectorInput({ actionId: call.action, input: call.input })) return verdict = ordinary ? "fallback_auto" : "ask";
    const signal = AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(5000)]);
    const audience = own ? { reach: "inside", text: own.reaches, count: own.people ?? 0, comment: false } as const : await connectorReach(catalog, rawId, call.input, scope.orgId, scope.userId,
      "account" in target && target.project ? { account: target.account, project: target.project, signal } : undefined);
    reach = audience.reach;
    if (!ordinary) {
      if (audience.count >= BULK_RECIPIENTS) return verdict = { reason: "bulk" };
      if (reach === "outside" || (reach === "unknown" && !audience.comment)) return verdict = { reason: reach };
      if (!goal && reach === "inside" && (own ? own.send : "account" in target && recognizedSend(catalog, rawId))) {
        verdict = "fallback_auto";
      }
    }
    if (!ctx.session.turn) return verdict;
    const reading = performance.now();
    const state = await stateFor({ ...ctx, abortSignal: signal }, { ...call, reach: audience.text }).finally(() => { readMs = Math.round(performance.now() - reading); });
    if (!state) return verdict = ordinary ? "fallback_auto" : "ask";
    if (usesModelEndpoint(process.env) || !(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL)) return verdict;
    // Eve's own decide leaves out the cost, which the team pays. It would also keep a private conversation out of the gateway's transcripts.
    const { answers, usage, providerMetadata } = await decide({
      model: MODEL, questions: ordinary ? { outward: connectorQuestions.outward } : connectorQuestions, state, maxRetries: 0,
      abortSignal: signal, telemetry: { isEnabled: false }, providerOptions: { gateway: { tags: ["connector-approval"], transcripts: false } },
    });
    if (billingEnabled()) await recordTurnCharge({
      auth: ctx.session.auth, sessionId: ctx.session.id, turnId: ctx.session.turn.id, chargeId: "connector-decision:" + key,
      costMicrosUsd: costMicros(Number(record(providerMetadata?.gateway)?.cost ?? 0), 1_000_000),
      model: { id: MODEL, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0, cachedInputTokens: 0 },
    });
    outward = answers.outward.probability;
    if (ordinary) return verdict = outward >= OUTWARD_SURE ? { reason: "outward" } : "approved";
    if (!("asked" in answers)) return verdict;
    asked = answers.asked.probability;
    permanent = answers.permanent.probability;
    const max = call.hints?.destructiveHint ? DESTRUCTIVE_MAX : PERMANENT_MAX;
    if (outward > OUTWARD_MAX) return verdict = { reason: "outward" };
    if (permanent > max) return verdict = { reason: "permanent" };
    return verdict = asked >= ASKED_MIN ? "approved" : { reason: "unrequested" };
  } catch (error) {
    failed = error instanceof Error ? error.name : "unknown";
    return verdict;
  } finally {
    console.info(JSON.stringify({ event: "connector.decision", service: call.service, action: call.hints || call.service === "custom_api" ? "custom" : call.action,
      asked, permanent, outward, reach, decidedBy: outward === null ? "code" : "model",
      outcome: typeof verdict === "object" ? "ask" : verdict, reason: typeof verdict === "object" ? verdict.reason : null,
      ms: Math.round(performance.now() - start), readMs, failed, source: goal ? "goal" : "chat" }));
  }
}

export async function autonomousDecision(ctx: DecisionContext, call: DecisionCall, catalog: Record<string, unknown>, rawId: string, target: Target, inStep = false) {
  const turn = ctx.session.turn?.id;
  if (!turn) return review(ctx, call, catalog, rawId, target);
  const key = connectorFingerprint([ctx.callId, ctx.session.auth.current?.principalId, rawId, call],
    "account" in target ? target.account : "server" in target ? target.server : "waka");
  // A workflow step cannot use Eve's state. It decides once, right before it runs the call.
  if (inStep) return review(ctx, call, catalog, rawId, target, key);
  const saved = decisions.get();
  if (saved.turn === turn && saved.calls[key]) return saved.calls[key];
  const verdict = await review(ctx, call, catalog, rawId, target, key);
  decisions.update(current => ({ turn, calls: { ...(current.turn === turn && current.calls), [key]: verdict } }));
  return verdict;
}

export type OwnCall = Pick<DecisionCall, "action" | "input"> & {
  description: string;
  /** Who gets it. The tool must have confirmed that nobody outside the company does. */
  reaches: string;
  /** How many people it affects, when that can reach the limit for one action. */
  people?: number;
  /** A message to colleagues. Like a connector's, it runs when the check itself is unavailable. */
  send?: boolean;
  /** Asked from a workflow tool's step. */
  inStep?: boolean;
};

/** The team is in Autonomous and this is a member's own chat or a check of their goal. Read live. */
export async function autonomousChat(auth: DecisionContext["session"]["auth"]) {
  const attrs = auth.current?.attributes, scope = memberScope(auth);
  return Boolean(scope?.userId) && !attrs?.eventRunId && !attrs?.webParticipant && !commentRun(auth) &&
    (!(attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId) || isGoalWake(auth.current)) &&
    await readApprovalMode(scope!.orgId) === "autonomous";
}

/**
 * Whether Autonomous runs a change by one of Waka's own tools without a card. Otherwise why it asks, when there is a reason to show.
 * Ask again right before running it: the answer is kept for the turn, and the mode is read live.
 */
export async function checkOwnTool(ctx: DecisionContext, { reaches, people, send, inStep, ...call }: OwnCall): Promise<"approved" | { reason?: ReviewReason }> {
  if (!await autonomousChat(ctx.session.auth)) return {};
  const verdict = await autonomousDecision(ctx, { service: "waka", kind: "write", ...call }, {}, call.action, { reaches, people, send }, inStep);
  if (verdict !== "approved" && verdict !== "fallback_auto") return typeof verdict === "object" ? verdict : {};
  // The decision can take seconds. Someone may have changed the mode meanwhile.
  return await autonomousChat(ctx.session.auth) ? "approved" : {};
}

/** The card of one of Waka's own tools, with why Autonomous asks. */
export const withReason = (prompt: string, reason: ReviewReason | undefined, locale: Locale) =>
  reason ? prompt + "\n\n" + reasonCopy[reason][locale] : prompt;
