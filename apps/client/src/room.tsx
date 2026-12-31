import {
  cleanup, computed, createMotion, effect, keyboardFrame, List, platform, safeArea, signal, Text, untracked, View, windowSize,
  type InputRef, type JSX, type ListRef, type MotionSpec, type PasteEvent, type ScrollEvent,
} from "nsh";
import { Button, TextView } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Alert, AlertTitle, Button as LibraryButton, DropdownMenu, Spinner, Tooltip } from "nsh-ui";

import type { JobResult } from "../../../packages/protocol/src/api";
import { APPROVAL_COPY, inferApprovalLocale } from "../../../packages/protocol/src/approval-copy";
import { answeredIndices, webBatchCard } from "../../../packages/protocol/src/batch-selection";
import type { Locale } from "../../../packages/protocol/src/locale";
import { readReport } from "../../../packages/protocol/src/morning-updates";
import { formatScheduleStateText, NEXT_STEP_COPY } from "../../../packages/protocol/src/next-step-actions";
import { docAccessMessage, parseApprovalCardContent, parseChatSignIn, scheduledReply, settledApproval, withoutPromptAnswers, type ChatPromptOption, type ChatSignInSettled } from "../../../packages/protocol/src/web-chat";
import type { Chat, ChatMessage, OpenPrompt } from "./chat";
import { Decision, Question, questionOf, Settled, Waits } from "./chat-cards";
import { Composer } from "./chat-composer";
import { Ideas } from "./chat-ideas";
import { Act, aside, Box, clockText, CopyButton, DayLine, GUTTER, Loading, MARK, MessageMenu, Middle, named, OwnMenu, rowsOf, sidebarWidth, tap, ToLatest, Words, wordsOf, Working, type ChatRow } from "./chat-parts";
import { copiedOf, type Copied } from "./copying";
import { Attachments, createPictures, isPicture, readReply } from "./files";
import { Mark, type Mood } from "./mark";
import type { NextStepController } from "./next-step";
import { Choices, type Choice } from "./page-parts";
import type { AwayRequest, Requests } from "./requests";
import { Logo } from "./services";
import { openLink, serverUrl } from "./session";
import { android, barItem, barred, dense, Icon, IconButton, Idea, RIPPLE, RoundBack, TextButton, TOP, topSpace, updateReady, wide } from "./ui";
import { CodeBlock, Parts, partsOf, prose, proseParts, ReportCard, ReportFoot, roomyCell } from "./update";
import { createUploads, type Source } from "./uploads";
import { createVoice } from "./voice";
import { AccessRequest, linkedDoc, type Doc } from "./docs";

/** What a conversation looks like right now, apart from its messages. `requests` brings along what waits in other chat apps. */
export function createRoom(chat: Chat, requests: Requests | null = null) {
  const draft = signal("");
  /** The suggestion that the draft began as. */
  let suggested: string | null = null;
  const uploads = createUploads();
  const pictures = createPictures();
  const now = signal(Date.now());
  let input: InputRef | undefined;
  let list: ListRef | undefined;
  let read: ((doc: Doc) => void) | undefined;
  let opening = false;
  const rows = computed(() => rowsOf(chat.shown()));
  /** The person reads the end of the conversation, which then follows what comes. */
  const atEnd = signal(true);
  /** Something came while they read further up. */
  const fresh = signal(false);

  effect(() => {
    if (!chat.sending()) return;
    now.set(Date.now());
    const timer = setInterval(() => now.set(Date.now()), 15_000);
    cleanup(() => clearInterval(timer));
  });

  const empty = () => !draft().trim() && !uploads.items().length;

  effect(() => { if (!draft().trim()) suggested = null; });

  /** Sends one that did not go out again as it was. */
  function again(id: string) {
    const lost = chat.unsent().find((sent) => sent.id === id);
    if (!lost || chat.greeting()) return;
    Haptics.impact("light");
    chat.again(lost);
    setTimeout(latest, 60);
  }
  /** Moves one that did not go out into the composer, with its files. What stands there already stays. */
  function edit(id: string) {
    const lost = empty() ? chat.takeBack(id) : null;
    if (!lost) return;
    draft.set(lost.text);
    uploads.put(lost.files);
    suggested = lost.suggested;
    write();
  }

  // Leaving the end takes a little more than coming back to it, so that nothing flickers between the two.
  function scrolled({ offset, contentSize, size }: ScrollEvent) {
    atEnd.set(contentSize.height - offset.y - size.height < (atEnd() ? 80 : 24));
  }
  const newest = computed(() => { const row = rows().at(-1); return row?.message.role === "assistant" && row.message.text ? row.key : null; });
  let seen = newest();
  effect(() => {
    const now = newest();
    const news = now !== null && now !== seen;
    seen = now ?? seen;
    if (atEnd()) fresh.set(false);
    else if (news) fresh.set(true);
  });
  const latest = () => list?.scrollToEnd({ animated: true });

  /** What was said goes where the cursor would be next, after a space only where the script has them. */
  const voice = createVoice((words) => {
    draft.update((text) => `${text}${/[\x21-\x7e]$/.test(text) ? " " : ""}${words}`);
    // On a phone the keyboard would cover what the person wants to read first.
    if (platform.desktop) setTimeout(() => input?.focus(), 60);
  });

  /** The request to decide on. One from another app waits until this conversation has none. */
  const card = computed((): OpenPrompt | AwayRequest | null => {
    const open = chat.open();
    if (!open) return requests?.items()[0] ?? null;
    return open.prompt.kind === "approval" || open.batch ? open : null;
  });
  /** How many requests wait in other apps while this conversation has nothing to say itself. */
  const away = () => !chat.open() && !chat.sending() ? requests?.items().length ?? 0 : 0;

  const mood = (): Mood => chat.failed() ? "problem" : chat.open() || away() ? "needs" : chat.sending() ? "working" : chat.stopped() ? "paused" : "done";

  // The end of a wait is felt too: a request is stronger than a reply, and a failure stronger still.
  let before: Mood | null = null;
  effect(() => {
    const next = mood();
    if (before === "working") {
      if (next === "needs") Haptics.notification("warning");
      if (next === "problem") Haptics.notification("error");
      if (next === "done") Haptics.impact("soft");
    }
    before = next;
  });

  /** What the person should know now. Empty when Setall just waits for them. */
  const news = () => {
    if (voice.phase() === "recording") return t("face.listening");
    // Words that did not go out say so themselves.
    if (chat.failed() && !(chat.loaded() && chat.unsent().length)) return t(chat.loaded() ? "face.failed" : "face.offline");
    if (requests?.note()) return requests.note();
    if (chat.open()?.prompt.kind === "choice") return t("face.question");
    const asks = chat.waiting().length || away();
    if (asks) return asks > 1 ? t("face.asks_many", { count: asks }) : t("face.asks");
    if (chat.greeting()) return t("face.greeting");
    if (chat.sending()) {
      const minutes = Math.floor((now() - chat.since()) / 60_000);
      return minutes ? t("face.working_minutes", { minutes }) : t("face.working");
    }
    return chat.stopped() ? t("face.stopped") : "";
  };

  /** What Setall does on the reply, once there is something to say about it. */
  const work = () => chat.stopping() ? t("chat.stopping") : chat.doing() || (chat.greeting() || now() - chat.since() >= 60_000 ? news() : "");

  /** Reads a conversation that did not load once more. */
  function reload() {
    chat.failed.set(false);
    void chat.refresh();
  }

  /** Goes to what waits, or to the composer when nothing does. */
  function follow() {
    if (chat.failed() && !chat.loaded()) return reload();
    if (!card() && !chat.sending()) return write();
    input?.blur();
    latest();
  }

  /** Brings one of several open requests of the conversation to its end, where the card stands. */
  function pick(id: string) {
    chat.picked.set(id);
    latest();
  }

  /** Opens what a message links: a doc here, anything else in the browser. */
  async function visit(link: string) {
    if (opening) return;
    opening = true;
    const doc = await linkedDoc(link);
    opening = false;
    if (doc && read) read(doc);
    else openLink(link);
  }

  function write(text?: string) {
    if (text !== undefined) draft.set(text);
    setTimeout(() => input?.focus(), 60);
  }

  /** Puts a suggestion into the composer. */
  function take(text: string) {
    suggested = text;
    write(text);
  }

  /** The composer holds something, and all of it can go. */
  const ready = () => !chat.greeting() && !uploads.blocked() && Boolean(draft().trim() || uploads.items().length);

  /** Sends what the composer holds, or only `words`. */
  function send(words?: string) {
    if (words === undefined ? !ready() : chat.greeting()) return;
    const text = (words ?? draft()).trim();
    const files = words === undefined ? uploads.items() : [];
    const from = words === undefined ? suggested : null;
    Haptics.impact("light");
    if (words === undefined) {
      // The same words and files written once more settle the ones that did not go out.
      const names = (all: { name: string }[]) => all.map(({ name }) => name).join("\n");
      const same = chat.unsent().find((lost) => lost.text === text && names(lost.files) === names(files));
      if (same) chat.takeBack(same.id);
      draft.set("");
      uploads.clear();
    }
    input?.commitComposition();
    for (const { name, file, stored } of files) if (file && stored && isPicture(name)) pictures.keep(stored.url, file);
    void chat.send(text, undefined, files, from);
    // Whoever has scrolled up to read wants to see what they just said.
    setTimeout(latest, 60);
  }

  async function attach(kind: Source) {
    await uploads.pick(kind);
    if (platform.desktop) write();
  }

  /** Files join the message. Text goes where the cursor is, but not the names that a file manager copies along with its files. */
  function paste({ text, files, tooLarge, uris }: PasteEvent) {
    if (text && !uris.length) input?.insertText(text);
    uploads.add([...files.map((file) => ({ name: file.name, file })), ...tooLarge.map(({ name }) => ({ name, file: null }))]);
    void uploads.open(uris);
  }

  function answer(option: ChatPromptOption) {
    Haptics.impact("medium");
    void chat.answer(option);
  }

  function stop() {
    Haptics.impact("medium");
    void chat.stop();
  }

  return {
    chat, requests, draft, uploads, pictures, voice, card, mood, news, follow, pick, visit, write, take, ready, send, attach, paste, answer, stop,
    work, reload, rows, empty, again, edit, atEnd, fresh, latest, scrolled,
    bind: (ref: InputRef) => { input = ref; },
    bindList: (ref: ListRef) => { list = ref; },
    /** How the window shows a doc. */
    bindReader: (show: (doc: Doc) => void) => { read = show; },
  };
}

export type Room = ReturnType<typeof createRoom>;

/** The height of the bar that floats over a conversation on a phone or a tablet: as tall as a finger is wide and a little more. */
const BAR = 47;
const barSpace = () => topSpace() + BAR + 14;
/** How far the first message keeps from the top of the list, which on a computer begins under the bar. */
const headSpace = () => dense() ? 28 : barSpace() + (android() ? 14 : 0);

/** How far above the composer messages begin to fade. The last one ends above that. */
const FADE = 20;

/** How wide a conversation gets: messages, cards and composer share one column, whose lines are still easy to read. */
const COLUMN = 720;
/** How far that column keeps from the sides, and at least `least`. */
const side = (least: number) => Math.max(least, (windowSize().width - (wide() ? sidebarWidth() : 0) - COLUMN) / 2);
/** Room for Setall's mark beside its words. A phone has its mark in the bar. */
const gutter = () => wide() ? GUTTER : 0;

/** News of the conversation: a hop when it needs the person, a nod otherwise. */
const HOP: MotionSpec = {
  duration: 640, easing: "easeInOut", keyframes: {
    scaleX: [{ offset: 0.16, value: 1.08 }, { offset: 0.4, value: 0.95 }, { offset: 0.62, value: 1.09 }, { offset: 0.82, value: 0.985 }, { offset: 1, value: 1 }],
    scaleY: [{ offset: 0.16, value: 0.86 }, { offset: 0.4, value: 1.1 }, { offset: 0.62, value: 0.86 }, { offset: 0.82, value: 1.03 }, { offset: 1, value: 1 }],
    translateY: [{ offset: 0.16, value: 2 }, { offset: 0.4, value: -6 }, { offset: 0.62, value: 2 }, { offset: 1, value: 0 }],
  },
};
const NOD: MotionSpec = {
  duration: 420, easing: "easeInOut", keyframes: {
    scaleX: [{ offset: 0.35, value: 1.05 }, { offset: 0.7, value: 0.985 }, { offset: 1, value: 1 }],
    scaleY: [{ offset: 0.35, value: 0.9 }, { offset: 0.7, value: 1.04 }, { offset: 1, value: 1 }],
    translateY: [{ offset: 1, value: 0 }],
  },
};

/** The color of news under the name of a conversation: that of the line in the mark beside it, and of its row on the home page. */
const NEWS: Record<Mood, string> = {
  needs: "font-medium text-warning", problem: "font-medium text-destructive", done: "font-medium text-link", working: "text-muted-foreground", paused: "text-muted-foreground",
};

type BarProps = { room: Room; onBack?: () => void; tile: JSX.Element; title: string; about: string; children?: JSX.Element };

/**
 * What floats over a conversation on a phone: the way back, what it is about, and beside it what belongs to it. The line under
 * the name gives way to news. `opens` says what a press does when it does more than bring the news on screen.
 */
export function Bar(props: BarProps & { opens?: { label: string; onPress: () => void } }) {
  const motion = createMotion();
  let felt = props.room.mood();
  effect(() => {
    const next = props.room.mood();
    if (next !== felt) void motion.play(next === "needs" ? HOP : NOD);
    felt = next;
  });
  const news = () => props.room.news();
  return (
    <View class="absolute inset-x-0 top-0 z-10" style={{ height: barSpace(), pointerEvents: "box-none" }}>
      <View class={`pointer-events-none absolute inset-x-0 top-0 ${android() ? "bottom-0.5 border-b border-border bg-card" : "bottom-0 bg-linear-to-b from-card from-80% to-card/0"}`} />
      <View class="w-full flex-row items-center justify-between gap-2.5" style={{ marginTop: topSpace(), height: BAR, paddingHorizontal: side(16), pointerEvents: "box-none" }}>
        <If when={props.onBack}>{(back) => <RoundBack onPress={() => back()()} />}</If>
        <Button
          testID="bar"
          accessibilityLabel={props.opens ? `${props.title}, ${news() || props.about}, ${props.opens.label}` : undefined}
          onPress={() => props.opens ? props.opens.onPress() : props.room.follow()}
          android={RIPPLE}
          class={`h-full flex-1 flex-row items-center gap-2.5 focus-visible:ring-2 focus-visible:ring-link ${android() ? "rounded-xl px-0.5" : "rounded-full pl-1.5 pr-4"} ${wide() ? "max-w-[360px]" : ""} ${barItem()}`}
        >
          <View style={motion.style}>{props.tile}</View>
          <View class="shrink flex-1">
            <Text maxFontSizeMultiplier={1.2} class="truncate text-base font-semibold leading-5 text-foreground">{props.title}</Text>
            <Text testID="news" accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.2} class={`truncate text-[13px] leading-4 ${news() ? NEWS[props.room.mood()] : "text-muted-foreground"}`}>{news() || props.about}</Text>
          </View>
          <If when={props.opens}><Icon name="chevronDown" size={18} class="tint-muted-foreground" /></If>
        </Button>
        {props.children}
      </View>
    </View>
  );
}

/**
 * The same at the top of a computer's window, on one line with the buttons of Windows, which it keeps clear of. Its name opens
 * what can be done with the conversation. News stands over the composer there. `onNew` begins another conversation.
 */
export function TopBar(props: Omit<BarProps, "tile" | "room"> & { choices?: Choice[]; onNew?: () => void }) {
  barred.update((bars) => bars + 1);
  cleanup(() => barred.update((bars) => bars - 1));
  const right = () => (updateReady() ? 0 : titleBar().right) + 12;
  const name = () => <Text role="header" class="shrink truncate text-sm font-medium leading-5 text-foreground">{props.title}</Text>;
  return (
    <View testID="top-bar" desktop={{ windowDrag: true }} class="absolute inset-x-0 top-0 z-10 flex-row items-center gap-1 border-b border-border bg-background" style={{ height: TOP, paddingLeft: 12, paddingRight: right() }}>
      <If when={props.onBack}>{(back) => <IconButton below="center" icon="chevronLeft" label={t("common.back")} onPress={() => back()()} />}</If>
      <View class="shrink flex-1 flex-row items-center gap-2" style={{ pointerEvents: "box-none" }}>
        <If when={props.choices?.length} else={<View class="shrink px-2">{name()}</View>}>
          <DropdownMenu
            contentClass="min-w-52"
            trigger={
              <LibraryButton variant="ghost" testID="bar" accessibilityLabel={`${props.title}, ${t("job.options")}`} class="h-8 shrink gap-1 rounded-md px-2 hover:bg-row-hover active:bg-muted aria-expanded:bg-muted">
                {/* A text of its own in the button is never cut. */}
                <View class="shrink">{name()}</View>
                <Icon name="chevronDown" size={14} class="tint-muted-foreground" />
              </LibraryButton>
            }
          >
            <Choices of={props.choices ?? []} />
          </DropdownMenu>
        </If>
        <If when={props.about}><Text class="shrink truncate text-xs leading-4 text-muted-foreground">{props.about}</Text></If>
      </View>
      {props.children}
      <If when={props.onNew}>{(begin) => <IconButton below="end" testID="bar-new" icon="squarePen" label={t("chat.new")} keys="mod+n" onPress={() => begin()()} />}</If>
    </View>
  );
}

/** Copies a message and says when it was written, while the pointer or the keyboard is there, and always for the `last` reply. A held finger does the same on a phone. */
const Actions = (props: { text: () => string | Copied; at: string | undefined; last?: boolean; class?: string }) => (
  <View class={`h-7 flex-row items-center gap-1 ${props.class ?? ""} ${!props.last ? "opacity-0 focus-within:opacity-100 group-hover:opacity-100" : ""}`}>
    <CopyButton text={props.text} />
    <If when={clockText(props.at)}>{(time) => <Text testID="time" class="text-xs text-muted-foreground">{time()}</Text>}</If>
  </View>
);

/** What the person wrote, on the right. One that did not go out says so and waits for them. */
function Own(props: { message: ChatMessage; room: Room }) {
  const { room } = props;
  const unsent = () => props.message.unsent;
  const bubble = () => (
    <View testID="own" class={`bg-bubble px-4 py-2.5 ${dense() ? "rounded-2xl rounded-br-xs" : "rounded-[18px]"} ${unsent() ? "opacity-60" : ""}`}>
      <If when={dense()} else={<Text class="text-base leading-6 text-foreground">{props.message.text}</Text>}>
        <Words document={wordsOf(props.message.text)} whole={() => props.message.text} class="text-[15px] leading-6 text-foreground" />
      </If>
    </View>
  );
  return (
    <View class="w-full flex-row items-end justify-end gap-1">
      <If when={platform.desktop && props.message.text && !unsent()}><Actions text={() => props.message.text} at={props.message.at} class="mb-1.5" /></If>
      <View class="max-w-[80%] shrink items-end gap-2">
        <Attachments of={props.message.files ?? []} pictures={room.pictures} onOpen={(url) => void room.visit(url)} />
        <If when={props.message.text}>
          <If when={dense()} else={<OwnMenu text={props.message.text} at={props.message.at} onEdit={!unsent() && room.empty() ? () => room.write(props.message.text) : undefined}>{bubble()}</OwnMenu>}>
            <MessageMenu text={() => props.message.text} at={props.message.at}>{bubble()}</MessageMenu>
          </If>
        </If>
        <If when={unsent()}>
          <View testID="unsent" class="flex-row flex-wrap items-center justify-end gap-x-3 gap-y-1">
            <Text role="alert" class={`text-destructive ${aside()}`}>{t("face.failed")}</Text>
            <TextButton label={t("common.retry")} about={props.message.text} onPress={() => room.again(props.message.id)} />
            {/* What the composer holds must not be lost. */}
            <View testID="edit" tooltip={platform.desktop ? <Tooltip placement="bottom" align="end" disabled={room.empty()}>{t("chat.edit_waits")}</Tooltip> : undefined}>
              <TextButton label={t("chat.edit")} about={props.message.text} disabled={!room.empty()} onPress={() => room.edit(props.message.id)} />
            </View>
          </View>
        </If>
      </View>
    </View>
  );
}

/** The logo that belongs to a service's name, as the connectors call it. */
const logoOf = (name: string) => { const id = name.toLowerCase().replace(/[^a-z0-9]+/g, "_"); return id === "google_ads" || id === "google_calendar" ? id.replace("_", "") : id; };

/** What Setall said, beside its mark. */
function Said(props: { row: ChatRow; room: Room; last: boolean; service?: string | null; repeats?: Repeats | null; foot?: JSX.Element }) {
  const { chat } = props.room;
  const message = () => props.row.message;
  const live = () => message().id.startsWith("live:");
  const open = () => chat.waiting().find(({ id }) => id === message().id) ?? null;
  const scheduled = computed(() => live() ? null : scheduledReply(message().text));
  const signIn = computed(() => live() || message().issuedSignIn !== true ? null : parseChatSignIn(message().text, new URL(serverUrl("/")).origin));
  const access = computed(() => live() ? null : docAccessMessage(message().text));
  const prompt = computed(() => live() ? null : chat.promptOf(message().id));
  /** A batch that no longer waits, and which of its rows were sent, from 1. Null where nobody chose on its card. */
  const batch = computed(() => {
    const card = prompt() && !open() ? webBatchCard(prompt()!.prompt.body) : null;
    const locale = inferApprovalLocale(card?.heading);
    return card && { ...card, copy: APPROVAL_COPY[locale], sent: answeredIndices(prompt()?.selectedLabel, card, locale) };
  });
  const approval = computed(() => prompt()?.prompt.kind === "approval" && !open()?.batch ? parseApprovalCardContent(batch()?.heading ?? prompt()!.prompt.body) : null);
  const question = computed(() => { const asked = prompt(); return asked?.prompt.kind === "choice" && !open()?.batch && !batch() ? questionOf(asked.prompt.body) : null; });
  const words = () => (open()?.batch ?? batch())?.intro ?? approval()?.intro ?? question()?.intro ?? prompt()?.prompt.body ?? scheduled()?.body ?? signIn()?.body ?? access()?.body ?? withoutPromptAnswers(message().text);
  /** A finished reply, apart from the docs and files it links. */
  const reply = computed(() => {
    if (live()) return null;
    const report = readReport(words());
    const rest = report?.rest ?? words();
    return { files: readReply(words()).files, report, parts: partsOf(readReply(rest).document ?? TextView.parse(rest)) };
  });
  /** How an approval ended. One that is paused still waits, once the reply that runs has ended. */
  const decision = () => {
    const card = approval();
    const asked = prompt();
    if (!card || !asked?.disabled || asked.paused) return null;
    const several = batch();
    if (!several) return settledApproval(asked.prompt.options, asked.selectedLabel, [card.heading, ...card.details].join("\n"));
    const { copy, rows, sent } = several;
    return sent?.length ? { outcome: "approved", label: `${copy.approved} (${sent.length}/${rows.length})` }
      : sent ? { outcome: "declined", label: copy.denied } : { outcome: "expired", label: copy.expired };
  };
  /** How a sign-in ended. The link of one that failed or ran out is of no more use, so it says how to get another. */
  const ended = ({ ending, account }: ChatSignInSettled) =>
    ending === "connected" ? account ?? t("chat.connected") : t(ending === "cancelled" ? "chat.not_connected" : "chat.ask_again");
  const visit = (url: string) => void props.room.visit(url);
  /** Its request stands in full right under it, with everything it says itself. */
  const asks = () => props.last && standsUnder(props.room, message().id);
  const bare = () => asks() && !words().trim();
  /** What there is to copy: words, and not a card that asks for something. */
  const copies = () => !live() && !prompt() && !signIn() && !access() && Boolean(words().trim());
  const copied = () => copiedOf(TextView.parse(words()));
  const report = () => reply()?.report ?? null;
  const body = () => (
    <View class="gap-3">
      <If when={asks() ? null : scheduled()}>{(from) => <Text class="text-[13px] leading-5 text-muted-foreground">{from().heading}</Text>}</If>
      <If when={live()}>
        <If when={words()} else={<Working text={props.room.work()} />}>
          <Words
            markdown={words()} options={{ streaming: true }}
            class={prose()} classes={proseParts()} styles={{ tableCell: roomyCell() }} renderCodeBlock={(code) => <CodeBlock of={code} />} onLinkPress={({ url }) => visit(url)}
          />
          <If when={chat.doing()}>{(text) => <Working text={text()} />}</If>
        </If>
      </If>
      <If when={report()} else={<Parts of={reply()?.parts ?? []} whole={copies() ? copied : undefined} onLink={visit} />}>
        {(of) => (
          <ReportCard
            of={of()} parts={reply()?.parts ?? []} service={props.service} whole={copies() ? copied : undefined} onLink={visit}
            foot={props.repeats && <ReportFoot text={props.repeats.text} action={props.repeats.onChange && { label: t("when.change"), about: t("job.schedule"), onPress: props.repeats.onChange }} />}
          />
        )}
      </If>
      <Attachments of={reply()?.files ?? []} pictures={props.room.pictures} onOpen={visit} />
      <If when={signIn()}>
        {(link) => (
          <Box class="max-w-[420px] flex-row items-center gap-3.5 p-4">
            <View class="h-7 w-7 items-center justify-center"><Logo bare service={logoOf(link().service)} name={link().service} size={28} /></View>
            <View class="min-h-9 shrink flex-1 justify-center">
              <Text class={`text-foreground ${named()}`}>{link().service}</Text>
              <If when={link().settled}>{(settled) => <Text class={`${settled().ending === "connected" ? "text-success" : "text-muted-foreground"} ${aside()}`}>{ended(settled())}</Text>}</If>
            </View>
            <If when={!link().settled}><Act solid name={t("chat.connect", { service: link().service })} label={t("chat.connect_now")} onPress={() => openLink(link().url)} /></If>
          </Box>
        )}
      </If>
      {/* The list reuses a row for another message, whose request then has its own card. */}
      <Each of={access()?.request ? [access()!.request!] : []} key={({ docId, memberId }) => `${docId} ${memberId}`}>{(request) => <AccessRequest request={request()} />}</Each>
      <If when={asks() ? null : open()?.card}>{(asked) => <Waits card={asked()} picked={!chat.sending() && props.room.card()?.id === message().id} onPress={() => props.room.pick(message().id)} />}</If>
      <If when={open() ? null : approval()}>{(card) => <Settled card={card()} batch={batch()} how={decision()} />}</If>
      <If when={prompt()?.prompt.kind === "choice" && !open()?.batch && !batch() && (open() || question() || prompt()?.selectedLabel)}>
        <Question asked={question()} options={open() ? prompt()!.prompt.options : []} chosen={open() ? null : prompt()?.selectedLabel ?? null} onAnswer={props.room.answer} />
      </If>
      {props.foot}
    </View>
  );
  return (
    <If when={!bare()}>
      <View class="w-full flex-row">
        <If when={gutter()}>{(width) => <View style={{ width: width() }}><If when={props.row.begins}><Mark size={MARK} mood={live() ? "working" : "done"} /></If></View>}</If>
        <View class={`shrink flex-1 ${gutter() ? "pt-0.5" : ""}`}>
          <If when={platform.desktop} else={body()}><MessageMenu text={copied} none={!copies()} at={message().at}>{body()}</MessageMenu></If>
        </View>
      </View>
      {/* The space to the next message holds what can be done with this one, so nothing moves when it shows. */}
      <View style={{ height: asks() || !props.row.ends ? 12 : dense() || !copies() ? BETWEEN : tap(), paddingLeft: gutter() }}>
        <If when={props.row.ends && copies()}>
          <If when={dense()} else={<View style={{ marginLeft: (COPY - tap()) / 2 }}><CopyButton name={t("chat.copy_all")} text={copied} /></View>}><Actions text={copied} at={message().at} last={props.last} class="-ml-1.5" /></If>
        </If>
      </View>
      {/* A message that goes on in the next one has no such space. */}
      <If when={platform.desktop && !props.row.ends && copies()}><Actions text={copied} at={message().at} class="absolute bottom-3 right-0 rounded-sm bg-background pr-1.5" /></If>
    </If>
  );
}

/** How wide the icon under a reply of a phone is, which begins where the words do. */
const COPY = 18;
/** The space between two speakers. */
const BETWEEN = dense() ? 28 : 24;
/** On a computer that space holds the button that copies the last message. What comes after it is not a part of that. */
const APART = dense() ? "pt-3" : "";

/** The open request of this message is the one to decide on, which stands in full at the end of the conversation. */
const standsUnder = ({ chat, card }: Room, id: string) => !chat.sending() && card()?.id === id && chat.items().at(-1)?.id === id;

function Message(props: { row: ChatRow; room: Room; last: boolean; service?: string | null; repeats?: Repeats | null; foot?: JSX.Element }) {
  return (
    <View class="group w-full">
      <If when={props.row.day}>{(day) => <DayLine text={day()} />}</If>
      <If when={props.row.message.role === "user"} else={<Said row={props.row} room={props.room} last={props.last} service={props.service} repeats={props.repeats} foot={props.foot} />}>
        <View style={{ paddingBottom: props.row.ends ? BETWEEN : 8 }}><Own message={props.row.message} room={props.room} /></View>
      </If>
    </View>
  );
}

/** A result of the job itself, and not something said about it. */
export const isReport = ({ id, role, text }: ChatMessage) => role === "assistant" && (/^(?:result:|run-)/.test(id) || readReport(text) !== null);

/** The page of a conversation. Files that are dropped anywhere on it join the message in its composer. */
export function Conversation(props: { room: Room; testID: string; children: JSX.Element }) {
  const { uploads, write } = props.room;
  const over = signal(false);
  return (
    <View
      testID={props.testID}
      style={{ paddingTop: dense() ? TOP : 0 }}
      // On a computer the composer keeps the keyboard when the person clicks somewhere on the page.
      focusable={platform.desktop ? false : undefined}
      class={`flex-1 pb-[env(keyboard-inset-height)] ${dense() ? "bg-background" : "bg-card"}`}
      onFileDragEnter={({ uris, links }) => over.set(uris.length > 0 || !links.length)}
      onFileDragLeave={() => over.set(false)}
      onFileDrop={({ uris, files }) => {
        over.set(false);
        uploads.add(files);
        void uploads.open(uris);
        if (platform.desktop) write();
      }}
    >
      {props.children}
      <If when={over()}>
        <View testID="drop" class="pointer-events-none absolute inset-2 z-20 items-center justify-center gap-3 rounded-2xl border-2 border-dashed border-link/60 bg-background/90">
          <Icon name="paperclip" size={dense() ? 24 : 28} class="tint-link" />
          <Text class={`font-medium text-foreground ${dense() ? "text-sm" : "text-base"}`}>{t("chat.drop")}</Text>
        </View>
      </If>
    </View>
  );
}

/** Clickable follow-up buttons below Setall's latest reply, plus live schedule status feedback. */
function NextStepActions(props: { next: NextStepController; onOpenTask?: (taskId: string) => void }) {
  const { actionSet, actionError, submittingAction, clickAction } = props.next;
  const locale = () => t("common.language") as Locale;
  const copy = () => NEXT_STEP_COPY[locale()];
  return (
    <If
      when={actionError() !== "expired"}
      else={<Text testID="next-step-actions" role="status" class={`pb-3 text-sm leading-5 text-muted-foreground ${APART}`} style={{ paddingLeft: gutter() }}>{copy().expired}</Text>}
    >
      <If when={actionSet()}>
        {(set) => (
          <If
            when={set().status === "claimed" ? set().scheduleState : undefined}
            else={
              <If when={set().status === "open" && set().actions.length}>
                <View testID="next-step-actions" class={`w-full gap-2 pb-3 ${APART}`} style={{ paddingLeft: gutter() }}>
                  <View accessibilityLabel={copy().cardPrompt} class="flex-row flex-wrap gap-2">
                    <Each of={set().actions} key="index">
                      {(action, index) => {
                        const busy = () => submittingAction() === index();
                        return (
                          <LibraryButton
                            testID={`next-step-action-${index()}`}
                            variant="outline"
                            size="sm"
                            loading={busy()}
                            disabled={submittingAction() !== null}
                            onPress={() => void clickAction(index())}
                            class={`h-auto max-w-full ${dense() ? "min-h-8 py-1" : `rounded-[18px] px-3.5 py-2 ${android() ? "min-h-12" : "min-h-11"}`}`}
                            labelClass={`shrink whitespace-normal ${dense() ? "" : "text-[15px] font-medium leading-5"}`}
                          >
                            <If when={!busy()}><Icon name={action().kind === "schedule" ? "clock" : "messageCircle"} size={16} class={action().kind === "schedule" ? "tint-link" : "tint-muted-foreground"} /></If>
                            {action().label}
                          </LibraryButton>
                        );
                      }}
                    </Each>
                  </View>
                  <If when={actionError() === "failed"}>
                    <Text role="alert" class="text-sm leading-5 text-destructive">{copy().actionFailed}</Text>
                  </If>
                </View>
              </If>
            }
          >
            {(state) => (
              <View
                testID="next-step-schedule-status"
                accessibilityLiveRegion="polite"
                class={`mb-3 flex-row flex-wrap items-center gap-2 self-start rounded-xl border border-border bg-card px-4 py-3 ${dense() ? "mt-3" : ""}`}
                style={{ marginLeft: gutter() }}
              >
                <If when={state().status !== "setting"} else={<Spinner class="text-muted-foreground" />}>
                  <Icon
                    name={state().status === "waiting_confirmation" ? "clock" : state().status === "scheduled" ? "check" : "x"}
                    size={16}
                    class={state().status === "scheduled" ? "tint-success" : state().status === "waiting_confirmation" ? "tint-link" : "tint-muted-foreground"}
                  />
                </If>
                <Text class="shrink text-sm leading-5 text-foreground">{formatScheduleStateText(state(), locale())}</Text>
                <If when={state().status === "scheduled" && props.onOpenTask}>
                  <TextButton label={copy().viewOrCancel} onPress={() => { const st = state(); if (st.status === "scheduled") props.onOpenTask?.(st.taskId); }} />
                </If>
              </View>
            )}
          </If>
        )}
      </If>
    </If>
  );
}

/** When the next report comes, and the way to change that. */
export type Repeats = { text: string; onChange?: () => void };

/**
 * The conversation. `foot` belongs to the job's latest report, or follows the last message while there is none. `run` shows a run
 * that brought no result. `service` is where the figures of its reports are from, and `repeats` says when the next report comes.
 */
export function Stream(props: {
  room: Room; next?: NextStepController; onOpenTask?: (taskId: string) => void; foot?: JSX.Element; run?: (run: () => JobResult) => JSX.Element;
  service?: string | null; repeats?: (report: ChatMessage) => Repeats | null;
}) {
  const { room } = props;
  const { chat, card, rows } = room;
  /** The request to decide on, under the message that asks. One from another app waits for a running reply, which comes above it. */
  const asked = () => chat.sending() ? null : card();
  const latest = computed(() => chat.shown().findLast(isReport)?.id ?? null);
  const report = () => props.foot ? latest() : null;
  /** The request goes on from the message above it, and needs no mark of its own. */
  const follows = () => { const open = asked(); return open !== null && !("from" in open) && standsUnder(room, open.id) && Boolean((open.batch ?? open.card)?.intro); };
  return (
    <View class="flex-1">
      <If
        when={chat.loaded() || rows().length}
        else={
          <If when={chat.failed()} else={<View class="flex-1 overflow-hidden" style={{ paddingTop: headSpace(), paddingHorizontal: side(20) }}><Loading marked={gutter() > 0} /></View>}>
            <Middle testID="load-failed" problem text={t("common.load_failed")}><Act label={t("common.retry")} onPress={room.reload} /></Middle>
          </If>
        }
      >
        <If when={!rows().length && !asked() && chat.begins}><Middle testID="empty" text={t("chat.empty")} /></If>
        {/* A long conversation opens at what was said last. The list finds that end when it is made, so it waits for the messages. */}
        <List
          ref={room.bindList}
          testID="messages"
          each={rows()}
          keyExtractor={(row) => row.key}
          initialScrollAtEnd
          maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 40 }}
          onScroll={room.scrolled}
          // The shortest row. The list follows its end when a new row turns out taller than this, and not when it turns out shorter.
          estimatedItemSize={24}
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          class={rows().length || asked() || !chat.begins ? "flex-1" : "h-0"}
          contentStyle={{ paddingTop: headSpace(), paddingBottom: FADE, paddingHorizontal: side(20) }}
          // What waits stands at the end. Unlike a row, the footer is never reused, so what was unticked stays so when it scrolls away.
          // Next-step schedule status stays visible outside `!chat.sending()` and `asked()` so "setting" and "waiting_confirmation" are never hidden.
          footer={
            <View>
              <If when={props.next}>{(next) => <NextStepActions next={next()} onOpenTask={props.onOpenTask} />}</If>
              <If when={asked()} else={<If when={!chat.sending() && !report()}><View class={APART} style={{ paddingLeft: gutter() }}>{props.foot}</View></If>}>
                {(open) => (
                  <View class={`flex-row pb-2 ${standsUnder(room, open().id) ? "" : APART}`}>
                    <If when={gutter()}>{(width) => <View style={{ width: width() }}><If when={!follows()}><Mark size={MARK} mood="needs" /></If></View>}</If>
                    <View class="shrink flex-1"><Decision room={room} open={open()} /></View>
                  </View>
                )}
              </If>
            </View>
          }
        >
          {(row) => (
            <Message
              row={row()} room={room} last={row().key === rows().at(-1)?.key}
              service={props.service}
              repeats={row().message.id === latest() ? props.repeats?.(row().message) : null}
              foot={<><If when={row().message.run}>{(run) => props.run?.(run)}</If><If when={row().message.id === report()}>{props.foot}</If></>}
            />
          )}
        </List>
        {/* Messages go out of sight over the composer, and are not cut there. */}
        <View class={`pointer-events-none absolute inset-x-0 bottom-0 bg-linear-to-t ${dense() ? "from-background to-background/0" : "from-card to-card/0"}`} style={{ height: FADE }} />
        <ToLatest shown={!room.atEnd() && rows().length > 0} fresh={room.fresh()} onPress={room.latest} />
      </If>
    </View>
  );
}

/**
 * The foot of a conversation: what went wrong, words to begin with, and the composer. `ideas` says that the conversation has only
 * just begun, and `onSkills` opens everything Setall knows how to do.
 */
export function Dock(props: { room: Room; next?: NextStepController; ideas?: string[]; onSkills?: () => void }) {
  const { room } = props;
  const { chat, send } = room;
  const rest = () => keyboardFrame().height ? 10 : wide() ? 20 : dense() ? 12 : Math.max(safeArea().bottom + (android() ? 10 : 0), 14);
  /** Words that did not go out say so where they stand. */
  const trouble = () => chat.sending() ? chat.stopFailed() && t("chat.stop_failed") : chat.failed() && chat.loaded() && !chat.unsent().length && t("chat.failed");
  /** Only the latest of the open requests stands in full. */
  const several = () => Math.max(chat.waiting().length, room.requests?.items().length ?? 0) > 1;
  /** News without a place of their own in the messages. A phone's bar shows them. */
  const news = () => !dense() ? null : chat.sending() || chat.failed() ? null : room.requests?.note() || (several() || chat.stopped() && !chat.open() ? room.news() : null);
  const begins = () => !chat.unsent().length && (Boolean(props.ideas?.length) || chat.begins && chat.loaded() && !chat.sending() && !room.rows().length && !room.card());
  return (
    <View class={`w-full ${dense() ? "gap-4 pt-2" : "gap-2.5 pt-1"}`} style={{ paddingBottom: rest(), paddingHorizontal: side(dense() ? 20 : 12) }}>
      <If when={trouble()}>{(text) => <Alert variant="destructive" icon="triangle-alert"><AlertTitle>{text()}</AlertTitle></Alert>}</If>
      <If when={news()}>{(text) => <Text testID="news" role="status" accessibilityLiveRegion="polite" class={`text-muted-foreground ${aside()}`} style={{ paddingLeft: gutter() }}>{text()}</Text>}</If>
      <If when={begins()}>
        <If
          when={dense()}
          else={<View class="flex-row flex-wrap gap-2"><Each of={props.ideas ?? []}>{(idea) => <Idea text={idea()} onPress={() => send(idea())} />}</Each></View>}
        >
          <Ideas onAsk={(words) => send(words)} onSkills={props.onSkills} />
        </If>
      </If>
      <Composer room={room} next={props.next} />
    </View>
  );
}
