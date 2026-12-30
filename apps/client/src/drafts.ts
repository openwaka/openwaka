import { batch, cleanup, effect } from "nsh";

import type { Kept } from "./chat";
import { emptyJob, type OpenJob } from "./jobs";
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
 * The conversation that a new chat opens. The same one comes back until its first message is on its way, so that what the member
 * began to write is still there, and leaving it leaves nothing behind.
 */
export function createNewChat(kept: Kept) {
  const waiting: OpenJob[] = [];
  const begun = ({ id }: OpenJob) => { const record = kept.get(id); return Boolean(record?.messages?.length || record?.unsettled.length); };
  return {
    open() {
      while (waiting[0] && begun(waiting[0])) waiting.shift();
      if (!waiting[0]) waiting.push(emptyJob());
      return waiting[0]!;
    },
    /** Those that the member began before the app was closed. They are in no list, so a new chat brings them back one after another. */
    found: (jobs: OpenJob[]) => { waiting.push(...jobs); },
  };
}
