import type { WebTaskData } from "@chat-adapter/web";
import type { ChatHistory } from "@waka/protocol/api";
import type { FileUIPart, UIMessage } from "ai";

export type SendMode = "steer" | "queue";
export type QueuedMessage = { id: string; text: string; files: FileUIPart[]; createdAt: number; run?: string; modelTier?: "smart" };
export const SEND_MODE_KEY = "waka:web-send-mode";

export function preferredMode(): SendMode {
  try {
    return window.localStorage.getItem(SEND_MODE_KEY) === "queue" ? "queue" : "steer";
  } catch {
    return "steer";
  }
}

export function alternateSend(event: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean }) {
  return event.key === "Enter" && event.shiftKey && (event.metaKey || event.ctrlKey);
}

export function nextQueued(queue: QueuedMessage[], state: {
  busy: boolean; pending: boolean; activePromptId: string | null; paused: boolean;
}) {
  return state.busy || state.pending || state.activePromptId || state.paused ? undefined : queue[0];
}

/** `extra` is what only an immediate send carries, such as the request that its words answer. */
export function queuedUser({ id, text, files, run, modelTier }: QueuedMessage, extra?: Record<string, unknown>): UIMessage {
  const metadata = { ...(run && { run }), ...(modelTier && { modelTier }), ...extra };
  return { id, role: "user", parts: text ? [...files, { type: "text", text }] : [...files], ...(Object.keys(metadata).length && { metadata }) };
}

export function activeProgress(message: UIMessage) {
  const part = message.parts.find(part => part.type === "data-task" && part.id === "progress");
  if (part?.type !== "data-task") return;
  const task = part.data as WebTaskData;
  return task.status === "in_progress" ? task.title : undefined;
}

export function withSteers(messages: UIMessage[], steers: UIMessage[]) {
  const missing = steers.filter(user => !messages.some(message => message.id === user.id));
  if (!missing.length) return messages;
  const last = messages.at(-1);
  return last?.role === "assistant" ? [...messages.slice(0, -1), ...missing, last] : [...messages, ...missing];
}

export type InlinePaste = { text: string; draft: string; start: number; end: number };

export function longPasteFile(text: string, names: string[]) {
  if (text.length < 2000 && text.split(/\r?\n/, 30).length < 30) return;
  let name = "pasted-text.txt";
  for (let n = 2; names.includes(name); n++) name = `pasted-text-${n}.txt`;
  return new File([text], name, { type: "text/plain" });
}

export function restorePaste(draft: string, paste: InlinePaste, caret: number) {
  const { start, end } = draft === paste.draft ? paste : { start: caret, end: caret };
  return { value: draft.slice(0, start) + paste.text + draft.slice(end), caret: start + paste.text.length };
}

/** Show a displaced request once, below the updates. Keep the actual transcript and the SDK's send order intact. */
export function withOpenCard(messages: UIMessage[], card: ChatHistory["openCard"]): UIMessage[] {
  if (!card) return messages;
  const original = messages.find(message => message.role === "assistant" && message.id === card.id);
  if (!original && !card.text) return messages;
  return [...messages.filter(message => message !== original), original ?? {
    id: card.id, role: "assistant", metadata: { at: card.at }, parts: [{ type: "text", text: card.text! }],
  }];
}
