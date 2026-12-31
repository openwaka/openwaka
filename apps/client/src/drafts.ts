import { batch, cleanup, effect } from "nsh";

import type { Kept, KeptChat } from "./chat";
import { emptyJob } from "./jobs";
import type { Room } from "./room";
import type { Upload } from "./uploads";
import { wrote } from "./written";

/** What the member has written in each conversation and not sent, by the conversation's ID. */
export type Drafts = Map<string, Draft>;
export type Draft = { text: string; files: Upload[] };

/** Puts what was written before into the composer. */
export function putDraft({ draft, uploads }: Room, kept: Draft) {
  batch(() => {
    draft.set(kept.text);
    // An upload ends with its page. What was still on its way starts again.
    const files = kept.files.map((file) => file.phase === "uploading" ? { ...file, id: crypto.randomUUID() } : file);
    for (const file of uploads.put(files)) if (file.phase === "uploading") void uploads.retry(file);
  });
}

/**
 * Keeps the words and files in this conversation's composer. Its page goes when the member looks at another conversation, and
 * is made again when the window becomes wide or narrow.
 */
export function keepDraft(room: Room, kept: Kept, drafts: Drafts) {
  const { chat, draft, uploads } = room;
  const record = kept.get(chat.place)!;
  record.room = room;
  cleanup(() => { if (record.room === room) record.room = undefined; });
  const before = drafts.get(chat.place);
  if (before) putDraft(room, before);
  effect(() => {
    const text = draft(), files = uploads.items();
    if (text || files.length) drafts.set(chat.place, { text, files });
    else drafts.delete(chat.place);
    wrote();
  });
}

/**
 * The conversations that only this app knows, because the server does not have their first message: it is not written yet, it did not
 * go out, or nobody knows what became of it. They are in no list. `listed` tells those that are by now.
 */
export function createNewChat(kept: Kept, drafts: Drafts, listed: (id: string) => boolean) {
  const begun = ({ messages, unsettled }: KeptChat) => Boolean(messages?.length) || unsettled.some(({ known, posting }) => known || posting);
  const alone = () => [...kept.values()].flatMap((record) => record.job && !listed(record.job.id) && !begun(record) ? [{ job: record.job, record }] : []);
  /** Those in which the member has written something, with their first words. */
  const left = () => alone().flatMap(({ job, record }) => {
    const first = record.unsent()[0] ?? record.unsettled.find(({ own }) => own) ?? drafts.get(job.id);
    const words = first && (first.text.trim().split("\n")[0] || first.files[0]?.name);
    return words ? [{ job, words }] : [];
  });
  return {
    left,
    /** What a new chat opens: one of those with the member's words, so that they are still there, or else an empty one. One that Setall gave words to would send them. */
    open: () => (left()[0] ?? alone().find(({ job }) => !job.start?.text))?.job ?? emptyJob(),
  };
}
export type Left = ReturnType<ReturnType<typeof createNewChat>["left"]>[number];
