import { cleanup, computed, effect, lifecycle, signal, Storage, untracked } from "nsh";

import type { ChatUpload } from "../../../packages/protocol/src/chat-upload-limits";
import { newRecord, type Kept, type Unsent, type Unsettled } from "./chat";
import type { Drafts } from "./drafts";
import type { OpenJob } from "./jobs";
import { me, token, WRITTEN } from "./session";
import type { Upload } from "./uploads";

const PAUSE_MS = 300;

/** A file that the server has. Its bytes are not kept here, so one that was still on its way is lost with the app. */
type File = { name: string; stored: ChatUpload };
type Kind<T extends { files: Upload[] }> = Omit<T, "files"> & { files: File[] };
/** What waits in one conversation. `job` is there for one that the server does not know yet, and only this app can open. */
type Place = { job?: OpenJob; draft?: { text: string; files: File[] }; unsent: Kind<Unsent>[]; unsettled: Kind<Unsettled>[] };
type Teams = Record<string, Record<string, Place>>;

let teams: Promise<Teams> | null = null;
const readTeams = () => teams ??= Storage.getItem(WRITTEN).then((text) => JSON.parse(text ?? "{}") as Teams).catch((): Teams => ({}));

const changes = signal(0);
/** Says that something was written, sent or thrown away. */
export const wrote = () => untracked(() => changes.update((count) => count + 1));

const packed = <T extends { files: Upload[] }>(of: T): Kind<T> => ({ ...of, files: of.files.flatMap(({ name, stored }) => stored ? [{ name, stored }] : []) });
const unpacked = <T extends { files: Upload[] }>(of: Kind<T>) => ({ ...of, files: of.files.map(({ name, stored }): Upload => ({ id: crypto.randomUUID(), name, file: null, phase: "ready", stored })) }) as unknown as T;

/** The words that a conversation began with wait as a message. Its page must not send them by itself. */
const unsaid = (job: OpenJob): OpenJob => ({ ...job, start: { ...job.start!, text: "" } });

/** What the app finds of the time before it was closed. */
export type Found = { place: string; job?: OpenJob; draft?: { text: string; files: Upload[] }; unsent: Unsent[]; unsettled: Unsettled[] };

/**
 * Keeps on this device what the member wrote and Waka does not have: the drafts, and what did not go out or was on its way. It
 * goes to `onFound` once, when the app knows the team. What belongs to a conversation without a page yet waits for that page.
 */
export function keepWritten(kept: Kept, drafts: Drafts, onFound: (found: Found[]) => void) {
  /** The team whose words these are, once they are read. */
  let team: string | null = null;
  let begun = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function places() {
    const all: Record<string, Place> = {};
    for (const place of new Set([...kept.keys(), ...drafts.keys()])) {
      const [record, draft] = [kept.get(place), drafts.get(place)];
      const unsent = record?.unsent().map(packed) ?? [];
      const unsettled = record?.unsettled.filter(({ own, known, shown }) => own && !known && shown).map(packed) ?? [];
      if (draft || unsent.length || unsettled.length) all[place] = { job: record?.job && !record.messages?.length ? unsaid(record.job) : undefined, draft: draft && packed(draft), unsent, unsettled };
    }
    return all;
  }

  async function save() {
    clearTimeout(timer);
    timer = undefined;
    if (!team || !token()) return;
    const [mine, now] = [team, untracked(places)];
    const all = await readTeams();
    if (!token()) return;
    if (Object.keys(now).length) all[mine] = now;
    else delete all[mine];
    await (Object.keys(all).length ? Storage.setItem(WRITTEN, JSON.stringify(all)) : Storage.removeItem(WRITTEN));
  }

  const org = computed(() => me()?.orgId ?? null);
  effect(() => {
    const id = org();
    if (!id || begun) return;
    begun = true;
    let gone = false;
    cleanup(() => { gone = true; });
    void readTeams().then((all) => {
      if (gone) return;
      const found = Object.entries(all[id] ?? {}).map(([place, { job, draft, unsent, unsettled }]): Found =>
        ({ place, job, draft: draft && unpacked<NonNullable<Found["draft"]>>(draft), unsent: unsent.map(unpacked<Unsent>), unsettled: unsettled.map((sent) => ({ ...unpacked<Unsettled>(sent), posting: false })) }));
      for (const { place, job, draft, unsent, unsettled } of found) {
        if (kept.has(place)) continue;
        kept.set(place, { ...newRecord(), job, unsent: signal(unsent), unsettled });
        if (draft && !drafts.has(place)) drafts.set(place, draft);
      }
      team = id;
      onFound(found);
      wrote();
    });
  });
  effect(() => {
    changes();
    if (lifecycle() !== "active") return void save();
    clearTimeout(timer);
    timer = setTimeout(() => void save(), PAUSE_MS);
  });
  cleanup(() => { void save(); if (!token()) teams = null; });
}
