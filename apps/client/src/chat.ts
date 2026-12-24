import { batch, cleanup, computed, signal } from "nsh";
import { Haptics } from "nsh/mobile";

import { webBatchCard } from "../../web/lib/batch-selection";
import {
  clickMessage, parseApprovalCardContent, parseClickMessage, resolveChatMessagePrompt, stopWebSend, WEB_CHAT_INTRO, webReplyPrefix, withoutNarration,
  type ChatPromptOption,
} from "../../web/lib/web-chat";
import { asFile, type Attachment } from "./files";
import { api, whileOpen } from "./session";

/** `files` are the ones the person sent with it. */
export type ChatMessage = { id: string; role: "user" | "assistant"; text: string; files?: Attachment[] };
type Part = { type: string; text?: string; url?: string; filename?: string };
type History = { messages: { id: string; role: ChatMessage["role"]; parts: Part[] }[]; pending?: string[]; handled?: string[] };

/** What a press carries: the request and option it answers, and the terms on that card. */
type Metadata = Pick<ChatPromptOption, "answer"> & Partial<NonNullable<ChatPromptOption["always"]> & NonNullable<ChatPromptOption["budget"]> &
  { batchInteraction: string; batchSelection: string; batchPreview: string }>;

const CHAT = "/eve/v1/web";
const IDLE_REFRESH_MS = 30_000;
const PENDING_REFRESH_MS = 5_000;

export type Chat = ReturnType<typeof createChat>;
export type OpenPrompt = NonNullable<ReturnType<Chat["open"]>>;

/** The member's conversation: the same one as the web chat page, read and written through the same endpoint. */
export function createChat() {
  const messages = signal<ChatMessage[]>([]);
  const loaded = signal(false);
  const failed = signal(false);
  /** The message whose reply this app waits for. */
  const sending = signal<string | null>(null);
  const streamed = signal("");
  /** When the current wait began. */
  const since = signal(0);
  /** The person stopped the last reply and has not written since. */
  const stopped = signal(false);
  const stopFailed = signal(false);
  /** Words that never reached the server, for the person to send again. */
  const returned = signal<string | null>(null);
  /** What this app sent and has not seen in history yet. `known` means the server confirmed it. */
  let unsettled: { id: string; text: string; words: boolean; known: boolean }[] = [];
  let closed = false;

  const items = computed<ChatMessage[]>(() => {
    const id = sending();
    return id && streamed() ? [...messages(), { id: `live:${id}`, role: "assistant", text: streamed() }] : messages();
  });

  async function load(watch?: string) {
    const response = await api(watch ? `${CHAT}?watch=${encodeURIComponent(watch)}` : CHAT);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const history = await response.json() as History;
    const next = history.messages.map(({ id, role, parts }) => ({
      id, role, text: parts.map((part) => part.type === "text" ? part.text ?? "" : "").join(""),
      files: parts.flatMap((part) => part.type === "file" && part.url ? [asFile(part.url, part.filename ?? "")] : []),
    }));
    return { history, next };
  }

  async function refresh() {
    try {
      const { next } = await load();
      // A send that started meanwhile owns the list until its reply is stored.
      if (closed || sending()) return;
      const first = !loaded();
      batch(() => { messages.set(next); loaded.set(true); failed.set(false); });
      if (first && !next.length) void send(WEB_CHAT_INTRO);
    } catch {
      if (!closed && !loaded()) failed.set(true);
    }
  }

  /** Ends the wait on what history holds. What the server does not have goes back to the person, and is never sent again by itself. */
  function finish(next: ChatMessage[], delivered: boolean) {
    const last = unsettled.at(-1);
    const lost = unsettled.filter((sent) => !(delivered && sent === last) && !next.some((message) => message.id === sent.id));
    const words = lost.filter((sent) => sent.words).map((sent) => sent.text);
    unsettled = [];
    batch(() => {
      messages.set(next);
      sending.set(null);
      streamed.set("");
      failed.set(lost.some((sent) => sent.text !== WEB_CHAT_INTRO));
      if (words.length) returned.set(words.join("\n"));
    });
  }

  /** Follow a sent message until its reply is in history. Never send it again: the server may already be working on it. */
  async function settle(id: string, refused: boolean) {
    const started = Date.now();
    for (let wait = 500; !closed && sending() === id; wait = Math.min(wait * 2, Date.now() - started < PENDING_REFRESH_MS ? 2_000 : PENDING_REFRESH_MS)) {
      const result = await load(id).catch(() => null);
      if (sending() !== id) return;
      const sent = unsettled.find((message) => message.id === id);
      const late = refused || Date.now() - started >= PENDING_REFRESH_MS;
      if (result) {
        const answered = result.next.some((message) => message.role === "assistant" && message.id.startsWith(webReplyPrefix(id)));
        const delivered = answered || Boolean(result.history.handled?.includes(id));
        const pending = !delivered && Boolean(result.history.pending?.includes(id));
        // A connection can drop just before the server takes the message in.
        if (!pending && (delivered || late || result.next.some((message) => message.id === id))) return finish(result.next, delivered);
        if (sent && pending) sent.known = true;
      } else if (!sent?.known && late) {
        // Nobody answers, and the server never said it has the message.
        const lost = new Set(unsettled.filter((message) => !message.known).map((message) => message.id));
        return finish(messages().filter((message) => !lost.has(message.id)), false);
      }
      await new Promise((resolve) => setTimeout(resolve, wait));
    }
  }

  /** Waka introduces itself first. Nothing can be added to that turn. */
  const greeting = () => sending() !== null && !messages().length;

  /** A message sent while Waka works joins that turn, and the turn's one reply then answers the newest message. */
  async function send(text: string, metadata?: Metadata) {
    if (greeting()) return;
    const id = crypto.randomUUID();
    unsettled.push({ id, text, words: text !== WEB_CHAT_INTRO && !metadata, known: false });
    batch(() => {
      failed.set(false);
      stopped.set(false);
      stopFailed.set(false);
      streamed.set("");
      since.set(Date.now());
      sending.set(id);
      if (text !== WEB_CHAT_INTRO) messages.update((current) => [...current, { id, role: "user", text }]);
    });
    let refused = false;
    try {
      const response = await api(CHAT, { method: "POST", body: { id: "chat", messages: [{ id, role: "user", parts: [{ type: "text", text }], metadata }] } });
      if (response.status === 409) {
        // The card was answered already, here or on another device. What came of it is in history.
        unsettled = [];
        batch(() => { messages.update((current) => current.filter((message) => message.id !== id)); sending.set(null); });
        return void await refresh();
      }
      refused = !response.ok;
      if (response.ok && response.body) {
        const sent = unsettled.find((message) => message.id === id);
        if (sent) sent.known = true;
        let raw = "";
        let rest = "";
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
          const lines = (rest + chunk).split("\n");
          rest = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: {")) continue;
            const event = JSON.parse(line.slice(6)) as { type: string; delta?: string };
            if (event.type === "text-delta") raw += event.delta ?? "";
          }
          if (sending() === id) streamed.set(withoutNarration(raw));
        }
      }
    } catch {
      // A dropped connection says nothing about the turn. History does.
    }
    await settle(id, refused);
  }

  async function stop() {
    const id = sending();
    if (!id) return;
    stopFailed.set(false);
    try {
      if (await stopWebSend(id, () => sending() === id, ((path: string, init: { method: string }) => api(path, init)) as typeof fetch)) stopped.set(true);
    } catch {
      if (sending() !== id) return;
      stopFailed.set(true);
      Haptics.notification("error");
    }
  }

  /** Answers the prompt the person pressed. The answer names its request, so it can never settle another one. */
  async function answer(option: ChatPromptOption) {
    if (sending()) return;
    const { answer: chosen, batch: choice } = option;
    const terms = choice
      ? { batchInteraction: choice.interactionId, batchSelection: choice.selection, batchPreview: choice.preview }
      : option.always ?? option.budget;
    await send(chosen ? clickMessage(chosen.interactionId, option.label) : option.label, { ...terms, ...(chosen && { answer: chosen }) });
  }

  const promptAt = (index: number) => resolveChatMessagePrompt({
    messages: items(), index, busy: sending() !== null, waiting: false, promptHistory: {},
  });
  const promptOf = (id: string) => promptAt(items().findIndex((message) => message.id === id));

  /** The messages to show. A pressed answer shows on its card, or as the person's words where there is no card to show it. */
  const shown = computed(() => items().flatMap((message, index) => {
    const click = message.role === "user" ? parseClickMessage(message.text) : null;
    if (!click) return [message];
    // A scheduled run's card has its request's ID, and messages can come between it and the answer.
    const card = items().findIndex((other) => encodeURIComponent(other.id) === click.interactionId);
    return promptAt(card < 0 ? index - 1 : card)?.selectedLabel ? [] : [{ ...message, text: click.label }];
  }));

  /** The question or approval that waits for the person: the latest message's, or a scheduled run's further up. */
  const open = computed(() => {
    if (sending()) return null;
    const index = items().findLastIndex((_, at) => promptAt(at)?.disabled === false);
    if (index < 0) return null;
    const { prompt } = promptAt(index)!;
    const rows = webBatchCard(prompt.body);
    const card = prompt.kind === "approval" && !rows ? parseApprovalCardContent(prompt.body) : null;
    return { id: items()[index]!.id, prompt, batch: rows, card };
  });

  whileOpen(IDLE_REFRESH_MS, () => { if (!sending()) void refresh(); });
  cleanup(() => { closed = true; });

  return { items, shown, loaded, failed, sending, greeting, streamed, since, stopped, stopFailed, returned, open, refresh, send, stop, answer, promptOf };
}
