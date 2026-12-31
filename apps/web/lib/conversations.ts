import type { UIMessage } from "ai";
import type { Job, JobChange, JobList, JobMatch } from "@waka/protocol/api";
import { resolveChatMessagePrompt } from "@waka/protocol/web-chat";
import { failedReply } from "./failed-reply";

/** As the server names a job. This file runs in the browser, so it cannot read the pattern from `@waka/db`; a test compares them. */
export const CONVERSATION_ID = "^[a-z0-9]{20,40}$";
const isConversationId = (value: unknown): value is string => typeof value === "string" && new RegExp(CONVERSATION_ID).test(value);

/** The ID of a new conversation. `crypto.randomUUID` is missing on a self-hosted console without https. */
export const newConversationId = () => [...crypto.getRandomValues(new Uint8Array(16))].map((byte) => byte.toString(16).padStart(2, "0")).join("");

/** The conversation an address of the chat page names: the main chat without an `id`, or a `fresh` one that nobody wrote in yet. */
export type OpenChat = { id?: string; fresh: boolean };

export function openChat(query: Pick<URLSearchParams, "get" | "has"> | null): OpenChat {
  const job = query?.get("job"), fresh = query?.get("new");
  if (isConversationId(job)) return { id: job, fresh: false };
  return query?.has("new") ? { ...(isConversationId(fresh) && { id: fresh }), fresh: true } : { fresh: false };
}

export const chatHref = ({ id, fresh }: OpenChat) => fresh ? id ? `/chat?new=${id}` : "/chat?new" : id ? `/chat?job=${id}` : "/chat";

/** What a row says besides its title: Waka works there, waits for the member, could not finish, or wrote something they have not read. */
export type ChatMark = "working" | "asks" | "failed" | "unread";
export type ChatRow = { id: string; title: string; at: string; mark: ChatMark | null; pinnedAt: string | null; archivedAt: string | null; job: Job | null };
/** As the list shows them: what the member pinned, their other ones, and out of the way what they archived. */
export type ChatGroups = Record<"pinned" | "recent" | "archived", ChatRow[]>;
/** What this page knows of a conversation before the server's list does. Without a title nobody wrote here on this page. */
export type LiveChat = { title?: string; at?: string; running: boolean; held: boolean };

/** How the member wants to keep a conversation, until the server has answered. */
export type Kept = { id: string; change: JobChange; at: string };
const keptAs = (row: ChatRow, { change: { title, pinned, archived }, at }: Kept): ChatRow => ({
  ...row, ...(title !== undefined && { title }), ...(pinned !== undefined && { pinnedAt: pinned ? at : null }), ...(archived !== undefined && { archivedAt: archived ? at : null }),
});

const jobsOf = (list: JobList | undefined) => [...list?.mine ?? [], ...list?.team ?? []];

/** The member's conversations in the server's two lists. One that just came back from the archive can still be in both. */
export function conversationsIn(list: JobList | undefined, archived: JobList | undefined): Job[] {
  const here = jobsOf(list), known = new Set(here.map(({ id }) => id));
  return [...here, ...jobsOf(archived).filter(({ id }) => !known.has(id))].filter(({ conversation }) => conversation);
}

/** One of the two lists once this job is as the server says now. Null: the job is gone. */
export function placeJob(list: JobList | undefined, id: string, job: Job | null, archive: boolean): JobList | undefined {
  if (!list) return list;
  const here = job && (job.archivedAt !== null) === archive ? [job] : [];
  const put = (jobs: Job[]) => jobs.flatMap((other) => other.id === id ? here : [other]);
  const known = jobsOf(list).some((other) => other.id === id);
  return { mine: known ? put(list.mine) : [...here, ...list.mine], team: put(list.team) };
}

const latestFirst = (a: ChatRow, b: ChatRow) => b.at.localeCompare(a.at), lastPinnedFirst = (a: ChatRow, b: ChatRow) => b.pinnedAt!.localeCompare(a.pinnedAt!);
/** The rows of one group as it shows them. */
export const inOrder = (rows: readonly ChatRow[]) => [...rows].sort(rows.every(({ pinnedAt }) => pinnedAt) ? lastPinnedFirst : latestFirst);

/** The conversations with the member's changes, the latest first and the last pinned on top. The one that is open is being read, so it says nothing of what is in it. */
export function chatGroups(jobs: readonly Job[], live: ReadonlyMap<string, LiveChat>, kept: readonly Kept[], open?: string): ChatGroups {
  const listed = jobs.map((job): ChatRow => {
    const here = live.get(job.id);
    const seen = job.id === open ? null : job.state === "ready" ? "unread" : job.state === "failed" ? "failed" : null;
    const mark = here?.running || job.state === "working" ? "working" : job.state === "asks" ? "asks" : seen;
    return { id: job.id, title: job.title, at: here?.at && here.at > job.at ? here.at : job.at, mark, pinnedAt: job.pinnedAt, archivedAt: job.archivedAt, job };
  });
  const known = new Set(listed.map(({ id }) => id));
  const started = [...live].flatMap(([id, { title, at, running }]): ChatRow[] =>
    title && at && !known.has(id) ? [{ id, title, at, mark: running ? "working" : null, pinnedAt: null, archivedAt: null, job: null }] : []);
  const rows = [...listed, ...started].map((row) => kept.reduce((now, one) => one.id === row.id ? keptAs(now, one) : now, row)).sort(latestFirst);
  const here = rows.filter(({ archivedAt }) => !archivedAt);
  return {
    pinned: inOrder(here.filter(({ pinnedAt }) => pinnedAt)),
    recent: here.filter(({ pinnedAt }) => !pinnedAt), archived: rows.filter(({ archivedAt }) => archivedAt),
  };
}

const contains = (text: string, words: string) => text.toLowerCase().includes(words.toLowerCase());

/** What a search shows: a conversation, and the words around the match when they stand in a message. The main chat has no row. */
export type FoundChat = { id: string; title: string; excerpt: string | null; at: string; row: ChatRow | null };

/**
 * Those whose title fits are there at once, and the server's answer adds the others. While the member types on, what still
 * fits of the last answer stays.
 */
export function foundChats(rows: readonly ChatRow[], answer: { words: string; items: JobMatch[] } | null, words: string, gone: ReadonlySet<string>): FoundChat[] {
  const fits = (answer?.items ?? []).filter(({ id, title, excerpt }) => !gone.has(id) && (answer!.words === words || contains(title, words) || contains(excerpt ?? "", words)));
  const named = rows.filter(({ title }) => contains(title, words)), known = new Set(named.map(({ id }) => id));
  return [
    ...named.map((row) => {
      const match = fits.find(({ id, excerpt }) => id === row.id && excerpt !== null);
      return { id: row.id, title: row.title, excerpt: match?.excerpt ?? null, at: match?.at ?? row.at, row };
    }),
    ...fits.filter(({ id }) => !known.has(id)).map(({ id, title, excerpt, at }) => {
      const row = rows.find((candidate) => candidate.id === id) ?? null;
      return { id, title: row?.title ?? title, excerpt, at, row };
    }),
  ];
}

/** A page whose name has every word that the member typed. */
export const fitsName = (name: string, words: string) => words.split(/\s+/).every((word) => contains(name, word));

/** The text before, in and after the first match. */
export function splitMatch(text: string, words: string): [string, string, string] {
  const at = text.toLowerCase().indexOf(words.toLowerCase());
  return at < 0 ? [text, "", ""] : [text.slice(0, at), text.slice(at, at + words.length), text.slice(at + words.length)];
}

/** What the button of a closed list tells: that something behind it waits for the member. */
export const waitingMark = (marks: readonly (ChatMark | null)[]) => (["asks", "failed", "unread"] as const).find((mark) => marks.includes(mark)) ?? null;

/** How many conversations stay on the page besides those Waka works in or the member has something unsent in. */
const KEPT = 6;

/**
 * The conversations on the page, in the order they were first opened, so that none of them moves in the document and loses its
 * place. `recent` has the one that was looked at last first.
 */
export type ChatPanes = { order: string[]; recent: string[] };

export function showPane({ order, recent }: ChatPanes, open: string, live: ReadonlyMap<string, LiveChat>): ChatPanes {
  const latest = [open, ...recent.filter((id) => id !== open)];
  const kept = latest.filter((id, index) => index < KEPT || live.get(id)?.running || live.get(id)?.held);
  return { order: [...order.filter((id) => kept.includes(id)), ...order.includes(open) ? [] : [open]], recent: kept };
}

type MainHistory = { messages: UIMessage[]; running?: unknown };
const textOf = ({ parts }: UIMessage) => parts.map((part) => part.type === "text" ? part.text : "").join("");

/** When Waka last wrote in this history. Empty when it did not. */
export const lastReplyAt = ({ messages }: Pick<MainHistory, "messages">) =>
  messages.reduce((last, { role, metadata }) => {
    const at = role === "assistant" ? (metadata as { at?: string } | undefined)?.at ?? "" : "";
    return at > last ? at : last;
  }, "");

/** How the main chat stands while another conversation is open. The server keeps no record of it, as it does of the others. */
export function mainChatMark(history: MainHistory, readUpTo: string): ChatMark | null {
  if (history.running) return "working";
  const messages = history.messages.map((message) => ({
    id: message.id, role: message.role, text: textOf(message), superseded: (message.metadata as { superseded?: boolean } | undefined)?.superseded,
  }));
  const asks = messages.some((_, index) => resolveChatMessagePrompt({ messages, index, busy: false, waiting: false, promptHistory: {} })?.disabled === false);
  if (asks) return "asks";
  if (lastReplyAt(history) <= readUpTo) return null;
  const last = messages.at(-1);
  return last?.role === "assistant" && failedReply(last.text) ? "failed" : "unread";
}
