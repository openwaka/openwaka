import { platform, signal } from "nsh";
import { FileDialog } from "nsh/desktop";
import type { ShareModule } from "nsh-extra";
import { mkdir, readdir, unlink, writeFile } from "fs/promises";

import { api, me, online, openLink, teamPath, token } from "./session";

/** Why a file did not come. `unsaved`: it came, and this device did not keep it. */
export type Missing = "offline" | "gone" | "failed" | "unsaved";

/** The most that NSH writes into a file. A larger one is the browser's to download. */
const MOST = 8 * 1024 * 1024;
/** Where a phone keeps a file while another app takes it. nsh.json allows the app this folder and no other. */
const SHARED = "${cacheDir}/shared";

/** The system's share sheet. Only the apps for phones are built with it (nsh.json). */
const linked = signal<ShareModule | null>(null);
void import("nsh-extra").then(async ({ Share }) => { if (await Share.available()) linked.set(Share); }, () => null);

/** Where a file goes: a computer asks for its place, and a phone has other apps for it. */
export type Device = { ask: (name: string) => Promise<string | null>; write: (path: string, bytes: Uint8Array) => Promise<void>; share: () => Pick<ShareModule, "show"> | null };
const DEVICE: Device = { ask: (name) => FileDialog.saveFile({ fileName: name }), write: writeFile, share: linked };

/** Reads a file of the team from the server, with the session that a browser may not have. */
export async function bring(path: string): Promise<Blob | Missing> {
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

/** Brings files to this device: a computer asks where each belongs, and a phone hands it to the app that the person picks. `watched` is whether they still look at the page. */
export function createSaving(watched: () => boolean, onLost: (name: string) => void, { ask, write, share } = DEVICE) {
  /** What became of each file, by its path in the API of the team. */
  const states = signal<Record<string, "busy" | "done" | Missing | undefined>>({});
  /** Where a computer puts it, so that another try need not ask again. */
  const places = new Map<string, string>();
  /** This device can take a file of this size. Any other is the browser's. */
  const keeps = (size: number | null) => (size ?? 0) <= MOST && (platform.desktop || Boolean(share()));
  const turn = (path: string, to?: "busy" | "done" | Missing) => states.update((all) => ({ ...all, [path]: to }));

  async function keep(path: string, name: string, bytes: Blob): Promise<"done" | undefined | Missing> {
    try {
      const place = places.get(path);
      if (place) {
        await write(place, await bytes.bytes());
        return "done";
      }
      if (!watched()) return;
      await forgetShared();
      await mkdir(SHARED, { recursive: true }).catch(() => null);
      await write(`${SHARED}/${name}`, await bytes.bytes());
      // The sheet is over the page for as long as the person thinks about it.
      turn(path);
      await share()!.show({ files: [`${SHARED}/${name}`] });
      return;
    } catch {
      return places.delete(path) ? "unsaved" : "failed";
    }
  }

  /** `bytes` are those that a page shows already. */
  async function save(path: string, name: string, size: number | null, bytes?: Blob) {
    if (states()[path] === "busy") return;
    if (!keeps(size)) return openLink(await teamPath(path));
    if (platform.desktop && !places.has(path)) {
      const place = await ask(name).catch(() => null);
      if (!place) return;
      places.set(path, place);
    }
    const [member, team] = [token(), me()?.orgId];
    turn(path, "busy");
    const came = bytes ?? await bring(path);
    // Whoever is here now has nothing to do with it.
    if (token() !== member || me()?.orgId !== team) return;
    const end = typeof came === "string" ? came : await keep(path, name, came);
    turn(path, end);
    if (end === "done") {
      places.delete(path);
      setTimeout(() => { if (states()[path] === "done") turn(path); }, 2_000);
    } else if (end && !watched()) onLost(name);
  }

  return { keeps, at: (path: string) => states()[path], forget: (path: string) => turn(path), save };
}
