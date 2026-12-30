import { batch, cleanup, createAnimatedValue, createMotion, effect, fontScale, Image, keyboardFrame, keymap, platform, safeArea, safeAreaInsets, Scroll, signal, Text, untracked, View, windowSize, type JSX } from "nsh";
import { Button as Press, Sheet } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import {
  Avatar, Button, Dialog, DialogContent, Empty, EmptyContent, EmptyDescription, EmptyHeader, Field as FormField, FieldDescription, FieldLabel, Input, InputGroup, InputGroupAddon, InputGroupButton, Kbd, Skeleton, Tooltip,
} from "nsh-ui";

import arrowLeft from "../assets/arrow-left.svg";
import arrowUpLeft from "../assets/arrow-up-left.svg";
import arrowUp from "../assets/arrow-up.svg";
import camera from "../assets/camera.svg";
import check from "../assets/check.svg";
import chevronDown from "../assets/chevron-down.svg";
import chevronLeft from "../assets/chevron-left.svg";
import chevronRight from "../assets/chevron-right.svg";
import clock from "../assets/clock.svg";
import eyesDone from "../assets/eyes-done.svg";
import eyesNeeds from "../assets/eyes-needs.svg";
import eyesPaused from "../assets/eyes-paused.svg";
import eyesProblem from "../assets/eyes-problem.svg";
import eyesWorking from "../assets/eyes-working.svg";
import fileText from "../assets/file-text.svg";
import folder from "../assets/folder.svg";
import globe from "../assets/globe.svg";
import image from "../assets/image.svg";
import loader from "../assets/loader-circle.svg";
import lock from "../assets/lock.svg";
import mail from "../assets/mail.svg";
import messageCircle from "../assets/message-circle.svg";
import mic from "../assets/mic.svg";
import paperclip from "../assets/paperclip.svg";
import plug from "../assets/plug.svg";
import plus from "../assets/plus.svg";
import retry from "../assets/rotate-cw.svg";
import search from "../assets/search.svg";
import send from "../assets/send.svg";
import squarePen from "../assets/square-pen.svg";
import stop from "../assets/stop.svg";
import userPlus from "../assets/user-plus.svg";
import x from "../assets/x.svg";

const ICONS = {
  arrowLeft, arrowUp, arrowUpLeft, camera, check, chevronDown, chevronLeft, chevronRight, clock, fileText, folder, globe, image, loader, lock, mail, messageCircle, mic, paperclip, plug, plus, retry, search, send, squarePen, stop,
  userPlus, x,
};
const EYES = { needs: eyesNeeds, working: eyesWorking, done: eyesDone, paused: eyesPaused, problem: eyesProblem };

export type IconName = keyof typeof ICONS;
export type Mood = keyof typeof EYES;

/** The desktop layout: the sidebar beside a page. */
export const wide = () => windowSize().width >= 960;

/**
 * A computer, whose parts are small and close together. A phone has room for a finger. Both follow the interaction design, and
 * the library's own controls know the difference by themselves.
 */
export const dense = () => platform.desktop;

/** An Android phone, where pages have a flat bar with an arrow, sheets reach the edges, and what starts something new stands over the list. */
export const android = () => platform.os === "android" && !wide();

/** Android's own answer to a touch, for light and dark surfaces alike and for Waka's blue. */
export const RIPPLE = { ripple: { color: "rgba(127,127,127,0.24)" } };
const RIPPLE_ON_BLUE = { ripple: { color: "rgba(255,255,255,0.24)" } };
const FOCUS = "focus-visible:ring-2 focus-visible:ring-link";

/** Every icon takes its color from a `tint-*` class. */
export function Icon(props: { name: IconName; size?: number; class: string }) {
  return <Image src={ICONS[props.name]} class={props.class} style={{ width: props.size ?? 20, height: props.size ?? 20 }} />;
}

/** Waka's eyes, drawn at 176 × 94 and scaled, so they stay sharp. They blink from one state to the next and look around at work. */
function Eyes(props: { mood: Mood; scale: number; tint?: string; blinkAt?: number }) {
  const shown = signal(props.mood);
  const lids = createMotion();
  const gaze = createMotion();
  const blink = () => void lids.play({ keyframes: { scaleY: [1, 0.08, 1] }, duration: 240, easing: "easeInOut" });
  effect(() => {
    const next = props.mood;
    if (next === untracked(shown)) return;
    blink();
    const swap = setTimeout(() => shown.set(next), 120);
    cleanup(() => clearTimeout(swap));
  });
  effect(() => {
    if (props.blinkAt === undefined) return;
    const timer = setTimeout(blink, props.blinkAt);
    cleanup(() => clearTimeout(timer));
  });
  effect(() => {
    if (shown() !== "working") return gaze.reset();
    void gaze.play({
      keyframes: { translateX: [{ value: 7, offset: 0 }, { value: 7, offset: 0.42 }, { value: -7, offset: 0.5 }, { value: -7, offset: 0.92 }, { value: 7, offset: 1 }] },
      duration: 2800, iterations: "infinite", easing: "easeInOut",
    });
  });
  return (
    <View accessibilityElementsHidden class="pointer-events-none h-[94px] w-44" style={{ scale: props.scale }}>
      <View style={{ transform: [...gaze.transform, ...lids.transform] }}>
        {/* They sit low and a little to the right in their drawing, lowest at work. */}
        <Image src={EYES[shown()]} class={props.tint} style={{ width: 176, height: 94, translate: shown() === "working" ? [0, -22] : [-4, -8] }} />
      </View>
    </View>
  );
}

/** Waka's mark: its eyes on a tile of its blue, or of the color that stands for a teammate. On blue, `paper` turns it around. It blinks once, `blinkAt` milliseconds after it appeared. */
export function Mark(props: { size: number; mood?: Mood; color?: string; paper?: boolean; round?: boolean; blinkAt?: number }) {
  return (
    <View
      class={`items-center justify-center ${props.color ? "dark:border dark:border-border" : props.paper ? "bg-white" : "bg-primary"}`}
      style={{ width: props.size, height: props.size, borderRadius: props.round ? props.size / 2 : props.size * 0.27, backgroundColor: props.color }}
    >
      <Eyes mood={props.mood ?? "done"} blinkAt={props.blinkAt} scale={props.size / 215} tint={props.paper ? "tint-[#1029d6]" : undefined} />
    </View>
  );
}

/** A white tile for a logo or an icon, as on a phone's home screen. */
export function Tile(props: { size: number; class?: string; children: JSX.Element }) {
  return (
    <View accessibilityElementsHidden class={`items-center justify-center overflow-hidden ${props.class ?? "border border-border bg-white"}`} style={{ width: props.size, height: props.size, borderRadius: props.size * 0.27 }}>
      {props.children}
    </View>
  );
}

/** The colors that tell people without a picture apart. White is easy to read on each. */
const PEOPLE = ["#1e6f41", "#c2410c", "#3d3d3d", "#0f7a53", "#1f6fa8", "#895300"];
const colorOf = (name: string) => PEOPLE[Array.from(name).reduce((sum, letter) => (sum * 31 + letter.codePointAt(0)!) % 9973, 7) % PEOPLE.length];

/**
 * A person's picture or initials. The initials fill it, so they keep their size when the person reads larger text. Circles have a color
 * of their own for everyone. A computer has only these, with one letter.
 */
export function Face(props: { name: string; image?: string | null; size: number; round?: boolean; class?: string }) {
  const round = () => props.round || dense();
  const letters = () => `font-semibold text-[${(props.size >= 40 ? 15 : 12) / fontScale()}px]`;
  return (
    <Avatar
      src={props.image}
      name={props.name}
      class={props.class}
      style={{ width: props.size, height: props.size, borderRadius: round() ? props.size / 2 : props.size * 0.29, overflow: "hidden" }}
      fallback={dense() ? <Text class={`${letters()} text-white`}>{(Array.from(props.name.trim())[0] ?? "?").toLocaleUpperCase()}</Text> : undefined}
      fallbackStyle={round() ? { backgroundColor: colorOf(props.name) } : undefined}
      fallbackClass={`items-center justify-center ${letters()} ${dense() ? "" : round() ? "text-white" : "bg-pale text-foreground"}`}
    />
  );
}

const LOOKS = {
  /** Something that cannot be taken back. */
  danger: { variant: "destructive", class: "", label: "" },
  /** The one way on. */
  solid: { variant: "default", class: "", label: "" },
  /** The other way on. */
  pale: { variant: "secondary", class: "bg-pale hover:bg-pale/80 active:bg-pale/80 disabled:bg-pale", label: "text-link" },
  /** An answer that changes nothing. */
  quiet: { variant: "outline", class: "", label: "" },
  /** The way past. */
  plain: { variant: "ghost", class: "", label: "text-link" },
} as const;

/** A button of a page or a sheet: as wide as a phone's page, and as its words on a computer. `small` ones stand side by side in a conversation. */
export function Cta(props: { label: string; onPress: () => void; look?: keyof typeof LOOKS; small?: boolean; class?: string; disabled?: boolean; busy?: boolean }) {
  const look = () => LOOKS[props.look ?? "solid"];
  const size = () => dense() ? "" : props.small ? "h-auto min-h-12 rounded-[15px] px-5 py-2" : props.look === "plain" ? "h-auto min-h-11 rounded-[18px] px-5 py-2" : "h-auto min-h-14 rounded-[18px] px-5 py-2";
  const words = () => dense() ? "" : `shrink whitespace-normal text-center font-semibold ${props.small || props.look === "plain" ? "text-base" : "text-[17px]"}`;
  return (
    <Button
      variant={look().variant}
      size={dense() && props.small ? "sm" : "md"}
      disabled={props.disabled}
      loading={props.busy}
      onPress={() => props.onPress()}
      class={`${size()} ${look().class} ${props.class ?? ""}`}
      labelClass={`${words()} ${look().label}`}
    >
      {props.label}
    </Button>
  );
}

/** The least height of what a finger presses, as each system asks for it. */
const finger = () => android() ? "min-h-12" : "min-h-11";

/** A small action of a row. `solid` marks the one a row is waiting for; `about` names that row to a screen reader. */
export function Chip(props: { label: string; about?: string; onPress: () => void; solid?: boolean; disabled?: boolean; busy?: boolean }) {
  const look = () => props.solid ? LOOKS.solid : dense() ? LOOKS.quiet : LOOKS.pale;
  return (
    <Button
      variant={look().variant}
      size="sm"
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : undefined}
      disabled={props.disabled}
      loading={props.busy}
      onPress={() => props.onPress()}
      class={`${look().class} ${dense() ? "" : `h-auto ${finger()} max-w-full rounded-[14px] py-1.5`}`}
      labelClass={`${look().label} ${dense() ? "" : "shrink whitespace-normal text-center text-[15px] font-semibold"}`}
    >
      {props.label}
    </Button>
  );
}

/** An action in blue words, beside what it changes. */
export function TextButton(props: { label: string; about?: string; onPress: () => void; disabled?: boolean }) {
  return (
    <Button
      variant="link"
      size="sm"
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : undefined}
      disabled={props.disabled}
      onPress={() => props.onPress()}
      hitSlop={dense() ? undefined : android() ? 14 : 12}
      class="h-auto px-0"
      labelClass={dense() ? "text-[13px]" : "text-[15px] font-semibold"}
    >
      {props.label}
    </Button>
  );
}

/** Something to ask Waka for, which a press begins. */
export const Idea = (props: { text: string; onPress: () => void }) => (
  <Press onPress={props.onPress} android={RIPPLE} class={`justify-center border bg-card active:bg-muted hover:bg-row-hover ${dense() ? "min-h-8 rounded-md border-border px-3" : "min-h-11 rounded-[18px] border-pale px-4"} ${FOCUS}`}>
    <Text class={dense() ? "text-[13px] font-medium text-foreground" : "text-[15px] font-semibold text-link"}>{props.text}</Text>
  </Press>
);

/** A button with only an icon. `label` is its name, which a computer also shows beside the pointer, with the `keys` that do the same. */
export function IconButton(props: { testID?: string; icon: IconName; label: string; keys?: string; onPress: () => void; tint?: string; size?: number; class?: string; disabled?: boolean }) {
  return (
    <Button
      testID={props.testID}
      variant="ghost"
      iconOnly
      size="sm"
      accessibilityLabel={props.label}
      tooltip={platform.desktop ? <Tooltip>{props.label}<If when={props.keys}>{(keys) => <Kbd>{keymap.label(keys())}</Kbd>}</If></Tooltip> : undefined}
      disabled={props.disabled}
      onPress={() => props.onPress()}
      class={`${dense() ? "h-8 w-8" : android() ? "h-12 w-12 rounded-full" : "h-11 w-11 rounded-full"} ${props.class ?? ""}`}
    >
      <Icon name={props.icon} size={props.size ? dense() ? Math.min(props.size, 18) : props.size : dense() ? 18 : 22} class={props.tint ?? "tint-foreground"} />
    </Button>
  );
}

/** What stands over a conversation or a list: round, white, and outlined. */
export const FLOATS = "border border-border bg-card hover:bg-row-hover active:bg-muted";
/** The same at the top of a page, where Android has a bar for it. */
export const barItem = () => android() ? "active:opacity-60" : FLOATS;

/** The way back from a page that floats its controls. */
export function RoundBack(props: { onPress: () => void }) {
  return <IconButton icon={android() ? "arrowLeft" : "chevronLeft"} label={t("common.back")} onPress={props.onPress} size={24} class={android() ? "-ml-1.5" : dense() ? "" : `h-[46px] w-[46px] ${FLOATS}`} />;
}

/** The box of a menu that opens at its button, and one of its rows. In the dark a phone's is lighter than a page and than a chat, because its shadow does not show there. */
export const menuBox = () => dense() ? "min-w-48 rounded-lg border border-border bg-popover p-1 shadow-lg shadow-black/10" : android() ? "min-w-[230px] rounded-lg bg-popover py-2.5 shadow-lg shadow-black/25 dark:bg-accent" : "min-w-60 rounded-[24px] border border-border bg-popover p-2 shadow-xl shadow-black/15 dark:border-input dark:bg-accent";
export const menuRow = () => `flex-row items-center focus:bg-muted active:bg-muted ${dense() ? "min-h-8 gap-2 rounded-sm px-2" : `min-h-12 gap-3 px-3 dark:focus:bg-input dark:active:bg-input ${android() ? "" : "rounded-2xl"}`}`;

/** A row that opens something: a title, what it is about, and the way in. */
export function Row(props: { title: string; detail?: string; onPress: () => void; lead?: JSX.Element; testID?: string; class?: string }) {
  return (
    <Press testID={props.testID} onPress={props.onPress} android={RIPPLE} class={`flex-row items-center px-4 active:bg-muted hover:bg-row-hover ${dense() ? "min-h-[60px] gap-3 py-3" : "min-h-[66px] gap-3.5 py-2.5"} ${FOCUS} ${props.class ?? ""}`}>
      {props.lead}
      <View class="shrink flex-1">
        <Text class={dense() ? "text-sm font-medium text-foreground" : "text-base font-semibold leading-[22px] text-foreground"}>{props.title}</Text>
        <If when={props.detail}><Text class={dense() ? "text-[13px] leading-[18px] text-muted-foreground" : "text-sm leading-5 text-muted-foreground"}>{props.detail}</Text></If>
      </View>
      <Icon name="chevronRight" size={dense() ? 16 : 18} class="tint-muted-foreground" />
    </Press>
  );
}

/** A white box of rows. */
export function Card(props: { class?: string; testID?: string; children: JSX.Element }) {
  return <View testID={props.testID} class={`overflow-hidden border border-border bg-card ${dense() ? "rounded-xl" : "rounded-[20px]"} ${props.class ?? ""}`}>{props.children}</View>;
}

/** The line between two rows. */
export const divided = (index: number) => index ? "border-t border-divider" : "";

/** The look of a tick box, for `Checkbox`. */
export const tickBox = `${platform.desktop ? "h-[18px] w-[18px] rounded-xs border" : "h-6 w-6 rounded-[7px] border-2"} items-center justify-center border-muted-foreground/60 checked:border-primary checked:bg-primary indeterminate:border-primary indeterminate:bg-primary`;

/** A field to search what a page or a sheet lists. On a phone, where deleting takes many presses, it can be emptied at once. */
export function SearchField(props: { label: string; value: string; onChange: (value: string) => void; testID?: string; class?: string }) {
  return (
    <InputGroup class={dense() ? props.class : `h-11 rounded-[14px] ${props.class ?? ""}`}>
      <InputGroupAddon><Icon name="search" size={dense() ? 16 : 20} class="tint-muted-foreground" /></InputGroupAddon>
      <Input
        testID={props.testID}
        accessibilityLabel={props.label}
        placeholder={props.label}
        autoCapitalize="none"
        autoCorrect={false}
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
      />
      <If when={!dense() && props.value}>
        <InputGroupAddon align="inlineEnd"><InputGroupButton iconOnly icon="x" accessibilityLabel={t("common.clear")} onPress={() => props.onChange("")} /></InputGroupAddon>
      </If>
    </InputGroup>
  );
}

export function Field(props: { label: string; value: string; onChange: (value: string) => void; note?: string | null; secret?: boolean; disabled?: boolean; placeholder?: string; onSubmit?: () => void }) {
  return (
    <FormField disabled={props.disabled}>
      <FieldLabel>{props.label}</FieldLabel>
      <Input
        accessibilityLabel={props.label}
        placeholder={props.placeholder}
        masked={props.secret}
        autoCapitalize="none"
        autoCorrect={false}
        autoComplete="off"
        value={props.value}
        onChange={({ value }) => props.onChange(value)}
        onSubmit={() => props.onSubmit?.()}
        class={dense() ? "" : "h-[50px] rounded-[14px] px-4"}
      />
      <If when={props.note}>{(text) => <FieldDescription>{text()}</FieldDescription>}</If>
    </FormField>
  );
}

/** Says that the device has no network, where nothing else can be shown. `children` is the way to try again. */
export function NoInternet(props: { onBlue?: boolean; children: JSX.Element }) {
  return (
    <View testID="no-internet" class="items-center gap-1.5">
      <Text role="header" class={`text-center text-[22px] font-bold leading-7 ${props.onBlue ? "text-white" : "text-foreground"}`}>{t("offline.title")}</Text>
      <Text class={`text-pretty pb-4 text-center text-base leading-6 ${props.onBlue ? "text-white/80" : "text-muted-foreground"}`}>{t("offline.about")}</Text>
      {props.children}
    </View>
  );
}

/** What a list says when it has nothing to show, and the way to try again. */
export function Blank(props: { text: string; title?: string; onRetry?: () => void }) {
  return (
    <Empty class="flex-none py-16">
      <EmptyHeader>
        <If when={props.title}>{(title) => <Text role="header" class="text-center text-[15px] font-semibold text-foreground">{title()}</Text>}</If>
        <EmptyDescription class={dense() ? "" : "text-base leading-6"}>{props.text}</EmptyDescription>
      </EmptyHeader>
      <If when={props.onRetry}>{(retry) => <EmptyContent><Chip label={t("common.retry")} onPress={() => retry()()} /></EmptyContent>}</If>
    </Empty>
  );
}

/** Where rows will be, while the server answers. */
export function Waiting(props: { class?: string }) {
  return (
    <View accessibilityElementsHidden class={`gap-5 ${props.class ?? "py-4"}`}>
      <Each of={[160, 224, 128]}>
        {(width) => <View class="flex-row items-center gap-3"><Skeleton class={dense() ? "h-9 w-9 rounded-lg" : "h-10 w-10 rounded-[11px]"} /><View class="gap-2"><Skeleton class="h-3.5 rounded-full" style={{ width: width() }} /><Skeleton class="h-3 rounded-full" style={{ width: width() * 0.6 }} /></View></View>}
      </Each>
    </View>
  );
}

/** A newer version waits for a restart. The bar that says so takes the top of the window. */
export const updateReady = signal(false);

/**
 * The top of a computer's window: its own buttons, and beside them the bar of an open conversation. Messages scroll under that
 * bar and not under the edge of the window.
 */
export const TOP = 48;
/** How many conversations have their bar there, two of them while one takes the other's place. The bar moves the window itself. */
export const barred = signal(0);

/** The window's own buttons stand over the page beside the sidebar, as those of Windows do. macOS has them over the sidebar. */
export const buttonsOverPage = () => wide() && titleBar().right > 0 && !updateReady();

/**
 * How far a page's first line keeps from the top of the window. Pages measure from the window's own safe area: while iOS
 * moves a page in, that page's insets are zero for a moment, and a conversation would then miss its end. A window has no title
 * bar. In a narrow one its own buttons stand over the page.
 */
export const topSpace = () => buttonsOverPage() ? 8 : wide() ? 24 : updateReady() ? 8 : Math.max(safeArea().top, platform.desktop ? titleBar().height : 0) + 8;

/** The least time that the sign of a pull stays, so that the person sees something was done. */
const PULL_MS = 600;
const MISSED_MS = 4_000;
/** How far an iPhone's page is pulled before it reads again, and the room for the sign of that. */
const PULL = 60;

/**
 * Reads a phone's page again when the person pulls it down. What it shows stays when the server does not answer. `missed` is whether
 * that happened to a page that shows something, which says so for a moment. An empty one says it by itself.
 *
 * On an iPhone the client draws the sign (`PullSign`). The system's own holds an animation that never plays, and every step of a test
 * on iOS would wait 2 seconds or more for its end.
 */
export function createPull(read: () => Promise<unknown>, missed: () => boolean) {
  const busy = signal(false);
  const note = signal(false);
  const draws = !dense() && !android();
  const pulled = draws ? createAnimatedValue(0) : undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  cleanup(() => { closed = true; clearTimeout(timer); });
  async function start() {
    if (busy()) return;
    clearTimeout(timer);
    if (draws) Haptics.impact("light");
    batch(() => { busy.set(true); note.set(false); });
    await Promise.all([read().catch(() => {}), new Promise((resolve) => { setTimeout(resolve, PULL_MS); })]);
    if (closed) return;
    batch(() => { busy.set(false); note.set(missed()); });
    if (note()) timer = setTimeout(() => note.set(false), MISSED_MS);
  }
  return { busy, note, pulled, sign: draws ? { height: PULL } : undefined, start: dense() ? undefined : () => void start() };
}
export type Pull = ReturnType<typeof createPull>;

const arc = () => <Icon name="loader" size={22} class="tint-muted-foreground" />;

/** Stands before the scroll view of an iPhone's page. It shows in the room that the pull opens over the content, and turns until the answer is there. */
export const PullSign = (props: { pull: Pull }) => (
  <If when={props.pull.pulled}>
    {(pulled) => (
      <View class="h-0">
        <View accessibilityElementsHidden class="pointer-events-none absolute inset-x-0 top-0 items-center justify-center" style={{ height: PULL }}>
          <If
            when={props.pull.busy()}
            else={
              <View style={{ opacity: pulled().interpolate({ inputRange: [PULL / 3, PULL], outputRange: [0, 1] }), transform: [{ rotate: pulled().interpolate({ inputRange: [0, PULL], outputRange: ["0deg", "360deg"] }) }] }}>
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

/** Says over the foot of a page, or `above` what stands there, that a pull brought nothing new. */
export const PullNote = (props: { pull: Pull; above?: number }) => (
  <If when={props.pull.note()}>
    <View class="pointer-events-none absolute inset-x-0 items-center px-5" style={{ bottom: props.above ?? Math.max(safeArea().bottom, 16) + 8 }}>
      <View class="max-w-full rounded-full border border-border bg-popover px-4 py-2.5 shadow-lg shadow-black/10"><Text role="alert" class="text-center text-[15px] leading-5 text-foreground">{t("common.pull_failed")}</Text></View>
    </View>
  </If>
);

/** Where a page came from, and the way there. */
export type Back = { label: string; onPress: () => void };

export function BackLink(props: { back: Back }) {
  return (
    <Press accessibilityLabel={props.back.label} onPress={() => props.back.onPress()} class={`shrink flex-row items-center self-start rounded-md active:opacity-60 ${dense() ? "min-h-8 gap-1.5 pr-1" : `gap-1 pr-2 ${android() ? "min-h-12 min-w-12 pl-1" : "min-h-11 min-w-11 pl-0.5"}`} ${FOCUS}`}>
      <If when={android() || dense()} else={<Icon name="chevronLeft" size={22} class="tint-link" />}><Icon name="arrowLeft" size={dense() ? 16 : 24} class={dense() ? "tint-muted-foreground" : "tint-foreground"} /></If>
      <If when={!android()}><Text class={dense() ? "shrink text-sm text-muted-foreground hover:text-foreground" : "shrink text-base text-link"}>{props.back.label}</Text></If>
    </Press>
  );
}

/** The name of a page with what can be done there at its right, and under it one line about it. */
export function PageHeader(props: { title: string; note?: string; children?: JSX.Element }) {
  return (
    <View class="gap-1.5">
      <View class="flex-row flex-wrap items-center gap-2">
        <Text role="header" class={`shrink flex-1 text-pretty text-foreground ${dense() ? "text-[26px] font-semibold leading-8" : "text-[30px] font-bold leading-9"}`}>{props.title}</Text>
        {props.children}
      </View>
      <If when={props.note}><Text class={`text-pretty text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{props.note}</Text></If>
    </View>
  );
}

/** The name of a part of a page, over its panel. */
export const SectionTitle = (props: { text: string; children?: JSX.Element }) => (
  <View class="flex-row items-center gap-2 pb-3 pt-8">
    <Text role="header" class={`shrink flex-1 text-foreground ${dense() ? "text-lg font-semibold leading-[26px]" : "text-[19px] font-bold leading-6"}`}>{props.text}</Text>
    {props.children}
  </View>
);

/**
 * A page: the way back, its name, what it holds, and at its foot the way on. In a wide window it has the width of the console's
 * pages, and `narrow` that of a form, or of a page about one thing or one table. `actions` stand at the right of the name.
 * `pull` reads what it lists again.
 */
export function Page(props: { back?: Back | null; title?: string; note?: string; actions?: JSX.Element; foot?: JSX.Element; narrow?: boolean | "table"; pull?: Pull; testID?: string; children: JSX.Element }) {
  const width = () => props.narrow === true ? "max-w-[440px]" : !dense() ? "max-w-[760px]" : props.narrow ? "max-w-[936px]" : "max-w-[1016px]";
  return (
    <View testID={props.testID} class="flex-1 bg-background pb-[env(keyboard-inset-height)]" style={{ paddingTop: topSpace() }}>
      <If when={props.back}>
        {(back) => <View class={`w-full self-center ${dense() ? "px-5" : "px-4"} ${width()}`}><BackLink back={back()} /></View>}
      </If>
      <If when={props.pull}>{(pull) => <PullSign pull={pull()} />}</If>
      <Scroll class="flex-1" contentClass={dense() ? "pb-12" : "pb-6"} keyboardShouldPersistTaps="handled" refreshing={props.pull?.busy()} onRefresh={props.pull?.start} pullValue={props.pull?.pulled} refreshIndicator={props.pull?.sign}>
        <View class={`w-full self-center px-5 ${dense() && wide() && !props.back ? "pt-6" : "pt-2"} ${width()}`}>
          <If when={props.title}>{(title) => <PageHeader title={title()} note={props.note}>{props.actions}</PageHeader>}</If>
          {props.children}
        </View>
      </Scroll>
      <If when={props.foot}>
        <View class={`w-full gap-2 self-center px-5 pt-3 ${width()}`} style={{ paddingBottom: Math.max(safeArea().bottom, 16) + (wide() || android() ? 16 : 0) }}>{props.foot}</View>
      </If>
      <If when={props.pull}>{(pull) => <PullNote pull={pull()} />}</If>
    </View>
  );
}

/** How far a sheet floats from the edges of the screen, and the least room under its last button. */
const FLOAT = 8;
const FOOT = 16;

/**
 * Runs `act` each time a panel opens. What `act` reads does not run it again, or news from the server would undo what the person
 * has chosen or written there.
 */
export function onOpening(open: () => boolean, act: () => void) {
  effect(() => { if (open()) untracked(act); });
}

/**
 * One question over a page: a floating sheet on a phone, and a dialog in a wide window. On Android the sheet reaches the edges and
 * has a handle instead of a cross. nsh lifts a sheet with the keyboard, all but the safe area.
 */
export function Panel(props: { open: boolean; title: string; note?: string; size?: "wide" | number; onBack?: () => void; onClose: () => void; children: JSX.Element }) {
  const insets = safeAreaInsets();
  const typing = () => keyboardFrame().height > 0;
  const foot = () => android() ? insets().bottom + FOOT : wide() || typing() ? FOOT : Math.max(FOOT, insets().bottom - FLOAT);
  const inside = () => (
    <View class={`w-full overflow-hidden bg-card ${dense() ? "rounded-2xl" : wide() ? "rounded-[28px]" : android() ? "rounded-t-[28px]" : "rounded-[36px]"}`} style={{ paddingBottom: foot() }}>
      <View class={`flex-row items-start gap-2 pr-4 ${android() ? "pt-[26px]" : "pt-4"} ${props.onBack ? "pl-3" : dense() ? "pl-5" : "pl-6"}`}>
        <If when={props.onBack}>{(back) => <IconButton icon={android() ? "arrowLeft" : "chevronLeft"} label={t("common.back")} onPress={() => back()()} />}</If>
        <View class={`shrink flex-1 ${dense() ? "pt-1" : "pt-2"}`}>
          <Text role="header" class={`text-pretty text-foreground ${dense() ? "text-lg font-semibold leading-[26px]" : "text-[21px] font-bold leading-7"}`}>{props.title}</Text>
          <If when={props.note}><Text class={`pt-1 text-pretty text-muted-foreground ${dense() ? "text-[13px] leading-[18px]" : "text-[15px] leading-[22px]"}`}>{props.note}</Text></If>
        </View>
        <If when={!android()}><IconButton icon="x" label={t("common.close")} onPress={props.onClose} class={dense() ? "" : "bg-muted hover:bg-accent active:bg-accent"} tint={dense() ? "tint-muted-foreground" : undefined} /></If>
      </View>
      <If when={android()}>
        <Press accessibilityLabel={t("common.close")} onPress={props.onClose} hitSlop={{ bottom: 18 }} class="absolute top-0 h-[30px] w-16 items-center justify-center self-center"><View class="h-1 w-8 rounded-full bg-muted-foreground/40" /></Press>
      </If>
      {props.children}
    </View>
  );
  return (
    <If
      when={wide()}
      else={
        <Sheet
          open={props.open}
          onOpenChange={({ open }) => { if (!open) props.onClose(); }}
          closeOnSwipe
          accessibilityLabel={props.title}
          popupStyle={android() ? undefined : { paddingHorizontal: FLOAT, paddingBottom: FLOAT + (typing() ? insets().bottom : 0) }}
          backdropClass="bg-black/40"
        >
          {inside()}
        </Sheet>
      }
    >
      <Dialog open={props.open} onOpenChange={({ open }) => { if (!open) props.onClose(); }} accessibilityLabel={props.title}>
        <DialogContent closeButton={false} class="gap-0 border-0 p-0" style={{ maxWidth: props.size === "wide" ? 640 : props.size ?? 512 }}>{inside()}</DialogContent>
      </Dialog>
    </If>
  );
}

/** How tall the list of a sheet may get, so that its head and foot stay on the screen. */
export const panelHeight = () => Math.max(160, (windowSize().height - keyboardFrame().height) * (wide() ? 0.5 : 0.56));

/** One way on from a sheet. `solid` marks the likely one, and `danger` one that takes something away. `action` says what a press does when the title does not. */
export function Option(props: { title: string; detail?: string; action?: string; look?: "solid" | "danger"; lead?: JSX.Element; disabled?: boolean; onPress: () => void }) {
  const solid = () => props.look === "solid";
  return (
    <Press
      onPress={props.onPress}
      disabled={props.disabled}
      android={solid() ? RIPPLE_ON_BLUE : RIPPLE}
      class={`flex-row items-center px-4 py-2.5 disabled:opacity-50 ${dense() ? "min-h-[52px] gap-3 rounded-lg" : "min-h-16 gap-3.5 rounded-[18px]"} ${FOCUS} ${solid() ? "bg-primary active:bg-primary-deep" : "bg-muted active:bg-accent hover:bg-accent/70"}`}
    >
      {props.lead}
      <View class="shrink flex-1">
        <Text class={`${dense() ? "text-sm font-medium" : "text-base font-semibold leading-[22px]"} ${solid() ? "text-primary-foreground" : props.look === "danger" ? "text-destructive" : "text-foreground"}`}>{props.title}</Text>
        <If when={props.detail}><Text class={`${dense() ? "text-[13px] leading-[18px]" : "text-sm leading-5"} ${solid() ? "text-primary-foreground/80" : "text-muted-foreground"}`}>{props.detail}</Text></If>
      </View>
      <If when={props.action}><Text class={dense() ? "text-[13px] font-medium text-link" : "text-[15px] font-semibold text-link"}>{props.action}</Text></If>
    </Press>
  );
}

/** The options of a sheet, one under another. */
export const Options = (props: { children: JSX.Element }) => <View class={dense() ? "gap-2 px-5 pt-4" : "gap-2.5 px-4 pt-4"}>{props.children}</View>;

/** What went wrong, where the person looks for the way on. */
export const Trouble = (props: { text: string | null | undefined | false; class?: string }) => (
  <If when={props.text}>{(text) => <Text role="alert" class={`text-pretty ${dense() ? "text-[13px] leading-[18px]" : "text-[15px] leading-[22px]"} text-destructive ${props.class ?? ""}`}>{text()}</Text>}</If>
);
