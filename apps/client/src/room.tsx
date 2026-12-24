import {
  cleanup, computed, createMotion, effect, fontScale, keyboardFrame, LayoutAnimation, List, platform, reduceMotion, safeAreaInsets, Scroll, signal, Text, untracked, View, windowSize,
  type InputRef, type JSX, type ListRef, type MotionSpec,
} from "nsh";
import { Button, Checkbox, Input, TextView } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { inferApprovalLocale } from "../../../packages/protocol/src/approval-copy";
import { batchCopy } from "../../../packages/protocol/src/batch-selection";
import { parseApprovalCardContent, parseChatSignIn, scheduledReply, settledApproval, withoutPromptAnswers, type ChatPromptOption } from "../../../packages/protocol/src/web-chat";
import type { Chat, ChatMessage, OpenPrompt } from "./chat";
import { Attachments, createPictures, readReply } from "./files";
import type { AwayRequest, Requests } from "./requests";
import { openLink, serverUrl } from "./session";
import { Cta, Eyes, Icon, IconButton, Row, wide, type Mood } from "./ui";
import { createVoice, VoiceBar } from "./voice";
import { linkedDoc, type Doc } from "./workspace";

/** What the conversation looks like right now, apart from its messages. */
export function createRoom(chat: Chat, requests: Requests) {
  const draft = signal("");
  /** The cursor is in the composer. */
  const writing = signal(false);
  /** Waka's own introduction does not make a conversation yet. */
  const started = () => Boolean(chat.open()) || chat.items().length > 1 || chat.items()[0]?.role === "user";
  /**
   * The phone's face is a capsule now. `Head` moves it there once there is a conversation or the person begins to write. It
   * opens as one, because most people come back to a conversation, and grows if there turns out to be none.
   */
  const talking = signal(true);
  /** The request whose card the person put away to answer in words. */
  const aside = signal<string | null>(null);
  /** Requests from other apps that the person left for later. */
  const later = signal<string[]>([]);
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
    const words = chat.returned();
    if (words === null) return;
    draft.update((text) => text.trim() ? `${words}\n${text}` : words);
    chat.returned.set(null);
  });

  /** What was said goes where the cursor would be next, after a space only where the script has them. */
  const voice = createVoice((words) => {
    draft.update((text) => `${text}${/[\x21-\x7e]$/.test(text) ? " " : ""}${words}`);
    // On a phone the keyboard would cover what the person wants to read first.
    if (platform.desktop) setTimeout(() => input?.focus(), 60);
  });

  /** The request on screen as a card. */
  const card = computed((): OpenPrompt | AwayRequest | null => {
    const open = chat.open();
    if (!open) return requests.items().find((item) => !later().includes(item.id)) ?? null;
    if (open.prompt.kind !== "approval" && !open.batch) return null;
    // In a wide window the card stands in the conversation, out of the composer's way.
    return aside() === open.id && !wide() ? null : open;
  });
  /** The conversation has nothing to say itself, and something waits in another app. */
  const away = () => !chat.open() && !chat.sending() && requests.items().length;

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
    if (requests.note()) return requests.note();
    const open = chat.open();
    if (open?.prompt.kind === "choice") return t("face.question");
    const asks = chat.waiting().length;
    if (asks) return asks > 1 ? t("face.asks_many", { count: asks }) : t("face.asks");
    if (chat.greeting()) return t("face.greeting");
    if (chat.sending()) {
      const minutes = Math.floor((now() - chat.since()) / 60_000);
      return minutes ? t("face.working_minutes", { minutes }) : t("face.working");
    }
    const waiting = away();
    if (waiting) return waiting > 1 ? t("face.asks_many", { count: waiting }) : t("face.asks");
    if (chat.stopped()) return t("face.stopped");
    return "";
  };
  const line = () => news() || (chat.loaded() ? t("face.idle") : "");

  /** Pressing the face goes to what it says: the request or the work it speaks of, or else a word from the person. */
  function follow() {
    if (chat.failed() && !chat.loaded()) return void chat.refresh();
    if (away()) {
      later.set([]);
      input?.blur();
      return void list?.scrollToEnd({ animated: true });
    }
    if (!chat.open() && !chat.sending()) return write();
    pick(null);
  }

  /** Brings a request of the conversation on screen: this one, or the one that comes first. */
  function pick(id: string | null) {
    if (id) chat.picked.set(id);
    aside.set(null);
    list?.scrollToEnd({ animated: true });
  }

  /** Writing is a choice too: the card waits in the conversation meanwhile. */
  function compose() {
    aside.set(chat.open()?.id ?? null);
    writing.set(true);
  }

  /** Leaves the request on screen for later. The face brings it back. */
  function postpone() {
    aside.set(chat.open()?.id ?? null);
    later.set(requests.items().map((item) => item.id));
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
    aside.set(chat.open()?.id ?? null);
    // The input may only now take the card's place.
    setTimeout(() => input?.focus(), 60);
  }

  function send() {
    const text = draft().trim();
    if (!text || chat.greeting()) return;
    Haptics.impact("light");
    draft.set("");
    input?.commitComposition();
    void chat.send(text);
  }

  function answer(option: ChatPromptOption) {
    Haptics.impact("medium");
    void chat.answer(option);
  }

  function stop() {
    Haptics.impact("medium");
    void chat.stop();
  }

  /** Takes the cursor out of the composer, and says whether that brings the face back. */
  function rest() {
    if (!writing() || started() || draft().trim()) return false;
    input?.blur();
    return true;
  }

  return {
    chat, requests, draft, writing, voice, talking, aside, card, mood, news, line, follow, pick, compose, postpone, visit, write, send, answer, stop, rest,
    picture: createPictures(),
    /** A request waits that is not on screen as a card. */
    waits: () => !card() && Boolean(chat.open() || away()),
    // Computed, so that a new message does not restart the face's motion.
    engaged: computed(() => started() || requests.items().length > 0 || writing() || Boolean(voice.phase()) || Boolean(draft().trim()) || !chat.loaded() && !chat.failed()),
    leave: () => { writing.set(false); },
    bind: (ref: InputRef) => { input = ref; },
    bindList: (ref: ListRef) => { list = ref; },
    /** How the window shows a doc. */
    bindReader: (show: (doc: Doc) => void) => { read = show; },
  };
}

export type Room = ReturnType<typeof createRoom>;

/** The face at home, as large as a person's picture on a contact card. */
const FACE = 64;

/** Where the phone's header stands: Waka's face at home, a capsule over the conversation from its first word on. */
export function headSpace(room: Room) {
  const insets = safeAreaInsets();
  const top = () => Math.max(insets().top, platform.desktop ? titleBar().height : 0) + 4;
  const height = () => top() + (room.talking() ? 68 : FACE + 60);
  return { top, height };
}

/** How long the face winds up before it moves. */
const WIND_UP = 140;

/** The way between circle and capsule. */
const PATH = {
  shrink: { duration: 340, bezier: [0.45, 0, 0.15, 1] },
  grow: { duration: 420, bezier: [0.4, 0, 0.2, 1.1] },
} satisfies Record<string, { duration: number; bezier: [number, number, number, number] }>;

/**
 * The face moves as a drawn character does: it winds up, stretches along its way, squashes where it lands and settles. The
 * eyes trail the body and blink on landing, and the words come last. Tracks without a first frame start where the last left off.
 */
const ACT = {
  shrink: {
    windUp: { duration: WIND_UP, easing: "easeOut", keyframes: { scaleX: [{ offset: 1, value: 1.08 }], scaleY: [{ offset: 1, value: 0.9 }] } },
    crouch: { duration: WIND_UP, easing: "easeOut", keyframes: { translateY: [{ offset: 1, value: 4 }], scaleY: [{ offset: 1, value: 0.7 }] } },
    body: {
      duration: 600, easing: "easeInOut", keyframes: {
        scaleX: [{ offset: 0.22, value: 0.93 }, { offset: 0.5, value: 1.12 }, { offset: 0.7, value: 0.96 }, { offset: 0.86, value: 1.015 }, { offset: 1, value: 1 }],
        scaleY: [{ offset: 0.22, value: 1.08 }, { offset: 0.5, value: 0.84 }, { offset: 0.7, value: 1.08 }, { offset: 0.86, value: 0.98 }, { offset: 1, value: 1 }],
        translateY: [{ offset: 0.5, value: -3 }, { offset: 0.7, value: 2 }, { offset: 1, value: 0 }],
      },
    },
    eyes: {
      duration: 680, easing: "easeInOut", keyframes: {
        translateY: [{ offset: 0.25, value: 5 }, { offset: 0.55, value: -3 }, { offset: 0.75, value: 1 }, { offset: 1, value: 0 }],
        scaleY: [{ offset: 0.25, value: 1.15 }, { offset: 0.55, value: 1 }, { offset: 0.68, value: 0.1 }, { offset: 0.82, value: 1.1 }, { offset: 1, value: 1 }],
      },
    },
    words: { duration: 300, delay: 250, easing: "easeOut", keyframes: { opacity: [0, 1], translateX: [-8, { offset: 0.6, value: 2 }, 0], translateY: [0, 0] } },
  },
  grow: {
    windUp: { duration: WIND_UP, easing: "easeOut", keyframes: { scaleX: [{ offset: 1, value: 1.1 }], scaleY: [{ offset: 1, value: 0.82 }] } },
    crouch: { duration: WIND_UP, easing: "easeOut", keyframes: { translateY: [{ offset: 1, value: 2 }], scaleY: [{ offset: 1, value: 0.4 }] } },
    body: {
      duration: 620, easing: "easeInOut", keyframes: {
        scaleX: [{ offset: 0.25, value: 0.96 }, { offset: 0.5, value: 0.94 }, { offset: 0.72, value: 1.05 }, { offset: 0.88, value: 0.99 }, { offset: 1, value: 1 }],
        scaleY: [{ offset: 0.25, value: 1.04 }, { offset: 0.5, value: 1.08 }, { offset: 0.72, value: 0.94 }, { offset: 0.88, value: 1.015 }, { offset: 1, value: 1 }],
      },
    },
    eyes: {
      duration: 700, easing: "easeInOut", keyframes: {
        translateY: [{ offset: 0.25, value: -5 }, { offset: 0.55, value: 4 }, { offset: 0.78, value: -1 }, { offset: 1, value: 0 }],
        scaleY: [{ offset: 0.2, value: 0.1 }, { offset: 0.5, value: 1.12 }, { offset: 0.75, value: 0.97 }, { offset: 1, value: 1 }],
      },
    },
    words: { duration: 320, delay: 280, easing: "easeOut", keyframes: { opacity: [0, 1], translateX: [0, 0], translateY: [10, { offset: 0.6, value: -2 }, 0] } },
  },
  /** The capsule's news: a hop when it needs the person, a nod otherwise. */
  hop: {
    duration: 640, easing: "easeInOut", keyframes: {
      scaleX: [{ offset: 0.16, value: 1.08 }, { offset: 0.4, value: 0.95 }, { offset: 0.62, value: 1.09 }, { offset: 0.82, value: 0.985 }, { offset: 1, value: 1 }],
      scaleY: [{ offset: 0.16, value: 0.86 }, { offset: 0.4, value: 1.1 }, { offset: 0.62, value: 0.86 }, { offset: 0.82, value: 1.03 }, { offset: 1, value: 1 }],
      translateY: [{ offset: 0.16, value: 2 }, { offset: 0.4, value: -6 }, { offset: 0.62, value: 2 }, { offset: 1, value: 0 }],
    },
  },
  nod: {
    duration: 420, easing: "easeInOut", keyframes: {
      scaleX: [{ offset: 0.35, value: 1.05 }, { offset: 0.7, value: 0.985 }, { offset: 1, value: 1 }],
      scaleY: [{ offset: 0.35, value: 0.9 }, { offset: 0.7, value: 1.04 }, { offset: 1, value: 1 }],
      translateY: [{ offset: 1, value: 0 }],
    },
  },
} satisfies Record<string, MotionSpec | Record<string, MotionSpec>>;

/** Waka's face. It is one shape that turns from the circle into the capsule and back. */
export function Head(props: { room: Room; menu: JSX.Element }) {
  const { talking, line, mood, follow, engaged, waits } = props.room;
  const { top, height } = headSpace(props.room);
  const body = createMotion();
  const eyes = createMotion();
  const words = createMotion();

  effect(() => {
    const next = engaged();
    const act = next ? ACT.shrink : ACT.grow;
    if (next === untracked(talking)) {
      // The person changed their mind while it wound up.
      void body.play({ duration: WIND_UP, keyframes: { scaleX: [{ offset: 1, value: 1 }], scaleY: [{ offset: 1, value: 1 }] } });
      void eyes.play({ duration: WIND_UP, keyframes: { translateY: [{ offset: 1, value: 0 }], scaleY: [{ offset: 1, value: 1 }] } });
      void words.play({ duration: WIND_UP, keyframes: { opacity: [{ offset: 1, value: 1 }] } });
      return;
    }
    if (reduceMotion()) return talking.set(next);
    void body.play(act.windUp);
    void eyes.play(act.crouch);
    void words.play({ duration: WIND_UP - 20, keyframes: { opacity: [{ offset: 1, value: 0 }] } });
    const move = setTimeout(() => {
      LayoutAnimation.configureNext({
        duration: 400, create: { type: "easeOut", property: "opacity" },
        update: { type: "bezier", ...PATH[next ? "shrink" : "grow"] },
        delete: { type: "easeIn", property: "opacity", duration: 120 },
      });
      talking.set(next);
      void body.play(act.body);
      void eyes.play(act.eyes);
      void words.play(act.words);
    }, WIND_UP);
    cleanup(() => clearTimeout(move));
  });

  let felt = mood();
  effect(() => {
    const next = mood();
    if (next !== felt && untracked(talking)) void body.play(next === "needs" ? ACT.hop : ACT.nod);
    felt = next;
  });
  return (
    <View style={{ height: height(), zIndex: 2, pointerEvents: "box-none" }}>
      <View class="pointer-events-none absolute inset-0 bg-linear-to-b from-background from-85% to-background/0" />
      <View class="absolute inset-x-0 items-center" style={{ top: top(), pointerEvents: "box-none", transform: body.transform }}>
        <Button
          testID="face"
          disabled={!line()}
          onPress={follow}
          class={`items-center active:opacity-70 ${talking() ? "h-11 flex-row gap-2 pl-3.5 pr-4" : "gap-2"}`}
        >
          {/* The outline keeps messages apart from the capsule as they scroll under it. */}
          <View
            class="pointer-events-none absolute rounded-full bg-primary outline-4 outline-background"
            style={talking() ? { top: 0, bottom: 0, left: 0, right: 0 } : { top: 0, left: "50%", marginLeft: -FACE / 2, width: FACE, height: FACE }}
          />
          <View class="pointer-events-none items-center justify-center" style={talking() ? { width: 36, height: 28 } : { width: FACE, height: FACE }}>
            <View style={{ transform: eyes.transform }}><Eyes mood={mood()} scale={talking() ? 0.3 : FACE / 160} /></View>
          </View>
          <View class="flex-row items-center justify-center gap-1" style={{ maxWidth: windowSize().width - (talking() ? 208 : 48), ...words.style }}>
            <Text accessibilityLiveRegion="polite" maxFontSizeMultiplier={1.2} class={`shrink text-center font-medium ${talking() ? "truncate text-[15px] text-primary-foreground" : "text-[17px] leading-6 text-foreground"}`}>{line()}</Text>
            <If when={waits()}><Icon name="chevronRight" size={16} class={talking() ? "tint-white" : "tint-foreground"} /></If>
          </View>
        </Button>
      </View>
      <View class="absolute left-3 flex-row items-center" style={{ top: top(), height: talking() ? 44 : FACE, pointerEvents: "box-none" }}>
        {props.menu}
      </View>
    </View>
  );
}

const PROSE = "gap-3 text-base leading-[25px] text-foreground";
const PROSE_PARTS = { link: "text-link", heading: "font-semibold", heading1: "text-xl", heading2: "text-lg", heading3: "text-base", codeBlock: "rounded-2xl bg-muted", tableGrid: "border-border" };

/** Table columns are measured at the normal text size, so large text would break numbers in two. */
const roomyCell = () => fontScale() > 1 ? { minWidth: 92 * fontScale() } : null;

function Message(props: { message: ChatMessage; room: Room }) {
  const { chat } = props.room;
  const mine = () => props.message.role === "user";
  const live = () => props.message.id.startsWith("live:");
  const settled = () => !mine() && !live();
  const open = () => chat.waiting().find(({ id }) => id === props.message.id) ?? null;
  const scheduled = computed(() => settled() ? scheduledReply(props.message.text) : null);
  const signIn = computed(() => settled() ? parseChatSignIn(props.message.text, new URL(serverUrl("/")).origin) : null);
  const prompt = computed(() => settled() ? chat.promptOf(props.message.id) : null);
  const approval = computed(() => prompt()?.prompt.kind === "approval" && !open()?.batch ? parseApprovalCardContent(prompt()!.prompt.body) : null);
  const prose = () => open()?.batch?.intro ?? approval()?.intro ?? prompt()?.prompt.body ?? scheduled()?.body ?? signIn()?.body ?? withoutPromptAnswers(props.message.text);
  /** A finished reply, apart from the docs and files it links. */
  const reply = computed(() => settled() ? readReply(prose()) : { files: [], document: null });
  /** How an approval ended. One that is paused still waits, once the reply that runs has ended. */
  const decision = () => {
    const card = approval();
    const asked = prompt();
    if (!card || !asked?.disabled || asked.paused) return null;
    return settledApproval(asked.prompt.options, asked.selectedLabel, [card.heading, ...card.details].join("\n"));
  };
  return (
    <View class={mine() ? "max-w-[78%] items-end gap-2 self-end" : "w-full max-w-[640px] gap-3 self-start"}>
      <If when={scheduled()}>
        <Text class="text-[13px] leading-5 text-muted-foreground">{scheduled()?.heading}</Text>
      </If>
      <If when={!mine() && Boolean(reply().document?.blocks.length ?? prose())}>
        <TextView
          markdown={reply().document ? null : prose()}
          document={reply().document}
          selectable
          options={{ streaming: live() }}
          class={PROSE}
          classes={PROSE_PARTS}
          styles={{ tableCell: roomyCell() }}
          onLinkPress={({ url }) => void props.room.visit(url)}
        />
      </If>
      <Attachments of={mine() ? props.message.files ?? [] : reply().files} picture={props.room.picture} onOpen={(url) => void props.room.visit(url)} />
      <If when={mine() && props.message.text}>
        <View class="rounded-[20px] rounded-br-md bg-bubble px-4 py-2.5">
          <Text class="select-text text-base leading-6 text-foreground">{props.message.text}</Text>
        </View>
      </If>
      <If when={signIn()}>
        {(link) => (
          <View class="overflow-hidden rounded-[20px] bg-muted">
            <If
              when={link().settled}
              else={<Row title={t("chat.connect", { service: link().service })} onPress={() => openLink(link().url)} />}
            >
              <View class="px-4 py-3">
                <Text class="text-base font-semibold leading-[22px] text-foreground">{link().service}</Text>
                <Text class="text-sm leading-5 text-muted-foreground">{link().settled?.ending === "connected" ? link().settled?.account ?? t("chat.connected") : t("chat.not_connected")}</Text>
              </View>
            </If>
          </View>
        )}
      </If>
      <If when={open()?.card}>
        {(asked) => (
          <If when={props.room.card()?.id !== props.message.id || chat.items().at(-1)?.id !== props.message.id}>
            <View class="overflow-hidden rounded-[20px] bg-muted">
              <Row testID="request" title={asked().heading} detail={asked().details[0]} onPress={() => props.room.pick(props.message.id)} />
            </View>
          </If>
        )}
      </If>
      <If when={approval() && !open()}>
        <View class="gap-0.5 rounded-[20px] bg-muted px-4 py-3">
          <Text class="text-base font-semibold leading-[22px] text-foreground">{approval()?.heading}</Text>
          <Each of={approval()?.details ?? []}>{(detail) => <Text class="text-sm leading-5 text-muted-foreground">{detail()}</Text>}</Each>
          <If when={decision()}>
            {(ended) => <Text testID="decision" class={`pt-1 text-sm leading-5 ${ended().outcome === "expired" ? "text-muted-foreground" : "font-semibold text-foreground"}`}>{ended().label}</Text>}
          </If>
        </View>
      </If>
      <If when={prompt()?.prompt.kind === "choice" && open() && !open()?.batch}>
        <View class="overflow-hidden rounded-[20px] bg-muted">
          <Each of={prompt()?.prompt.options ?? []} key="index">
            {(option, index) => <Row class={index() ? "border-t border-border" : ""} title={option().label} onPress={() => props.room.answer(option())} />}
          </Each>
        </View>
      </If>
      <If when={prompt()?.prompt.kind === "choice" && !open() && prompt()?.selectedLabel}>
        <View class="self-start rounded-[20px] bg-muted px-4 py-3">
          <Text testID="decision" class="text-base font-semibold leading-[22px] text-foreground">{prompt()?.selectedLabel}</Text>
        </View>
      </If>
    </View>
  );
}

export function Stream(props: { room: Room; top?: number; sides?: number }) {
  const { chat, talking, card } = props.room;
  let list: ListRef | undefined;
  /** The request to decide on, under the message that asks. One from another app waits for a running reply, which comes above it. */
  const asked = () => wide() && !chat.sending() ? card() : null;
  // The conversation starts, and the face comes back, at what was said last.
  effect(() => {
    talking();
    const timer = setTimeout(() => list?.scrollToEnd({ animated: false }), 0);
    cleanup(() => clearTimeout(timer));
  });
  return (
    <List
      ref={(ref) => { list = ref; props.room.bindList(ref); }}
      testID="messages"
      each={chat.shown()}
      keyExtractor={(message) => message.id}
      alignment={talking() || wide() ? "bottom" : "top"}
      maintainVisibleContentPosition={{ autoscrollToBottomThreshold: 40 }}
      estimatedItemSize={72}
      keyboardDismissMode="interactive"
      keyboardShouldPersistTaps="handled"
      class="flex-1"
      contentStyle={{ gap: 16, paddingTop: props.top ?? 24, paddingBottom: 16, paddingHorizontal: props.sides ?? 16 }}
      // What waits stands at the end. Unlike a row, the footer is never reused, so what was unticked stays so when it scrolls away.
      footer={
        <If when={asked()}>
          {(open) => <Decision room={props.room} open={open()} class="w-full max-w-[640px] self-start rounded-[28px] border border-border bg-card px-4 pb-4 pt-5" />}
        </If>
      }
    >
      {(message) => <Message message={message()} room={props.room} />}
    </List>
  );
}

/** How long a card from another app takes no press after it appears. */
const ARRIVAL_MS = 700;

/** The request that waits for the person, whole, with every answer the server offers. */
function Decision(props: { room: Room; open: OpenPrompt | AwayRequest; class?: string }) {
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
  /** These cards appear by themselves, over the composer or where the last one was. A tap meant for that must not approve them. */
  const arriving = signal(true);
  effect(() => {
    id();
    arriving.set(true);
    const timer = setTimeout(() => arriving.set(false), ARRIVAL_MS);
    cleanup(() => clearTimeout(timer));
  });
  const busy = () => Boolean(away()) && (arriving() || requests.answering() !== null);

  function answer(option: ChatPromptOption) {
    const request = away();
    if (!request) return props.room.answer(option);
    Haptics.impact("medium");
    void requests.answer(request, option);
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
    <View testID="approval" class={props.class}>
      <If when={away() ? t("decision.from", { app: away()!.from }) : props.open.about}>{(source) => <Text class="px-2 pb-1 text-[13px] leading-5 text-muted-foreground">{source()}</Text>}</If>
      <Text role="header" class="px-2 text-[22px] font-semibold leading-[30px] text-foreground">{props.open.card?.heading}</Text>
      <If when={props.open.card?.details.length}>
        <Scroll class={`mt-3 rounded-2xl bg-muted ${wide() ? "" : "max-h-60"}`} contentClass="gap-1 px-4 py-3.5">
          <Each of={props.open.card?.details ?? []} key="index">{(detail) => <Text class="select-text text-[15px] leading-[23px] text-foreground">{detail()}</Text>}</Each>
        </Scroll>
      </If>
      <If when={batch()}>
        <Scroll class={`mt-2 ${wide() ? "" : "max-h-72"}`}>
          <Each of={batch()?.rows ?? []} key="index">
            {(row, index) => (
              <Checkbox
                checked={!left().includes(index() + 1)}
                onChange={({ checked }) => {
                  Haptics.selection();
                  left.update((rows) => checked ? rows.filter((other) => other !== index() + 1) : [...rows, index() + 1]);
                }}
                class={`min-h-12 flex-row items-center gap-3 px-2 py-2.5 ${index() ? "border-t border-border" : ""}`}
                indicatorClass="h-6 w-6 items-center justify-center rounded-full border-2 border-muted-foreground/70 checked:border-primary checked:bg-primary"
                indicator={<If when={!left().includes(index() + 1)}><Icon name="check" size={14} class="tint-white" /></If>}
              >
                <Text class="shrink flex-1 text-[15px] leading-[22px] text-foreground">{row().replace(/\\([\\`*_[\]<>~|])/g, "$1")}</Text>
              </Checkbox>
            )}
          </Each>
        </Scroll>
      </If>
      <If when={away() && !options().length}><Text class="mt-3 px-2 text-[15px] leading-[23px] text-foreground">{t("decision.elsewhere", { app: away()?.from ?? "" })}</Text></If>
      <If when={requests.failed() === props.open.id}><Text role="alert" class="mt-3 px-2 text-sm leading-5 text-destructive">{t("decision.failed", { app: away()?.from ?? "" })}</Text></If>
      <View class="mt-4 gap-2">
        <Each of={batch() ? [] : options().slice(1, -1)} key="index">
          {(option) => <Cta look="quiet" class={wide() ? "self-end" : ""} label={option().label} disabled={busy()} onPress={() => answer(option())} />}
        </Each>
        <View class={`flex-row flex-wrap gap-2 ${wide() ? "justify-end" : ""}`}>
          <If when={batch() || options().length}>
            <Cta look="quiet" label={batch() ? copy().deny : options().at(-1)?.label ?? ""} disabled={busy()} onPress={() => batch() ? answerBatch([]) : answer(options().at(-1)!)} />
          </If>
          {/* In a wide window the conversation's own card is not in the way. */}
          <If when={props.open.apart} else={<Cta look="quiet" label={t("decision.revise")} onPress={() => props.room.write()} />}>
            <If when={away() || !wide()}><Cta look="quiet" class={options().length || wide() ? "" : "grow"} label={t("decision.later")} disabled={busy()} onPress={props.room.postpone} /></If>
          </If>
          <If when={batch() || options().length}>
            <Cta
              class={wide() ? "min-w-32" : "grow"}
              label={batch() ? `${copy().send} (${chosen().length})` : options()[0]?.label ?? ""}
              disabled={busy() || Boolean(batch() && !chosen().length)}
              onPress={() => batch() ? answerBatch(chosen()) : answer(options()[0]!)}
            />
          </If>
        </View>
      </View>
    </View>
  );
}

function Composer(props: { room: Room }) {
  const { chat, draft, voice, send } = props.room;
  /** The person put a request away to say what should change. */
  const revising = () => {
    const open = props.room.aside() ? chat.open() : null;
    return open?.prompt.kind === "approval" && !open.apart;
  };
  return (
    <View class={`mx-4 min-h-14 flex-row items-end rounded-[28px] border border-border bg-card py-1 pr-1 shadow-lg shadow-black/10 ${voice.phase() ? "pl-1.5" : "pl-5"}`}>
      <If when={!voice.phase()} else={<VoiceBar voice={voice} />}>
        <Input
          ref={props.room.bind}
          testID="composer"
          accessibilityLabel={t("chat.placeholder")}
          placeholder={t(revising() ? "decision.revise_placeholder" : "chat.placeholder")}
          multiline
          submitBehavior={platform.desktop ? "submit" : "newline"}
          onSubmit={send}
          onFocus={props.room.compose}
          onBlur={props.room.leave}
          value={draft()}
          onChange={({ value }) => draft.set(value)}
          class="max-h-36 min-h-11 flex-1 py-3 text-[16px] text-foreground caret-link placeholder:text-muted-foreground"
        />
        <IconButton icon="mic" label={t("voice.start")} onPress={voice.start} tint="tint-muted-foreground" class="h-[46px]" />
        <If
          when={chat.sending() && !chat.greeting() && !draft().trim()}
          else={<IconButton icon="arrowUp" label={t("chat.send")} disabled={!draft().trim() || chat.greeting()} onPress={send} tint="tint-white" class="h-[46px] w-[46px] bg-primary" />}
        >
          <IconButton icon="stop" label={t("chat.stop")} onPress={props.room.stop} tint="tint-background" class="h-[46px] w-[46px] bg-foreground" />
        </If>
      </If>
    </View>
  );
}

/** The foot of the conversation: the composer, or on a phone the request to decide on. */
export function Dock(props: { room: Room; chips?: JSX.Element }) {
  const insets = safeAreaInsets();
  const { chat, card, voice, writing } = props.room;
  /** A request from another app never takes the composer from someone who writes, nor Stop from a running reply. */
  const yields = () => "from" in (card() ?? {}) && (writing() || chat.sending() !== null);
  const rest = () => keyboardFrame().height ? 10 : Math.max(insets().bottom, 14);
  const trouble = () => chat.sending() ? chat.stopFailed() && t("chat.stop_failed") : chat.failed() && chat.loaded() && t("chat.failed");
  return (
    <If
      // A request that arrives while the person speaks waits until they are done.
      when={!wide() && !voice.phase() && !yields() ? card() : null}
      else={
        <View class="gap-2.5 pt-1" style={{ paddingBottom: rest() }}>
          <If when={trouble()}>{(text) => <Text role="alert" class="px-6 text-sm leading-5 text-destructive">{text()}</Text>}</If>
          {props.chips}
          <Composer room={props.room} />
        </View>
      }
    >
      {(open) => (
        <Decision
          room={props.room}
          open={open()}
          class="mx-2 mb-2 rounded-t-[32px] rounded-b-[46px] border border-border bg-card px-4 pb-6 pt-5 shadow-2xl shadow-black/20"
        />
      )}
    </If>
  );
}
