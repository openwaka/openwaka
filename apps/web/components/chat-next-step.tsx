"use client";

import * as React from "react";
import type { UIMessage } from "ai";
import { ArrowUpLeft } from "lucide-react";

import { COMPOSER_FIELD_CLASSES } from "@/components/chat-skill-highlight";
import { trackProductEvent } from "@/lib/analytics/product-client";
import { useLocale } from "@/lib/i18n";
import { cn } from "@/lib/utils";

/** Longer than the server waits for the reply to be saved and for the model. A later answer is of no use. */
const ANSWER_WAIT_MS = 15_000;
/** The first page to ask gets the one suggestion. A page that only read the reply in the history lets the one it streamed to ask first. */
const OTHER_PAGE_WAIT_MS = 8_000;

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
 * One suggested next message after the reply to `answered`, asked for once. It goes for good when anything enters the
 * box or on Escape, and hides while `quiet` is false. `streaming` tells that the reply comes to this page. No answer, a late one or a failure shows nothing.
 */
export function useNextStep({ orgId, conversation, answered, streaming, quiet, empty, onAccept }: {
  conversation?: string;
  orgId: string | null | undefined; answered: string | null; streaming: boolean; quiet: boolean; empty: boolean; onAccept: (text: string) => void;
}) {
  const place = conversation ? "job" : "chat";
  const [answer, setAnswer] = React.useState<{ message: string; text: string } | null>(null);
  const [retired, setRetired] = React.useState<string | null>(null);
  if (answered && !empty && retired !== answered) setRetired(answered);
  const wanted = quiet && empty && retired !== answered ? answered : null;
  const asked = React.useRef<string | null>(null);
  const streamed = React.useRef(false);
  React.useEffect(() => { if (streaming) streamed.current = true; }, [streaming]);
  React.useEffect(() => {
    if (!wanted || asked.current === wanted) return;
    const timer = window.setTimeout(async () => {
      asked.current = wanted;
      streamed.current = false;
      try {
        const response = await fetch(`/eve/v1/web/next-step?${new URLSearchParams({ message: wanted, client: "web", ...(conversation && { conversation }) })}`, { method: "POST", signal: AbortSignal.timeout(ANSWER_WAIT_MS) });
        const { suggestion } = await response.json() as { suggestion?: string | null };
        if (suggestion && asked.current === wanted) setAnswer({ message: wanted, text: suggestion });
      } catch { /* The box stays as it is. */ }
    }, streamed.current ? 0 : OTHER_PAGE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [wanted, conversation]);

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
  return { text, accept, onKeyDown };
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
