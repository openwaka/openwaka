import { createHash } from "node:crypto";
import { parseWebThreadId, settleWaitingApproval } from "@waka/db";
import type { CommittedLine } from "eve/channels";
import type { SessionAuthContext } from "eve/context";
import type { CallRequestedData, DeliveryAdmittedData, InteractionOpened, InteractionOpenedData } from "eve/events";
import { sessions } from "eve/server";

import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { splitDetails } from "@waka/protocol/approval-details";
import { batchRows } from "@waka/protocol/batch-selection";
import { confirmDetails, pinnedDigest } from "../../lib/connector-approval-target";
import type { Locale } from "../../lib/locale";
import { takeConsent } from "./approval-intent";
import { messageText } from "./message-text";
import type { UserPart } from "eve/events";
import { declineUnshown } from "./approval-details";
import { answersCard, extractPlainMessageText, interactionLocale, type ApprovalUxState, type PendingApprovalRecord } from "./approval-ux";
import { MEMBER_AUTHENTICATORS } from "./whatsapp-auth";

type Shown = { sessionId: string; interactionId: string; member: string; locale: Locale };
type State = ApprovalUxState & {
  wakaShown?: Shown;
  wakaReply?: Shown;
  /** What the latest request pinned beyond its card, such as the instruction of the task it would run. */
  wakaPinned?: { interactionId: string; digest: string };
  wakaAnswer?: { interactionId: string; /** The card the person answered, which this request repeats. */ repeats: string; deliveryId: string; turnId: string; opened?: boolean; paused?: boolean; responseId?: string };
};
type Session = { id: string; auth: { current?: SessionAuthContext | null } };
type Chat = { post(text: string): Promise<{ id?: string } | undefined> };

// Compiled channel adapters receive Eve's raw projection, before the public event selectors wrap it.
type Context = {
  state: State;
  session: Session;
  /** Where the channel posts. Telegram has a handle of its own. */
  thread?: Chat | null;
  telegram?: Chat;
  view?: {
    session: { parent?: object };
    turns: Record<string, { status: string; introducedAt: number }>;
    interactions: Record<string, InteractionOpenedData & {
      introducedAt: number; closedAt?: number; status: string; outcome?: string; reason?: string;
    }>;
    calls: Record<string, CallRequestedData & { introducedAt: number; status: string }>;
    deliveries: Record<string, DeliveryAdmittedData & { introducedAt: number; consumedAt?: number; parts?: readonly UserPart[]; turnId?: string }>;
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

type Payload = { message?: unknown; answers?: readonly unknown[]; auth?: SessionAuthContext; state?: { wakaTypedText?: string; wakaSentAt?: number } };

/**
 * Channel state for a message that arrived at `received`. Eve holds a message until the step that posts a long approval is
 * over, so without the time, a reply to the first part would answer the card. `sentAt` is the platform's own time, for a
 * message it delivers late. Some platforms cut that to the second, so a time without milliseconds may be up to 999 later.
 */
export const messageTime = (received: number, sentAt?: number) =>
  ({ wakaSentAt: Math.min(received, sentAt ? sentAt + (sentAt % 1000 ? 0 : 999) : Infinity) });

/** Whether a message was sent before the card of a long approval was in the chat. */
const early = (card: PendingApprovalRecord | undefined, payload: Payload) =>
  !!card?.details && !((payload.state?.wakaSentAt ?? 0) > (card.shownAt ?? Infinity));

/** The approval a typed answer would go to. Eve asks for a budget first, and for the rest in order. */
function nextCard({ wakaPendingApprovals: pending = {}, wakaPromptOrder: order = [] }: State) {
  return pending[order.find(id => pending[id]?.kind === "budget") ?? order[0] ?? ""];
}

function specialChoice(attrs: SessionAuthContext["attributes"]) {
  return !!parseWebThreadId(attrs.webThreadId)?.taskId || ["alwaysApprove", "budgetInteraction", "budgetMicros", "batchInteraction"].some(key => key in attrs);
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
  if (!call || call.capability.kind !== "tool" || !call.capability.name ||
      ["connector_execute_batch", "connector_update_tool_permissions", "aisa_set_budget"].includes(call.capability.name) ||
      (call.capability.name === "integration_execute" && !!call.input && typeof call.input === "object" && "items" in call.input) ||
      (call.capability.name === "integration_manage" && !!call.input && typeof call.input === "object" && "action" in call.input && call.input.action === "update_permissions") ||
      !call.input || typeof call.input !== "object" || "aisaBudgetUsd" in call.input || call.inputRef || call.inputError) return;
  return digest([call.capability.name, call.input, request, card.audience]);
}

async function answerRepeat({ data, scope }: InteractionOpened, { view, session, state }: Context, judge: typeof takeConsent) {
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
  if (!call || !("runId" in call.owner) || !call.owner.runId || call.status !== "requested" || !(call.introducedAt > reply.consumedAt && current.introducedAt > call.introducedAt) ||
      !fingerprint || fingerprint !== action(view, data) || fingerprint !== action(view, current) ||
      // After any other call, its result may be what led here instead of the person's own words.
      Object.values(view.calls).some(c => c.callId !== callId && (c.status === "requested" || !(c.introducedAt < reply.introducedAt))) ||
      shown.locale !== await interactionLocale(data.request, auth.attributes)) return;
  // A repeated tool call is not consent. Only the member’s latest delivery may authorize it.
  if (reply.parts?.length !== 1 || reply.parts[0]?.kind !== "text" ||
      await judge(session, scope.turnId, shown.interactionId, prior.request.prompt ?? "", messageText(reply.parts)) !== "approve") return;
  // The card this repeats came after all of its details, so the chat already has them.
  if (splitDetails(data.request.prompt).details.length &&
      !await confirmDetails(String(auth.attributes.orgId), auth.principalId, session.id, callId)) return;
  const receipt = await sessions.respond(session.id, [{ interactionId: data.interactionId, optionId: "approve" }], { auth });
  // Enqueue before suppressing anything. A handler interrupted before this point leaves the normal card path intact.
  if (receipt.sessionId === session.id && receipt.deliveryId) {
    state.wakaAnswer = { interactionId: data.interactionId, repeats: shown.interactionId, deliveryId: receipt.deliveryId, turnId: scope.turnId };
    return true;
  }
}

type Adapter = {
  deliver(payload: Payload, ctx: Context): unknown;
  "interaction.opened"(event: InteractionOpened, ctx: Context): unknown;
  committed?(line: CommittedLine, ctx: Context): unknown;
};

/** Apply the same guard before any channel renders a card, including the Chat SDK's committed prompt queue. */
export function installApprovalSteering(target: object, judge = takeConsent) {
  const adapter = target as Adapter;
  const { deliver, "interaction.opened": open, committed } = adapter;
  adapter.deliver = async (payload, ctx) => {
    const { state } = ctx;
    const card = nextCard(state), text = payload.answers?.length ? null : extractPlainMessageText(payload.message);
    if (card && text && early(card, payload) && answersCard(card, text)) {
      const chat = ctx.thread ?? ctx.telegram;
      const post = async (line: string) => (await chat?.post(line))?.id;
      if (!card.shownAt) await declineUnshown(ctx.session, card, post);
      else await post(APPROVAL_COPY[card.locale].earlyAnswerHint).catch(() => console.warn("The hint about an early answer could not be sent"));
      return;
    }
    const shown = state.wakaShown;
    delete state.wakaShown;
    delete state.wakaReply;
    const result = await deliver(payload, ctx);
    if (shown && shown.sessionId === ctx.session?.id && shown.member && shown.member === member(payload.auth) && addressed(payload) &&
        !early(state.wakaPendingApprovals?.[shown.interactionId], payload) &&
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
      if (await answerRepeat(event, ctx, judge)) return;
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
      // Activity listed the card the person answered as withdrawn when their message arrived.
      if (card?.outcome === "accepted") await settleWaitingApproval(ctx.session.id, waiting.repeats, "approved").catch(() => console.warn("A waiting approval could not be settled"));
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
