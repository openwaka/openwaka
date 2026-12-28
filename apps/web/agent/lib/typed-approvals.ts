import { hasScheduledCard, scheduledOutcome, showScheduledBudget } from "./scheduled-budget";
import { followScheduledCard } from "./scheduled-delivery";
import { approvalPresentation } from "./product-events";
import { createEmailApproval, settleEmailApproval } from "./email-approval";
import { currentEmailLink } from "./email-auth";
import { approvalOutcome, approvalWaits } from "./waiting-approvals";
import type { Thread } from "chat";
import type { SessionView } from "eve/events";

import { alwaysApproved, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { withDetails } from "@waka/protocol/approval-details";
import { offeredBudget } from "../../lib/aisa-choices";
import type { Locale } from "../../lib/locale";
import { approvalShown, installApprovalSteering } from "./approval-steer";
import { batchCopy, batchRows, selectedIndices } from "@waka/protocol/batch-selection";
import {
  buildLocalizedChatSdkApproval,
  extractPlainMessageText,
  interactionLocale,
  resolveTypedApprovalInput,
  trackOpenedInteraction,
  trackSettledInteraction, settledAlwaysApprove,
  wrapChatSdkCommitted,
  type ApprovalOption,
  type ApprovalUxState,
  type PromptCards,
  type PendingApprovalRecord,
} from "./approval-ux";

type AdapterState = ApprovalUxState & PromptCards & { shownPromptId?: string; scheduledCard?: { interactionId: string; locale: Locale } };
type DeliverCtx = Pick<EventCtx, "state" | "thread" | "session">;
type EventCtx = {
  state: AdapterState;
  thread?: Thread | null;
  session?: { id: string; auth: { current?: import("eve/context").SessionAuthContext | null } };
  view?: unknown;
};

type PromptState = {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, ttlMs?: number): Promise<unknown>;
  delete(key: string): Promise<unknown>;
};

/** The key under which a channel remembers the selection tied to a member’s current prompt. */
const promptKey = (threadId: string, memberId: string) => `batch:${threadId}:${memberId}`;

/**
 * The auth attributes a typed reply carries: a selection such as "1,3", ALL or NONE answers the batch prompt the member
 * is looking at, and "2" selects the budget or automatic approval offered on that specific card.
 */
export async function typedApprovalAttributes(
  state: PromptState,
  input: { threadId: string; memberId: string; text: string; hasAttachments: boolean },
): Promise<Record<string, string>> {
  const reply = input.text.trim();
  const selection = /^(?:[\d,，\s]+|all|none)$/i.test(reply) && !input.hasAttachments
    ? await state.get<string | { alwaysApprove: string } | { budgetInteraction: string; budgetMicros: string }>(promptKey(input.threadId, input.memberId)) : null;
  if (typeof selection === "string") return { batchInteraction: selection, batchSelection: reply };
  return reply === "2" && selection ? selection : {};
}

/**
 * Lets a member answer Eve's approval prompts by typing, on a Chat SDK channel whose buttons are optional or
 * missing: a number or a button label for one approval, a selection such as "1,3", ALL or NONE for a batch.
 * `adapter` is the compiled adapter of the channel; `renderPrompt` turns a localized prompt into what is posted.
 */
export function installTypedApprovals(input: {
  adapter: Record<string, unknown>;
  state: PromptState;
  label: string;
  renderPrompt: (localized: ReturnType<typeof buildLocalizedChatSdkApproval>) => unknown;
}) {
  const { adapter, state, label, renderPrompt } = input;
  const originalDeliver = adapter.deliver as ((payload: { answers?: readonly unknown[]; message?: unknown; context?: readonly string[] }, ctx: DeliverCtx) => unknown) | undefined;
  if (originalDeliver) {
    adapter.deliver = async (
      payload: { auth?: { attributes: Record<string, unknown> }; answers?: readonly unknown[]; message?: unknown; context?: readonly string[] },
      ctx: DeliverCtx,
    ) => {
      if (!payload.answers?.length && payload.message !== undefined) {
        const text = extractPlainMessageText(payload.message);
        const shown = ctx.state.shownPromptId && ctx.state.wakaPendingApprovals?.[ctx.state.shownPromptId];
        // Embedded Eve exposes the incoming principal on the session instead of the delivery payload.
        const attrs = payload.auth?.attributes ?? (label === "Email" ? ctx.session?.auth.current?.attributes : undefined);
        const offer = shown && offeredBudget(shown.prompt);
        const always = shown && offeredAlwaysApprove(shown.prompt);
        if (shown && (offer || always) && text && /^[123]$/.test(text.trim())) {
          if (text.trim() === "2" && (always ? attrs?.alwaysApprove !== shown.interactionId
            : !offer || attrs?.budgetInteraction !== shown.interactionId || attrs.budgetMicros !== String(offer.micros))) return;
          return { answers: [{ interactionId: shown.interactionId, optionId: text.trim() === "3" ? "deny" : "approve" }], context: payload.context };
        }
        const batch = shown && batchRows(shown.prompt);
        if (shown && batch && text !== null) {
          const indices = selectedIndices(text, batch.rows.length);
          if (indices && attrs?.batchInteraction === shown.interactionId) {
            return { answers: [{ interactionId: shown.interactionId, optionId: indices.length ? "approve" : "deny" }], context: payload.context };
          }
          if (/^\s*(?:[\d,，\s]+|all|none)\s*$/i.test(text)) {
            await ctx.thread?.post(batchCopy(batch.heading, shown.locale).hint);
            return;
          }
        }
        const typed = resolveTypedApprovalInput(ctx.state, extractPlainMessageText(payload.message));
        if (typed.kind === "answer") {
          return { answers: [typed.answer], context: payload.context };
        }
        if (typed.kind === "ambiguous") {
          await ctx.thread?.post(typed.hint).catch(() => console.error(`${label} multi-approval hint failed`));
          return undefined;
        }
      }
      return originalDeliver(payload, ctx);
    };
  }

  const defaultOpened = adapter["interaction.opened"] as ((event: { data: { interactionId: string; subject?: object; request?: { kind?: string; prompt?: string; options?: readonly ApprovalOption[] } } }, ctx: EventCtx) => Promise<void>) | undefined;
  adapter["interaction.opened"] = async (
    event: { data: { interactionId: string; subject?: object; request?: { kind?: string; prompt?: string; options?: readonly ApprovalOption[] } } },
    ctx: EventCtx,
  ) => {
    if (ctx.session?.auth?.current?.attributes.scheduledOccurrenceId && event.data.request && hasScheduledCard(ctx.session.auth.current, event.data.request)) {
      // The SDK also checks its prompt queue on every commit. Only show the run-specific buttons.
      ctx.state.shownPromptId = event.data.interactionId;
      const thread = ctx.thread;
      if (!thread || thread.id !== ctx.session.auth.current.attributes.threadId || label !== "WhatsApp") return;
      return showScheduledBudget(ctx.session, event.data.interactionId, async (card, interactionId, locale) => {
        const localized = buildLocalizedChatSdkApproval({ interactionId, request: card }, "eve_input:", locale);
        const sent = await thread.post(renderPrompt(localized) as Parameters<Thread["post"]>[0]);
        await followScheduledCard(sent.id, interactionId, state);
        ctx.state.scheduledCard = { interactionId: event.data.interactionId, locale };
      }, event.data);
    }
    const locale = await interactionLocale(event.data.request, ctx.session?.auth?.current?.attributes);
    trackOpenedInteraction(
      ctx.state,
      {
        interactionId: event.data.interactionId,
        kind: event.data.request?.kind,
        prompt: event.data.request?.prompt,
        options: event.data.request?.options,
        subject: event.data.subject,
      },
      locale,
    );
    await defaultOpened?.(event, ctx);
  };

  const defaultSettled = adapter["interaction.settled"] as ((event: { data: { interactionId: string; outcome?: string; response?: { text?: string } } }, ctx: EventCtx) => Promise<void>) | undefined;
  adapter["interaction.settled"] = async (
    event: { data: { interactionId: string; outcome?: string; response?: { text?: string } } },
    ctx: EventCtx,
  ) => {
    const pending = trackSettledInteraction(ctx.state, event.data.interactionId);
    if (label === "Email" && pending) {
      await settleEmailApproval(pending.interactionId, approvalOutcome({ ...event.data, text: event.data.response?.text }, pending.kind) ?? "withdrawn");
    }
    await defaultSettled?.(event, ctx);
    // WhatsApp cannot change a card, so only what lasts beyond this run gets a line of its own.
    const card = ctx.state.scheduledCard, text = event.data.response?.text;
    if (card?.interactionId === event.data.interactionId) {
      delete ctx.state.scheduledCard;
      if (text === "always" && ctx.session) {
        await ctx.thread?.post(await scheduledOutcome({ session: ctx.session, view: ctx.view as SessionView }, card.interactionId, text, card.locale)).catch(() => console.warn("Approval receipt delivery failed"));
      }
    }
    if (pending && await settledAlwaysApprove(ctx, pending, event.data.outcome)) {
      await ctx.thread?.post(alwaysApproved(pending.locale)).catch(() => console.warn("Approval receipt delivery failed"));
    }
  };

  const defaultCommitted = adapter["committed"] as ((event: unknown, ctx: EventCtx) => Promise<void>) | undefined;
  if (defaultCommitted) {
    const paths = new WeakMap<PendingApprovalRecord, string>();
    const postPrompt = wrapChatSdkCommitted(
      defaultCommitted,
      "eve_input:",
      async (localized, ctx, pending) => {
        if (label !== "Email") return renderPrompt(localized);
        const auth = ctx.session?.auth.current;
        const { orgId, userId, memberId, emailSender, emailThreadId } = auth?.attributes ?? {};
        if (!ctx.session || typeof orgId !== "string" || typeof userId !== "string" || typeof memberId !== "string" ||
            typeof emailSender !== "string" || typeof emailThreadId !== "string" || ctx.thread?.id !== emailThreadId) {
          throw new Error("Email approval recipient unavailable");
        }
        const batchSize = batchRows(pending.prompt)?.rows.length;
        const approveAll = { en: "Approve all", zh: "全部批准", de: "Alle genehmigen", "pt-BR": "Aprovar tudo" };
        const { token, url } = await createEmailApproval({
          orgId, userId, memberId, emailSender, emailThreadId, sessionId: ctx.session.id, interactionId: pending.interactionId,
          prompt: pending.details ? withDetails(pending.details, localized.prompt) : localized.prompt, locale: pending.locale,
          batchSize, options: (pending.options ?? []).map(option => batchSize && option.id === "approve"
            ? { ...option, label: approveAll[pending.locale] } : option),
        });
        paths.set(pending, "/approvals/" + token);
        const link = { en: "Review online", zh: "在网页上审批", de: "Online prüfen", "pt-BR": "Revisar na web" };
        return localized.fallbackText + "\n\n" + link[pending.locale] + "\n" + url;
      },
      async (ctx, id) => {
        const pending = ctx.state.wakaPendingApprovals?.[id];
        if (pending) approvalShown(ctx.state, ctx.session, id, pending.locale);
        approvalPresentation(ctx.session?.auth?.current?.attributes, label.toLowerCase(), id);
        if (pending) await approvalWaits(ctx.session, {
          interactionId: id, channel: label === "WhatsApp" ? "whatsapp" : label === "Email" ? "email" : "imessage",
          title: pending.prompt, url: paths.get(pending),
        });
      },
    );
    adapter["committed"] = async (event: unknown, ctx: EventCtx) => {
      const previous = ctx.state.shownPromptId;
      // Check before posting any details that precede the approval card.
      if (label === "Email" && ctx.state.wakaPendingApprovals) {
        const auth = ctx.session?.auth.current;
        if (!ctx.thread || ctx.thread.id !== auth?.attributes.emailThreadId || !await currentEmailLink(auth)) return;
      }
      await postPrompt(event, ctx);
      const shown = ctx.state.shownPromptId;
      const memberId = ctx.session?.auth?.current?.attributes.memberId;
      if (shown === previous || !ctx.thread || typeof memberId !== "string") return;
      const key = promptKey(ctx.thread.id, memberId);
      const prompt = shown && ctx.state.wakaPendingApprovals?.[shown]?.prompt;
      const offer = prompt && offeredBudget(prompt);
      const ttl = label === "Email" ? 24 * 60 * 60 * 1000 : 2 * 60 * 60 * 1000;
      if (shown && offer) await state.set(key, { budgetInteraction: shown, budgetMicros: String(offer.micros) }, ttl);
      else if (shown && prompt && offeredAlwaysApprove(prompt)) await state.set(key, { alwaysApprove: shown }, ttl);
      else if (shown && prompt && batchRows(prompt)) await state.set(key, shown, label === "Email" ? 24 * 60 * 60 * 1000 : undefined);
      else await state.delete(key);
    };
  }
  installApprovalSteering(adapter);
}
