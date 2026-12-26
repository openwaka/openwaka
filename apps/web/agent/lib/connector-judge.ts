import { approvedGoal, parseWebThreadId, type ConnectionAccount } from "@waka/db";
import { decide } from "eve/ai";
import { defineState } from "eve/context";
import { sessions } from "eve/server";
import type { ToolContext } from "eve/tools";

import { usesModelEndpoint } from "../../lib/model-endpoint";
import { reviewableConnectorInput } from "./connector-approval-copy";
import { connectorFingerprint } from "./connector-batch";
import { ASKED_MIN, PERMANENT_MAX, connectorDecisionState, connectorQuestions, type DecisionMessage } from "./connector-decision";
import { COLLEAGUE_FIRST, isGoalWake, MESSAGE_FIRST } from "./goal-auth";
import { messageText } from "./message-text";
import { typedCommand } from "./skill-command";
import { memberScope } from "./tool-support";

export type DecisionContext = Pick<ToolContext, "callId" | "session" | "abortSignal">;
type Call = Parameters<typeof connectorDecisionState>[0];
type Verdict = "approved" | "ask" | "fallback";

// Approval policies and execute receive the same callId, but only a person's approval supplies ctx.approval.
// Keep only this turn's digests and verdicts in Eve's checkpoint, including a failed lookup.
const decisions = defineState("waka.connector.decisions", () => ({ turn: "", calls: {} as Record<string, Verdict> }));

/** The live view discards prior turns. Read only attributed deliveries, answers and final text replies
 * from Eve's recorded conversation. A schedule's own delivery is the wake instruction, never the owner. */
async function transcript(ctx: DecisionContext, userId: string, since?: Date) {
  const people = new Set<string>(), checks = new Set<string>(), responses = new Set<string>();
  const turns = new Map<string, DecisionMessage[]>(), replies = new Map<string, string>();
  const stream = sessions.attach(ctx.session.id).stream({ follow: false, signal: ctx.abortSignal });
  for await (const event of stream) {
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
      const text = typedCommand(messageText([first]));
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
  return [...turns.values()].slice(since ? 0 : -6).flat();
}

async function stateFor(ctx: DecisionContext, call: Call) {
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

async function review(ctx: DecisionContext, call: Call, fallback: "auto" | "ask"): Promise<Verdict> {
  const start = performance.now();
  let asked: number | null = null, permanent: number | null = null, verdict: Verdict = "fallback";
  try {
    if (usesModelEndpoint(process.env) || !(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || process.env.VERCEL)) return verdict;
    const signal = AbortSignal.any([ctx.abortSignal, AbortSignal.timeout(5000)]);
    const state = await stateFor({ ...ctx, abortSignal: signal }, call);
    if (!state || !reviewableConnectorInput({ actionId: call.action, input: call.input })) return verdict = "ask";
    const { answers } = await decide({
      model: "typesafe-ai/jev", questions: connectorQuestions, state, maxRetries: 0,
      signal,
      providerOptions: { gateway: { tags: ["connector-approval"] } },
    });
    asked = answers.asked.probability;
    permanent = answers.permanent.probability;
    return verdict = asked >= ASKED_MIN && permanent <= PERMANENT_MAX ? "approved" : "ask";
  } catch {
    return verdict;
  } finally {
    console.info(JSON.stringify({ event: "connector.decision", service: call.service, action: call.action, asked, permanent,
      outcome: verdict === "fallback" ? "fallback_" + fallback : verdict, ms: Math.round(performance.now() - start),
      source: isGoalWake(ctx.session.auth.current) ? "goal" : "chat" }));
  }
}

export async function autonomousDecision(ctx: DecisionContext, account: ConnectionAccount, call: Call, rawId: string, fallback: "auto" | "ask") {
  if (!ctx.session.turn) return "fallback";
  const turn = ctx.session.turn.id;
  const key = connectorFingerprint([ctx.callId, ctx.session.auth.current?.principalId, rawId, call], account);
  const saved = decisions.get();
  if (saved.turn === turn && saved.calls[key]) return saved.calls[key];
  const verdict = await review(ctx, call, fallback);
  decisions.update(current => ({ turn, calls: { ...(current.turn === turn && current.calls), [key]: verdict } }));
  return verdict;
}
