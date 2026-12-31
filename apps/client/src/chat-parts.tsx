import { Clipboard, cleanup, createAnimatedValue, effect, Image, keymap, platform, signal, Text, View, windowSize, type ContextMenuEvent, type ImageAsset, type JSX } from "nsh";
import { ContextMenu, MenuItem, TextView, type TextViewProps } from "nsh/base";
import { Menu } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button, Icon as LibraryIcon, Kbd, Shimmer, Skeleton, Tooltip } from "nsh-ui";

import { readReport } from "../../../packages/protocol/src/morning-updates";
import { webReplyPrefix } from "../../../packages/protocol/src/web-chat";
import arrowDown from "../assets/arrow-down.svg";
import arrowUpRight from "../assets/arrow-up-right.svg";
import type { ChatMessage } from "./chat";
import type { Copied } from "./copying";
import { timeText } from "./jobs";
import { Mark, Wordmark } from "./mark";
import { note } from "./notes";
import { HoldMenu } from "./page-parts";
import { language } from "./session";
import { android, dense, divided, Icon, menuBox, menuRow, type IconName } from "./ui";

const GLYPHS: Record<"arrowDown" | "arrowUpRight", ImageAsset> = { arrowDown, arrowUpRight };

/** An icon that only conversations use. Its color comes from a `tint-*` class. */
export const Glyph = (props: { name: keyof typeof GLYPHS; size: number; class: string }) =>
  <Image src={GLYPHS[props.name]} class={props.class} style={{ width: props.size, height: props.size }} />;

/** How wide the sidebar is. A narrow window keeps more of its width for the page. */
export const sidebarWidth = () => windowSize().width < 960 ? 216 : 248;
/** How wide the column of Setall's mark is, so that everything it says shares one line at the left. */
export const GUTTER = 42;
/** Setall's mark beside a message. */
export const MARK = 28;

/** The size of a name in a card. */
export const named = () => dense() ? "text-sm font-medium leading-5" : "text-base font-semibold leading-[22px]";
/** The size of a line that says more about the one over it. */
export const aside = () => dense() ? "text-[13px] leading-5" : "text-[15px] leading-[21px]";

/** A message where it stands: what identifies its row, the day that begins with it, and whether it begins and ends what its speaker says at once. */
export type ChatRow = { key: string; message: ChatMessage; day: string | null; begins: boolean; ends: boolean };

const dayOf = (at: string) => { const day = new Date(at); return Number.isNaN(day.getTime()) ? null : new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime(); };

/** A day as people say it. */
function dayText(day: number) {
  const now = new Date();
  const ago = Math.round((new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() - day) / 86_400_000);
  if (ago <= 0) return t("chat.today");
  if (ago === 1) return t("chat.yesterday");
  const date = new Date(day);
  return date.toLocaleDateString(language(), { weekday: "long", month: "long", day: "numeric", ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }) });
}

/** When a message was written, as the person's device writes the time. Empty when nobody noted it. */
export function clockText(at: string | undefined) {
  const time = at ? new Date(at) : null;
  return time && !Number.isNaN(time.getTime()) ? timeText(`${time.getHours()}:${time.getMinutes()}`) : "";
}

/** The message a reply of the server's answers, or the one this app waits on. */
const answers = ({ id }: ChatMessage) => /^live:(.+)$/.exec(id)?.[1] ?? /^reply:(.+?):/.exec(id)?.[1] ?? null;

/** What the person writes in a row belongs together. So do the parts of one answer, and a report with the words that announce it. */
const goesOn = (before: ChatMessage, message: ChatMessage) => before.role === message.role && (message.role === "user" ||
  answers(message) !== null && answers(before) === answers(message) || !readReport(before.text) && readReport(message.text) !== null);

/**
 * The rows of a conversation. The place of a reply keeps its key while Setall works, while the reply streams and once history has
 * it, so the row fills up and is never made again. A conversation of today alone names no day.
 */
export function rowsOf(messages: ChatMessage[]): ChatRow[] {
  const replies = new Map<string, number>();
  const today = dayOf(new Date().toISOString());
  let day: number | null = today;
  const rows = messages.map((message, index): ChatRow => {
    const to = answers(message);
    const count = to ? replies.get(to) ?? 0 : 0;
    if (to) replies.set(to, count + 1);
    const on = message.at ? dayOf(message.at) : null;
    const turns = on !== null && on !== day;
    if (on !== null) day = on;
    return {
      key: to ? `${webReplyPrefix(to)}${count}` : message.id, message, day: turns ? dayText(on) : null,
      begins: turns || !index || !goesOn(messages[index - 1]!, message), ends: true,
    };
  });
  rows.forEach((row, index) => { row.ends = rows[index + 1]?.begins ?? true; });
  return rows;
}

/** The day that the messages under it are from. */
export const DayLine = (props: { text: string }) => (
  <Text testID="day" role="header" class="pb-6 text-center text-xs leading-4 text-muted-foreground">{props.text}</Text>
);

/** A button in the conversation. The first of several is `solid`, and `name` says in full what a short label leaves out. */
export const Act = (props: { label: string; name?: string; solid?: boolean; disabled?: boolean; busy?: boolean; onPress: () => void }) => (
  <Button
    variant={props.solid ? "default" : "outline"}
    size="sm"
    accessibilityLabel={props.name}
    disabled={props.disabled}
    loading={props.busy}
    onPress={() => props.onPress()}
    // The server writes some of these labels, and a long one takes a second line.
    class={`h-auto max-w-full ${dense() ? "min-h-8 py-1" : "min-h-12 rounded-[15px] px-5 py-2"}`}
    labelClass={`shrink whitespace-normal text-center ${dense() ? "" : "text-base font-semibold"}`}
  >
    {props.label}
  </Button>
);

/** A round button of the composer. `keys` press it from the keyboard, and `busy` says that it was pressed and takes a moment. */
export const Round = (props: { icon: IconName; label: string; keys?: string; look?: "solid" | "quiet" | "dark"; disabled?: boolean; busy?: boolean; onPress: () => void }) => (
  <Button
    variant={props.look === "solid" ? "default" : props.look ? "secondary" : "ghost"}
    shape="round"
    iconOnly
    accessibilityLabel={props.label}
    tooltip={platform.desktop ? <Tooltip>{props.label}<If when={props.busy ? null : props.keys}>{(keys) => <Kbd>{keys() === "escape" ? "Esc" : keymap.label(keys())}</Kbd>}</If></Tooltip> : undefined}
    disabled={props.disabled}
    loading={props.busy}
    onPress={() => props.onPress()}
    iconClass={props.look === "dark" ? "text-background" : undefined}
    class={`${round()} ${props.look === "quiet" ? `disabled:opacity-100 ${dense() ? "" : "bg-foreground/40 disabled:bg-foreground/40"}` : props.look === "dark" ? "bg-foreground hover:bg-foreground/85 active:bg-foreground/85" : ""}`}
  >
    <Icon
      name={props.icon} size={dense() ? 18 : 22}
      class={props.look === "solid" || props.look === "quiet" && !dense() ? "tint-white" : props.look === "dark" ? "tint-background" : "tint-muted-foreground"}
    />
  </Button>
);
/** The size of a button in the composer, which has the height of one line there. */
export const round = () => dense() ? "h-9 w-9" : "h-[46px] w-[46px]";

/** The frame of a card in the conversation. */
export const frame = () => `overflow-hidden border border-border bg-card ${dense() ? "rounded-xl" : "rounded-[20px]"}`;
/** How wide a card gets on a computer. A phone's card takes the page. */
const CARD = "w-full max-w-[520px]";

/** A white box in the conversation. */
export const Box = (props: { testID?: string; class?: string; children: JSX.Element }) => <View testID={props.testID} class={`${CARD} ${frame()} ${props.class ?? ""}`}>{props.children}</View>;

/** What belongs together: one box on a computer, and on a phone one thing under another. */
export const Stack = (props: { testID?: string; children: JSX.Element }) => <View testID={props.testID} class={dense() ? `${CARD} ${frame()}` : "w-full gap-3"}>{props.children}</View>;
/** A part of a `Stack`: under a line on a computer, and a card of its own on a phone. */
export const Section = (props: { children: JSX.Element }) => <View class={dense() ? "border-t border-border" : frame()}>{props.children}</View>;

/** The space around the lines of a card. */
export const lines = () => dense() ? "gap-2.5 px-4 py-3.5" : "";
/**
 * What something is, and a line about it. `index` is its place in the card: a phone draws a line over all but the first. Without
 * one it stands in something that a press answers, where an iPhone would give the press to words that can be selected.
 */
export const Pair = (props: { title: string; index?: number; whole?: () => string | Copied; children?: JSX.Element }) => (
  <View class={dense() || props.index === undefined ? "" : `gap-0.5 px-4 py-3 ${divided(props.index)}`}>
    <If when={dense() && props.index !== undefined} else={<Text class={`text-foreground ${props.index === undefined ? "" : "select-text"} ${named()}`}>{props.title}</Text>}>
      <Words document={wordsOf(props.title)} whole={props.whole} class={`text-foreground ${named()}`} />
    </If>
    {props.children}
  </View>
);

/** The dots while Setall works, which take turns, and what it does as far as that is known. They stand still for a person who asked for less motion. */
export const Working = (props: { text: string }) => (
  <View
    testID="working" accessible role="status" accessibilityLiveRegion="polite" accessibilityLabel={props.text || t("face.working")}
    class={`max-w-full flex-row items-center gap-2 self-start rounded-full px-3 ${dense() ? "h-7 bg-muted" : "h-9 bg-bubble"}`}
  >
    <View accessibilityElementsHidden class="flex-row items-center gap-1">
      <Each of={[0, 1, 2]}>
        {(index) => <View class="h-1.5 w-1.5 animate-pulse rounded-full bg-muted-foreground motion-reduce:animate-none" style={{ animationDelay: index() * 200, animationDuration: 1200 }} />}
      </Each>
    </View>
    <If when={props.text}>{(text) => <Shimmer class={`shrink ${aside()}`}>{text()}</Shimmer>}</If>
  </View>
);

/** Puts words on the clipboard and says so. */
async function copy(what: string | Copied) {
  Haptics.impact("light");
  const failed = await (typeof what === "string" ? Clipboard.writeText(what) : Clipboard.write(what)).catch(() => "failed") === "failed";
  if (failed) void note(t("chat.copy_failed"), { id: "copy", kind: "error" });
  else Haptics.notification("success");
  return !failed;
}

const COPIED_MS = 1600;

/** How tall and wide a button is that has only an icon among what a phone reads. */
export const tap = () => android() ? 48 : 44;

/** Copies, and says so itself for a moment. Nothing comes over what the person reads. On a phone it is as large as a finger. */
export function CopyButton(props: { text: () => string | Copied; name?: string }) {
  const done = signal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  const press = async () => {
    if (!await copy(props.text())) return;
    clearTimeout(timer);
    done.set(true);
    timer = setTimeout(() => done.set(false), COPIED_MS);
  };
  cleanup(() => clearTimeout(timer));
  const label = () => done() ? t("common.copied") : props.name ?? t("chat.copy");
  return (
    <Button
      testID="copy" variant="ghost" size={dense() ? "xs" : "sm"} iconOnly icon={done() ? "check" : "copy"} iconClass={`${dense() ? "" : "h-[18px] w-[18px]"} ${done() ? "text-foreground" : "text-muted-foreground"}`}
      accessibilityLabel={label()} tooltip={platform.desktop ? <Tooltip>{label()}</Tooltip> : undefined} onPress={() => void press()}
      class={dense() ? "" : "rounded-full"} style={dense() ? undefined : { width: tap(), height: tap() }}
    />
  );
}

/** What the right mouse button does with a message, `none` of which there may be to copy. It says when the message was written. */
export const MessageMenu = (props: { text: () => string | Copied; none?: boolean; at: string | undefined; children: JSX.Element }) => (
  <HoldMenu
    title={t("chat.yours")} note={clockText(props.at) ?? undefined} label={clockText(props.at) ?? undefined} small={dense()}
    choices={props.none ? [] : [{ id: "copy", label: t("chat.copy_all"), icon: "copy", onPress: () => void copy(props.text()) }]}
  >
    {props.children}
  </HoldMenu>
);

/** How long the menu of a message says that it was copied before it goes. */
const SAID_MS = 600;

/**
 * What a held finger does with the member's own message: a small menu beside it says when it was written, copies it, and says so
 * there. `onEdit` writes the same words once more. Without it there is no room for them.
 */
export function OwnMenu(props: { text: string; at: string | undefined; onEdit?: () => void; children: JSX.Element }) {
  const [open, done] = [signal(false), signal(false)];
  let timer: ReturnType<typeof setTimeout> | undefined;
  const press = async () => {
    if (done()) return;
    if (!await copy(props.text)) return open.set(false);
    done.set(true);
    timer = setTimeout(() => open.set(false), SAID_MS);
  };
  effect(() => { if (open()) done.set(false); else clearTimeout(timer); });
  cleanup(() => clearTimeout(timer));
  const word = "text-[17px] text-foreground";
  return (
    <ContextMenu presentation="popover" margin={12} popupClass={menuBox()} open={open()} onOpenChange={({ open: next }) => open.set(next)} trigger={props.children}>
      <If when={clockText(props.at)}>{(time) => <Text testID="written" class="px-3 pb-1 pt-1.5 text-[13px] leading-[18px] text-muted-foreground">{time()}</Text>}</If>
      <MenuItem closeOnSelect={false} onSelect={() => void press()} accessibilityLabel={t(done() ? "common.copied" : "chat.copy")} class={menuRow()}>
        <If when={done()} else={<LibraryIcon name="copy" class="h-5 w-5 text-foreground" />}><Icon name="check" size={20} class="tint-foreground" /></If>
        <Text accessibilityLiveRegion="polite" class={word}>{t(done() ? "common.copied" : "chat.copy")}</Text>
      </MenuItem>
      <If when={props.onEdit}>
        {(edit) => <MenuItem onSelect={() => edit()()} class={menuRow()}><Icon name="squarePen" size={20} class="tint-foreground" /><Text class={word}>{t("chat.reuse")}</Text></MenuItem>}
      </If>
    </ContextMenu>
  );
}

/**
 * Words of a message that can be selected. They take the right mouse button for themselves, so on a computer they have a menu too:
 * for what is selected, and with `whole` for the message that they are a part of. A link has its own.
 */
export function Words(props: TextViewProps & { whole?: () => string | Copied }) {
  const selected = signal("");
  // The view reads its own menu only once, and what there is to copy changes.
  const offer = ({ pagePosition }: ContextMenuEvent) => {
    const [words, { whole }] = [selected(), props];
    const items = [
      ...(words ? [{ label: t("chat.copy_selected"), onSelect: () => void copy(words) }] : []),
      ...(whole ? [{ label: t("chat.copy_all"), onSelect: () => void copy(whole()) }] : []),
    ];
    if (items.length) Menu.popup(items, pagePosition);
  };
  return (
    <TextView
      {...props} selectable onSelectionChange={({ text }) => selected.set(text)} onContextMenu={platform.desktop ? offer : undefined}
      contextMenu={platform.desktop ? [{ id: "openLink", label: t("chat.open_link") }, { id: "copyLink", label: t("common.copy_link") }] : undefined}
    />
  );
}

/** Words without any marks, line by line as they were written. */
export const wordsOf = (text: string) => ({ blocks: [{ type: "paragraph" as const, content: text.split("\n").flatMap((line, index) => [...(index ? [{ type: "break" as const }] : []), { type: "text" as const, text: line }]) }] });

/** The way back to what was said last. The dot says that something came meanwhile. */
export function ToLatest(props: { shown: boolean; fresh: boolean; onPress: () => void }) {
  const rise = createAnimatedValue(props.shown ? 1 : 0);
  effect(() => void rise.timing(props.shown ? 1 : 0, { duration: 160 }));
  return (
    <View class="absolute inset-x-0 bottom-2 items-center" style={{ pointerEvents: "box-none" }}>
      <If when={props.shown}>
        <View style={{ opacity: rise }}>
          <Button
            testID="latest" variant="outline" shape="round" iconOnly accessibilityLabel={t(props.fresh ? "chat.latest_new" : "chat.latest")} onPress={() => props.onPress()}
            class={`border-border hover:bg-row-hover active:bg-muted shadow-md shadow-black/10 ${dense() ? "h-9 w-9" : android() ? "h-12 w-12" : "h-11 w-11"}`}
          >
            <Glyph name="arrowDown" size={dense() ? 18 : 20} class="tint-foreground" />
          </Button>
          <If when={props.fresh}><View testID="latest-new" class="pointer-events-none absolute right-0 top-0 h-2.5 w-2.5 rounded-full border-2 border-card bg-primary" /></If>
        </View>
      </If>
    </View>
  );
}

/** Where the messages will be, while the server gives the conversation. A quick answer comes before anyone sees it. `marked` leaves room for Setall's mark. */
export function Loading(props: { marked: boolean }) {
  const shown = signal(false);
  const timer = setTimeout(() => shown.set(true), 200);
  cleanup(() => clearTimeout(timer));
  const said = (widths: `${number}%`[]) => (
    <View class="flex-row" style={{ gap: GUTTER - MARK }}>
      <If when={props.marked}><Skeleton class="rounded-full" style={{ width: MARK, height: MARK }} /></If>
      <View class="flex-1 gap-3 pt-2"><Each of={widths}>{(width) => <Skeleton class="h-3.5" style={{ width: width() }} />}</Each></View>
    </View>
  );
  const own = (width: `${number}%`) => <Skeleton class={`h-[42px] self-end ${dense() ? "rounded-2xl rounded-br-xs" : "rounded-[18px]"}`} style={{ width }} />;
  return (
    <View testID="skeleton" accessible role="status" accessibilityLabel={t("chat.loading")} accessibilityState={{ busy: true }} class={`w-full gap-7 ${shown() ? "" : "opacity-0"}`}>
      {said(["82%", "64%"])}
      {own("38%")}
      {said(["90%", "76%", "48%"])}
      {own("26%")}
      {said(["58%"])}
    </View>
  );
}

/** What stands in the middle of a conversation that has nothing to show. */
export const Middle = (props: { testID: string; text: string; problem?: boolean; children?: JSX.Element }) => (
  <View testID={props.testID} class="flex-1 items-center justify-center gap-4 px-6">
    <If when={props.problem} else={<Wordmark width={dense() ? 120 : 144} />}><Mark size={dense() ? 40 : 48} mood="problem" /></If>
    <Text role="header" class={`text-pretty text-center text-foreground ${props.problem ? dense() ? "text-sm" : "text-base" : `text-lg font-semibold leading-7`}`}>{props.text}</Text>
    {props.children}
  </View>
);
