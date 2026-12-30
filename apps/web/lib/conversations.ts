import type { UIMessage } from "ai";
import type { Job, JobList } from "@waka/protocol/api";
import { resolveChatMessagePrompt } from "@waka/protocol/web-chat";

import { daysBetween } from "./goal-days";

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

/** What a row says besides its title: Waka works there, waits for the member, or wrote something they have not read. */
export type ChatMark = "working" | "asks" | "unread";
export type ChatRow = { id: string; title: string; at: string; mark: ChatMark | null; job: Job | null };
/** What this page knows of a conversation before the server's list does. Without a title nobody wrote here on this page. */
export type LiveChat = { title?: string; at?: string; running: boolean; held: boolean };

const jobsOf = (list: JobList | undefined) => [...list?.mine ?? [], ...list?.team ?? []].filter(({ conversation }) => conversation);

/** The conversations, the latest first. The one that is open is being read, so it has nothing unread. */
export function chatRows(list: JobList | undefined, live: ReadonlyMap<string, LiveChat>, open?: string): ChatRow[] {
  const listed = jobsOf(list).map((job): ChatRow => {
    const here = live.get(job.id);
    const mark = here?.running || job.state === "working" ? "working" : job.state === "asks" ? "asks" : job.state === "ready" && job.id !== open ? "unread" : null;
    return { id: job.id, title: job.title, at: here?.at && here.at > job.at ? here.at : job.at, mark, job };
  });
  const known = new Set(listed.map(({ id }) => id));
  const started = [...live].flatMap(([id, { title, at, running }]): ChatRow[] =>
    title && at && !known.has(id) ? [{ id, title, at, mark: running ? "working" : null, job: null }] : []);
  return [...listed, ...started].sort((a, b) => b.at.localeCompare(a.at));
}

export type ChatGroup = { name: "today" | "yesterday" | "week" | "older"; rows: ChatRow[] };

/** The rows, the latest first, by the member's calendar days. Groups without a row are left out. */
export function chatGroups(rows: readonly ChatRow[], now: number, timeZone: string): ChatGroup[] {
  const groups: ChatGroup[] = [];
  for (const row of rows) {
    const days = daysBetween(row.at, now, timeZone);
    const name = days < 1 ? "today" : days === 1 ? "yesterday" : days <= 7 ? "week" : "older";
    if (groups.at(-1)?.name === name) groups.at(-1)!.rows.push(row);
    else groups.push({ name, rows: [row] });
  }
  return groups;
}

/** What the button of a closed list tells: that something behind it waits for the member. */
export const waitingMark = (marks: readonly (ChatMark | null)[]) => marks.includes("asks") ? "asks" : marks.includes("unread") ? "unread" : null;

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
  return asks ? "asks" : lastReplyAt(history) > readUpTo ? "unread" : null;
}
