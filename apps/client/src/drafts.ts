import { batch, effect } from "nsh";

import type { Kept } from "./chat";
import { emptyJob, type OpenJob } from "./jobs";
import type { Room } from "./room";
import type { Upload } from "./uploads";

/** What the member has written in each conversation and not sent, by the conversation's ID. */
export type Drafts = Map<string, { text: string; files: Upload[] }>;

/**
 * Keeps the words and files in this conversation's composer. Its page goes when the member looks at another conversation, and
 * is made again when the window becomes wide or narrow.
 */
export function keepDraft({ chat, draft, uploads }: Room, drafts: Drafts) {
  const kept = drafts.get(chat.place);
  if (kept) batch(() => {
    draft.set(kept.text);
    // An upload ends with its page. What was still on its way starts again.
    const files = kept.files.map((file) => file.phase === "uploading" ? { ...file, id: crypto.randomUUID() } : file);
    for (const file of uploads.put(files)) if (file.phase === "uploading") void uploads.retry(file);
  });
  effect(() => {
    const text = draft(), files = uploads.items();
    if (text || files.length) drafts.set(chat.place, { text, files });
    else drafts.delete(chat.place);
  });
}

/**
 * The conversation that a new chat opens. The same one comes back until its first message is on its way, so that what the member
 * began to write is still there, and leaving it leaves nothing behind.
 */
export function createNewChat(kept: Kept) {
  let waiting: OpenJob | null = null;
  const begun = ({ id }: OpenJob) => { const record = kept.get(id); return Boolean(record?.messages?.length || record?.unsettled.length); };
  return () => waiting && !begun(waiting) ? waiting : waiting = emptyJob();
}
