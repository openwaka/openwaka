import { cleanup, computed, effect, lifecycle, Notifications, signal, untracked, wakeCount, type NotificationPermission } from "nsh";
import type { PushModule } from "nsh-extra";

import type { PushDevice } from "../../../packages/protocol/src/api";
import { api, arrivals, me, online } from "./session";

/** How long the server has a token before the app gives it again. The server forgets a phone on which nobody opens the app. */
const FRESH_MS = 24 * 60 * 60_000;
/** The home page comes to rest before the system asks its question over it. */
const ASK_MS = 600;

/** Apple's way to the app. Only an iPhone has it: an Android phone would need a service of its own, which the app has none of, so there `available` says no. */
const linked = signal<PushModule | null>(null);
void import("nsh-extra").then(async ({ Push }) => { if (await Push.available()) linked.set(Push); }, () => null);
/** The same, while the server has a key to it. */
const line = computed(() => me()?.push ? linked() : null);

/** What the person said to the system about notifications. */
const permission = signal<NotificationPermission>("unavailable");

/**
 * An iPhone stops the app soon after the person leaves it, so there the server tells them what is new
 * (docs/channels.md#phone-notifications). `ready` says that this is a good moment for the system to ask them, which it does
 * only once. `open` is the conversation on the screen, and `onPress` gets the one whose notification they press.
 */
export function hearFromServer(props: { ready: () => boolean; open: () => string | null; onPress: (id: string) => void }) {
  /** When the server last took this phone's token for this sign-in and team. */
  let given = 0;
  let giving = false;

  async function give(push: PushModule) {
    if (giving || Date.now() - given < FRESH_MS) return;
    giving = true;
    try {
      // Without a network this waits for one.
      const { token } = await push.register();
      const response = await api("/api/me/push-device", { method: "POST", body: { platform: "ios", token } satisfies PushDevice });
      if (response.ok) given = Date.now();
    } catch {
      // The next time the person comes to the app is early enough.
    }
    giving = false;
  }

  effect(() => {
    if (!line() || lifecycle() !== "active") return;
    // Whoever is back in the app sees there what the notifications said.
    void Notifications.closeAll();
    void Notifications.permission().then(permission.set);
  });
  effect(() => {
    if (!line() || permission() !== "default" || !props.ready()) return;
    const timer = setTimeout(() => void Notifications.requestPermission().then(permission.set), ASK_MS);
    cleanup(() => clearTimeout(timer));
  });
  effect(() => {
    const push = line();
    wakeCount();
    if (push && permission() === "granted" && online()) untracked(() => void give(push));
  });
  effect(() => {
    const push = line();
    if (!push) return;
    cleanup(push.on("press", ({ threadId }) => props.onPress(threadId)));
    cleanup(push.on("notification", () => arrivals.update((count) => count + 1)));
    // The home page keeps what comes while the person is in the app.
    push.setForegroundPresentation({ list: false });
  });
  effect(() => {
    const push = line(), threadId = props.open();
    if (!push || !threadId) return;
    // They see it arrive.
    push.setForegroundPresentation({ banner: false, list: false, sound: false }, { threadId });
    cleanup(() => push.setForegroundPresentation(null, { threadId }));
  });
}
