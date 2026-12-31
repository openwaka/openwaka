import { cleanup, createMotion, effect, fontScale, Image, inputModality, keyboardFrame, keymap, platform, safeArea, safeAreaInsets, Scroll, signal, Text, untracked, View, windowSize, type JSX, type ViewRef } from "nsh";
import { Button as Press, Sheet } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";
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
import type { Pull } from "./pull";

const ICONS = {
  arrowLeft, arrowUp, arrowUpLeft, camera, check, chevronDown, chevronLeft, chevronRight, clock, fileText, folder, globe, image, loader, lock, mail, messageCircle, mic, paperclip, plug, plus, retry, search, send, squarePen, stop,
  userPlus, x,
};
const EYES = { needs: eyesNeeds, working: eyesWorking, done: eyesDone, paused: eyesPaused, problem: eyesProblem };

export type IconName = keyof typeof ICONS;
export type Mood = keyof typeof EYES;

/** The sidebar beside a page. A computer always has it, however narrow its window, and a tablet once there is room for both. */
export const wide = () => platform.desktop || windowSize().width >= 960;

/**
 * A computer, whose parts are small and close together. A phone has room for a finger. Both follow the interaction design, and
 * the library's own controls know the difference by themselves.
 */
export const dense = () => platform.desktop;

const measured = signal(0);
/** How much width a page has: the window, less the sidebar beside it. */
export const pageWidth = () => measured() || windowSize().width;

/** An Android phone, where pages have a flat bar with an arrow, sheets reach the edges, and what starts something new stands over the list. */
export const android = () => platform.os === "android" && !wide();

/** Android's own answer to a touch, for light and dark surfaces alike and for Setall's blue. */
export const RIPPLE = { ripple: { color: "rgba(127,127,127,0.24)" } };
const RIPPLE_ON_BLUE = { ripple: { color: "rgba(255,255,255,0.24)" } };
const FOCUS = "focus-visible:ring-2 focus-visible:ring-link";
/** The same for a row of a card, whose edge would cut off a ring around the row. */
export const FOCUS_IN = `${FOCUS} focus-visible:ring-inset focus-visible:rounded-lg`;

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

/** A tile for a logo or an icon, as on a phone's home screen: white, a little less so in the dark, and on a computer grey there. */
export function Tile(props: { size: number; class?: string; children: JSX.Element }) {
  return (
    <View accessibilityElementsHidden class={`items-center justify-center overflow-hidden ${props.class ?? `border border-border bg-white ${dense() ? "dark:bg-muted" : "dark:border-transparent dark:bg-[#e8e8ea]"}`}`} style={{ width: props.size, height: props.size, borderRadius: props.size * 0.27 }}>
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
  /** The way to something that takes away, which asks first. */
  away: { variant: "outline", class: "", label: "text-destructive" },
  /** The way past. */
  plain: { variant: "ghost", class: "", label: "text-link" },
} as const;

/** What keeps a computer's button as wide as it was while it works, and once it has copied: a spinner or a tick stands over its hidden words. */
const stamped = (stamp: boolean | undefined, padding: string) => stamp && dense() ? { box: padding, icon: "absolute", words: "opacity-0" } : { box: "", icon: undefined, words: "" };
/** A phone has the room to say it. */
const copiedLabel = (label: string, copied: boolean | undefined) => copied && !dense() ? t("common.copied") : label;

/** A button of a page or a sheet: as wide as a phone's page, and as its words on a computer. `small` ones stand side by side in a conversation. `copied` confirms what it has copied. */
export function Cta(props: { label: string; onPress: () => void; look?: keyof typeof LOOKS; small?: boolean; class?: string; disabled?: boolean; busy?: boolean; copied?: boolean }) {
  const look = () => LOOKS[props.look ?? "solid"];
  const size = () => dense() ? "" : props.small ? "h-auto min-h-12 rounded-[15px] px-5 py-2" : props.look === "plain" ? "h-auto min-h-11 rounded-[18px] px-5 py-2" : "h-auto min-h-14 rounded-[18px] px-5 py-2";
  const words = () => dense() ? "" : `shrink whitespace-normal text-center font-semibold ${props.small || props.look === "plain" ? "text-base" : "text-[17px]"}`;
  const stamp = () => stamped(props.busy || props.copied, props.small ? "px-3" : "px-4");
  return (
    <Button
      variant={look().variant}
      size={dense() && props.small ? "sm" : "md"}
      accessibilityLabel={props.copied ? t("common.copied") : undefined}
      icon={props.copied && dense() ? "check" : undefined}
      disabled={props.disabled}
      loading={props.busy}
      onPress={() => props.onPress()}
      class={`${size()} ${look().class} ${stamp().box} ${props.class ?? ""}`}
      iconClass={stamp().icon}
      labelClass={`${words()} ${look().label} ${stamp().words}`}
    >
      {copiedLabel(props.label, props.copied)}
    </Button>
  );
}

/** The least height of what a finger presses, as each system asks for it. */
const finger = () => android() ? "min-h-12" : "min-h-11";

/** A small action of a row. `solid` marks the one a row is waiting for; `about` names that row to a screen reader. `copied` confirms what it has copied. */
export function Chip(props: { label: string; about?: string; onPress: () => void; solid?: boolean; disabled?: boolean; busy?: boolean; copied?: boolean }) {
  const look = () => props.solid ? LOOKS.solid : dense() ? LOOKS.quiet : LOOKS.pale;
  const stamp = () => stamped(props.busy || props.copied, "px-3");
  return (
    <Button
      variant={look().variant}
      size="sm"
      accessibilityLabel={props.copied ? t("common.copied") : props.about ? `${props.label} ${props.about}` : undefined}
      icon={props.copied && dense() ? "check" : undefined}
      disabled={props.disabled}
      loading={props.busy}
      onPress={() => props.onPress()}
      class={`${look().class} ${stamp().box} ${dense() ? "" : `h-auto ${finger()} max-w-full rounded-[14px] py-1.5`}`}
      iconClass={stamp().icon}
      labelClass={`${look().label} ${stamp().words} ${dense() ? "" : "shrink whitespace-normal text-center text-[15px] font-semibold"}`}
    >
      {copiedLabel(props.label, props.copied)}
    </Button>
  );
}

/** An action in blue words, beside what it changes. */
export function TextButton(props: { label: string; about?: string; onPress: () => void; disabled?: boolean; busy?: boolean }) {
  return (
    <Button
      variant="link"
      size="sm"
      accessibilityLabel={props.about ? `${props.label} ${props.about}` : undefined}
      disabled={props.disabled}
      loading={props.busy}
      onPress={() => props.onPress()}
      hitSlop={dense() ? undefined : android() ? 14 : 12}
      class="h-auto px-0"
      labelClass={dense() ? "text-[13px]" : "text-[15px] font-semibold"}
    >
      {props.label}
    </Button>
  );
}

/** Something to ask Setall for, which a press begins. */
export const Idea = (props: { text: string; onPress: () => void }) => (
  <Press onPress={props.onPress} android={RIPPLE} class={`justify-center border bg-card active:bg-muted hover:bg-row-hover ${dense() ? "min-h-8 rounded-md border-border px-3" : "min-h-11 rounded-[18px] border-pale px-4"} ${FOCUS}`}>
    <Text class={dense() ? "text-[13px] font-medium text-foreground" : "text-[15px] font-semibold text-link"}>{props.text}</Text>
  </Press>
);

/** A button with only an icon. `label` is its name, which a computer also shows beside the pointer, with the `keys` that do the same. `below` is for one at the top of the window, over which there is no room for that, and says how the hint lines up with it: at the window's right it must `end` where the button does. */
export function IconButton(props: { testID?: string; ref?: (button: ViewRef) => void; icon: IconName; label: string; keys?: string; below?: "center" | "end"; onPress: () => void; tint?: string; size?: number; class?: string; disabled?: boolean }) {
  return (
    <Button
      ref={(button) => props.ref?.(button)}
      testID={props.testID}
      variant="ghost"
      iconOnly
      size="sm"
      accessibilityLabel={props.label}
      tooltip={platform.desktop ? <Tooltip testID="hint" placement={props.below ? "bottom" : "top"} align={props.below ?? "center"}>{props.label}<If when={props.keys}>{(keys) => <Kbd>{keymap.label(keys())}</Kbd>}</If></Tooltip> : undefined}
      disabled={props.disabled}
      onPress={() => props.onPress()}
      class={`${dense() ? "h-8 w-8" : android() ? "h-12 w-12 rounded-full" : "h-11 w-11 rounded-full"} ${props.class ?? ""}`}
    >
      <Icon name={props.icon} size={props.size ? dense() ? Math.min(props.size, 18) : props.size : dense() ? 18 : 22} class={props.tint ?? "tint-foreground"} />
    </Button>
  );
}

/** A button within a row that lights up as a whole: it has no ground of its own until the pointer is on it. */
export const WITHIN = "hover:bg-foreground/10 active:bg-foreground/15 aria-expanded:bg-foreground/10";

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
    <Press testID={props.testID} onPress={props.onPress} android={RIPPLE} class={`flex-row items-center px-4 active:bg-muted hover:bg-row-hover ${dense() ? "min-h-16 gap-3 py-2.5" : "min-h-[66px] gap-3.5 py-2.5"} ${FOCUS_IN} ${props.class ?? ""}`}>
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

/** How tall the rows of a computer's list are: with two lines of words, and with labels in the second. */
export const ROW = "min-h-16";
export const TAGGED_ROW = "min-h-[72px]";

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

export function Field(props: { label: string; value: string; onChange: (value: string) => void; note?: string | null; secret?: boolean; disabled?: boolean; placeholder?: string; maxLength?: number; first?: boolean; onSubmit?: () => void }) {
  return (
    <FormField disabled={props.disabled}>
      <FieldLabel>{props.label}</FieldLabel>
      <Input
        accessibilityLabel={props.label}
        placeholder={props.placeholder}
        masked={props.secret}
        autoFocus={props.first && dense()}
        maxLength={props.maxLength}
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

/** Where a page came from, and the way there. */
export type Back = { label: string; onPress: () => void };

/** Gives the keyboard to a control of a page that was just opened with it. It would begin at the top of the window otherwise. */
export const takeKeys = (control: ViewRef) => { if (dense() && untracked(inputModality) === "keyboard") setTimeout(() => control.focus()); };

export function BackLink(props: { back: Back; ref?: (link: ViewRef) => void }) {
  return (
    <Press ref={(link) => props.ref?.(link)} accessibilityLabel={props.back.label} onPress={() => props.back.onPress()} class={`shrink flex-row items-center self-start rounded-md active:opacity-60 ${dense() ? "min-h-8 gap-1.5 pr-1" : `gap-1 pr-2 ${android() ? "min-h-12 min-w-12 pl-1" : "min-h-11 min-w-11 pl-0.5"}`} ${FOCUS}`}>
      <If when={android() || dense()} else={<Icon name="chevronLeft" size={22} class="tint-link" />}><Icon name="arrowLeft" size={dense() ? 16 : 24} class={dense() ? "tint-muted-foreground" : "tint-foreground"} /></If>
      <If when={!android()}><Text class={dense() ? "shrink text-sm text-muted-foreground hover:text-foreground" : "shrink text-base text-link"}>{props.back.label}</Text></If>
    </Press>
  );
}

/** The name of a page with what can be done there at its right, and under it one line about it. */
export function PageHeader(props: { title: string; note?: string; children?: JSX.Element }) {
  return (
    <View class="gap-1.5">
      <View class={`flex-row flex-wrap items-center gap-2 ${dense() ? "min-h-9 content-center" : ""}`}>
        {/* The narrow phones, many of them on Android, have no room for the longest German name in the size of the others. */}
        <Text role="header" class={`shrink flex-1 text-pretty text-foreground ${dense() ? "text-[26px] font-semibold leading-8" : `font-bold leading-9 ${windowSize().width < 375 ? "text-[27px]" : "text-[30px]"}`}`}>{props.title}</Text>
        {props.children}
      </View>
      <If when={props.note}><Text class={`text-pretty text-muted-foreground ${dense() ? "text-sm" : "text-base leading-6"}`}>{props.note}</Text></If>
    </View>
  );
}

/** The name of a part of a page, over its panel. The `first` one follows the name of the page. */
export const SectionTitle = (props: { text: string; first?: boolean; children?: JSX.Element }) => (
  <View class={`flex-row items-center gap-2 pb-3 ${props.first && dense() ? "" : "pt-8"}`}>
    <Text role="header" class={`shrink flex-1 text-foreground ${dense() ? "text-lg font-semibold leading-[26px]" : "text-[19px] font-bold leading-6"}`}>{props.text}</Text>
    {props.children}
  </View>
);

/**
 * The filters of a list at the left and its search at the right, which in a narrow page fills what is left of a line. A list without
 * filters has its search among the `actions` of the page.
 */
export const Filters = (props: { search?: JSX.Element; children: JSX.Element }) => (
  <View class="flex-row flex-wrap items-center gap-2.5">
    {props.children}
    <If when={props.search}><View class={pageWidth() < 720 ? "min-w-44 flex-1" : "ml-auto w-72"}>{props.search}</View></If>
  </View>
);

/**
 * A page: the way back, its name, what it holds, and the way on. `narrow` has the width of a form. `actions` stand at the right of the
 * name, and `bar` under it. On a computer the name and the bar stay while the rest scrolls under them, and a line shows then. The way
 * on, `foot`, follows the content there, and on a phone it stands at the end of the screen. `from` is how far down the page begins,
 * `pull` reads what it lists again, and `onEnd` reads on, whenever less than a screen of the page is left.
 */
export function Page(props: {
  back?: Back | null; title?: string; note?: string; actions?: JSX.Element; bar?: JSX.Element; foot?: JSX.Element; narrow?: boolean; pull?: Pull; testID?: string;
  from?: number; onScroll?: (y: number) => void; onEnd?: () => void; children: JSX.Element;
}) {
  const width = () => props.narrow ? "max-w-[440px]" : dense() ? "max-w-[1016px]" : "max-w-[760px]";
  const [at, height, content] = [signal(untracked(() => props.from ?? 0)), signal(0), signal(0)];
  const under = () => at() > 0 && content() > height();
  effect(() => { if (props.onEnd && content() && content() - at() < 2 * height()) untracked(props.onEnd); });
  const head = () => <If when={props.title}>{(title) => <PageHeader title={title()} note={props.note}>{props.actions}</PageHeader>}</If>;
  const top = () => dense() && wide() && !props.back ? "pt-6" : "pt-2";
  return (
    <View testID={props.testID} class="flex-1 bg-background pb-[env(keyboard-inset-height)]" style={{ paddingTop: topSpace() }} onLayout={({ bounds }) => measured.set(bounds.size.width)}>
      <If when={props.back}>
        {(back) => <View class={`w-full self-center ${dense() ? "px-5" : "px-4"} ${width()}`}><BackLink back={back()} /></View>}
      </If>
      <If when={dense() && props.title}>
        <View class={`w-full self-center px-5 pb-4 ${top()} ${width()}`}>
          {head()}
          <If when={props.bar}><View class="pt-7">{props.bar}</View></If>
        </View>
        <View class="h-px"><If when={under()}><View testID="page-line" class="h-px bg-border" /></If></View>
      </If>
      <If when={props.pull}>{(pull) => pull().sign()}</If>
      <Scroll
        class="flex-1" contentClass={dense() ? "pb-12" : "pb-6"} keyboardShouldPersistTaps="handled" contentOffset={props.from ? { x: 0, y: props.from } : undefined}
        onScroll={({ offset }) => { at.set(offset.y); props.onScroll?.(offset.y); }} onLayout={({ bounds }) => height.set(bounds.size.height)}
        refreshing={props.pull?.busy()} onRefresh={props.pull?.start} pullValue={props.pull?.pulled} refreshIndicator={props.pull?.room}
      >
        <View class={`w-full self-center px-5 ${!dense() ? "pt-2" : !props.title ? top() : props.bar ? "" : "pt-3"} ${width()}`} onLayout={({ bounds }) => content.set(bounds.size.height)}>
          <If when={!dense()}>{head()}<If when={props.bar}><View class="py-4">{props.bar}</View></If></If>
          {props.children}
          <If when={dense() && props.foot}><View class="gap-2 pt-6">{props.foot}</View></If>
        </View>
      </Scroll>
      <If when={!dense() && props.foot}>
        <View class={`w-full gap-2 self-center px-5 pt-3 ${width()}`} style={{ paddingBottom: Math.max(safeArea().bottom, 16) + (wide() || android() ? 16 : 0) }}>{props.foot}</View>
      </If>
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
 * has a handle instead of a cross. nsh lifts a sheet with the keyboard, all but the safe area. A sheet that is still on its way in
 * gives no field the keyboard, so `onShown` says when it stands.
 */
export function Panel(props: { open: boolean; title: string; note?: string; size?: "wide" | number; onBack?: () => void; onClose: () => void; onShown?: () => void; children: JSX.Element }) {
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
        <If when={!android() && !dense()}><IconButton icon="x" label={t("common.close")} onPress={props.onClose} class="bg-muted hover:bg-accent active:bg-accent" /></If>
        <If when={dense()}><View class="w-8" /></If>
      </View>
      <If when={android()}>
        <Press accessibilityLabel={t("common.close")} onPress={props.onClose} hitSlop={{ bottom: 18 }} class="absolute top-0 h-[30px] w-16 items-center justify-center self-center"><View class="h-1 w-8 rounded-full bg-muted-foreground/40" /></Press>
      </If>
      {props.children}
      {/* A dialog gives its first control the keyboard. That is what it asks, and not the way out. */}
      <If when={dense()}><IconButton icon="x" label={t("common.close")} onPress={props.onClose} class="absolute right-4 top-4" tint="tint-muted-foreground" /></If>
    </View>
  );
  return (
    <If
      when={wide()}
      else={
        <Sheet
          open={props.open}
          onOpenChange={({ open }) => { if (!open) props.onClose(); }}
          onOpen={() => props.onShown?.()}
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

/** The same for a sheet of nothing but options. Larger letters need more room for the title over them. */
export const optionsHeight = () => windowSize().height - 120 - 80 * fontScale();

/** What a dialog holds, up to `tall`. Its end fades while there is more under it. */
export function DialogScroll(props: { tall: number; class?: string; children: JSX.Element }) {
  const [at, height, content] = [signal(0), signal(0), signal(0)];
  return (
    <View>
      <Scroll style={{ maxHeight: props.tall }} fadingEdgeLength={dense() ? 0 : 28} keyboardShouldPersistTaps="handled" onScroll={({ offset }) => at.set(offset.y)} onLayout={({ bounds }) => height.set(bounds.size.height)}>
        <View class={props.class} onLayout={({ bounds }) => content.set(bounds.size.height)}>{props.children}</View>
      </Scroll>
      <If when={dense() && content() - height() - at() > 1}><View testID="more-under" class="pointer-events-none absolute inset-x-0 bottom-0 h-6 bg-linear-to-t from-card to-card/0" /></If>
    </View>
  );
}

/**
 * One way on from a sheet. `solid` marks the likely one, and `danger` one that takes something away. `action` says what a press does
 * when the title does not, and `at` is its place in an `OptionGroup`. Without `onPress` it only says how something is.
 */
export function Option(props: { title: string; detail?: string; action?: string; look?: "solid" | "danger"; lead?: JSX.Element; end?: JSX.Element; selected?: boolean; disabled?: boolean; at?: number; onPress?: () => void }) {
  const solid = () => props.look === "solid";
  const size = () => dense() ? "min-h-[52px] gap-3 rounded-lg" : props.at === undefined ? "min-h-16 gap-3.5 rounded-[18px]" : `min-h-[52px] gap-3.5 ${props.at ? "border-t border-input/70" : ""}`;
  const inside = () => (
    <>
      {props.lead}
      <View class="shrink flex-1">
        <Text class={`${dense() ? "text-sm font-medium" : "text-base font-semibold leading-[22px]"} ${solid() ? "text-primary-foreground" : props.look === "danger" ? "text-destructive" : "text-foreground"}`}>{props.title}</Text>
        <If when={props.detail}><Text class={`${dense() ? "text-[13px] leading-[18px]" : "text-sm leading-5"} ${solid() ? "text-primary-foreground/80" : "text-muted-foreground"}`}>{props.detail}</Text></If>
      </View>
      <If when={props.action}><Text class={dense() ? "text-[13px] font-medium text-link" : "text-[15px] font-semibold text-link"}>{props.action}</Text></If>
      {props.end}
    </>
  );
  return (
    <If when={props.onPress || dense()} else={<View class={`flex-row items-center bg-muted px-4 py-2.5 ${size()}`}>{inside()}</View>}>
      <Press
        onPress={() => props.onPress?.()}
        disabled={props.disabled || !props.onPress}
        selected={props.selected}
        android={solid() ? RIPPLE_ON_BLUE : RIPPLE}
        class={`flex-row items-center px-4 py-2.5 disabled:opacity-50 ${size()} ${props.at === undefined || dense() ? FOCUS : FOCUS_IN} ${solid() ? "bg-primary active:bg-primary-deep" : dense() ? "bg-muted hover:bg-count active:bg-input" : "bg-muted active:bg-accent hover:bg-accent/70"}`}
      >
        {inside()}
      </Press>
    </If>
  );
}

/** The options of a sheet, one under another. */
export const Options = (props: { children: JSX.Element }) => <View class={dense() ? "gap-2 px-5 pt-4" : "gap-2.5 px-4 pt-4"}>{props.children}</View>;
/** Options of one kind, which a phone has in one box. */
export const OptionGroup = (props: { children: JSX.Element }) => <View class={dense() ? "gap-2" : "overflow-hidden rounded-[18px]"}>{props.children}</View>;

/** What went wrong, where the person looks for the way on. */
export const Trouble = (props: { text: string | null | undefined | false; class?: string }) => (
  <If when={props.text}>{(text) => <Text role="alert" class={`text-pretty ${dense() ? "text-[13px] leading-[18px]" : "text-[15px] leading-[22px]"} text-destructive ${props.class ?? ""}`}>{text()}</Text>}</If>
);
