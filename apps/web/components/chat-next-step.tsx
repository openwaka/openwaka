"use client";

import * as React from "react";
import type { UIMessage } from "ai";
import { ArrowUpLeft, CalendarClock, CheckCircle2, Clock, Loader2, Sparkles, XCircle } from "lucide-react";
import Link from "next/link";
import {
  formatScheduleStateText,
  NEXT_STEP_COPY,
  type NextStepActionSetView,
} from "@waka/protocol/next-step-actions";

import { COMPOSER_FIELD_CLASSES } from "@/components/chat-skill-highlight";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Longer than the server waits for the reply to be saved and for the model. A later answer is of no use. */
const ANSWER_WAIT_MS = 15_000;
/** The first page to ask gets the one suggestion. A page that only read the reply in the history lets the one it streamed to ask first. */
const OTHER_PAGE_WAIT_MS = 8_000;
/** Poll interval while a clicked schedule button is being saved or waiting on confirmation. */
const SCHEDULE_POLL_MS = 1_200;

/**
 * The message whose reply is the last thing in the chat, if that reply came while this page was open: `streamed` here, or read
 * in the history, where a scheduled result has another kind of ID. The message keeps its ID when the history replaces the stream.
 */
export function answeredMessage(messages: readonly Pick<UIMessage, "id" | "role">[], loaded: ReadonlySet<string>, streamed?: string) {
  const last = messages.at(-1);
  if (last?.role !== "assistant" || loaded.has(last.id) || (last.id !== streamed && !/^reply:[^:]/.test(last.id))) return null;
  return messages.findLast(message => message.role === "user")?.id ?? null;
}

/** What a key does to the suggestion that stands in the empty box. Shift+Tab and shortcuts keep their meaning. */
export function suggestionKey(event: Pick<React.KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey">) {
  if (event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return null;
  return event.key === "Tab" ? "accept" : event.key === "Escape" ? "dismiss" : null;
}

/** Whether a key pressed on the page can go to the suggestion: nothing has the focus, or only a click gave it to `at`, outside a dialog or menu. */
function fromPage(at: Element | null, clicked: EventTarget | null) {
  return !at || at === document.body || (at === clicked && !at.closest("[role=dialog], [role=alertdialog], [role=menu], [role=listbox]"));
}

/** Local attribution only: clearing a draft ends it; submission waits for admission and consumes it once. */
export class NextStepSend {
  private accepted: string | null = null;
  private pending = new Map<string, { original: string; text: string }>();

  accept(text: string) { this.accepted = text; }
  change(text: string) { if (!text.trim()) this.accepted = null; }
  submit(id: string, text: string) {
    if (this.accepted !== null) this.pending.set(id, { original: this.accepted, text });
    this.accepted = null;
  }
  restore(id: string) {
    this.accepted = this.pending.get(id)?.original ?? null;
    this.pending.delete(id);
  }
  confirm(id: string): boolean | undefined {
    const pending = this.pending.get(id);
    this.pending.delete(id);
    return pending && pending.text !== pending.original;
  }
}

/**
 * One suggested next message + 0–3 clickable next-step action buttons after the latest reply.
 * Ghost text goes away on Escape or typing; buttons survive reload and collapse when the member writes a new message.
 */
export function useNextStep({ orgId, conversation, answered, lastReplyId, streaming, quiet, empty, onAccept, onActionDispatched }: {
  conversation?: string;
  orgId: string | null | undefined;
  answered: string | null;
  lastReplyId?: string | null;
  streaming: boolean;
  quiet: boolean;
  empty: boolean;
  onAccept: (text: string) => void;
  onActionDispatched?: (sent?: { messageId: string; text: string }) => void;
}) {
  const place = conversation ? "job" : "chat";
  const scopeKey = `${orgId ?? ""}:${conversation ?? ""}`;
  const [answer, setAnswer] = React.useState<{ message: string; text: string } | null>(null);
  const [actionState, setActionState] = React.useState<{ scope: string; value: NextStepActionSetView | null } | null>(null);
  const [actionErrorState, setActionErrorState] = React.useState<{ scope: string; value: "expired" | "failed" | null } | null>(null);
  const [submitting, setSubmitting] = React.useState<number | null>(null);
  const actionSet = actionState?.scope === scopeKey ? actionState.value : null;
  const actionError = actionErrorState?.scope === scopeKey ? actionErrorState.value : null;
  const setActionSet = React.useCallback((value: NextStepActionSetView | null) => setActionState({ scope: scopeKey, value }), [scopeKey]);
  const setActionError = React.useCallback((value: "expired" | "failed" | null) => setActionErrorState({ scope: scopeKey, value }), [scopeKey]);
  const [retired, setRetired] = React.useState<string | null>(null);
  if (answered && !empty && retired !== answered) setRetired(answered);
  const wanted = quiet && empty && retired !== answered ? answered : null;
  const asked = React.useRef<string | null>(null);
  const streamed = React.useRef(false);
  React.useEffect(() => { if (streaming) streamed.current = true; }, [streaming]);

  // Restore saved buttons / schedule status on mount or conversation switch (persists across reload).
  React.useEffect(() => {
    let active = true;
    if (!orgId) return;
    const qs = conversation ? `?${new URLSearchParams({ conversation })}` : "";
    fetch(`/eve/v1/web/next-step${qs}`, { method: "GET" })
      .then(r => (r.ok ? r.json() : null))
      .then((data: { actionSet?: NextStepActionSetView | null } | null) => {
        if (active && data?.actionSet) setActionState({ scope: scopeKey, value: data.actionSet });
      })
      .catch(() => {});
    return () => { active = false; };
  }, [orgId, conversation, scopeKey]);

  // Request new ghost suggestion + action buttons after a reply completes.
  React.useEffect(() => {
    if (!wanted || asked.current === wanted) return;
    const timer = window.setTimeout(async () => {
      asked.current = wanted;
      streamed.current = false;
      try {
        const response = await fetch(`/eve/v1/web/next-step?${new URLSearchParams({ message: wanted, client: "web", ...(conversation && { conversation }) })}`, { method: "POST", signal: AbortSignal.timeout(ANSWER_WAIT_MS) });
        const data = await response.json() as { suggestion?: string | null; actionSet?: NextStepActionSetView | null };
        if (asked.current === wanted) {
          if (data.suggestion) setAnswer({ message: wanted, text: data.suggestion });
          if (data.actionSet) {
            setActionSet(data.actionSet);
            setActionError(null);
          }
        }
      } catch { /* The box stays as it is. */ }
    }, streamed.current ? 0 : OTHER_PAGE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [wanted, conversation, setActionSet, setActionError]);

  // Poll schedule state while a clicked schedule button is in progress or waiting for confirmation.
  const pollingSchedule = actionSet?.status === "claimed" &&
    (actionSet.scheduleState?.status === "setting" || actionSet.scheduleState?.status === "waiting_confirmation");
  React.useEffect(() => {
    if (!pollingSchedule || !orgId) return;
    let active = true;
    const qs = conversation ? `?${new URLSearchParams({ conversation })}` : "";
    const timer = window.setInterval(async () => {
      try {
        const res = await fetch(`/eve/v1/web/next-step${qs}`, { method: "GET" });
        if (!res.ok) return;
        const data = await res.json() as { actionSet?: NextStepActionSetView | null };
        if (active && data.actionSet && data.actionSet.token === actionSet?.token) {
          setActionSet(data.actionSet);
          onActionDispatched?.();
        }
      } catch { /* keep polling */ }
    }, SCHEDULE_POLL_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [pollingSchedule, orgId, conversation, actionSet?.token, onActionDispatched, setActionSet]);

  const text = answer && answer.message === wanted ? answer.text : null;
  const shown = React.useRef<string | null>(null);
  React.useEffect(() => {
    if (!text || shown.current === wanted) return;
    shown.current = wanted;
    trackProductEvent("waka_next_step", { org_id: orgId, action: "shown", client: "web", place });
  }, [text, wanted, orgId, place]);

  function accept(method: "keyboard" | "touch") {
    if (!text) return;
    setRetired(answered);
    trackProductEvent("waka_next_step", { org_id: orgId, action: "accepted", method, client: "web", place });
    onAccept(text);
  }
  /** True when the suggestion took the key. */
  function onKeyDown(event: Pick<KeyboardEvent, "key" | "shiftKey" | "altKey" | "ctrlKey" | "metaKey" | "preventDefault">) {
    const action = text ? suggestionKey(event) : null;
    if (!action) return false;
    event.preventDefault();
    if (action === "accept") accept("keyboard");
    else {
      setRetired(answered);
      trackProductEvent("waka_next_step", { org_id: orgId, action: "dismissed", client: "web", place });
    }
    return true;
  }
  // Sending with the mouse or a click elsewhere takes the focus out of the box, where the Tab hint still shows.
  // Browsers show the focus of a clicked control from the next key on, so `:focus-visible` is read when it gets the focus. Text fields always match.
  const clicked = React.useRef<EventTarget | null>(null);
  React.useEffect(() => {
    const listen = ({ target }: FocusEvent) => { clicked.current = target instanceof Element && !target.matches(":focus-visible") ? target : null; };
    document.addEventListener("focusin", listen);
    return () => document.removeEventListener("focusin", listen);
  }, []);
  const onPageKey = React.useEffectEvent((event: KeyboardEvent) => {
    if (!event.defaultPrevented && fromPage(document.activeElement, clicked.current)) onKeyDown(event);
  });
  React.useEffect(() => {
    if (!text) return;
    const listen = (event: KeyboardEvent) => onPageKey(event);
    document.addEventListener("keydown", listen);
    return () => document.removeEventListener("keydown", listen);
  }, [text]);

  async function clickAction(index: number) {
    if (!actionSet || actionSet.status !== "open" || submitting !== null) return;
    setSubmitting(index);
    setActionError(null);
    const chosen = actionSet.actions[index];
    try {
      const res = await fetch("/eve/v1/web/next-step/action", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ token: actionSet.token, index, client: "web", ...(conversation && { conversation }) }),
      });
      if (res.status === 410) {
        setActionSet(null);
        setActionError("expired");
        return;
      }
      if (res.status === 409) {
        setActionSet(null);
        return;
      }
      if (!res.ok) {
        setActionError("failed");
        return;
      }
      const data = await res.json() as { messageId?: string; text?: string; actionSet?: NextStepActionSetView | null };
      if (chosen?.kind === "schedule") {
        setActionSet(data.actionSet ?? { ...actionSet, status: "claimed", chosenIndex: index, scheduleState: { status: "setting" } });
      } else {
        setActionSet(null);
      }
      setRetired(answered);
      onActionDispatched?.(data.messageId && data.text ? { messageId: data.messageId, text: data.text } : undefined);
    } catch {
      setActionError("failed");
    } finally {
      setSubmitting(null);
    }
  }

  // Hide open buttons once a newer reply appears or the member starts sending another message.
  // A freshly streamed assistant message keeps a client-generated ID until history sync replaces it with `reply:<userMsgId>:...`.
  const matchesLatestReply = actionSet && (
    !lastReplyId ||
    actionSet.replyId === lastReplyId ||
    (answered !== null && actionSet.replyId.startsWith(`reply:${answered}:`))
  );
  const visibleActionSet = actionSet && (
    actionSet.status === "claimed" && actionSet.scheduleState
      ? actionSet
      : actionSet.status === "open" && quiet && matchesLatestReply
        ? actionSet
        : null
  );

  const shownActionTokens = React.useRef(new Set<string>());
  const markActionsShown = React.useCallback((token: string) => {
    if (!orgId || shownActionTokens.current.has(token)) return;
    shownActionTokens.current.add(token);
    fetch("/eve/v1/web/next-step/shown", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ token, client: "web", ...(conversation && { conversation }) }),
      keepalive: true,
    }).then(res => {
      if (!res.ok) {
        shownActionTokens.current.delete(token);
        return;
      }
      setActionState(prev => (prev && prev.scope === scopeKey && prev.value?.token === token
        ? { ...prev, value: { ...prev.value, shown: true } }
        : prev));
    }).catch(() => {
      shownActionTokens.current.delete(token);
    });
  }, [orgId, conversation, scopeKey]);

  return { text, accept, onKeyDown, actionSet: visibleActionSet, actionError, submitting, clickAction, markActionsShown, clearActions: () => { setActionSet(null); setActionError(null); } };
}

/**
 * The suggestion in place of the placeholder. It gives the box its height, so all of it can be read, and lies over the text
 * field. Touch screens have an arrow to press. A click or tap on the text reaches the field, to write something else.
 */
export function NextStepSuggestion({ text, onTap }: { text: string; onTap: () => void }) {
  const { t } = useLocale();
  return (
    <div data-slot="next-step" className={cn("pointer-events-none relative z-20 min-h-9 text-subtle-foreground", COMPOSER_FIELD_CLASSES)}>
      <span aria-hidden className="break-words whitespace-pre-wrap">{text}</span>
      <kbd aria-hidden className="ml-2 rounded-xs border border-border px-1 py-0.5 font-sans text-xs whitespace-nowrap text-muted-foreground pointer-coarse:hidden">Tab</kbd>
      <button type="button" tabIndex={-1} aria-label={t("chatNextStepUse")} onMouseDown={event => event.preventDefault()} onClick={onTap}
        className="relative ml-3 hidden align-[-3px] text-muted-foreground after:absolute after:-inset-3.5 pointer-coarse:pointer-events-auto pointer-coarse:inline-block">
        <ArrowUpLeft aria-hidden className="size-4" />
      </button>
    </div>
  );
}

/**
 * Clickable next-step action buttons rendered below Waka's latest reply, plus live schedule status feedback.
 * Fully keyboard-accessible (native `<button>` inside `role="group"`, live status region for screen readers).
 */
export function NextStepActions({
  actionSet,
  actionError,
  submitting,
  orgId,
  onClickAction,
  onShown,
}: {
  actionSet: NextStepActionSetView | null;
  actionError: "expired" | "failed" | null;
  submitting: number | null;
  orgId: string | null | undefined;
  onClickAction: (index: number) => void;
  onShown?: (token: string) => void;
}) {
  const { locale } = useLocale();
  const copy = NEXT_STEP_COPY[locale];

  const openButtonsToken = actionError !== "expired" && actionSet?.status === "open" && actionSet.actions.length > 0 && !actionSet.shown
    ? actionSet.token
    : null;
  React.useEffect(() => {
    if (openButtonsToken) onShown?.(openButtonsToken);
  }, [openButtonsToken, onShown]);

  if (actionError === "expired") {
    return (
      <div data-slot="next-step-actions" role="status" className="text-xs text-muted-foreground">
        {copy.expired}
      </div>
    );
  }
  if (!actionSet) return null;

  if (actionSet.status === "claimed" && actionSet.scheduleState) {
    const st = actionSet.scheduleState;
    const text = formatScheduleStateText(st, locale);
    const taskHref = st.status === "scheduled"
      ? (orgId ? `/reminders/${st.taskId}?org=${encodeURIComponent(orgId)}` : `/reminders/${st.taskId}`)
      : null;
    return (
      <div
        data-slot="next-step-schedule-status"
        data-state={st.status}
        role="status"
        aria-live="polite"
        className="inline-flex flex-wrap items-center gap-2 self-start rounded-lg border border-border/80 bg-muted/40 px-3 py-2 text-xs text-foreground"
      >
        {st.status === "setting" ? <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" aria-hidden />
          : st.status === "waiting_confirmation" ? <Clock className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden />
            : st.status === "scheduled" ? <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden />
              : <XCircle className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
        <span>{text}</span>
        {taskHref ? (
          <Link href={taskHref} className="font-medium text-primary underline underline-offset-2 hover:opacity-80">
            {copy.viewOrCancel}
          </Link>
        ) : null}
      </div>
    );
  }

  if (actionSet.status !== "open" || !actionSet.actions.length) return null;

  return (
    <div data-slot="next-step-actions" className="flex flex-col gap-1.5">
      <div role="group" aria-label={copy.cardPrompt} className="flex flex-wrap gap-2">
        {actionSet.actions.map((action, index) => {
          const busy = submitting === index;
          return (
            <button
              key={`${actionSet.token}:${index}`}
              type="button"
              disabled={submitting !== null}
              data-action-kind={action.kind}
              onClick={() => onClickAction(index)}
              className={cn(
                "inline-flex items-center gap-1.5 rounded-full border border-border bg-background px-3 py-1.5 text-xs font-medium text-foreground shadow-2xs transition-colors",
                "hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                "disabled:pointer-events-none disabled:opacity-50",
              )}
            >
              {busy ? <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden />
                : action.kind === "schedule" ? <CalendarClock className="size-3.5 shrink-0 text-primary" aria-hidden />
                  : <Sparkles className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />}
              <span>{action.label}</span>
            </button>
          );
        })}
      </div>
      {actionError === "failed" ? (
        <p role="alert" className="text-xs text-destructive">{copy.actionFailed}</p>
      ) : null}
    </div>
  );
}
