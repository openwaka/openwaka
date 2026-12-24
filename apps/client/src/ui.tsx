import { cleanup, createMotion, effect, Image, keyboardFrame, platform, safeArea, signal, Text, untracked, View, windowSize, type JSX } from "nsh";
import { Button, Sheet, Switch } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import arrowUp from "../assets/arrow-up.svg";
import calendarClock from "../assets/calendar-clock.svg";
import check from "../assets/check.svg";
import chevronDown from "../assets/chevron-down.svg";
import chevronLeft from "../assets/chevron-left.svg";
import chevronRight from "../assets/chevron-right.svg";
import eyesDone from "../assets/eyes-done.svg";
import eyesNeeds from "../assets/eyes-needs.svg";
import eyesPaused from "../assets/eyes-paused.svg";
import eyesProblem from "../assets/eyes-problem.svg";
import eyesWorking from "../assets/eyes-working.svg";
import fileText from "../assets/file-text.svg";
import logOut from "../assets/log-out.svg";
import menu from "../assets/menu.svg";
import messageCircle from "../assets/message-circle.svg";
import messagesSquare from "../assets/messages-square.svg";
import mic from "../assets/mic.svg";
import plug from "../assets/plug.svg";
import stop from "../assets/stop.svg";
import x from "../assets/x.svg";

const ICONS = { arrowUp, calendarClock, check, chevronDown, chevronLeft, chevronRight, fileText, logOut, menu, messageCircle, messagesSquare, mic, plug, stop, x };
const EYES = { needs: eyesNeeds, working: eyesWorking, done: eyesDone, paused: eyesPaused, problem: eyesProblem };

export type IconName = keyof typeof ICONS;
export type Mood = keyof typeof EYES;

/** The desktop layout: the sidebar beside the conversation or a list. */
export const wide = () => windowSize().width >= 960;

/** Android's own answer to a touch, for light and dark surfaces alike and for Waka's blue. */
const RIPPLE = { ripple: { color: "rgba(127,127,127,0.24)" } };
const RIPPLE_ON_BLUE = { ripple: { color: "rgba(255,255,255,0.24)" } };

/** Every icon takes its color from a `tint-*` class. */
export function Icon(props: { name: IconName; size?: number; class: string }) {
  return <Image src={ICONS[props.name]} class={props.class} style={{ width: props.size ?? 20, height: props.size ?? 20 }} />;
}

/** Waka's eyes, drawn at 176 × 94 and scaled, so they stay sharp. They blink from one state to the next and look around at work. */
export function Eyes(props: { mood: Mood; scale?: number }) {
  const shown = signal(props.mood);
  const lids = createMotion();
  const gaze = createMotion();
  effect(() => {
    const next = props.mood;
    if (next === untracked(shown)) return;
    void lids.play({ keyframes: { scaleY: [1, 0.08, 1] }, duration: 240, easing: "easeInOut" });
    const swap = setTimeout(() => shown.set(next), 120);
    cleanup(() => clearTimeout(swap));
  });
  effect(() => {
    if (shown() !== "working") return gaze.reset();
    void gaze.play({
      keyframes: { translateX: [{ value: 7, offset: 0 }, { value: 7, offset: 0.42 }, { value: -7, offset: 0.5 }, { value: -7, offset: 0.92 }, { value: 7, offset: 1 }] },
      duration: 2800, iterations: "infinite", easing: "easeInOut",
    });
  });
  return (
    <View accessibilityElementsHidden class="pointer-events-none h-[94px] w-44 transition-transform duration-200 ease-out" style={{ scale: props.scale ?? 1 }}>
      <View style={{ transform: [...gaze.transform, ...lids.transform] }}>
        {/* They sit low and a little to the right in their drawing, lowest at work. */}
        <Image src={EYES[shown()]} style={{ width: 176, height: 94, translate: shown() === "working" ? [0, -22] : [-4, -8] }} />
      </View>
    </View>
  );
}

/** Waka's mark: the eyes on a round of its blue. */
export function Mark(props: { mood: Mood; size: number }) {
  return (
    <View class="items-center justify-center rounded-full bg-primary" style={{ width: props.size, height: props.size }}>
      <Eyes mood={props.mood} scale={props.size / 160} />
    </View>
  );
}

/** `solid` is the one action a surface is for, `quiet` the others. */
export function Cta(props: { label: string; onPress: () => void; look?: "solid" | "quiet"; class?: string; disabled?: boolean }) {
  const look = () => props.look ?? "solid";
  return (
    <Button
      onPress={props.onPress}
      disabled={props.disabled}
      android={look() === "solid" ? RIPPLE_ON_BLUE : RIPPLE}
      class={`min-h-[52px] items-center justify-center rounded-[26px] px-5 py-2 transition-transform duration-150 active:scale-[0.97] disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-link motion-reduce:active:scale-100 ${
        { solid: "bg-primary", quiet: "bg-muted active:bg-accent" }[look()]} ${props.class ?? ""}`}
    >
      <Text class={`text-center text-[17px] ${{ solid: "font-semibold text-primary-foreground", quiet: "font-medium text-foreground" }[look()]}`}>
        {props.label}
      </Text>
    </Button>
  );
}

/** A small action among others. `solid` marks the one a row is waiting for; `about` names that row to a screen reader. */
export function Chip(props: { label: string; about?: string; onPress: () => void; solid?: boolean; disabled?: boolean }) {
  return (
    <Button
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : undefined}
      onPress={props.onPress}
      disabled={props.disabled}
      android={props.solid ? RIPPLE_ON_BLUE : RIPPLE}
      class={`min-h-11 justify-center rounded-full px-4 disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-link ${props.solid ? "bg-primary active:bg-primary-deep" : "bg-muted active:bg-accent"}`}
    >
      <Text class={`text-[15px] font-medium ${props.solid ? "text-primary-foreground" : "text-foreground"}`}>{props.label}</Text>
    </Button>
  );
}

export function IconButton(props: { icon: IconName; label: string; onPress: () => void; tint?: string; size?: number; class?: string; disabled?: boolean }) {
  return (
    <Button
      accessibilityLabel={props.label}
      onPress={props.onPress}
      disabled={props.disabled}
      android={props.tint === "tint-white" ? RIPPLE_ON_BLUE : RIPPLE}
      class={`h-11 w-11 items-center justify-center rounded-full transition-transform duration-150 active:scale-95 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-link motion-reduce:active:scale-100 ${props.class ?? ""}`}
    >
      <Icon name={props.icon} size={props.size ?? 22} class={props.tint ?? "tint-foreground"} />
    </Button>
  );
}

/** A row that opens something: a title, what it is about, and the way in. */
export function Row(props: { title: string; detail?: string; onPress: () => void; testID?: string; class?: string }) {
  return (
    <Button
      testID={props.testID}
      onPress={props.onPress}
      android={RIPPLE}
      class={`min-h-16 flex-row items-center gap-3 px-4 py-3 active:bg-accent hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-link ${props.class ?? ""}`}
    >
      <View class="shrink flex-1">
        <Text class="text-base font-semibold leading-[22px] text-foreground">{props.title}</Text>
        <If when={props.detail}><Text class="text-sm leading-5 text-muted-foreground">{props.detail}</Text></If>
      </View>
      <Icon name="chevronRight" size={18} class="tint-muted-foreground" />
    </Button>
  );
}

export function Toggle(props: { on: boolean; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <Switch
      checked={props.on}
      disabled={props.disabled}
      accessibilityLabel={props.label}
      hitSlop={8}
      onChange={({ checked }) => { Haptics.selection(); props.onChange(checked); }}
      class="disabled:opacity-50"
      trackClass="h-[31px] w-[51px] rounded-full bg-accent p-0.5 transition-colors duration-200 checked:bg-primary"
      thumbClass="h-[27px] w-[27px] rounded-full bg-white shadow-sm transition-transform duration-200 checked:translate-x-5 motion-reduce:duration-0"
    />
  );
}

/** What a list says when it has nothing to show, and the way to try again. */
export function Blank(props: { text: string; onRetry?: () => void }) {
  return (
    <View class="items-center gap-4 px-6 py-16">
      <Text class="text-pretty text-center text-base leading-6 text-muted-foreground">{props.text}</Text>
      <If when={props.onRetry}>{(retry) => <Chip label={t("common.retry")} onPress={() => retry()()} />}</If>
    </View>
  );
}

/** The name of a list, or of a step inside it with the way back. */
export function Title(props: { text: string; onBack?: () => void; class?: string }) {
  return (
    <View class={`flex-row items-center ${props.onBack ? "pl-2" : "pl-6"} ${props.class ?? ""}`}>
      <If when={props.onBack}>{(back) => <IconButton icon="chevronLeft" label={t("common.back")} onPress={() => back()()} />}</If>
      <Text role="header" class="shrink flex-1 text-[22px] font-semibold leading-[30px] text-foreground">{props.text}</Text>
    </View>
  );
}

/** How much of the full height a half sheet takes at first. */
const HALF = 0.72;

/** A half sheet over the conversation, with one way on at its foot. */
export function Half(props: { open: boolean; title: string; onBack?: () => void; onClose: () => void; footer?: JSX.Element; children: JSX.Element }) {
  const tall = signal(false);
  // The panel is always as tall as its largest height, so at half its end is below the screen. On Android a drag on a list
  // makes the panel tall first; on iOS it only scrolls the list, whose last rows would stay out of reach. The keyboard makes it tall.
  const below = () => platform.os === "ios" && !tall() && !keyboardFrame().height ? (windowSize().height - safeArea().top) * (1 - HALF) : 0;
  return (
    <Sheet
      open={props.open}
      onOpenChange={({ open }) => { if (!open) props.onClose(); }}
      closeOnSwipe
      detents={[{ fraction: HALF }, "large"]}
      onDetentChange={({ detent }) => tall.set(detent === "large")}
      onClose={() => tall.set(false)}
      grabber
      grabberClass="items-center py-2"
      grabberContent={<View class="h-1 w-9 rounded-full bg-border" />}
      accessibilityLabel={props.title}
      popupClass="rounded-t-[32px] bg-card"
      backdropClass="bg-black/40"
      footer={props.footer}
      footerClass="bg-card px-6 pt-2 pb-[calc(env(safe-area-inset-bottom)+12px)]"
    >
      <View class="flex-row items-center pr-3">
        <Title class="shrink flex-1" text={props.title} onBack={props.onBack} />
        <IconButton icon="x" label={t("common.close")} onPress={props.onClose} />
      </View>
      <View class="flex-1" style={{ paddingBottom: below() }}>{props.children}</View>
    </Sheet>
  );
}
