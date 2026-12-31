import { batch, cleanup, computed, effect, lifecycle, signal, untracked, type Signal } from "nsh";
import { Haptics } from "nsh/mobile";

import type { ChatHistory, JobResult, NewJob } from "../../../packages/protocol/src/api";
import { webBatchCard } from "../../../packages/protocol/src/batch-selection";
import type { NextStepActionSetView } from "../../../packages/protocol/src/next-step-actions";
import {
  clickMessage, isPostedCard, MAX_REPLY_WAIT_MS, parseApprovalCardContent, parseClickMessage, resolveChatMessagePrompt, scheduledReply, stopWebSend, WEB_CHAT_INTRO,
  webReplyPrefix, withoutNarration,
  type ChatPromptOption,
} from "../../../packages/protocol/src/web-chat";
import { asFile, type Attachment } from "./files";
import type { OpenJob } from "./jobs";
import { countNextStep, type NextStep } from "./next-step";
import { notifies } from "./notify";
import type { Room } from "./room";
import { api, whileOpen } from "./session";
import type { Upload } from "./uploads";
import { wrote } from "./written";

/**
 * `files` are the ones the person sent with it. `run` is the job's last run when it brought no result: it failed, or it asks whether to go on.
 * `unsent` marks one that never reached the server.
 */
export type ChatMessage = { id: string; role: "user" | "assistant"; text: string; at?: string; issuedSignIn?: boolean; files?: Attachment[]; run?: JobResult; unsent?: boolean };

/** What a press carries: the request and option it answers, and the terms on that card. */
type Metadata = Pick<ChatPromptOption, "answer"> & Partial<NonNullable<ChatPromptOption["always"]> & NonNullable<ChatPromptOption["budget"]> &
  { batchInteraction: string; batchSelection: string; batchPreview: string }> & { job?: NewJob };

const CHAT = "/eve/v1/web";
const IDLE_REFRESH_MS = 30_000;
const PENDING_REFRESH_MS = 5_000;

export type Chat = ReturnType<typeof createChat>;
export type OpenPrompt = NonNullable<ReturnType<Chat["open"]>>;

/**
 * What this app sent and has not seen in history yet. `shown` is how it stands in the conversation, unless the person did not write it.
 * `posting` means the server has not answered yet, `known` that it confirmed the message, and `suggested` is the suggestion that the words began as.
 */
export type Unsettled = { id: string; text: string; files: Upload[]; at: number; shown: ChatMessage | null; own: boolean; posting: boolean; known: boolean; suggested: string | null; metadata?: Metadata };

/** Words that never reached the server. They stay where they were written, after the message `after`, until the person sends them again. */
export type Unsent = Pick<Unsettled, "id" | "text" | "files" | "suggested" | "metadata"> & { shown: ChatMessage; after: string | null };

/** A button click that the server already accepted, handed off across page recreations. */
export type PendingFollow = { id: string; text: string; at: number };

/**
 * What outlives the page of each conversation: what was last read of it, to show while the server answers, the IDs of what was written here,
 * what Setall suggested to write next, active follow-up buttons, and what is on its way. The page is made again when the window becomes wide or narrow.
 * `job` is there for a conversation that its first message makes, and `room` while its page is open.
 */
export type Kept = Map<string, KeptChat>;
export type KeptChat = {
  messages: ChatMessage[] | null;
  written: Set<string>;
  step: Signal<NextStep | null>;
  actions: Signal<NextStepActionSetView | null>;
  actionError: Signal<"expired" | "failed" | null>;
  submittingAction: Signal<number | null>;
  shownActionTokens: Set<string>;
  pendingFollow: Signal<PendingFollow | null>;
  unsettled: Unsettled[];
  unsent: Signal<Unsent[]>;
  job?: OpenJob;
  room?: Room;
};

export const newRecord = (): KeptChat => ({
  messages: null,
  written: new Set(),
  step: signal<NextStep | null>(null),
  actions: signal<NextStepActionSetView | null>(null),
  actionError: signal<"expired" | "failed" | null>(null),
  submittingAction: signal<number | null>(null),
  shownActionTokens: new Set(),
  pendingFollow: signal<PendingFollow | null>(null),
  unsettled: [],
  unsent: signal<Unsent[]>([]),
});

/** Gives a conversation what was written there before the app was closed: what did not go out, and what nobody knows about. */
export function takeUp(record: KeptChat, back: { unsent: Unsent[]; unsettled: Unsettled[] }) {
  // The history that is already read may have it.
  const missing = ({ id }: { id: string }) => !record.messages?.some((message) => message.id === id);
  record.unsettled.unshift(...back.unsettled.filter(missing));
  record.unsent.update((all) => [...back.unsent.filter(missing), ...all]);
}

/**
 * The member's own conversation with Setall, which is the web chat page's too, or the one about a job. `onChange` is called when the server took
 * a message or gave the conversation, because either can change how a job stands.
 */
export function createChat(job: OpenJob | null, kept: Kept, onChange: () => void) {
  const place = job?.id ?? "chat";
  const record = kept.get(place) ?? newRecord();
  if (job?.start) record.job = job;
  kept.set(place, record);
  const messages = signal<ChatMessage[]>(record.messages ?? []);
  const loaded = signal(record.messages !== null);
  /** What was said before has been read, or the person has written something. What comes now is new. */
  const caughtUp = signal(false);
  /** What the job's task did somewhere else, which is part of its story. */
  const results = signal<JobResult[]>([]);
  /** The conversation is on screen, so Setall may introduce itself. */
  let greets = false;
  const failed = signal(false);
  /** The message whose reply this app waits for. */
  const sending = signal<string | null>(null);
  const streamed = signal("");
  /** What Setall does at the moment, in the server's words. Empty when it has not said. */
  const doing = signal("");
  /** The reply on the screen is whole. The server saves it a moment later. */
  let whole = false;
  /** When the current wait began. */
  const since = signal(0);
  /** The person stopped the last reply and has not written since. */
  const stopped = signal(false);
  const stopFailed = signal(false);
  /** The message whose reply the person has asked to stop. The server takes a moment. */
  const stopAsked = signal<string | null>(null);
  const stopping = () => stopAsked() !== null && stopAsked() === sending();
  let closed = false;

  const items = computed<ChatMessage[]>(() => {
    const id = sending();
    return id && streamed() ? [...messages(), { id: `live:${id}`, role: "assistant", text: streamed() }] : messages();
  });

  async function load(watch?: string) {
    // What comes in while the person looks elsewhere stays unread.
    const unread = lifecycle() !== "active";
    const query = new URLSearchParams({ ...(job && { conversation: job.id }), ...(unread && { unread: "1" }), ...(watch && { watch }) }).toString();
    const response = await api(query ? `${CHAT}?${query}` : CHAT);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const history = await response.json() as ChatHistory;
    const next = history.messages.map(({ id, role, metadata, parts }) => ({
      id, role, at: metadata?.at, issuedSignIn: metadata?.issuedSignIn, text: parts.map((part) => part.type === "text" ? part.text : "").join(""),
      files: parts.flatMap((part) => part.type === "file" ? [asFile(part.url, part.filename)] : []),
    }));
    return { history, next };
  }

  async function refresh() {
    try {
      const { history: { running }, next } = await load();
      // A send that started meanwhile owns the list until its reply is stored.
      if (closed || sending()) return;
      batch(() => {
        keep(next);
        caughtUp.set(true);
        loaded.set(true);
        failed.set(false);
        // Setall works on something sent from another device, or from here before the app was closed.
        if (running) wait(running.messageId, Date.now() - running.elapsedMs);
      });
      if (running) void settle(running.messageId, false);
      else if (greets && untouched()) void send(WEB_CHAT_INTRO);
    } catch {
      if (!closed && !loaded()) failed.set(true);
    }
  }

  function keep(next: ChatMessage[]) {
    record.messages = next;
    messages.set(next);
    // It took longer than this app waited, and arrived after all.
    drop(record.unsent().filter(({ id }) => next.some((message) => message.id === id)).map(({ id }) => id));
    onChange();
  }

  /** The server knows this conversation. A new one is made by its first message. */
  const begun = () => !job?.start || messages().length > 0;

  /** Nobody has said anything yet. Skills that wait for an admin and requests to open a doc come by themselves. */
  const untouched = () => messages().every(({ text }) => isPostedCard(text));

  /** Setall speaks first in the member's own conversation, once somebody looks at it. What has come since it was last read speaks for itself. */
  function greet() {
    greets = true;
    if (untouched()) void refresh();
  }

  /** Begins to wait for the reply to a message, which was sent at `from`. */
  const wait = (id: string, from: number) => batch(() => {
    // The person writes again before the last reply is saved. It stays on the screen.
    if (whole && streamed()) messages.update((current) => [...current, { id: webReplyPrefix(sending()!), role: "assistant", text: streamed() }]);
    whole = false;
    failed.set(false);
    stopped.set(false);
    stopFailed.set(false);
    streamed.set("");
    doing.set("");
    since.set(from);
    sending.set(id);
  });

  /** The server has this message. */
  function confirm(message: Unsettled) {
    if (!message.known && message.suggested) countNextStep(place, { action: "sent", edited: message.text !== message.suggested });
    message.known = true;
    wrote();
  }

  /** Ends the wait on what history holds. What the server does not have stays in its place for the person, and is never sent again by itself. */
  function finish(next: ChatMessage[], delivered: boolean) {
    const { unsettled } = record;
    const before = shown().map(({ id }) => id);
    const last = unsettled.at(-1);
    const lost = unsettled.filter((sent) => !(delivered && sent === last) && !next.some((message) => message.id === sent.id));
    const own = lost.flatMap(({ id, text, files, suggested, known, metadata, own, shown }): Unsent[] => own && shown
      ? [{ id, text, files, suggested: known ? null : suggested, metadata, shown: { ...shown, unsent: true }, after: before[before.indexOf(id) - 1] ?? null }] : []);
    for (const sent of unsettled) if (!lost.includes(sent)) confirm(sent);
    record.unsettled = [];
    whole = false;
    batch(() => {
      keep(next);
      sending.set(null);
      streamed.set("");
      failed.set(lost.some((sent) => sent.text !== WEB_CHAT_INTRO));
      if (own.length) record.unsent.update((all) => [...all, ...own]);
    });
  }

  /** Follow a sent message until its reply is in history. Never send it again: the server may already be working on it. */
  async function settle(id: string, refused: boolean) {
    const started = Date.now();
    for (let pause = 500; !closed && sending() === id; pause = Math.min(pause * 2, Date.now() - started < PENDING_REFRESH_MS ? 2_000 : PENDING_REFRESH_MS)) {
      const result = await load(id).catch(() => null);
      if (closed || sending() !== id) return;
      const sent = record.unsettled.find((message) => message.id === id);
      const late = !sent?.posting && (refused || Date.now() - started >= PENDING_REFRESH_MS);
      if (result) {
        const { running, handled, pending: open } = result.history;
        // Setall can go on after a card it showed. The card is then not its reply.
        const works = running?.messageId === id;
        const answered = result.next.some((message) => message.role === "assistant" && message.id.startsWith(webReplyPrefix(id)));
        const delivered = !works && (answered || Boolean(handled?.includes(id)));
        // A turn that died never settles.
        const pending = !delivered && (works || Boolean(open?.includes(id))) && Date.now() - since() < MAX_REPLY_WAIT_MS;
        // A connection can drop just before the server takes the message in.
        if (!pending && (delivered || late || result.next.some((message) => message.id === id))) return finish(result.next, delivered);
        if (sent && pending) confirm(sent);
      } else if (sent && !sent.known && late) {
        // Nobody answers, and the server never said it has the message.
        const lost = new Set(record.unsettled.filter((message) => !message.known).map((message) => message.id));
        return finish(messages().filter((message) => !lost.has(message.id)), false);
      }
      await new Promise((resolve) => setTimeout(resolve, pause));
    }
  }

  /** Setall introduces itself first. Nothing can be added to that turn. */
  const greeting = () => !job && sending() !== null && untouched();

  /** A message sent while Setall works joins that turn, and the turn's one reply then answers the newest message. */
  async function send(text: string, metadata?: Metadata, files: Upload[] = [], suggested: string | null = null) {
    if (greeting()) return;
    // The first message makes the job, also when the person sends it again.
    if (!metadata && job?.start && !messages().length && !sending()) metadata = { job: { title: job.start.title, service: job.start.service } };
    const id = crypto.randomUUID();
    record.written.add(id);
    const stored = files.flatMap((file) => file.stored ?? []);
    const hidden = text === WEB_CHAT_INTRO || Boolean(metadata?.job?.quiet);
    const at = Date.now();
    const shown: ChatMessage | null = hidden ? null : { id, role: "user", text, at: new Date(at).toISOString(), files: stored.map(({ url, filename }) => asFile(url, filename)) };
    const sent: Unsettled = { id, text, files, at, shown, own: !hidden && (!metadata || Boolean(metadata.job)), posting: true, known: false, suggested, metadata };
    record.unsettled.push(sent);
    if (sent.own) {
      record.actionError.set(null);
      const scheduleStatus = record.actions()?.scheduleState?.status;
      if (scheduleStatus !== "setting" && scheduleStatus !== "waiting_confirmation") record.actions.set(null);
    }
    batch(() => {
      caughtUp.set(true);
      wait(id, at);
      if (shown) messages.update((current) => [...current, shown]);
    });
    let refused = false;
    try {
      const parts = [...stored.map(({ url, filename, mediaType }) => ({ type: "file", url, filename, mediaType })), ...(text ? [{ type: "text", text }] : [])];
      const response = await api(CHAT, { method: "POST", body: { id: place, messages: [{ id, role: "user", parts, metadata }] } });
      sent.posting = false;
      if (response.status === 409) {
        // The card was answered already, here or on another device. What came of it is in history.
        record.unsettled = [];
        batch(() => { messages.update((current) => current.filter((message) => message.id !== id)); sending.set(null); });
        return void await refresh();
      }
      refused = !response.ok;
      if (response.ok && response.body) {
        if (record.unsettled.includes(sent)) confirm(sent);
        onChange();
        let raw = "";
        let rest = "";
        for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
          const lines = (rest + chunk).split("\n");
          rest = lines.pop() ?? "";
          for (const line of lines) {
            if (!line.startsWith("data: {")) continue;
            const event = JSON.parse(line.slice(6)) as { type: string; id?: string; delta?: string; data?: { status?: string; title?: string } };
            if (event.type === "text-delta") raw += event.delta ?? "";
            if (event.type === "data-task" && event.id === "progress" && sending() === id) doing.set(event.data?.status === "in_progress" ? event.data.title ?? "" : "");
          }
          if (sending() === id) streamed.set(withoutNarration(raw));
        }
        if (sending() === id) whole = true;
        // Setall introduces itself once. When it has done so before, the server answers with nothing.
        if (text === WEB_CHAT_INTRO) { greets = false; refused = !raw; }
      }
    } catch {
      // A dropped connection says nothing about the turn. History does.
      sent.posting = false;
    }
    await settle(id, refused);
  }

  /** The person no longer needs these where they were written: they are sent again, or the composer has their words. */
  const drop = (ids: string[]) => {
    if (!ids.length) return;
    record.unsent.update((all) => all.filter(({ id }) => !ids.includes(id)));
    if (!record.unsent().length && loaded()) failed.set(false);
  };

  /** Gives words that did not go out back to the composer. A page that is made again must not send those of a new conversation by itself. */
  function takeBack(id: string) {
    const lost = record.unsent().find((sent) => sent.id === id);
    if (lost?.metadata?.job && job?.start) job.start = { ...job.start, text: "" };
    drop([id]);
    return lost;
  }

  /** Sends words that did not go out once more, as a new message at the end. Only the person asks for this. */
  function again({ id, text, files, metadata, suggested }: Unsent) {
    if (greeting()) return;
    drop([id]);
    void send(text, metadata, files, suggested);
  }

  async function stop() {
    const id = sending();
    if (!id || stopping()) return;
    batch(() => { stopFailed.set(false); stopAsked.set(id); });
    try {
      if (await stopWebSend(id, () => sending() === id, api as typeof fetch, job?.id)) stopped.set(true);
    } catch {
      if (sending() !== id) return;
      batch(() => { stopAsked.set(null); stopFailed.set(true); });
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

  /** The job's first message, which also makes the job. Again when it did not go through, unless it stands there for the member to send. A start without words waits for theirs. */
  function begin() {
    if (!job?.start || messages().length || sending()) return;
    const { text, ...start } = job.start;
    loaded.set(true);
    if (text && !record.unsent().length) void send(text, { job: start });
  }

  /** Follows a next-step button click already accepted by the server. `own: false` keeps button text out of the composer on failure. */
  function followDispatched(id: string, text: string, at = Date.now()) {
    if (closed || sending() === id) return;
    const shown: ChatMessage = { id, role: "user", text, at: new Date(at).toISOString(), files: [] };
    const sent: Unsettled = { id, text, files: [], at, shown, own: false, posting: false, known: true, suggested: null };
    if (!record.unsettled.some((item) => item.id === id)) record.unsettled.push(sent);
    batch(() => {
      loaded.set(true);
      caughtUp.set(true);
      wait(id, at);
      messages.update((current) => current.some((message) => message.id === id) ? current : [...current, shown]);
    });
    onChange();
    void settle(id, false);
  }

  /** Goes on waiting for what an earlier page of this conversation sent, or the app itself before it was closed. */
  function follow({ id, at, posting }: Unsettled) {
    batch(() => {
      loaded.set(true);
      caughtUp.set(true);
      wait(id, at);
      messages.update((current) => {
        const seen = new Set(current.map((message) => message.id));
        return [...current, ...record.unsettled.flatMap(({ shown }) => shown && !seen.has(shown.id) ? [shown] : [])];
      });
    });
    // One that nobody posts any more has had its time to arrive.
    void settle(id, !posting && Date.now() - at >= PENDING_REFRESH_MS);
  }

  /** Goes on with what `takeUp` has brought back while the page is open. */
  function resume() {
    const open = record.unsettled.at(-1);
    if (open && !sending()) follow(open);
  }

  const promptAt = (index: number) => resolveChatMessagePrompt({
    messages: items(), index, busy: sending() !== null, waiting: false, promptHistory: {},
  });
  const promptOf = (id: string) => promptAt(items().findIndex((message) => message.id === id));

  /** The messages of this conversation. A pressed answer shows on its card, or as the person's words where there is no card to show it. */
  const said = computed(() => items().flatMap((message, index) => {
    const click = message.role === "user" ? parseClickMessage(message.text) : null;
    if (!click) return [message];
    // The card names its request. Messages can come between a scheduled run's or a file comment's card and the answer.
    const card = items().findLastIndex((other, at) => at < index && other.role === "assistant" && other.text.includes(click.interactionId));
    return promptAt(card)?.selectedLabel ? [] : [{ ...message, text: click.label }];
  }));

  /** The conversation, and what the job's task did elsewhere, each at its time. */
  const told = computed<ChatMessage[]>(() => {
    const sent = results().map((result): ChatMessage => ({
      id: `result:${result.id}`, role: "assistant", at: result.at, text: [result.text, ...result.files].filter(Boolean).join("\n\n"),
      run: result.problem || result.status === "awaiting_continuation" ? result : undefined,
    }));
    if (!sent.length) return said();
    const now = "9";
    return [...sent, ...said()].sort((a, b) => (a.at ?? now).localeCompare(b.at ?? now));
  });

  /** What to show: what was told, what did not go out where it was written, and from the moment something is sent the place of its reply. */
  const shown = computed<ChatMessage[]>(() => {
    const all = [...told()];
    for (const { shown: message, after } of record.unsent()) {
      const place = after === null ? 0 : all.findIndex(({ id }) => id === after) + 1;
      // The message before it may be gone, or have another ID in history.
      const later = place || after === null ? place : all.findIndex(({ at }) => at !== undefined && at > message.at!);
      all.splice(later < 0 ? all.length : later, 0, message);
    }
    const id = sending();
    if (id && !streamed()) all.push({ id: `live:${id}`, role: "assistant", text: "" });
    return all;
  });

  /** The questions and approvals that wait for the person. Those of scheduled runs and file comments wait while the conversation goes on, so there can be several. */
  const waiting = computed(() => sending() ? [] : items().flatMap(({ id, text }, index) => {
    const resolved = promptAt(index);
    if (resolved?.disabled !== false) return [];
    const { prompt } = resolved;
    const batch = webBatchCard(prompt.body);
    return [{
      id, prompt, batch,
      /** Lines under a batch's first one hold for all of its rows. */
      card: batch || prompt.kind === "approval" ? parseApprovalCardContent(batch?.heading ?? prompt.body) : null,
      /** Says which file's comment asks. */
      about: scheduledReply(text)?.heading ?? null,
      /** Only its buttons answer it. What the person writes goes to the conversation. */
      apart: id.startsWith("run-") || Boolean(prompt.comment),
    }];
  }));
  const picked = signal<string | null>(null);
  /** The one to answer now: the one the person picked, or else the latest. */
  const open = computed(() => waiting().find(({ id }) => id === picked()) ?? waiting().at(-1) ?? null);

  const last = record.unsettled.at(-1);
  if (last) follow(last);
  // One that did not go out waits for the person.
  else if (job?.start && !record.unsent().length) begin();
  effect(() => {
    const next = record.pendingFollow();
    if (!next || closed) return;
    untracked(() => {
      record.pendingFollow.set(null);
      followDispatched(next.id, next.text, next.at);
    });
  });
  effect(() => { sending(); record.unsent(); wrote(); });
  // How a job stands comes with the list of jobs, so out of sight only the member's own conversation is read.
  whileOpen(IDLE_REFRESH_MS, () => { if (!sending() && begun()) void refresh(); }, () => !job && notifies());
  cleanup(() => { closed = true; });

  return {
    /** It can stand here before anybody has written: the member's own chat, or one that they begin. */
    begins: !job || Boolean(job.start),
    place, step: record.step, actions: record.actions, actionError: record.actionError, submittingAction: record.submittingAction,
    shownActionTokens: record.shownActionTokens, pendingFollow: record.pendingFollow, notifyJobs: onChange,
    doing, unsent: record.unsent, again, takeBack, caughtUp, wrote: (id: string) => record.written.has(id), items, shown, results, loaded, failed, sending, greeting, streamed,
    since, stopped, stopFailed, stopping, resume, waiting, picked, open, untouched, greet, begun, begin, refresh, send, stop, answer, promptOf, followDispatched,
  };
}
