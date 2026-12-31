import { platform, signal } from "nsh";
import { FileDialog, revealPath } from "nsh/desktop";
import type { ShareModule } from "nsh-extra";
import { mkdir, readdir, unlink, writeFile } from "fs/promises";

import { api, me, online, openLink, teamPath, token } from "./session";

/** Why a file did not come. `unsaved`: it came, and this device did not keep it. */
type Lost = "offline" | "gone" | "failed" | "unsaved";
/** Why a file that was saved cannot be shown. `moved`: it is not where it was put. `unrevealed`: it is there, and the file manager did not show it. */
type Unseen = "moved" | "unrevealed";
export type Missing = Lost | Unseen;

/** The most that NSH writes into a file. A larger one is the browser's to download. */
const MOST = 8 * 1024 * 1024;
/** Where a phone keeps a file while another app takes it. nsh.json allows the app this folder and no other. */
const SHARED = "${cacheDir}/shared";

/** The system's share sheet. Only the apps for phones are built with it (nsh.json). */
const linked = signal<ShareModule | null>(null);
void import("nsh-extra").then(async ({ Share }) => { if (await Share.available()) linked.set(Share); }, () => null);

/** Where a file goes: a computer asks for its place, and a phone has other apps for it. */
export type Device = {
  ask: (name: string) => Promise<string | null>; write: (path: string, bytes: Uint8Array) => Promise<void>; remove: (path: string) => Promise<void>;
  /** Selects a file in the file manager. The app never opens one: that would run a program that came through a chat. */
  reveal: (path: string) => Promise<void>;
  share: () => Pick<ShareModule, "show"> | null;
};
const DEVICE: Device = { ask: (name) => FileDialog.saveFile({ fileName: name }), write: writeFile, remove: unlink, reveal: revealPath, share: linked };

/** The app takes a file of this size. A larger one is the browser's, also a picture, which would be read whole to be shown. */
export const fits = (size: number | null) => (size ?? 0) <= MOST;

/** Reads a file of the team from the server, with the session that a browser may not have. */
export async function bring(path: string): Promise<Blob | Lost> {
  const lost = () => online() ? "failed" : "offline";
  const response = await teamPath(path).then((whole) => api(whole)).catch(() => null);
  if (!response) return lost();
  // The server answers so to whoever may not see the file, too.
  if (!response.ok) return response.status === 404 ? "gone" : "failed";
  return await response.blob().catch(lost);
}

/** Takes away what a phone has handed on. The next person on this device must not find it. */
export async function forgetShared() {
  for (const name of await readdir(SHARED).catch(() => [])) await unlink(`${SHARED}/${name}`).catch(() => null);
}

/**
 * Brings files to this device: a computer asks where each belongs, and a phone hands it to the app that the person picks. `watched` is
 * whether they still look at the page. Once they do not, `onLeft` hears how a file ended: with `show` it was saved.
 */
export function createSaving(watched: () => boolean, onLeft: (name: string, show: (() => Promise<Unseen | null>) | null) => void, { ask, write, remove, reveal, share } = DEVICE) {
  /** What became of each file, by its path in the API of the team. */
  const states = signal<Record<string, "busy" | "done" | Missing | undefined>>({});
  /** Where a computer puts it, so that another try need not ask again. */
  const places = new Map<string, string>();
  /** Where a computer has put it. */
  const saved = new Map<string, string>();
  /** The save dialog is open, or on its way. A double-click is one press. */
  let asking = false;
  /** This device can take a file of this size. Any other is the browser's. */
  const keeps = (size: number | null) => fits(size) && (platform.desktop || Boolean(share()));
  const turn = (path: string, to?: "busy" | "done" | Missing) => states.update((all) => ({ ...all, [path]: to }));

  /** `here` is whether the person who asked for it is still here, in the same team. */
  async function keep(path: string, name: string, bytes: Blob, here: () => boolean): Promise<"done" | undefined | Missing> {
    try {
      const all = await bytes.bytes();
      const place = places.get(path);
      if (place) {
        if (!here()) return;
        await write(place, all);
        return "done";
      }
      const wanted = () => here() && watched();
      if (!wanted()) return;
      await forgetShared();
      await mkdir(SHARED, { recursive: true }).catch(() => null);
      if (!wanted()) return;
      await write(`${SHARED}/${name}`, all);
      if (!wanted()) return void await remove(`${SHARED}/${name}`).catch(() => null);
      // The sheet is over the page for as long as the person thinks about it.
      turn(path);
      await share()!.show({ files: [`${SHARED}/${name}`] });
      return;
    } catch (error) {
      // The disk is full, and a part of the file stands there under the name of all of it.
      if ((error as { code?: string }).code === "ENOSPC") await remove(places.get(path) ?? `${SHARED}/${name}`).catch(() => null);
      return places.delete(path) ? "unsaved" : "failed";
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
    // Whoever is here after a wait may be someone else, or in another team, and has nothing to do with this file.
    const [member, team] = [token(), me()?.orgId];
    const here = () => token() === member && me()?.orgId === team;
    if (!keeps(size)) {
      const link = await teamPath(path);
      return here() ? openLink(link) : undefined;
    }
    if (platform.desktop && !places.has(path)) {
      asking = true;
      const place = await ask(name).catch(() => null);
      asking = false;
      if (!place || !here()) return;
      places.set(path, place);
    }
    turn(path, "busy");
    const came = bytes ?? await bring(path);
    if (!here()) return;
    const end = typeof came === "string" ? came : await keep(path, name, came, here);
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

  return { keeps, at: (path: string) => states()[path], forget: (path: string) => turn(path), save, show };
}
