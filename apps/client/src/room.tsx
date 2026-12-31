import {
  cleanup, computed, createMotion, effect, fontScale, keyboardFrame, List, platform, safeArea, signal, Text, View, windowSize,
  type InputRef, type JSX, type ListRef, type MotionSpec, type PasteEvent,
} from "nsh";
import { Button, Checkbox, Input, TextView } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { JobResult } from "../../../packages/protocol/src/api";
import { APPROVAL_COPY, inferApprovalLocale } from "../../../packages/protocol/src/approval-copy";
import { answeredIndices, batchCopy, ROW_BREAK, webBatchCard } from "../../../packages/protocol/src/batch-selection";
import { CHAT_UPLOAD_MAX_BYTES } from "../../../packages/protocol/src/chat-upload-limits";
import type { Locale } from "../../../packages/protocol/src/locale";
import { readReport } from "../../../packages/protocol/src/morning-updates";
import { formatScheduleStateText, NEXT_STEP_COPY } from "../../../packages/protocol/src/next-step-actions";
import { docAccessMessage, parseApprovalCardContent, parseChatSignIn, scheduledReply, settledApproval, withoutPromptAnswers, type ChatPromptOption, type ChatSignInSettled } from "../../../packages/protocol/src/web-chat";
import type { Chat, ChatMessage, OpenPrompt } from "./chat";
import { Attachments, createPictures, isPicture, readReply } from "./files";
import { createNextStep, type NextStepController } from "./next-step";
import type { AwayRequest, Requests } from "./requests";
import { openLink, serverUrl } from "./session";
import { android, barItem, Card, Cta, divided, Icon, IconButton, Idea, RIPPLE, RoundBack, Row, TextButton, tickBox, topSpace, wide, type Mood } from "./ui";
import { Headline, Parts, partsOf, PROSE, PROSE_PARTS } from "./update";
import { AttachButton, createUploads, Tray } from "./uploads";
import { createVoice, VoiceBar } from "./voice";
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

  effect(() => {
    if (!chat.sending()) return;
    now.set(Date.now());
    const timer = setInterval(() => now.set(Date.now()), 15_000);
    cleanup(() => clearInterval(timer));
  });

  // What did not go out is back in the composer, ahead of anything written since.
  effect(() => {
    const back = chat.returned();
    if (!back) return;
    draft.update((text) => text.trim() ? [back.text, text].filter(Boolean).join("\n") : back.text);
    uploads.put(back.files);
    suggested = back.suggested ?? suggested;
    chat.returned.set(null);
  });
  effect(() => { if (!draft().trim()) suggested = null; });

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

  /** What the person should know now. Empty when Waka just waits for them. */
  const news = () => {
    if (voice.phase() === "recording") return t("face.listening");
    if (chat.failed()) return t(chat.loaded() ? "face.failed" : "face.offline");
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

  /** Goes to what waits, or to the composer when nothing does. */
  function follow() {
    if (chat.failed() && !chat.loaded()) return void chat.refresh();
    if (!card() && !chat.sending()) return write();
    input?.blur();
    list?.scrollToEnd({ animated: true });
  }

  /** Brings one of several open requests of the conversation to its end, where the card stands. */
  function pick(id: string) {
    chat.picked.set(id);
    list?.scrollToEnd({ animated: true });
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
      draft.set("");
      uploads.clear();
    }
    input?.commitComposition();
    for (const { name, file, stored } of files) if (file && stored && isPicture(name)) pictures.keep(stored.url, file);
    void chat.send(text, undefined, files, from);
    // Whoever has scrolled up to read wants to see what they just said.
    setTimeout(() => list?.scrollToEnd({ animated: true }), 60);
  }

  async function attach(kind: "photos" | "files") {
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
    bind: (ref: InputRef) => { input = ref; },
    bindList: (ref: ListRef) => { list = ref; },
    /** How the window shows a doc. */
    bindReader: (show: (doc: Doc) => void) => { read = show; },
  };
}

export type Room = ReturnType<typeof createRoom>;

/** The bar's height, as tall as a finger is wide and a little more. */
const BAR = 47;

/** How far the messages keep from the top of the window. */
const barSpace = () => topSpace() + BAR + 14;

/** How wide the sidebar of a desktop window is. */
export const SIDEBAR = 248;

/** How wide a conversation gets: its bar, messages and composer share one column, whose lines are still easy to read. */
const COLUMN = 680;
/** How far that column keeps from the sides, and at least `least`. */
const side = (least: number) => Math.max(least, (windowSize().width - (wide() ? SIDEBAR : 0) - COLUMN) / 2);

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

/**
 * What floats over a conversation: the way back, what it is about, and beside it what belongs to it. The line under the name
 * gives way to news. `opens` says what a press does when it does more than bring the news on screen.
 */
export function Bar(props: { room: Room; onBack?: () => void; tile: JSX.Element; title: string; about: string; opens?: { label: string; onPress: () => void }; children?: JSX.Element }) {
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
            <Text testID="news" accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.2} class={`truncate text-[13px] leading-4 ${news() && props.room.mood() !== "working" ? "font-medium text-link" : "text-muted-foreground"}`}>{news() || props.about}</Text>
          </View>
          <If when={props.opens}><Icon name="chevronDown" size={18} class="tint-muted-foreground" /></If>
        </Button>
        {props.children}
      </View>
    </View>
  );
}

/** Table columns are measured at the normal text size, so large text would break numbers in two. */
const roomyCell = () => fontScale() > 1 ? { minWidth: 92 * fontScale() } : null;

function Message(props: { message: ChatMessage; room: Room; foot?: JSX.Element }) {
  const { chat } = props.room;
  const mine = () => props.message.role === "user";
  const live = () => props.message.id.startsWith("live:");
  const settled = () => !mine() && !live();
  const open = () => chat.waiting().find(({ id }) => id === props.message.id) ?? null;
  const scheduled = computed(() => settled() ? scheduledReply(props.message.text) : null);
  const signIn = computed(() => settled() ? parseChatSignIn(props.message.text, new URL(serverUrl("/")).origin) : null);
  const access = computed(() => settled() ? docAccessMessage(props.message.text) : null);
  const prompt = computed(() => settled() ? chat.promptOf(props.message.id) : null);
  /** A batch that no longer waits, and which of its rows were sent, from 1. Null where nobody chose on its card. */
  const batch = computed(() => {
    const card = prompt() && !open() ? webBatchCard(prompt()!.prompt.body) : null;
    const locale = inferApprovalLocale(card?.heading);
    return card && { ...card, copy: APPROVAL_COPY[locale], sent: answeredIndices(prompt()?.selectedLabel, card, locale) };
  });
  const approval = computed(() => prompt()?.prompt.kind === "approval" && !open()?.batch ? parseApprovalCardContent(batch()?.heading ?? prompt()!.prompt.body) : null);
  const prose = () => (open()?.batch ?? batch())?.intro ?? approval()?.intro ?? prompt()?.prompt.body ?? scheduled()?.body ?? signIn()?.body ?? access()?.body ?? withoutPromptAnswers(props.message.text);
  /** A finished reply, apart from the docs and files it links. */
  const reply = computed(() => {
    if (!settled()) return null;
    const report = readReport(prose());
    const rest = report?.rest ?? prose();
    return { files: readReply(prose()).files, report, parts: partsOf(readReply(rest).document ?? TextView.parse(rest)) };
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
  return (
    <View class={mine() ? "max-w-[78%] items-end gap-2 self-end" : "w-full gap-3.5"}>
      <If when={scheduled()}>
        <Text class="text-[13px] leading-5 text-muted-foreground">{scheduled()?.heading}</Text>
      </If>
      <If when={live() && prose()}>
        <TextView markdown={prose()} selectable options={{ streaming: true }} class={PROSE} classes={PROSE_PARTS} styles={{ tableCell: roomyCell() }} onLinkPress={({ url }) => visit(url)} />
      </If>
      <If when={reply()?.report}>{(report) => <Headline of={report()} />}</If>
      <Parts of={reply()?.parts ?? []} onLink={visit} />
      <Attachments of={mine() ? props.message.files ?? [] : reply()?.files ?? []} pictures={props.room.pictures} onOpen={visit} />
      <If when={mine() && props.message.text}>
        <View class="rounded-[18px] bg-bubble px-4 py-2.5">
          <Text class="select-text text-base leading-6 text-foreground">{props.message.text}</Text>
        </View>
      </If>
      <If when={signIn()}>
        {(link) => (
          <Card>
            <If
              when={link().settled}
              else={<Row title={t("chat.connect", { service: link().service })} onPress={() => openLink(link().url)} />}
            >
              <View class="px-4 py-3">
                <Text class="text-base font-semibold leading-[22px] text-foreground">{link().service}</Text>
                <Text class="text-sm leading-5 text-muted-foreground">{ended(link().settled!)}</Text>
              </View>
            </If>
          </Card>
        )}
      </If>
      {/* The list reuses a row for another message, whose request then has its own card. */}
      <Each of={access()?.request ? [access()!.request!] : []} key={({ docId, memberId }) => `${docId} ${memberId}`}>{(request) => <AccessRequest request={request()} />}</Each>
      <If when={open()?.card}>
        {(asked) => (
          // The latest request stands in full under the conversation. The others wait here for a press.
          <If when={props.room.card()?.id !== props.message.id || chat.items().at(-1)?.id !== props.message.id}>
            <Card><Row testID="request" title={asked().heading} detail={asked().details[0]} onPress={() => props.room.pick(props.message.id)} /></Card>
          </If>
        )}
      </If>
      <If when={approval() && !open()}>
        <Card class="gap-0.5 px-4 py-3">
          <Text class="text-base font-semibold leading-[22px] text-foreground">{approval()?.heading}</Text>
          <Each of={approval()?.details ?? []}>{(detail) => <Text class="text-sm leading-5 text-muted-foreground">{detail()}</Text>}</Each>
          <Each of={batch()?.rows ?? []} key="index">
            {(row, index) => {
              const sent = () => batch()?.sent?.includes(index() + 1);
              return (
                <View class="flex-row gap-2 pt-2">
                  <If when={batch()?.sent?.length}>
                    <View accessible role="image" accessibilityLabel={sent() ? batch()?.copy.approved : batch()?.copy.denied} class="h-[21px] justify-center">
                      <Icon name={sent() ? "check" : "x"} size={16} class={sent() ? "tint-success" : "tint-muted-foreground"} />
                    </View>
                  </If>
                  <View class="shrink flex-1">
                    <Text class="text-[15px] leading-[21px] text-foreground">{readRow(row()).title}</Text>
                    <If when={readRow(row()).detail}>{(detail) => <Text class="text-sm leading-5 text-muted-foreground">{detail()}</Text>}</If>
                  </View>
                </View>
              );
            }}
          </Each>
          <If when={decision()}>
            {(ended) => <Text testID="decision" class={`${batch() ? "pt-2" : "pt-1"} text-sm leading-5 ${ended().outcome === "expired" ? "text-muted-foreground" : "font-semibold text-foreground"}`}>{ended().label}</Text>}
          </If>
        </Card>
      </If>
      <If when={prompt()?.prompt.kind === "choice" && open() && !open()?.batch}>
        <Card>
          <Each of={prompt()?.prompt.options ?? []} key="index">
            {(option, index) => <Row class={divided(index())} title={option().label} onPress={() => props.room.answer(option())} />}
          </Each>
        </Card>
      </If>
      <If when={prompt()?.prompt.kind === "choice" && !open() && prompt()?.selectedLabel}>
        <Card class="self-start px-4 py-3">
          <Text testID="decision" class="text-base font-semibold leading-[22px] text-foreground">{prompt()?.selectedLabel}</Text>
        </Card>
      </If>
      {props.foot}
    </View>
  );
}

/** A result of the job itself, and not something said about it. */
const isReport = ({ id, role, text }: ChatMessage) => role === "assistant" && (/^(?:result:|run-)/.test(id) || readReport(text) !== null);

/** The page of a conversation. Files that are dropped anywhere on it join the message in its composer. */
export function Conversation(props: { room: Room; testID: string; children: JSX.Element }) {
  const { uploads, write } = props.room;
  const over = signal(false);
  return (
    <View
      testID={props.testID}
      // On a computer the composer keeps the keyboard when the person clicks somewhere on the page.
      focusable={platform.desktop ? false : undefined}
      class="flex-1 bg-card pb-[env(keyboard-inset-height)]"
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
        <View testID="drop" class="pointer-events-none absolute inset-2 z-20 items-center justify-center gap-3 rounded-[24px] border-2 border-dashed border-link/60 bg-card/90">
          <Icon name="paperclip" size={28} class="tint-link" />
          <Text class="text-base font-medium text-foreground">{t("chat.drop")}</Text>
        </View>
      </If>
    </View>
  );
}

/** Clickable follow-up buttons below Waka's latest reply, plus live schedule status feedback. */
function NextStepActions(props: { next: NextStepController; onOpenTask?: (taskId: string) => void }) {
  const { actionSet, actionError, submittingAction, clickAction } = props.next;
  const locale = () => t("common.language") as Locale;
  const copy = () => NEXT_STEP_COPY[locale()];
  return (
    <If
      when={actionError() !== "expired"}
      else={<Text testID="next-step-actions" role="status" class="text-sm leading-5 text-muted-foreground">{copy().expired}</Text>}
    >
      <If when={actionSet()}>
        {(set) => (
          <If
            when={set().status === "claimed" ? set().scheduleState : undefined}
            else={
              <If when={set().status === "open" && set().actions.length}>
                <View testID="next-step-actions" class="w-full gap-2">
                  <View accessibilityLabel={copy().cardPrompt} class="flex-row flex-wrap gap-2">
                    <Each of={set().actions} key="index">
                      {(action, index) => {
                        const busy = () => submittingAction() === index();
                        return (
                          <Button
                            testID={`next-step-action-${index()}`}
                            disabled={submittingAction() !== null}
                            onPress={() => void clickAction(index())}
                            android={RIPPLE}
                            class="min-h-11 flex-row items-center gap-2 rounded-[18px] border border-border bg-card px-3.5 py-2 active:bg-muted disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-link"
                          >
                            <Icon
                              name={busy() ? "loader" : action().kind === "schedule" ? "clock" : "messageCircle"}
                              size={16}
                              class={action().kind === "schedule" && !busy() ? "tint-link" : "tint-muted-foreground"}
                            />
                            <Text class="shrink text-[15px] font-medium leading-5 text-foreground">{action().label}</Text>
                          </Button>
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
                class="flex-row flex-wrap items-center gap-2 self-start rounded-2xl border border-border bg-muted px-3.5 py-2.5"
              >
                <Icon
                  name={state().status === "setting" ? "loader" : state().status === "waiting_confirmation" ? "clock" : state().status === "scheduled" ? "check" : "x"}
                  size={16}
                  class={state().status === "scheduled" ? "tint-success" : state().status === "waiting_confirmation" ? "tint-link" : "tint-muted-foreground"}
                />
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

/** The conversation under its bar. `foot` belongs to the job's latest report, or follows the last message while there is none. `run` shows a run that brought no result. */
export function Stream(props: { room: Room; next?: NextStepController; onOpenTask?: (taskId: string) => void; foot?: JSX.Element; run?: (run: () => JobResult) => JSX.Element }) {
  const { chat, card } = props.room;
  /** The request to decide on, under the message that asks. One from another app waits for a running reply, which comes above it. */
  const asked = () => chat.sending() ? null : card();
  const report = computed(() => props.foot ? chat.shown().findLast(isReport)?.id ?? null : null);
  return (
    // A conversation starts under the bar, and a long one opens at what was said last. The list finds that end when it is made, so it waits for the messages.
    <If when={chat.loaded() || chat.shown().length} else={<View class="flex-1" />}>
      <List
        ref={props.room.bindList}
        testID="messages"
        each={chat.shown()}
        keyExtractor={(message) => message.id}
        initialScrollAtEnd
        maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 40 }}
        // The shortest row. The list follows its end when a new row turns out taller than this, and not when it turns out shorter.
        estimatedItemSize={24}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        class="flex-1"
        contentStyle={{ gap: 18, paddingTop: barSpace() + (android() ? 14 : 0), paddingBottom: 16, paddingHorizontal: side(20) }}
        // What waits stands at the end. Unlike a row, the footer is never reused, so what was unticked stays so when it scrolls away.
        // Next-step schedule status stays visible outside `!chat.sending()` and `asked()` so "setting" and "waiting_confirmation" are never hidden.
        footer={
          <View class="gap-3">
            <If when={props.next}>{(next) => <NextStepActions next={next()} onOpenTask={props.onOpenTask} />}</If>
            <If when={asked()} else={<If when={!chat.sending() && !report()}>{props.foot}</If>}>
              {(open) => <Decision room={props.room} open={open()} />}
            </If>
          </View>
        }
      >
        {(message) => <Message message={message()} room={props.room} foot={<><If when={message().run}>{(run) => props.run?.(run)}</If><If when={message().id === report()}>{props.foot}</If></>} />}
      </List>
    </If>
  );
}

/** How long a card from another app takes no press after it appears. */
const ARRIVAL_MS = 700;

/** What a row of a batch is about, and what else it says. The server writes both in one line (`batchPrompt`), for Markdown. An email of several paragraphs keeps them. */
function readRow(row: string) {
  const [head = "", ...letter] = row.split(ROW_BREAK).map((line) => line.replace(/\\([\\`*_[\]<>~|])/g, "$1"));
  const [title, about, ...rest] = head.split(" — ");
  return { title, detail: [about, rest.join(" — "), letter.join("\n")].filter(Boolean).join("\n") };
}

/** The request that waits for the person, whole, with every answer the server offers. */
function Decision(props: { room: Room; open: OpenPrompt | AwayRequest }) {
  const id = computed(() => props.open.id);
  /** Rows of a batch the person left out, from 1. */
  const left = signal<number[]>([]);
  effect(() => { id(); left.set([]); });
  const batch = () => props.open.batch;
  const copy = () => batchCopy(batch()?.heading ?? "", inferApprovalLocale(batch()?.heading));
  const chosen = () => batch()?.rows.map((_, index) => index + 1).filter((row) => !left().includes(row)) ?? [];
  const options = () => props.open.prompt.options;
  const { requests } = props.room;
  /** Set when the request comes from another app. */
  const away = () => "from" in props.open ? props.open : null;
  /** These cards appear by themselves, where the last one was. A tap meant for that must not approve them. */
  const arriving = signal(true);
  effect(() => {
    id();
    arriving.set(true);
    const timer = setTimeout(() => arriving.set(false), ARRIVAL_MS);
    cleanup(() => clearTimeout(timer));
  });
  const busy = () => Boolean(away()) && (arriving() || requests?.answering() !== null);

  function answer(option: ChatPromptOption) {
    const request = away();
    if (!request) return props.room.answer(option);
    Haptics.impact("medium");
    void requests?.answer(request, option);
  }

  function answerBatch(rows: number[]) {
    const { id: interactionId, heading, rows: all } = batch()!;
    answer({
      index: rows.length ? 1 : 2, tone: rows.length ? "primary" : "default",
      label: rows.length ? `${copy().sent} ${rows.join(", ")}` : copy().deny,
      answer: { interactionId: interactionId.split(".")[1]!, optionId: rows.length ? "approve" : "deny" },
      batch: { interactionId, selection: rows.join(",") || "NONE", preview: JSON.stringify([heading, all]) },
    });
  }

  return (
    <View testID="approval" class="w-full gap-3">
      <View>
        <If when={away() ? t("decision.from", { app: away()!.from }) : props.open.about}>{(source) => <Text class="pb-1 text-[13px] leading-5 text-muted-foreground">{source()}</Text>}</If>
        <Text role="header" class="text-[17px] font-semibold leading-6 text-foreground">{props.open.card?.heading}</Text>
      </View>
      <If when={props.open.card?.details.length}>
        <Card>
          <View class="gap-1 px-4 py-3">
            <Each of={props.open.card?.details ?? []} key="index">{(detail) => <Text class="select-text text-[15px] leading-[22px] text-foreground">{detail()}</Text>}</Each>
          </View>
        </Card>
      </If>
      <If when={batch()}>
        <Card>
          <Each of={batch()?.rows ?? []} key="index">
            {(row, index) => (
              <Checkbox
                checked={!left().includes(index() + 1)}
                onChange={({ checked }) => {
                  Haptics.selection();
                  left.update((rows) => checked ? rows.filter((other) => other !== index() + 1) : [...rows, index() + 1]);
                }}
                class={`min-h-14 flex-row-reverse items-center gap-3 px-4 py-3 ${divided(index())}`}
                indicatorClass={tickBox}
                indicator={<If when={!left().includes(index() + 1)}><Icon name="check" size={15} class="tint-white" /></If>}
              >
                <View class="shrink flex-1">
                  <Text class="text-base font-semibold leading-[22px] text-foreground">{readRow(row()).title}</Text>
                  <If when={readRow(row()).detail}>{(detail) => <Text class="text-[15px] leading-[21px] text-muted-foreground">{detail()}</Text>}</If>
                </View>
              </Checkbox>
            )}
          </Each>
        </Card>
      </If>
      <If when={away() && !options().length}><Text class="text-[15px] leading-[23px] text-foreground">{t("decision.elsewhere", { app: away()?.from ?? "" })}</Text></If>
      <If when={requests?.failed() === props.open.id}><Text role="alert" class="text-sm leading-5 text-destructive">{t("decision.failed", { app: away()?.from ?? "" })}</Text></If>
      <View class="flex-row flex-wrap gap-2.5">
        <If when={batch()}>
          <Cta small label={`${copy().send} (${chosen().length})`} disabled={busy() || !chosen().length} onPress={() => answerBatch(chosen())} />
          <Cta small look="quiet" label={copy().deny} disabled={busy()} onPress={() => answerBatch([])} />
        </If>
        <Each of={batch() ? [] : options()} key="index">
          {(option, index) => <Cta small look={index() ? "quiet" : "solid"} label={option().label} disabled={busy()} onPress={() => answer(option())} />}
        </Each>
      </View>
    </View>
  );
}

function Composer(props: { room: Room; next?: NextStepController }) {
  const { chat, draft, uploads, voice, ready, send } = props.room;
  /** What the person writes now says what should change about the request. Some take only their buttons. */
  const revising = () => {
    const open = chat.sending() ? null : chat.open();
    return open?.prompt.kind === "approval" && !open.apart;
  };
  const step = props.next ?? createNextStep(props.room);
  return (
    <View class="rounded-[29px] border border-border bg-card shadow-lg shadow-black/5">
      <Tray uploads={uploads} />
      <View class="min-h-14 flex-row items-end p-[5px]">
        <If when={!voice.phase()} else={<VoiceBar voice={voice} />}>
          <AttachButton uploads={uploads} onPick={(kind) => void props.room.attach(kind)} />
          <View class="flex-1">
            <Input
              ref={props.room.bind}
              testID="composer"
              accessibilityLabel={t("chat.placeholder")}
              accessibilityHint={step.text() ? t("chat.suggested", { text: step.text()! }) : undefined}
              placeholder={step.text() ? "" : t(revising() ? "decision.revise_placeholder" : "chat.placeholder")}
              multiline
              autoFocus={platform.desktop}
              submitBehavior={platform.desktop ? "submit" : "newline"}
              onSubmit={() => send()}
              onFocus={() => step.typing.set(true)}
              onBlur={() => step.typing.set(false)}
              value={draft()}
              onChange={({ value }) => draft.set(value)}
              onCompositionChange={({ composing }) => step.composing.set(composing)}
              pasteBehavior="report"
              pasteMaxSize={CHAT_UPLOAD_MAX_BYTES}
              onPaste={props.room.paste}
              class={`min-h-[46px] py-3 text-base text-foreground caret-link placeholder:text-muted-foreground ${step.text() ? "absolute inset-0" : "max-h-36"}`}
            />
            {/* It gives the field its height, so all of it can be read, and lets a press through to the field. */}
            <If when={step.text()}>
              {(text) => (
                <View testID="next-step" class="pointer-events-none min-h-[46px] flex-row items-end">
                  <Text accessibilityElementsHidden class="shrink py-3 text-base text-muted-foreground">{text()}</Text>
                  <If when={platform.desktop} else={<IconButton icon="arrowUpLeft" label={t("chat.use_suggestion")} onPress={() => step.accept("touch")} tint="tint-muted-foreground" size={18} class="pointer-events-auto -ml-2 h-[46px]" />}>
                    <Text accessibilityElementsHidden class={`mb-[15px] ml-2 rounded border border-border px-1 text-xs text-muted-foreground ${step.typing() ? "" : "opacity-0"}`}>Tab</Text>
                  </If>
                </View>
              )}
            </If>
          </View>
          <IconButton icon="mic" label={t("voice.start")} onPress={voice.start} tint="tint-muted-foreground" class="h-[46px]" />
          <If
            when={chat.sending() && !chat.greeting() && !draft().trim() && !uploads.items().length}
            else={<IconButton icon="arrowUp" label={t("chat.send")} disabled={!ready()} onPress={() => send()} tint="tint-white" fill={ready() ? "primary" : "off"} class="h-[46px] w-[46px]" />}
          >
            <IconButton icon="stop" label={t("chat.stop")} onPress={props.room.stop} tint="tint-background" fill="dark" class="h-[46px] w-[46px]" />
          </If>
        </If>
      </View>
    </View>
  );
}

/** The foot of a conversation: what went wrong, words to begin with, and the composer. */
export function Dock(props: { room: Room; next?: NextStepController; ideas?: string[] }) {
  const { chat, send } = props.room;
  const rest = () => keyboardFrame().height ? 10 : wide() ? 20 : Math.max(safeArea().bottom + (android() ? 10 : 0), 14);
  const trouble = () => chat.sending() ? chat.stopFailed() && t("chat.stop_failed") : chat.failed() && chat.loaded() && t("chat.failed");
  return (
    <View class="w-full gap-2.5 pt-1" style={{ paddingBottom: rest(), paddingHorizontal: side(12) }}>
      <If when={trouble()}>{(text) => <Text role="alert" class="px-3 text-sm leading-5 text-destructive">{text()}</Text>}</If>
      <If when={props.ideas?.length}>
        <View class="flex-row flex-wrap gap-2">
          <Each of={props.ideas}>{(idea) => <Idea text={idea()} onPress={() => send(idea())} />}</Each>
        </View>
      </If>
      <Composer room={props.room} next={props.next} />
    </View>
  );
}
