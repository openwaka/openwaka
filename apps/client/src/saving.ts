import { batch, platform, signal } from "nsh";
import { FileDialog, revealPath } from "nsh/desktop";
import type { ShareModule } from "nsh-extra";
import { mkdir, readdir, rmdir, unlink, writeFile } from "fs/promises";

import { api, me, moves, online, openLink, teamPath, token } from "./session";
import { createTurns, oneFile } from "./turns";

/** Why a file did not come. `unsaved`: it came, and it could not be written where the person said. `full`: this phone has no room for it. */
type Lost = "offline" | "gone" | "failed" | "unsaved" | "full";
/** Why a file that was saved cannot be shown. `moved`: it is not where it was put. `unrevealed`: it is there, and the file manager did not show it. */
type Unseen = "moved" | "unrevealed";
export type Missing = Lost | Unseen;

/** The most that NSH writes into a file. A larger one is the browser's to download. */
const MOST = 64 * 1024 * 1024;
/**
 * Where a phone keeps the files that other apps take. nsh.json allows the app this folder, with all in it, and no other. Each file has a
 * folder of its own there: it keeps its name, and a later one of the same name does not take its place while an app still reads it.
 */
const SHARED = "${cacheDir}/shared";

/** The system's share sheet. Only the apps for phones are built with it (nsh.json). */
const linked = signal<ShareModule | null>(null);
void import("nsh-extra").then(async ({ Share }) => { if (await Share.available()) linked.set(Share); }, () => null);

/** Where a file goes: a computer asks for its place, and a phone has other apps for it. */
export type Device = {
  ask: (name: string) => Promise<string | null>;
  /** From `fs/promises`. */
  disk: {
    mkdir: (path: string, options: { recursive: boolean }) => Promise<void>; readdir: (path: string) => Promise<string[]>; rmdir: (path: string) => Promise<void>;
    unlink: (path: string) => Promise<void>; writeFile: (path: string, bytes: Uint8Array) => Promise<void>;
  };
  /** Selects a file in the file manager. The app never opens one: that would run a program that came through a chat. */
  reveal: (path: string) => Promise<void>;
  share: () => Pick<ShareModule, "show"> | null;
};
const DEVICE: Device = { ask: (name) => FileDialog.saveFile({ fileName: name }), disk: { mkdir, readdir, rmdir, unlink, writeFile }, reveal: revealPath, share: linked };

/** Writing takes a second copy of a file, and a phone shows one share sheet at a time. So each file is saved after the one before it. */
const oneSave = createTurns();

/**
 * Reads a file of the team from the server, with the session that a browser may not have. `goesOn` hears how many bytes have come, and
 * says whether the rest is still wanted. If it is not, there is no file, and nothing went wrong.
 */
export async function bring(path: string, goesOn: (count: number) => boolean): Promise<Blob | Lost | undefined> {
  const lost = () => online() ? "failed" : "offline";
  const response = await teamPath(path).then((whole) => api(whole)).catch(() => null);
  if (!response) return lost();
  // The server answers so to whoever may not see the file, too.
  if (!response.ok) return response.status === 404 ? "gone" : "failed";
  try {
    const parts: Uint8Array[] = [];
    let count = 0;
    for await (const part of response.body ?? []) {
      parts.push(part);
      if (!goesOn(count += part.length)) return;
    }
    return new Blob(parts, { type: response.headers.get("Content-Type") ?? "" });
  } catch {
    return lost();
  }
}

/** Takes away the folder of a file that a phone has handed on, or the file itself, as earlier versions put it there without one. */
async function clear(path: string, { readdir, rmdir, unlink }: Device["disk"]) {
  for (const name of await readdir(path).catch(() => [])) await unlink(`${path}/${name}`).catch(() => null);
  await rmdir(path).catch(() => unlink(path)).catch(() => null);
}
/** Takes away what a phone has handed on. The next person on this device must not find it. */
export async function forgetShared(disk = DEVICE.disk) {
  for (const name of await disk.readdir(SHARED).catch(() => [])) await clear(`${SHARED}/${name}`, disk);
}
/** The folders of what a phone has handed on since the app began, the last one at the end. */
const handed: string[] = [];

/**
 * Brings files to this device: a computer asks where each belongs, and a phone hands it to the app that the person picks. `watched` is
 * whether they still look at the page. Once they do not, `onLeft` hears how a file ended: with `show` it was saved.
 */
export function createSaving(watched: () => boolean, onLeft: (name: string, show: (() => Promise<Unseen | null>) | null) => void, { ask, disk, reveal, share } = DEVICE) {
  /** What became of each file, by its path in the API of the team. */
  const states = signal<Record<string, "busy" | "done" | Missing | undefined>>({});
  /** How much of each has come, from 0 to 1. */
  const parts = signal<Record<string, number>>({});
  /** Where a computer puts it, so that another try need not ask again. */
  const places = new Map<string, string>();
  /** Where a computer has put it. */
  const saved = new Map<string, string>();
  /** The save dialog is open, or on its way. A double-click is one press. */
  let asking = false;
  /** This device can take a file of this size. Any other is the browser's. */
  const keeps = (size: number | null) => (size ?? 0) <= MOST && (platform.desktop || Boolean(share()));
  const turn = (path: string, to?: "busy" | "done" | Missing) => batch(() => { states.update((all) => ({ ...all, [path]: to })); parts.update((all) => ({ ...all, [path]: 0 })); });
  /** Tells each hundredth once. The last one is there when the file is written. */
  const tell = (path: string, part: number) => { const now = Math.floor(part * 100) / 100; if (now < 1 && now !== parts()[path]) parts.update((all) => ({ ...all, [path]: now })); };

  /** Puts a file where it belongs. `wanted` is whether it still belongs there, which each wait may change. */
  async function keep(path: string, name: string, bytes: Blob, wanted: () => boolean): Promise<"done" | undefined | Missing> {
    const place = places.get(path);
    const folder = `${SHARED}/${crypto.randomUUID()}`;
    const target = place ?? `${folder}/${name}`;
    try {
      return await oneSave(async () => {
        const all = await bytes.bytes();
        if (!wanted()) return;
        if (!place) {
          // The app that got the last one may still read it.
          for (const old of handed.splice(0, handed.length - 1)) await clear(old, disk);
          await disk.mkdir(folder, { recursive: true });
        }
        const written = await oneFile(async () => wanted() && disk.writeFile(target, all).then(() => true));
        if (place) return written ? "done" : undefined;
        if (!written || !wanted()) return void await clear(folder, disk);
        // The sheet is over the page for as long as the person thinks about it. The next file waits, whose sheet would take its place.
        turn(path);
        await share()!.show({ files: [target] });
        handed.push(folder);
      });
    } catch (error) {
      const full = (error as { code?: string }).code === "ENOSPC";
      // No app has it.
      if (!place) await clear(folder, disk);
      // A part of the file stands there under the name of all of it.
      else if (full) await disk.unlink(place).catch(() => null);
      return places.delete(path) ? "unsaved" : full ? "full" : "failed";
    }
  }

  /** Selects a saved file in the file manager. Gives why that did not work. */
  const find = (place: string) => reveal(place).then(() => null, (error: { code?: string }): Unseen => error.code === "ENOENT" ? "moved" : "unrevealed");
  async function show(path: string) {
    const place = saved.get(path)!;
    const why = await find(place);
    // By now it may be on its way again, or somewhere else.
    if (states()[path] !== "busy" && saved.get(path) === place) turn(path, why ?? "done");
  }

  /** `bytes` are those that a page shows already. */
  async function save(path: string, name: string, size: number | null, bytes?: Blob) {
    if (states()[path] === "busy" || asking) return;
    // Whoever is here after a wait may be someone else, in another team, or back from one, and has nothing to do with this file any more.
    const [member, team, move] = [token(), me()?.orgId, moves()];
    const here = () => token() === member && me()?.orgId === team && moves() === move;
    /** A computer puts the file where the person said, wherever they are by now. A phone hands it on from the page alone. */
    const wanted = () => here() && (platform.desktop || watched());
    const browse = async () => { const link = await teamPath(path); if (here()) openLink(link); };
    if (!keeps(size)) return browse();
    if (platform.desktop && !places.has(path)) {
      asking = true;
      const place = await ask(name).catch(() => null);
      asking = false;
      if (!place || !here()) return;
      places.set(path, place);
    }
    turn(path, "busy");
    let grown = false;
    const came = bytes ?? await bring(path, (count) => {
      if (size) tell(path, count / size);
      grown = count > MOST;
      return !grown && wanted();
    });
    if (!here()) return;
    // Setall has written more into it since the list was read, so it is the browser's now.
    if (grown) {
      places.delete(path);
      turn(path);
      return watched() ? browse() : onLeft(name, null);
    }
    const end = came instanceof Blob ? await keep(path, name, came, wanted) : came;
    if (!here()) return;
    const place = places.get(path);
    if (end === "done") {
      // The next press saves another copy, and asks where.
      saved.set(path, place!);
      places.delete(path);
    }
    turn(path, end);
    if (!end || watched()) return;
    onLeft(name, end !== "done" ? null : async () => {
      const why = here() ? await find(place!) : null;
      return here() ? why : null;
    });
  }

  return { keeps, at: (path: string) => states()[path], part: (path: string) => parts()[path] ?? 0, forget: (path: string) => turn(path), save, show };
}
