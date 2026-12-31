import { batch, createMotion, effect, fontScale, Image, platform, reduceMotion, safeArea, Scroll, signal, Text, untracked, View, windowSize, type ImageAsset, type JSX, type MotionSpec } from "nsh";
import { Button as Press, Carousel, CarouselContent, CarouselItem, CarouselPagination, CarouselPaginationItem, OtpInput, type OtpInputRef } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";
import { Button } from "nsh-ui";

import type { SignInMethod, SignInMethods } from "../../../packages/protocol/src/api";
import aisa from "../assets/logos/aisa.svg";
import apple from "../assets/logos/apple-sign-in.png";
import clickup from "../assets/logos/clickup.svg";
import figma from "../assets/logos/figma.svg";
import github from "../assets/logos/github.svg";
import gmail from "../assets/logos/gmail.svg";
import googleAds from "../assets/logos/google-ads.svg";
import googleAnalytics from "../assets/logos/google-analytics.svg";
import googleCalendar from "../assets/logos/google-calendar.svg";
import google from "../assets/logos/google.svg";
import hubspot from "../assets/logos/hubspot.svg";
import linear from "../assets/logos/linear.svg";
import salesforce from "../assets/logos/salesforce.svg";
import shopify from "../assets/logos/shopify.svg";
import mark from "../assets/eyes-done.svg";
import slack from "../assets/slack.svg";
import teams from "../assets/teams.svg";
import { createTeam, finishSignIn, loadMe, me, online, openLink, openSignIn, signedOut, signInError, signInMethods, signInPage, signOut, startSignIn, startsOver, takeOpening, webPage, whileOpen } from "./session";
import { AskAdmin, createCopy, createSlackVisit, SlackTrouble } from "./slack";
import { Card, Cta, dense, divided, Field, Icon, Mark, NoInternet, Page, RIPPLE, Row, topSpace, Trouble, wide } from "./ui";

/** The drawing on the sign-in page: the tools a team uses rain down on Waka. Places are centers, in points. */
const SCENE = { width: 340, height: 252 };
const TOOLS: { logo: ImageAsset; x: number; y: number; size: number; turn: number }[] = [
  { logo: teams, x: 66, y: 58, size: 35, turn: -5 }, { logo: gmail, x: 112, y: 52, size: 38, turn: -6 }, { logo: slack, x: 235, y: 54, size: 37, turn: 8 },
  { logo: salesforce, x: 276, y: 30, size: 38, turn: 8 }, { logo: hubspot, x: 90, y: 101, size: 33, turn: 8 }, { logo: linear, x: 128, y: 114, size: 31, turn: 5 },
  { logo: googleCalendar, x: 170, y: 84, size: 37, turn: 4 }, { logo: googleAds, x: 212, y: 109, size: 33, turn: -10 }, { logo: googleAnalytics, x: 269, y: 100, size: 36, turn: -3 },
  { logo: figma, x: 96, y: 173, size: 31, turn: -5 }, { logo: clickup, x: 236, y: 187, size: 29, turn: 5 }, { logo: github, x: 279, y: 194, size: 35, turn: 10 },
  { logo: shopify, x: 63, y: 208, size: 33, turn: 5 },
];
const DOTS: { x: number; y: number; size: number; color: string }[] = [
  { x: 196, y: 41, size: 6, color: "#7f8ff5" }, { x: 61, y: 104, size: 7, color: "#f5b82e" }, { x: 164, y: 126, size: 6, color: "#f5b82e" },
  { x: 220, y: 145, size: 7, color: "#ff6a3d" }, { x: 104, y: 227, size: 6, color: "#6aa9e9" }, { x: 141, y: 27, size: 5, color: "#f5b82e" },
  { x: 236, y: 93, size: 5, color: "#f5b82e" }, { x: 242, y: 219, size: 5, color: "#ffffff" }, { x: 170, y: 49, size: 5, color: "#ffffff" },
];

/** A thing with weight: it speeds up as it falls, squashes where it lands, hops once and settles. */
const fall = (from: number, turn: number, delay: number): MotionSpec => ({
  duration: 900, delay,
  keyframes: {
    translateY: [{ offset: 0, value: -from, easing: "easeIn" }, { offset: 0.5, value: 0, easing: "easeOut" }, { offset: 0.68, value: -16, easing: "easeIn" }, { offset: 0.84, value: 0 }, { offset: 1, value: 0 }],
    rotate: [{ offset: 0, value: turn * 9 }, { offset: 0.5, value: turn * 1.6 }, { offset: 0.68, value: turn * -0.4 }, { offset: 1, value: turn }],
    scaleX: [{ offset: 0, value: 0.94 }, { offset: 0.46, value: 0.94 }, { offset: 0.54, value: 1.14 }, { offset: 0.68, value: 0.97 }, { offset: 0.86, value: 1.05 }, { offset: 1, value: 1 }],
    scaleY: [{ offset: 0, value: 1.08 }, { offset: 0.46, value: 1.08 }, { offset: 0.54, value: 0.84 }, { offset: 0.68, value: 1.04 }, { offset: 0.86, value: 0.95 }, { offset: 1, value: 1 }],
  },
});

/** `delay` is when it falls. Without one it lies where it belongs. */
function Falling(props: { x: number; y: number; size: number; turn: number; delay?: number; children: JSX.Element }) {
  const { delay } = props;
  const motion = createMotion(delay === undefined ? {} : { enter: fall(props.y + 240, props.turn || 2, delay) });
  if (delay === undefined) motion.rotate.set(props.turn);
  return <View class="absolute" style={{ left: props.x - props.size / 2, top: props.y - props.size / 2, ...motion.style }}>{props.children}</View>;
}

/** The opening takes about two seconds and plays once on a device. After that, and with reduced motion, the picture is there at once. */
function Scene(props: { scale: number }) {
  const opens = takeOpening() && !reduceMotion();
  const spark = createMotion(opens ? { enter: "fadeIn", delay: 900, duration: 400 } : {});
  const done = createMotion(opens ? { enter: "popIn", delay: 1450 } : {});
  return (
    <View testID={opens ? "opening" : "scene"} accessibilityElementsHidden class="pointer-events-none items-center self-center" style={{ width: SCENE.width * props.scale, height: SCENE.height * props.scale }}>
      <View style={{ width: SCENE.width, height: SCENE.height, transform: [{ scale: props.scale }], transformOrigin: "top" }}>
        <View class="absolute inset-0" style={spark.style}>
          <Each of={DOTS}>{(dot) => <View class="absolute rounded-full" style={{ left: dot().x, top: dot().y, width: dot().size, height: dot().size, backgroundColor: dot().color }} />}</Each>
        </View>
        <Each of={TOOLS} key="index">
          {(tool, index) => (
            <Falling {...tool()} delay={opens ? (index() * 5 % TOOLS.length) * 48 : undefined}>
              <View class="items-center justify-center bg-white shadow-lg shadow-black/15" style={{ width: tool().size, height: tool().size, borderRadius: tool().size * 0.27 }}>
                <Image src={tool().logo} class="object-contain" style={{ width: tool().size * 0.58, height: tool().size * 0.58 }} />
              </View>
            </Falling>
          )}
        </Each>
        <Falling x={170} y={187} size={75} turn={0} delay={opens ? 640 : undefined}>
          <Mark size={75} paper round blinkAt={opens ? 1_750 : undefined} />
          <View class="absolute -right-1 -top-1 h-5 w-5 items-center justify-center rounded-full bg-[#1f9d55]" style={done.style}><Icon name="check" size={12} class="tint-white" /></View>
        </Falling>
      </View>
    </View>
  );
}

/** An agency, a software company and a web shop. */
const SAMPLES = ["ads", "signups", "sales"] as const;

/** What Setall posts in the channels of three teams, and what a colleague answers. The person swipes from one to the next. */
const Samples = () => (
  <Carousel accessibilityLabel={t("signin.examples")} class="gap-1">
    <CarouselContent class="gap-3 rounded-[20px]">
      <Each of={SAMPLES}>
        {(id) => (
          <CarouselItem testID={`sample-${id()}`} accessibilityLabel={t(`sample.${id()}_kind`)} class="w-full rounded-[20px] bg-white/15 px-4 pb-3 pt-2.5">
            <View class="flex-row items-center gap-2">
              <View class="h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-white"><Image src={slack} style={{ width: 12, height: 12 }} /></View>
              <Text class="flex-1 truncate text-sm text-white/80">{`#${t(`sample.${id()}_channel`)}`}</Text>
              <Text class="text-sm text-white/80">8:30</Text>
            </View>
            <View class="flex-row items-center gap-3 pt-2">
              <Mark size={36} paper />
              <View class="shrink flex-1">
                <Text class="truncate text-[17px] font-semibold leading-6 text-white">{t(`sample.${id()}_title`)}</Text>
                <Text class="truncate text-[15px] leading-5 text-white/80">{t(`sample.${id()}_text`)}</Text>
              </View>
            </View>
            <View class="flex-row items-center gap-3 pt-2">
              <View accessibilityElementsHidden class="w-9 items-center"><View class="h-6 w-6 items-center justify-center rounded-[7px] bg-white/80"><Text maxFontSizeMultiplier={1} class="text-[10px] font-bold text-[#111111]">{t(`sample.${id()}_who`).slice(0, 1)}</Text></View></View>
              <Text class="shrink flex-1 truncate text-[15px] text-white"><Text class="text-white/80">{`${t(`sample.${id()}_who`)}: `}</Text>{t(`sample.${id()}_says`)}</Text>
            </View>
          </CarouselItem>
        )}
      </Each>
    </CarouselContent>
    <CarouselPagination accessibilityLabel={t("signin.examples")} class="flex-row justify-center">
      <Each of={SAMPLES}>
        {(id, index) => (
          <CarouselPaginationItem index={index()} testID={`dot-${id()}`} accessibilityLabel={t(`sample.${id()}_kind`)} class="group h-6 w-7 items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-white">
            <View class="h-2 w-2 rounded-full bg-white/40 group-selected:bg-white" />
          </CarouselPaginationItem>
        )}
      </Each>
    </CarouselPagination>
  </Carousel>
);

/** The wide buttons. Slack and Google come first because most teams have them, and Apple wants to be no smaller than any other. */
const MAIN: SignInMethod[] = ["slack", "google", "apple"];
const METHOD: Record<SignInMethod, { name: () => string; logo?: ImageAsset }> = {
  slack: { name: () => "Slack", logo: slack }, google: { name: () => "Google", logo: google }, apple: { name: () => "Apple", logo: apple },
  microsoft: { name: () => "Microsoft Teams", logo: teams },
  aisa: { name: () => "AIsa", logo: aisa }, email: { name: () => t("signin.email") },
};

/** The buttons' height, `min-h-12`. */
const WIDE_HEIGHT = 48;

const MethodLogo = (props: { method: SignInMethod; size: number }) => (
  <If when={METHOD[props.method].logo} else={<Icon name="mail" size={props.size} class="tint-[#111111]" />}>
    {(logo) => <Image src={logo()} class="object-contain" style={{ width: props.size, height: props.size }} />}
  </If>
);

/** Apple has its own words for its button in each language. */
const continueWith = (method: SignInMethod) => method === "apple" ? t("signin.apple") : t("signin.with", { name: METHOD[method].name() });

/** The ways in that this server offers. When it does not say, one button leads to its sign-in page. Android goes without Apple, which few people there have. */
function Ways(props: { methods: SignInMethod[] | null }) {
  const go = (method?: SignInMethod) => { Haptics.impact("light"); void startSignIn(method); };
  const methods = () => props.methods?.filter((method) => method !== "apple" || platform.os !== "android") ?? [];
  const main = () => { const found = MAIN.filter((method) => methods().includes(method)); return found.length ? found : methods(); };
  const rest = () => methods().filter((method) => !main().includes(method));
  return (
    <If when={methods().length} else={<Wide label={t("signin.browser")} onPress={() => go()} />}>
      <View class="gap-2.5">
        <Each of={main()} key={(method) => method}>
          {(method) => <Wide method={method()} label={continueWith(method())} onPress={() => go(method())} />}
        </Each>
      </View>
      <If when={rest().length}>
        <View class="flex-row items-center gap-3.5 py-2.5">
          <View class="h-px flex-1 bg-white/30" />
          <Text class="text-sm text-white/80">{t("signin.or")}</Text>
          <View class="h-px flex-1 bg-white/30" />
        </View>
        <View class="flex-row justify-center gap-5">
          <Each of={rest()} key={(method) => method}>
            {(method) => (
              <Press accessibilityLabel={continueWith(method())} onPress={() => go(method())} android={RIPPLE} class="min-w-14 items-center gap-1 rounded-2xl active:opacity-70 focus-visible:ring-2 focus-visible:ring-link">
                <View class="h-12 w-12 items-center justify-center rounded-full bg-white"><MethodLogo method={method()} size={24} /></View>
                <Text class="text-[13px] font-medium text-white">{METHOD[method()].name()}</Text>
              </Press>
            )}
          </Each>
        </View>
      </If>
    </If>
  );
}

/**
 * One size and one style for all, by Apple's rules for its button: black on white, a title 40% as high as the button, and
 * Apple's logo file at the button's full height, with its own margins. Its white corners end where the button does.
 */
function Wide(props: { method?: SignInMethod; label: string; onPress: () => void }) {
  return (
    <Press onPress={props.onPress} android={RIPPLE} class="min-h-12 flex-row items-center justify-center rounded-full bg-white px-14 transition-transform duration-150 active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:ring-2 focus-visible:ring-link">
      <View class="absolute inset-0 justify-center overflow-hidden rounded-full">
        <If when={props.method}>{(method) => <View class={method() === "apple" ? "ml-2" : "ml-5"}><MethodLogo method={method()} size={method() === "apple" ? WIDE_HEIGHT : 24} /></View>}</If>
      </View>
      <Text adjustsFontSizeToFit class="line-clamp-1 shrink text-center text-[19px] font-semibold text-black">{props.label}</Text>
    </Press>
  );
}

/** A page of a computer that has one thing to say: Waka's mark, a title and what to press, on blue. The window can be as narrow as a phone. */
function Front(props: { testID: string; title: string; about: string; children: JSX.Element }) {
  return (
    <View testID={props.testID} desktop={{ windowDrag: true }} class="flex-1 items-center justify-center bg-[#1029d6] px-6">
      {/* The picture of the mark has a wide margin, which would push the title away. */}
      <View accessibilityElementsHidden class="h-8 w-20"><Image src={mark} class="absolute" style={{ left: -31, top: -28, width: 136, height: 73 }} /></View>
      <Text role="header" class="text-pretty pt-6 text-center text-[26px] font-semibold leading-8 text-white">{props.title}</Text>
      <Text class="text-pretty pb-6 pt-1.5 text-center text-sm leading-5 text-white/80">{props.about}</Text>
      {props.children}
    </View>
  );
}

const FRONT_FOCUS = "focus-visible:ring-2 focus-visible:ring-white";
/** Around something white, whose edge a white ring would only make wider. */
const WHITE_FOCUS = `${FRONT_FOCUS} focus-visible:ring-offset-2 focus-visible:ring-offset-[#1029d6]`;

/** It keeps its width while a spinner says that it works, or a tick that it has copied. */
const FrontButton = (props: { label: string; outline?: boolean; busy?: boolean; copied?: boolean; onPress: () => void }) => {
  const color = () => props.outline ? "text-white" : "text-[#111111]";
  return (
    <Button
      size="lg"
      variant={props.outline ? "outline" : "default"}
      accessibilityLabel={props.copied ? t("common.copied") : undefined}
      icon={props.copied ? "check" : undefined}
      loading={props.busy}
      onPress={() => props.onPress()}
      class={`px-5 ${props.outline ? `border-white/40 bg-transparent hover:bg-white/10 active:bg-white/10 ${FRONT_FOCUS}` : `bg-white hover:bg-white/90 active:bg-white/90 ${WHITE_FOCUS}`}`}
      iconClass={`absolute ${color()}`}
      labelClass={`${color()} ${props.busy || props.copied ? "opacity-0" : ""}`}
    >
      {props.label}
    </Button>
  );
};

/** How long a try shows at least, so that one which fails at once can be seen. */
const TRY_MS = 600;

/** What a computer shows without a network. `onRetry` looks whether there is one again, and then this page is gone. */
export function Offline(props: { onRetry: () => Promise<unknown> }) {
  const busy = signal(false);
  const still = signal(false);
  async function again() {
    if (busy()) return;
    batch(() => { busy.set(true); still.set(false); });
    await Promise.all([props.onRetry().catch(() => null), new Promise<void>((done) => setTimeout(() => done(), TRY_MS))]);
    batch(() => { busy.set(false); still.set(true); });
  }
  return (
    <Front testID="no-internet" title={t("offline.title")} about={t("offline.about")}>
      <FrontButton label={t("common.retry")} busy={busy()} onPress={() => void again()} />
      <FrontTrouble text={still() ? t("offline.still") : null} />
    </Front>
  );
}

/** What went wrong, under what was pressed. It has its place before, so that nothing moves when it comes. */
const FrontTrouble = (props: { text: string | null }) => (
  <View class="min-h-8 justify-end"><If when={props.text}>{(text) => <Text role="alert" class="text-pretty pt-3 text-center text-[13px] font-medium leading-5 text-white">{text()}</Text>}</If></View>
);

const FrontLink = (props: { label: string; onPress: () => void }) => (
  <Button variant="ghost" size="sm" onPress={() => props.onPress()} class={`mt-3 hover:bg-white/10 active:bg-white/10 ${FRONT_FOCUS}`} labelClass="text-white">{props.label}</Button>
);

/**
 * What a computer says while the browser asks. Unlike on a phone, the browser does not cover the app, its link back may open
 * nothing, and the person may use a browser that is not the default.
 */
function InBrowser(props: { onBack: () => void }) {
  const digits = signal("");
  const busy = signal(false);
  const link = createCopy(signInPage);
  let input: OtpInputRef | undefined;
  // The digits are all that this page asks for. The input takes the keyboard once it is on the screen, and again when they were wrong.
  const type = () => { setTimeout(() => input?.focus(), 60); };
  type();
  async function finish(code: string) {
    busy.set(true);
    await finishSignIn(code);
    busy.set(false);
    if (signInError()) { digits.set(""); type(); }
  }
  return (
    <Front testID="in-browser" title={t("signin.finish")} about={t("signin.finish_about")}>
      <View class="flex-row flex-wrap justify-center gap-2">
        <FrontButton label={t("signin.open_again")} onPress={() => void openSignIn()} />
        <FrontButton outline label={t("signin.copy_link")} copied={link.copied()} onPress={link.copy} />
      </View>
      <Text accessibilityElementsHidden class="pb-2.5 pt-8 text-center text-[13px] leading-5 text-white/80">{t("signin.digits")}</Text>
      <OtpInput
        ref={(ref) => { input = ref; }}
        testID="digits"
        length={6}
        value={digits()}
        disabled={busy()}
        accessibilityLabel={t("signin.digits")}
        onChange={({ value }) => { digits.set(value); if (value) signInError.set(false); }}
        onComplete={({ value }) => void finish(value)}
        class={`h-10 w-[176px] flex-row items-center justify-center rounded-lg bg-white disabled:opacity-60 ${WHITE_FOCUS}`}
        groupClass="flex-row"
        cellClass="h-8 w-6 items-center justify-center text-lg font-medium text-[#111111]"
        caretClass="h-5 w-px bg-[#1029d6]"
      />
      <FrontTrouble text={signInError() ? t("signin.wrong_digits") : null} />
      <FrontLink label={t("common.back")} onPress={props.onBack} />
    </Front>
  );
}

/** A computer signs in in the browser, where the person most likely is signed in already. The page there has every way in and the terms. */
function OnComputer() {
  const inBrowser = signal(false);
  /** A request got through although the system says that there is no network. */
  const reached = signal(false);
  // Whoever cancels in the browser comes back to start again.
  effect(() => { startsOver(); inBrowser.set(false); });
  const go = (newTeam: boolean) => void startSignIn(undefined, newTeam).then(() => inBrowser.set(true));
  return (
    <If
      when={online() || reached()}
      else={<Offline onRetry={() => signInMethods().then(() => reached.set(true))} />}
    >
      <If
        when={inBrowser()}
        else={
          <Front testID="sign-in" title={t(signedOut() ? "signin.signed_out" : "signin.welcome")} about={t(signedOut() ? "signin.signed_out_about" : "signin.welcome_about")}>
            <If when={signInError()}><Text role="alert" class="pb-4 text-center text-[13px] font-medium leading-5 text-white">{t("signin.failed")}</Text></If>
            <FrontButton label={t("signin.browser")} onPress={() => go(false)} />
            <FrontLink label={t("signin.new_team")} onPress={() => go(true)} />
          </Front>
        }
      >
        <InBrowser onBack={() => { inBrowser.set(false); signInError.set(false); }} />
      </If>
    </If>
  );
}

export const PAGES = ["terms", "privacy"] as const;

/** The sentence with its two links, in the order the language puts them. A server with only one of the pages shows its link. */
function Agree(props: { legal: SignInMethods["legal"] }) {
  const parts = () => PAGES.every((page) => props.legal[page]) ? t("signin.agree", { terms: "\u0000terms\u0000", privacy: "\u0000privacy\u0000" }).split("\u0000") : PAGES.filter((page) => props.legal[page]);
  return (
    <Text class="text-pretty text-center text-xs leading-[18px] text-white/80">
      <Each of={parts()} key="index">
        {(part) => {
          const page = () => PAGES.find((name) => name === part());
          return (
            <If when={page()} else={part()}>
              {(name) => <Text role="link" class="font-semibold text-white" onPress={() => openLink(props.legal[name()]!)}>{t(`signin.${name()}`)}</Text>}
            </If>
          );
        }}
      </Each>
    </Text>
  );
}

export const SignIn = () => <If when={platform.desktop} else={<OnPhone />}><OnComputer /></If>;

/**
 * Setall introduces itself with what it does, then asks who is there. Whoever has been signed out reads that instead. The page
 * scrolls when the screen is too short for the text, and a tablet has the same column.
 */
function OnPhone() {
  const offer = signal<SignInMethods | null>(null);
  const asked = signal(false);
  const load = () => void signInMethods().then(offer.set).catch(() => null).finally(() => asked.set(true));
  effect(() => { online(); if (!untracked(offer)) load(); });
  const width = () => Math.min(windowSize().width, 440) - 48;
  const bottom = () => Math.max(safeArea().bottom, 16);
  /** The drawing gives way on a short screen and to large text, so that every button stays on the screen. The rest needs 358 points and 185 of text. */
  const room = () => (windowSize().height - topSpace() - bottom() - 358 - 185 * fontScale()) / SCENE.height;
  const scale = () => Math.min(width() / SCENE.width, room(), 1.15);
  return (
    <Scroll class="flex-1 bg-[#1029d6]" contentClass="items-center" contentStyle={{ minHeight: windowSize().height, paddingTop: topSpace(), paddingBottom: bottom() }}>
      <View class="w-full max-w-[440px] flex-1 justify-between gap-3 px-6">
        <View class="flex-1 justify-center gap-3">
          <If when={scale() > 0.3}><Scene scale={scale()} /></If>
          <If when={!signedOut()}>
            <Text role="header" adjustsFontSizeToFit class="line-clamp-1 text-center text-[26px] font-bold leading-8 text-white">{t("signin.title")}</Text>
            <Samples />
          </If>
        </View>
        <View>
          <If when={signedOut()}>
            <View class="gap-2.5 pb-5">
              <Text role="header" class="text-pretty text-center text-[26px] font-bold leading-8 text-white">{t("signin.signed_out")}</Text>
              <Text class="text-pretty text-center text-base leading-6 text-white/80">{t("signin.signed_out_about")}</Text>
            </View>
          </If>
          <If when={signInError()}><Text role="alert" class="pb-3 text-center text-[15px] font-medium text-white">{t("signin.failed")}</Text></If>
          <View style={{ minHeight: asked() ? 0 : 268 }}>
            <If when={asked()}>
              <If when={offer() || online()} else={<NoInternet onBlue><Wide label={t("common.retry")} onPress={load} /></NoInternet>}>
                <Ways methods={offer()?.methods ?? null} />
              </If>
            </If>
          </View>
          <View class="min-h-12 pt-3"><If when={offer()?.legal}>{(legal) => <Agree legal={legal()} />}</If></View>
        </View>
      </View>
    </Scroll>
  );
}

/** Everything in Setall belongs to a team. Someone without one says where theirs chats, and the app goes on once the server knows of it. */
export function NoTeam() {
  const visit = createSlackVisit(() => "/api/slack/install?from=app", () => false);
  /** Their Slack admin has to say yes first. */
  const asking = signal(false);
  /** The app the new team will use, while the person names the team here. */
  const naming = signal<"teams" | "app" | null>(null);
  const name = signal("");
  const busy = signal(false);
  const failed = signal<string | null>(null);
  /** New teams need an approved application. The page on the web says how theirs stands. */
  const applies = () => failed() === "EARLY_ACCESS_REQUIRED";
  const offered = signal<SignInMethod[]>(["slack", "microsoft"]);
  void signInMethods().then(({ methods }) => offered.set(methods)).catch(() => null);
  whileOpen(5_000, () => void loadMe().catch(() => null));

  async function create() {
    if (!name().trim() || busy()) return;
    busy.set(true);
    failed.set(null);
    const then = naming();
    await createTeam(name().trim()).then(() => { if (then === "teams") openLink(webPage("/setup?app=teams")); }).catch((error: Error) => { failed.set(error.message); Haptics.notification("error"); });
    busy.set(false);
  }

  return (
    <If
      when={asking()}
      else={
        <If
          when={naming()}
          else={
            <Page
              narrow
              title={firstName() ? t("team.where_name", { name: firstName() }) : t("team.where")}
              note={t("team.where_about")}
              foot={<Cta look="plain" label={t("team.other_account")} onPress={() => void signOut()} />}
            >
              <Card class={dense() ? "" : "mt-5"}>
                <If when={offered().includes("slack")}><Row title="Slack" lead={<Image src={slack} style={{ width: 32, height: 32 }} />} onPress={visit.go} /></If>
                <If when={offered().includes("microsoft")}><Row class={divided(1)} title="Microsoft Teams" lead={<Image src={teams} style={{ width: 32, height: 32 }} />} onPress={() => naming.set("teams")} /></If>
                <Row class={divided(1)} title={t("team.elsewhere")} detail={t("team.elsewhere_about")} lead={<View class="w-8 items-center"><Icon name="messageCircle" size={24} class="tint-muted-foreground" /></View>} onPress={() => naming.set("app")} />
              </Card>
              <Text class="pt-4 text-pretty text-sm leading-5 text-muted-foreground">{t("team.invited")}</Text>
              <SlackTrouble visit={visit} onAsk={() => asking.set(true)} onLater={() => naming.set("app")} />
            </Page>
          }
        >
          <Page
            narrow
            back={{ label: t("common.back"), onPress: () => { naming.set(null); failed.set(null); } }}
            title={t("team.name")}
            foot={
              <If when={applies()} else={<Cta label={t("team.create")} disabled={!name().trim()} busy={busy()} onPress={() => void create()} />}>
                <Cta label={t("team.apply")} onPress={() => openLink("/onboarding/org")} />
              </If>
            }
          >
            <View class={`gap-3 ${dense() ? "" : "pt-5"}`}>
              <Field first label={t("team.name_label")} value={name()} onChange={name.set} disabled={busy()} onSubmit={() => void create()} />
              <Trouble text={failed() && t(applies() ? "team.apply_about" : "team.create_failed")} />
            </View>
          </Page>
        </If>
      }
    >
      <AskAdmin back={{ label: t("common.back"), onPress: () => asking.set(false) }} visit={visit} onSetUp={() => { asking.set(false); naming.set("app"); }} />
    </If>
  );
}

/** What to call the member in a greeting. A name in a script without spaces is one word. */
const firstName = () => me()?.user?.name.trim().split(/\s+/)[0] ?? "";
