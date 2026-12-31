import { announce, batch, cleanup, computed, effect, keymap, lifecycle, platform, signal, untracked } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { NextStepActionReply, NextStepActionRequest, NextStepReply, NextStepShownRequest, NextStepStateReply, NextStepUse } from "../../../packages/protocol/src/api";
import type { NextStepActionSetView } from "../../../packages/protocol/src/next-step-actions";
import { canRestoreDraft, continuesElsewhere } from "../../../packages/protocol/src/web-chat";
import type { Room } from "./room";
import { api, serverUrl, whileOpen } from "./session";
import { dense } from "./ui";

/** What Setall suggests to write after its reply to the message `answered`. `text` is null until the server has written it, when it has none, and once the person has gone another way. */
export type NextStep = { answered: string; text: string | null; shown?: boolean };

/** Longer than the server waits for the reply to be saved and for the model. A later answer is of no use. */
const ANSWER_WAIT_MS = 15_000;
/** Whoever asks first gets the one suggestion. An app that only read the reply lets the page or app that sent the message ask before it. */
const OTHERS_WAIT_MS = 8_000;
/** How often the app polls a clicked schedule button while Setall sets it up or waits for confirmation. */
const SCHEDULE_POLL_MS = 2_000;

const address = (query: { conversation: string; message?: string; client?: string }) => `/eve/v1/web/next-step?${new URLSearchParams(query)}`;

/** Has the server count what became of a suggestion. Nothing in the app waits for that or depends on it. */
export function countNextStep(conversation: string, use: NextStepUse) {
  void api(address({ conversation }), { method: "PATCH", body: use }).catch(() => null);
}

/**
 * One suggested next message in the empty composer plus 0–3 clickable next-step action buttons below Setall's latest reply,
 * matching the web chat page (apps/web/components/chat-next-step.tsx). Both come from the same POST call, while action
 * state also restores across restarts/rebuilds via GET and tracks `shown` once on first visible foreground render.
 */
export function createNextStep({ chat, draft, uploads, voice, card, take }: Room) {
  const { place, step, actions, actionError, submittingAction, shownActionTokens, pendingFollow } = chat;
  /** The composer has the keyboard. */
  const typing = signal(false);
  /** An input method writes in the composer. On Windows the draft does not hold that yet. */
  const composing = signal(false);
  let closed = false;
  // The field goes when a voice message starts, and says nothing more.
  effect(() => { if (voice.phase()) batch(() => { typing.set(false); composing.set(false); }); });

  // The member's own chat lives on while another page shows, and is then read only now and then.
  if (chat.caughtUp() && !chat.sending()) {
    chat.caughtUp.set(false);
    void chat.refresh();
  }
  /** What had been said when the page opened. */
  const before = computed(() => { chat.caughtUp(); return new Set(untracked(chat.items).map(({ id }) => id)); });
  const latestUserId = computed(() => chat.items().findLast(({ role }) => role === "user")?.id ?? null);
  const lastReplyId = computed(() => {
    const last = chat.items().at(-1);
    return last?.role === "assistant" ? last.id : null;
  });
  /** The message whose reply is the last thing said, if that reply came while the page was open. */
  const answered = computed(() => {
    const old = before();
    const last = chat.items().at(-1);
    const id = latestUserId();
    // What Setall says by itself, such as the result of a task, has another kind of ID.
    if (!id || last?.role !== "assistant" || !/^reply:[^:]/.test(last.id)) return null;
    return step()?.answered === id || !old.has(last.id) ? id : null;
  });
  const empty = computed(() => canRestoreDraft(draft(), uploads.items().length, uploads.skipped()) && !voice.phase() && !composing());
  /** Nothing goes on or went wrong, nothing waits for the person, and somebody can see the conversation. */
  const quiet = () => !chat.sending() && !chat.failed() && !chat.stopped() && !card() && !chat.waiting().length && lifecycle() !== "background" &&
    !continuesElsewhere(chat.items().at(-1)?.text ?? "", new URL(serverUrl("/")).origin);
  const wanted = computed(() => quiet() && empty() ? answered() : null);

  const matchesLatestReply = (set: NextStepActionSetView) => {
    const reply = lastReplyId();
    const user = latestUserId();
    return !reply || set.replyId === reply || (user !== null && set.replyId.startsWith(`reply:${user}:`));
  };

  const visibleActionSet = computed<NextStepActionSetView | null>(() => {
    const current = actions();
    if (!current) return null;
    if (current.status === "claimed" && current.scheduleState) return current;
    if (current.status !== "open" || !current.actions.length) return null;
    if (chat.sending() || chat.failed() || chat.stopped() || card() || chat.waiting().length) return null;
    if (continuesElsewhere(chat.items().at(-1)?.text ?? "", new URL(serverUrl("/")).origin)) return null;
    return matchesLatestReply(current) ? current : null;
  });

  /** What the empty field suggests. A phone has room for one offer at a time, and buttons under the reply go first. */
  const text = computed(() => step()?.answered === wanted() && (dense() || visibleActionSet()?.status !== "open") ? step()?.text ?? null : null);

  /**
   * Read the server's saved action set for this conversation.
   * Returns `undefined` when offline, non-200, or the response has no `actionSet` field.
   */
  async function fetchActionState(): Promise<NextStepActionSetView | null | undefined> {
    const response = await api(address({ conversation: place })).catch(() => null);
    if (!response?.ok) return undefined;
    const data = await response.json().catch(() => null) as Partial<NextStepStateReply> | null;
    if (!data || !("actionSet" in data)) return undefined;
    return data.actionSet ?? null;
  }

  // Restore saved buttons or live schedule status on mount / reopen (persists up to 7 days on the server). A new conversation has none.
  if (chat.begun()) void fetchActionState().then((restored) => {
    if (closed || restored === undefined) return;
    if (restored) {
      actions.set(restored);
      actionError.set(null);
    } else if (!submittingAction()) {
      actions.set(null);
    }
  });

  const drop = (id: string) => step.set({ answered: id, text: null });
  // Ghost suggestion does not come back when the person deletes what they wrote; buttons stay independent.
  effect(() => {
    const id = answered();
    if (id && !empty()) drop(id);
  });

  effect(() => {
    const id = wanted();
    if (!id || untracked(step)?.answered === id) return;
    const timer = setTimeout(() => void ask(id), chat.wrote(id) ? 0 : OTHERS_WAIT_MS);
    cleanup(() => clearTimeout(timer));
  });
  async function ask(id: string) {
    const asked: NextStep = { answered: id, text: null };
    step.set(asked);
    const answer = await api(address({ message: id, client: "app", conversation: place }), { method: "POST", signal: AbortSignal.timeout(ANSWER_WAIT_MS) })
      .then((response) => response.ok ? response.json() as Promise<NextStepReply> : null).catch(() => null);
    // Both at once, or a phone would show and count the words before its buttons take their place.
    batch(() => {
      if (answer?.suggestion && step() === asked) step.set({ ...asked, text: answer.suggestion });
      // Save action buttons independently of ghost text so typing before the reply returns does not drop them.
      if (answer?.actionSet && !chat.sending()) {
        const stillCurrent = matchesLatestReply(answer.actionSet) && (latestUserId() === null || latestUserId() === id || answer.actionSet.replyId.startsWith(`reply:${id}:`));
        if (stillCurrent) {
          actions.set(answer.actionSet);
          actionError.set(null);
        }
      }
    });
  }

  effect(() => {
    const words = text();
    const now = untracked(step);
    if (!words || !now || now.shown) return;
    step.set({ ...now, shown: true });
    announce(t(platform.desktop ? "chat.suggested_keys" : "chat.suggested", { text: words }));
    countNextStep(place, { action: "shown" });
  });

  // Track `shown` once per token on the first visible foreground render of open buttons.
  effect(() => {
    const current = visibleActionSet();
    if (!current || current.status !== "open" || !current.actions.length || current.shown || lifecycle() === "background") return;
    if (shownActionTokens.has(current.token)) return;
    shownActionTokens.add(current.token);
    const payload: NextStepShownRequest = { token: current.token, conversation: place, client: "app" };
    void api("/eve/v1/web/next-step/shown", { method: "POST", body: payload }).then((response) => {
      if (!response.ok) {
        shownActionTokens.delete(current.token);
        return;
      }
      actions.update((now) => now?.token === current.token ? { ...now, shown: true } : now);
    }).catch(() => {
      shownActionTokens.delete(current.token);
    });
  });

  // Poll schedule state while a clicked schedule button is setting up or waiting for confirmation; stops in background, on empty/new token, or on terminal status.
  const pollingToken = computed(() => {
    const current = actions();
    return current?.status === "claimed" &&
      (current.scheduleState?.status === "setting" || current.scheduleState?.status === "waiting_confirmation")
      ? current.token
      : null;
  });
  effect(() => {
    const token = pollingToken();
    if (!token) return;
    let polling = false;
    whileOpen(SCHEDULE_POLL_MS, () => {
      if (closed || polling) return;
      polling = true;
      void fetchActionState().then((fresh) => {
        if (closed || fresh === undefined) return;
        if (!fresh) {
          actions.set(null);
          return;
        }
        if (fresh.token !== token) {
          actions.set(fresh);
          return;
        }
        actions.set(fresh);
        const status = fresh.scheduleState?.status;
        if (status === "scheduled" || status === "denied" || status === "failed") {
          if (status === "scheduled") chat.notifyJobs();
          void chat.refresh();
        }
      }).finally(() => { polling = false; });
    });
  });

  /** Follow a server-accepted button message right after refresh even if Eve has not yet marked the turn `running`. */
  function followUnansweredClick() {
    if (chat.sending()) return;
    const last = chat.items().at(-1);
    if (last?.role === "user" && last.id.startsWith("next-step-")) {
      pendingFollow.set({ id: last.id, text: last.text, at: Date.now() });
    }
  }

  async function reconcileClick(clickedToken: string) {
    const [fresh] = await Promise.all([fetchActionState(), chat.refresh()]);
    if (fresh?.status === "claimed" && fresh.scheduleState) {
      actions.set(fresh);
      actionError.set(null);
    } else if (fresh && fresh.token === clickedToken && fresh.status === "open") {
      actions.set(fresh);
      actionError.set("failed");
    } else if (fresh) {
      actions.set(fresh);
      actionError.set(null);
    } else if (fresh === null) {
      actions.set(null);
      actionError.set(null);
    } else {
      actionError.set("failed");
    }
    followUnansweredClick();
  }

  /** Claims and dispatches one clicked follow-up button. In-flight state lives in `Kept` so page recreations continue seamlessly. */
  async function clickAction(index: number) {
    const current = actions();
    if (!current || current.status !== "open" || submittingAction() !== null) return;
    const chosen = current.actions[index];
    if (!chosen) return;
    Haptics.impact("medium");
    submittingAction.set(index);
    actionError.set(null);
    const payload: NextStepActionRequest = { token: current.token, index, conversation: place, client: "app" };
    try {
      const response = await api("/eve/v1/web/next-step/action", { method: "POST", body: payload });
      if (response.status === 410) {
        actions.set(null);
        actionError.set("expired");
        return;
      }
      if (response.status === 409) {
        await reconcileClick(current.token);
        return;
      }
      if (!response.ok) {
        actionError.set("failed");
        return;
      }
      const data = await response.json().catch(() => null) as Partial<NextStepActionReply> | null;
      if (chosen.kind === "schedule") {
        actions.set(data?.actionSet ?? { ...current, status: "claimed", chosenIndex: index, scheduleState: { status: "setting" } });
      } else {
        actions.set(null);
      }
      const activeAnswered = untracked(answered);
      if (activeAnswered) drop(activeAnswered);
      if (data?.messageId && data?.text) {
        pendingFollow.set({ id: data.messageId, text: data.text, at: Date.now() });
      }
    } catch {
      await reconcileClick(current.token);
    } finally {
      submittingAction.set(null);
    }
  }

  /** Puts it into the composer, for the person to change or send. */
  function accept(method: "keyboard" | "touch") {
    const words = text();
    if (!words) return;
    countNextStep(place, { action: "accepted", method });
    take(words);
  }
  function dismiss() {
    const id = text() && wanted();
    if (!id) return;
    countNextStep(place, { action: "dismissed" });
    drop(id);
  }
  effect(() => {
    if (text() && typing()) cleanup(keymap.bind({ tab: () => accept("keyboard"), escape: dismiss }, { when: "always" }));
  });
  cleanup(() => { closed = true; });

  return { text, typing, composing, accept, actionSet: visibleActionSet, actionError, submittingAction, clickAction };
}

export type NextStepController = ReturnType<typeof createNextStep>;
