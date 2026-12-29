import { announce, batch, cleanup, computed, effect, keymap, lifecycle, platform, signal, untracked } from "nsh";
import { t } from "nsh/i18n";

import type { NextStepUse } from "../../../packages/protocol/src/api";
import { canRestoreDraft, continuesElsewhere } from "../../../packages/protocol/src/web-chat";
import type { Room } from "./room";
import { api, serverUrl } from "./session";

/** What Waka suggests to write after its reply to the message `answered`. `text` is null until the server has written it, when it has none, and once the person has gone another way. */
export type NextStep = { answered: string; text: string | null; shown?: boolean };

/** Longer than the server waits for the reply to be saved and for the model. A later answer is of no use. */
const ANSWER_WAIT_MS = 15_000;
/** Whoever asks first gets the one suggestion. An app that only read the reply lets the page or app that sent the message ask before it. */
const OTHERS_WAIT_MS = 8_000;

const address = (query: { conversation: string; message?: string; client?: string }) => `/eve/v1/web/next-step?${new URLSearchParams(query)}`;

/** Has the server count what became of a suggestion. Nothing in the app waits for that or depends on it. */
export function countNextStep(conversation: string, use: NextStepUse) {
  void api(address({ conversation }), { method: "PATCH", body: use }).catch(() => null);
}

/**
 * One suggested next message in the empty composer, for a reply that came while the conversation was on the screen, as on the web page
 * (apps/web/components/chat-next-step.tsx). What is known of it outlives the page, so the app asks once for each reply. No answer, a late
 * one or a failure shows nothing.
 */
export function createNextStep({ chat, draft, uploads, voice, card, take }: Room) {
  const { place, step } = chat;
  /** The composer has the keyboard. */
  const typing = signal(false);
  /** An input method writes in the composer. On Windows the draft does not hold that yet. */
  const composing = signal(false);
  // The field goes when a voice message starts, and says nothing more.
  effect(() => { if (voice.phase()) batch(() => { typing.set(false); composing.set(false); }); });

  // The member's own chat lives on while another page shows, and is then read only now and then.
  if (chat.caughtUp() && !chat.sending()) {
    chat.caughtUp.set(false);
    void chat.refresh();
  }
  /** What had been said when the page opened. */
  const before = computed(() => { chat.caughtUp(); return new Set(untracked(chat.items).map(({ id }) => id)); });
  /** The message whose reply is the last thing said, if that reply came while the page was open. */
  const answered = computed(() => {
    const old = before();
    const last = chat.items().at(-1);
    const id = chat.items().findLast(({ role }) => role === "user")?.id;
    // What Waka says by itself, such as the result of a task, has another kind of ID.
    if (!id || last?.role !== "assistant" || !/^reply:[^:]/.test(last.id)) return null;
    return step()?.answered === id || !old.has(last.id) ? id : null;
  });
  const empty = computed(() => canRestoreDraft(draft(), uploads.items().length, uploads.skipped()) && !voice.phase() && !composing());
  /** Nothing goes on or went wrong, nothing waits for the person, and somebody can see the conversation. */
  const quiet = () => !chat.sending() && !chat.failed() && !chat.stopped() && !card() && !chat.waiting().length && lifecycle() !== "background" &&
    !continuesElsewhere(chat.items().at(-1)?.text ?? "", new URL(serverUrl("/")).origin);
  const wanted = computed(() => quiet() && empty() ? answered() : null);
  const text = computed(() => step()?.answered === wanted() ? step()?.text ?? null : null);

  const drop = (id: string) => step.set({ answered: id, text: null });
  // It does not come back when the person deletes what they wrote.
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
      .then((response) => response.json() as Promise<{ suggestion?: string | null }>).catch(() => null);
    if (answer?.suggestion && step() === asked) step.set({ ...asked, text: answer.suggestion });
  }

  effect(() => {
    const words = text();
    const now = untracked(step);
    if (!words || !now || now.shown) return;
    step.set({ ...now, shown: true });
    announce(t(platform.desktop ? "chat.suggested_keys" : "chat.suggested", { text: words }));
    countNextStep(place, { action: "shown" });
  });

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

  return { text, typing, composing, accept };
}
