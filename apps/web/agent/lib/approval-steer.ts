import { createHash } from "node:crypto";
import type { CommittedLine } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import type { CallRequestedData, DeliveryAdmittedData, InteractionOpened, InteractionOpenedData } from "eve/events";
import { sessions } from "eve/server";

import { splitDetails } from "../../lib/approval-details";
import { batchRows } from "../../lib/batch-selection";
import { confirmDetails, pinnedDigest } from "../../lib/connector-approval-target";
import type { Locale } from "../../lib/locale";
import { extractPlainMessageText, interactionLocale } from "./approval-ux";
import { MEMBER_AUTHENTICATORS } from "./whatsapp-auth";

type Shown = { sessionId: string; interactionId: string; member: string; locale: Locale };
type State = {
  wakaShown?: Shown;
  wakaReply?: Shown;
  /** What the latest request pinned beyond its card, such as the instruction of the task it would run. */
  wakaPinned?: { interactionId: string; digest: string };
  wakaAnswer?: { interactionId: string; deliveryId: string; turnId: string; opened?: boolean; paused?: boolean; responseId?: string };
};
type Session = { id: string; auth: { current?: SessionAuthContext | null } };

// Compiled channel adapters receive Eve's raw projection, before the public event selectors wrap it.
type Context = {
  state: State;
  session: Session;
  view?: {
    session: { parent?: object };
    turns: Record<string, { status: string; introducedAt: number }>;
    interactions: Record<string, InteractionOpenedData & {
      introducedAt: number; closedAt?: number; status: string; outcome?: string; reason?: string;
    }>;
    calls: Record<string, CallRequestedData & { introducedAt: number; status: string }>;
    deliveries: Record<string, DeliveryAdmittedData & { introducedAt: number; consumedAt?: number; turnId?: string }>;
  };
};

function digest(value: unknown) {
  return createHash("sha256").update(JSON.stringify(value, (_, v) =>
    v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.keys(v).sort().map(k => [k, v[k]])) : v,
  )).digest("hex");
}

function member(auth?: SessionAuthContext | null) {
  if (!auth?.attributes || auth.principalType !== "user" || !auth.principalId ||
      !MEMBER_AUTHENTICATORS.some(name => name === auth.authenticator)) return;
  const { orgId, userId, memberId, scheduledOccurrenceId, scheduledSegmentId, eventRunId } = auth.attributes;
  if (!orgId || typeof orgId !== "string" || !memberId || typeof memberId !== "string" || userId !== auth.principalId ||
      scheduledOccurrenceId || scheduledSegmentId || eventRunId || auth.issuer?.startsWith("scheduled:")) return;
  return digest([auth.authenticator, auth.issuer, orgId, memberId, userId]);
}

/** Only a card actually posted to the person can be the basis for a typed reply. */
export function approvalShown(state: object, session: Session | undefined, interactionId: string, locale: Locale) {
  const owner = member(session?.auth?.current);
  delete (state as State).wakaShown;
  if (session?.id && interactionId && owner) (state as State).wakaShown = { sessionId: session.id, interactionId, member: owner, locale };
}

export function answering(state: object) {
  return (state as State).wakaAnswer;
}

type Payload = { message?: unknown; answers?: readonly unknown[]; auth?: SessionAuthContext; state?: { wakaTypedText?: string } };

function specialChoice(attrs: SessionAuthContext["attributes"]) {
  return ["alwaysApprove", "budgetInteraction", "budgetMicros", "batchInteraction"].some(key => key in attrs);
}

function addressed(payload: Payload) {
  const attrs = payload.auth?.attributes;
  if (!attrs || attrs.slackFollow || attrs.teamsFollow || attrs.webIntroduction || attrs.continuesRun || payload.answers?.length || specialChoice(attrs)) return false;
  const text = payload.auth?.authenticator === "waka-slack" ? payload.state?.wakaTypedText : extractPlainMessageText(payload.message);
  return !!text?.trim() && !/<(?:@|!)[^>]+>/.test(text);
}

function action(view: NonNullable<Context["view"]>, card: InteractionOpenedData) {
  const { request, subject } = card;
  if (card.origin || !("callId" in subject) || request.kind !== "approval" || !request.prompt ||
      request.options?.length !== 2 || request.options[0]?.id !== "approve" || request.options[1]?.id !== "deny" ||
      batchRows(request.prompt)) return;
  const call = view.calls[subject.callId];
  if (!call || !("runId" in call.owner) || !call.owner.runId || call.capability.kind !== "tool" || !call.capability.name ||
      ["connector_execute_batch", "connector_update_tool_permissions", "aisa_set_budget"].includes(call.capability.name) ||
      !call.input || typeof call.input !== "object" || "aisaBudgetUsd" in call.input || call.inputRef || call.inputError) return;
  return digest([call.capability.name, call.input, request, card.audience]);
}

async function answerRepeat({ data, scope }: InteractionOpened, { view, session, state }: Context) {
  const shown = state.wakaReply;
  const planned = state.wakaPinned;
  delete state.wakaReply;
  delete state.wakaPinned;
  const auth = session?.auth?.current;
  if (session && auth && member(auth) && "callId" in data.subject) {
    const digest = await pinnedDigest(String(auth.attributes.orgId), auth.principalId, session.id, data.subject.callId);
    state.wakaPinned = { interactionId: data.interactionId, digest };
  }
  const turn = scope?.turnId && view?.turns[scope.turnId];
  if (!shown || !auth || !view || view.session.parent || !turn || turn.status !== "running" || specialChoice(auth.attributes) ||
      session.id !== shown.sessionId || member(auth) !== shown.member || !shown.member ||
      state.wakaAnswer || !("callId" in data.subject)) return;
  // The card can be the same while what it runs changed, just as a click on the old card would be refused.
  if (planned?.interactionId !== shown.interactionId || planned.digest !== state.wakaPinned?.digest) return;
  const prior = view.interactions[shown.interactionId];
  const current = view.interactions[data.interactionId];
  if (!prior || !current || current.status !== "open" || prior.status !== "settled" ||
      !(prior.introducedAt > turn.introducedAt) ||
      prior.outcome !== "withdrawn" || prior.reason !== "superseded-by-message" || !prior.closedAt) return;
  const deliveries = Object.values(view.deliveries).filter(d => d.introducedAt > prior.introducedAt);
  const [reply] = deliveries;
  if (deliveries.length !== 1 || !reply || reply.turnId !== scope?.turnId || !reply.consumedAt ||
      !(reply.introducedAt < prior.closedAt && prior.closedAt <= reply.consumedAt) ||
      reply.principal?.id !== auth.principalId || reply.principal.type !== "user" || reply.principal.issuer !== auth.issuer ||
      !reply.source || !("channel" in reply.source) || !reply.source.channel || reply.source.scheduleId || reply.source.hook) return;
  if (Object.values(view.interactions).some(i => i !== prior && i !== current &&
      (!i.closedAt || i.closedAt >= reply.introducedAt))) return;
  const callId = data.subject.callId;
  const call = view.calls[callId];
  const fingerprint = action(view, prior);
  if (!call || call.status !== "requested" || !(call.introducedAt > reply.consumedAt && current.introducedAt > call.introducedAt) ||
      !fingerprint || fingerprint !== action(view, data) || fingerprint !== action(view, current) ||
      // After any other call, its result may be what led here instead of the person's own words.
      Object.values(view.calls).some(c => c.callId !== callId && (c.status === "requested" || !(c.introducedAt < reply.introducedAt))) ||
      shown.locale !== await interactionLocale(data.request, auth.attributes)) return;
  // The card this repeats came after all of its details, so the chat already has them.
  if (splitDetails(data.request.prompt).details.length &&
      !await confirmDetails(String(auth.attributes.orgId), auth.principalId, session.id, callId)) return;
  const receipt = await sessions.respond(session.id, [{ interactionId: data.interactionId, optionId: "approve" }], { auth });
  // Enqueue before suppressing anything. A handler interrupted before this point leaves the normal card path intact.
  if (receipt.sessionId === session.id && receipt.deliveryId) {
    state.wakaAnswer = { interactionId: data.interactionId, deliveryId: receipt.deliveryId, turnId: scope.turnId };
    return true;
  }
}

type Adapter = {
  deliver(payload: Payload, ctx: Context): unknown;
  "interaction.opened"(event: InteractionOpened, ctx: Context): unknown;
  committed?(line: CommittedLine, ctx: Context): unknown;
};

/** Apply the same guard before any channel renders a card, including the Chat SDK's committed prompt queue. */
export function installApprovalSteering(target: object) {
  const adapter = target as Adapter;
  const { deliver, "interaction.opened": open, committed } = adapter;
  adapter.deliver = async (payload, ctx) => {
    const { state } = ctx;
    const shown = state.wakaShown;
    delete state.wakaShown;
    delete state.wakaReply;
    const result = await deliver(payload, ctx);
    if (shown && shown.sessionId === ctx.session?.id && shown.member && shown.member === member(payload.auth) && addressed(payload) &&
        result && typeof result === "object" && "message" in result && result.message !== undefined) state.wakaReply = shown;
    return result;
  };
  adapter["interaction.opened"] = async (event, ctx) => {
    if (ctx.state.wakaAnswer?.interactionId === event.data.interactionId) {
      await open(event, ctx);
      delete ctx.state.wakaAnswer;
      return;
    }
    try {
      if (await answerRepeat(event, ctx)) return;
    } catch {
      // An unavailable projection, locale or answer service leaves the request for the person.
    }
    return open(event, ctx);
  };
  adapter.committed = async (line, ctx) => {
    const { state, view } = ctx;
    const waiting = state.wakaAnswer;
    if (waiting) {
      const card = view?.interactions?.[waiting.interactionId];
      if (card?.status === "open") {
        // Eve commits the pause before admitting the queued response. A refusal or any unexpected
        // commit with the request still open must put its controls back, including on recovery.
        for (const fact of line.facts) {
          if (fact.type === "interaction.opened" && !waiting.opened && fact.data.interactionId === waiting.interactionId) {
            waiting.opened = true;
            return;
          }
          if (fact.type === "turn.paused" && !waiting.paused && fact.data.turnId === waiting.turnId) {
            waiting.paused = true;
            return;
          }
          if (fact.type === "delivery.admitted" && fact.data.deliveryId === waiting.deliveryId) return;
          if (fact.type === "response.submitted" && fact.data.deliveryId === waiting.deliveryId) {
            waiting.responseId = fact.data.responseId;
            return;
          }
          if (fact.type === "response.admitted" && fact.data.responseId === waiting.responseId) return;
        }
        await open({ type: "interaction.opened", data: card, scope: { turnId: waiting.turnId } }, ctx);
      }
      if (card) delete state.wakaAnswer;
    }
    if (line.facts.some(f => f.type === "interaction.settled" && f.data.interactionId === state.wakaShown?.interactionId)) delete state.wakaShown;
    if (line.facts.some(f => f.type === "turn.settled" || f.type === "session.ended")) {
      delete state.wakaReply;
      delete state.wakaShown;
      delete state.wakaAnswer;
    }
    return committed?.(line, ctx);
  };
}
