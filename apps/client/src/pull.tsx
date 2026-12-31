import { cleanup, createAnimatedValue, signal, View } from "nsh";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { note } from "./notes";
import { android, dense, Icon } from "./ui";

/** The least time that the sign of a pull stays, so that the person sees something was done. */
const LEAST_MS = 600;
/** How far an iPhone's page is pulled before it reads again, and the room for the sign of that. */
const ROOM = 60;

const arc = () => <Icon name="loader" size={22} class="tint-muted-foreground" />;

/**
 * Reads a phone's page again when the person pulls it down. What it shows stays when the server does not answer. `missed` is whether
 * that happened to a page that shows something, and a note says so. An empty one says it by itself.
 *
 * On an iPhone the client draws the sign, which `sign` puts before the scroll view: it shows in the room that the pull opens over the
 * content, and turns until the answer is there. The system's own holds an animation that never plays, and every step of a test on
 * iOS would wait 2 seconds or more for its end.
 */
export function createPull(read: () => Promise<unknown>, missed: () => boolean) {
  const busy = signal(false);
  const pulled = dense() || android() ? undefined : createAnimatedValue(0);
  let closed = false;
  cleanup(() => { closed = true; });
  async function start() {
    if (busy()) return;
    if (pulled) Haptics.impact("light");
    busy.set(true);
    await Promise.all([read().catch(() => {}), new Promise((resolve) => { setTimeout(resolve, LEAST_MS); })]);
    if (closed) return;
    busy.set(false);
    if (missed()) void note(t("common.pull_failed"), { id: "pull", kind: "error" });
  }
  const sign = () => (
    <If when={pulled}>
      {(far) => (
        <View class="h-0">
          <View accessibilityElementsHidden class="pointer-events-none absolute inset-x-0 top-0 items-center justify-center" style={{ height: ROOM }}>
            <If
              when={busy()}
              else={
                <View style={{ opacity: far().interpolate({ inputRange: [ROOM / 3, ROOM], outputRange: [0, 1] }), transform: [{ rotate: far().interpolate({ inputRange: [0, ROOM], outputRange: ["0deg", "360deg"] }) }] }}>
                  {arc()}
                </View>
              }
            >
              <View class="animate-spin">{arc()}</View>
            </If>
          </View>
        </View>
      )}
    </If>
  );
  return { busy, pulled, sign, room: pulled ? { height: ROOM } : undefined, start: dense() ? undefined : () => void start() };
}
export type Pull = ReturnType<typeof createPull>;
