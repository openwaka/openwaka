import { effect, lifecycle, Notifications, openUrl, platform, signal, Storage, untracked, type NotificationPermission } from "nsh";

import type { News } from "../../../packages/protocol/src/news";
import { keep } from "./session";

const ANSWER = "notify";
/** Where the person lets an app notify them again after they have said no. */
const SYSTEM_SETTINGS = platform.os === "windows" ? "ms-settings:notifications" : "x-apple.systempreferences:com.apple.Notifications-Settings.extension";

/** What the person said here about notifications: null before they are asked, undefined until that is read. */
const answer = signal<boolean | null | undefined>(undefined);
/** What the system says. It has none for an app that nobody signed, such as a development run on a Mac. */
export const permission = signal<NotificationPermission>("unavailable");

/** What they were told and have not come back for. Windows shows how much that is on the taskbar button. */
const unseen = signal<string[]>([]);

/** Setall tells them on this computer when something waits for them. A phone would stop the app soon after they leave it. */
export const notifies = () => answer() !== false && permission() === "granted";
export const asksToNotify = () => answer() === null && permission() === "default";

/** Reads both answers. The person can change the system's while the app runs. */
export function loadNotifications() {
  if (!platform.desktop) return;
  void Storage.getItem(ANSWER).then((kept) => answer.set(kept === null ? null : kept === "yes"));
  effect(() => {
    // Whoever is back in the app sees there what the notifications said.
    if (lifecycle() === "active") { void Notifications.closeAll(); unseen.set([]); }
    void Notifications.permission().then(permission.set);
  });
  if (platform.os === "windows") effect(() => void Notifications.setBadge(unseen().length));
}

export async function setNotifies(on: boolean) {
  if (on && permission() === "denied") return void await openUrl(SYSTEM_SETTINGS);
  answer.set(on);
  await keep(ANSWER, on ? "yes" : "no");
  if (on) permission.set(await Notifications.requestPermission());
}

/**
 * Tells the person what is new while they look elsewhere. `news` gives null until it is read, and what it holds then is not
 * new. Something in it is news again when its `mark` changes.
 */
export function tell(news: () => (News & { id: string; mark: string })[] | null) {
  if (!platform.desktop) return;
  let known: Map<string, string> | null = null;
  effect(() => {
    const now = news();
    if (!now) return;
    const before = known;
    known = new Map(now.map(({ id, mark }) => [id, mark]));
    if (!before) return;
    const away = untracked(() => lifecycle() !== "active" && notifies());
    for (const { id, title, body, mark } of now) if (away && before.get(id) !== mark) {
      void Notifications.show({ id, title, body });
      unseen.update((ids) => [...ids.filter((other) => other !== id), id]);
    }
    for (const id of before.keys()) if (!known.has(id)) {
      void Notifications.close(id);
      unseen.update((ids) => ids.filter((other) => other !== id));
    }
  });
}
