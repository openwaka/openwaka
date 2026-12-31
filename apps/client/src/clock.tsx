import { localeSettings, signal, Text, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { halfText, timeText } from "./jobs";
import { language } from "./session";
import { RIPPLE } from "./ui";

export const two = (value: number) => String(value).padStart(2, "0");
export const MINUTES = Array.from({ length: 12 }, (_, index) => index * 5);

/** A time of the day in parts, and whether the person's device counts to twelve. */
export function timeParts(props: { time: string; onChange: (time: string) => void }) {
  const [hour = 8, minute = 30] = props.time.split(":").map(Number);
  const now = signal({ hour, minute });
  return {
    now,
    half: ["h11", "h12"].includes(localeSettings().hourCycle),
    set(change: Partial<{ hour: number; minute: number }>) {
      now.update((parts) => ({ ...parts, ...change }));
      props.onChange(`${two(now().hour)}:${two(now().minute)}`);
    },
  };
}

const DAY_MS = 86_400_000;
/** Midnight on the device, `days` after the one that `at` falls on. */
export const dayStart = (at: Date, days = 0) => new Date(at.getFullYear(), at.getMonth(), at.getDate() + days);

/**
 * A moment as the person counts days: "tomorrow, 8:30 AM", "Monday, 8:30 AM" or "Jan 12, 8:30 AM", in the device's own time.
 * With `past` it reads "today at 8:30 AM".
 */
export function momentText(at: string, past = false) {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return "";
  // A change of the clocks makes a day an hour longer or shorter.
  const away = Math.round((dayStart(date).getTime() - dayStart(new Date()).getTime()) / DAY_MS);
  const day = Math.abs(away) <= 1
    ? new Intl.RelativeTimeFormat(language(), { numeric: "auto" }).format(away, "day")
    : date.toLocaleDateString(language(), Math.abs(away) < 7
      ? { weekday: "long" }
      : { month: "short", day: "numeric", ...(date.getFullYear() !== new Date().getFullYear() && { year: "numeric" }) });
  return t(past ? "moment.past" : "moment.next", { day, time: timeText(`${two(date.getHours())}:${two(date.getMinutes())}`) });
}

/** How wide the dial is, how far its numbers stand from the middle, and how far those of a second ring, from 12 to 23. */
const DIAL = 256;
const OUTER = 100;
const INNER = 64;

/** Where a round thing of `size` stands on the dial, `turn` degrees after twelve o'clock. */
const spot = (turn: number, reach: number, size: number) => ({
  width: size, height: size, borderRadius: size / 2,
  left: DIAL / 2 + Math.sin(turn * Math.PI / 180) * reach - size / 2,
  top: DIAL / 2 - Math.cos(turn * Math.PI / 180) * reach - size / 2,
});
const sizeAt = (reach: number) => reach === OUTER ? 48 : 36;
/** What the dial and a part that is not being set are drawn on. */
const PAPER = "bg-bubble dark:bg-muted";

/** Android's clock for a time of the day: the hour on a dial, then the minutes on the same dial. */
export function Clock(props: { time: string; onChange: (time: string) => void }) {
  const { now, half, set } = timeParts(props);
  const part = signal<"hour" | "minute">("hour");
  const afternoon = () => now().hour >= 12;
  /** How far the hand turns, and how far it reaches. */
  const turn = () => part() === "hour" ? now().hour % 12 * 30 : now().minute * 6;
  const reach = () => part() === "hour" && !half && afternoon() ? INNER : OUTER;
  const numbers = () => part() === "minute"
    ? MINUTES.map((value) => ({ value, text: two(value), turn: value * 6, reach: OUTER }))
    : Array.from({ length: half ? 12 : 24 }, (_, value) => ({ value, text: half ? String(value || 12) : value ? String(value) : "00", turn: value % 12 * 30, reach: value < 12 ? OUTER : INNER }));
  const chosen = () => part() === "minute" ? now().minute : half ? now().hour % 12 : now().hour;

  function choose(value: number) {
    Haptics.selection();
    if (part() === "minute") return set({ minute: value });
    set({ hour: half && afternoon() ? value + 12 : value });
    part.set("minute");
  }

  const box = (name: "hour" | "minute", text: () => string) => (
    <Button
      role="radio"
      selected={part() === name}
      accessibilityLabel={t(`when.${name}`)}
      accessibilityValue={{ text: text() }}
      onPress={() => part.set(name)}
      android={RIPPLE}
      class={`h-[77px] flex-1 items-center justify-center rounded-xl ${part() === name ? "bg-pale" : PAPER}`}
    >
      <Text maxFontSizeMultiplier={1} class={`text-[48px] font-medium leading-[60px] ${part() === name ? "text-link" : "text-foreground"}`}>{text()}</Text>
    </Button>
  );

  return (
    <View class="gap-6">
      <View class="flex-row items-center gap-2">
        {box("hour", () => half ? String(now().hour % 12 || 12) : two(now().hour))}
        <Text maxFontSizeMultiplier={1} accessibilityElementsHidden class="text-[44px] font-medium leading-[60px] text-foreground">:</Text>
        {box("minute", () => two(now().minute))}
        <If when={half}>
          <View class="h-[77px] w-[56px] overflow-hidden rounded-xl border border-muted-foreground/50">
            <Each of={[false, true]}>
              {(late) => {
                const on = () => late() === afternoon();
                return (
                  <Button role="radio" selected={on()} onPress={() => set({ hour: now().hour % 12 + (late() ? 12 : 0) })} android={RIPPLE} class={`flex-1 items-center justify-center ${on() ? "bg-pale" : ""} ${late() ? "border-t border-muted-foreground/50" : ""}`}>
                    <Text maxFontSizeMultiplier={1} class={`text-[15px] font-semibold ${on() ? "text-link" : "text-muted-foreground"}`}>{halfText(late() ? 12 : 0)}</Text>
                  </Button>
                );
              }}
            </Each>
          </View>
        </If>
      </View>
      <View testID="dial" class={`self-center rounded-full ${PAPER}`} style={{ width: DIAL, height: DIAL }}>
        {/* The hand turns around its own middle, which is that of the dial. Only one half of it shows. */}
        <View class="absolute" style={{ left: DIAL / 2 - 1, top: DIAL / 2 - reach(), width: 2, height: reach() * 2, rotate: `${turn()}deg` }}><View class="flex-1 bg-primary" /><View class="flex-1" /></View>
        <View class="absolute bg-primary" style={spot(0, 0, 8)} />
        <View class="absolute bg-primary" style={spot(turn(), reach(), sizeAt(reach()))} />
        <Each of={numbers()} key={(number) => `${part()} ${number.value}`}>
          {(number) => (
            <Button selected={number().value === chosen()} onPress={() => choose(number().value)} class="absolute items-center justify-center" style={spot(number().turn, number().reach, sizeAt(number().reach))}>
              <Text maxFontSizeMultiplier={1} class={`${number().reach === OUTER ? "text-base" : "text-[13px]"} ${number().value === chosen() ? "text-primary-foreground" : "text-foreground"}`}>{number().text}</Text>
            </Button>
          )}
        </Each>
      </View>
    </View>
  );
}
