import { cleanup, createMotion, effect, fontScale, Image, platform, reduceMotion, safeArea, Scroll, signal, Text, untracked, View, windowSize, type ImageAsset, type JSX, type MotionSpec } from "nsh";
import { Button, OtpInput } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { SignInMethod, SignInMethods } from "../../../packages/protocol/src/api";
import aisa from "../assets/logos/aisa.svg";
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
import slack from "../assets/slack.svg";
import teams from "../assets/teams.svg";
import { createTeam, finishSignIn, loadMe, me, online, openLink, openSignIn, signedOut, signInError, signInMethods, signInPage, signOut, startSignIn, whileOpen } from "./session";
import { AskAdmin, createCopy, createSlackVisit, SlackTrouble } from "./slack";
import { Card, Cta, divided, Field, Icon, Mark, NoInternet, Page, RIPPLE, Row, topSpace, Trouble, wide } from "./ui";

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
  duration: 1050, delay,
  keyframes: {
    translateY: [{ offset: 0, value: -from, easing: "easeIn" }, { offset: 0.5, value: 0, easing: "easeOut" }, { offset: 0.68, value: -16, easing: "easeIn" }, { offset: 0.84, value: 0 }, { offset: 1, value: 0 }],
    rotate: [{ offset: 0, value: turn * 9 }, { offset: 0.5, value: turn * 1.6 }, { offset: 0.68, value: turn * -0.4 }, { offset: 1, value: turn }],
    scaleX: [{ offset: 0, value: 0.94 }, { offset: 0.46, value: 0.94 }, { offset: 0.54, value: 1.14 }, { offset: 0.68, value: 0.97 }, { offset: 0.86, value: 1.05 }, { offset: 1, value: 1 }],
    scaleY: [{ offset: 0, value: 1.08 }, { offset: 0.46, value: 1.08 }, { offset: 0.54, value: 0.84 }, { offset: 0.68, value: 1.04 }, { offset: 0.86, value: 0.95 }, { offset: 1, value: 1 }],
  },
});

function Falling(props: { x: number; y: number; size: number; turn: number; delay: number; children: JSX.Element }) {
  const motion = createMotion(reduceMotion() ? { enter: "fadeIn" } : { enter: fall(props.y + 240, props.turn || 2, props.delay) });
  if (reduceMotion()) motion.rotate.set(props.turn);
  return <View class="absolute" style={{ left: props.x - props.size / 2, top: props.y - props.size / 2, ...motion.style }}>{props.children}</View>;
}

function Scene(props: { scale: number }) {
  const spark = createMotion({ enter: "fadeIn", delay: 1300, duration: 500 });
  const done = createMotion({ enter: "popIn", delay: 1900 });
  return (
    <View accessibilityElementsHidden class="pointer-events-none items-center self-center" style={{ width: SCENE.width * props.scale, height: SCENE.height * props.scale }}>
      <View style={{ width: SCENE.width, height: SCENE.height, transform: [{ scale: props.scale }], transformOrigin: "top" }}>
        <View class="absolute inset-0" style={spark.style}>
          <Each of={DOTS}>{(dot) => <View class="absolute rounded-full" style={{ left: dot().x, top: dot().y, width: dot().size, height: dot().size, backgroundColor: dot().color }} />}</Each>
        </View>
        <Each of={TOOLS} key="index">
          {(tool, index) => (
            <Falling {...tool()} delay={120 + (index() * 5 % TOOLS.length) * 95}>
              <View class="items-center justify-center bg-white shadow-lg shadow-black/15" style={{ width: tool().size, height: tool().size, borderRadius: tool().size * 0.27 }}>
                <Image src={tool().logo} class="object-contain" style={{ width: tool().size * 0.58, height: tool().size * 0.58 }} />
              </View>
            </Falling>
          )}
        </Each>
        <Falling x={170} y={187} size={75} turn={0} delay={1150}>
          <Mark size={75} paper round />
          <View class="absolute -right-1 -top-1 h-5 w-5 items-center justify-center rounded-full bg-[#1f9d55]" style={done.style}><Icon name="check" size={12} class="tint-white" /></View>
        </Falling>
      </View>
    </View>
  );
}

const SAMPLES = ["sales", "ads", "signups"] as const;
const SAMPLE_MS = 4_500;

/** What Waka posts in a team's channel, one team after another. */
function Sample() {
  const shown = signal(0);
  const turn = createMotion();
  effect(() => {
    const timer = setInterval(() => {
      if (reduceMotion()) return shown.update((index) => (index + 1) % SAMPLES.length);
      void turn.play({ duration: 200, easing: "easeIn", keyframes: { opacity: [1, 0], translateY: [0, -8] } }).then(() => {
        shown.update((index) => (index + 1) % SAMPLES.length);
        void turn.play({ duration: 320, easing: "easeOut", keyframes: { opacity: [0, 1], translateY: [10, 0] } });
      });
    }, SAMPLE_MS);
    cleanup(() => clearInterval(timer));
  });
  const id = () => SAMPLES[shown()]!;
  return (
    <View accessibilityLabel={t("signin.sample", { channel: t(`sample.${id()}_channel`) })} accessible class="overflow-hidden rounded-[20px] bg-white/15 px-4 pb-3.5 pt-3">
      <View style={turn.style}>
        <View class="flex-row items-center gap-2">
          <View class="h-[18px] w-[18px] items-center justify-center rounded-[5px] bg-white"><Image src={slack} style={{ width: 12, height: 12 }} /></View>
          <Text class="flex-1 text-sm text-white/80">{`#${t(`sample.${id()}_channel`)}`}</Text>
          <Text class="text-sm text-white/80">8:30</Text>
        </View>
        <View class="flex-row items-center gap-3 pt-2.5">
          <Mark size={36} paper />
          <View class="shrink flex-1">
            <Text class="truncate text-[17px] font-semibold leading-6 text-white">{t(`sample.${id()}_title`)}</Text>
            <Text class="truncate text-[15px] leading-5 text-white/80">{t(`sample.${id()}_text`)}</Text>
          </View>
        </View>
        <View class="flex-row items-center gap-3 pt-2.5">
          <View class="w-9 items-center"><View class="h-6 w-6 items-center justify-center rounded-[7px] bg-white/80"><Text maxFontSizeMultiplier={1} class="text-[10px] font-bold text-[#111111]">{t(`sample.${id()}_who`).slice(0, 1)}</Text></View></View>
          <Text class="shrink flex-1 truncate text-[15px] text-white"><Text class="text-white/80">{`${t(`sample.${id()}_who`)}: `}</Text>{t(`sample.${id()}_says`)}</Text>
        </View>
      </View>
    </View>
  );
}

/** Slack and Google stand in the first row because most teams have them. */
const MAIN: SignInMethod[] = ["slack", "google"];
const METHOD: Record<SignInMethod, { name: () => string; logo?: ImageAsset }> = {
  slack: { name: () => "Slack", logo: slack }, google: { name: () => "Google", logo: google }, microsoft: { name: () => "Teams", logo: teams },
  aisa: { name: () => "AIsa", logo: aisa }, email: { name: () => t("signin.email") },
};

const MethodLogo = (props: { method: SignInMethod; size: number }) => (
  <If when={METHOD[props.method].logo} else={<Icon name="mail" size={props.size} class="tint-[#111111]" />}>
    {(logo) => <Image src={logo()} class="object-contain" style={{ width: props.size, height: props.size }} />}
  </If>
);

/** Buttons come in one after another once the tools have landed. */
function Entering(props: { order: number; class?: string; children: JSX.Element }) {
  const motion = createMotion({ enter: "fadeInUp", delay: 500 + props.order * 110, duration: 380 });
  return <View class={props.class} style={motion.style}>{props.children}</View>;
}

/** The ways in that this server offers. Until it answers, or when it does not, one button leads to its sign-in page. */
function Ways(props: { methods: SignInMethod[] | null; onGone: () => void }) {
  const go = (method?: SignInMethod) => { Haptics.impact("light"); void startSignIn(method).then(props.onGone); };
  const main = () => { const found = MAIN.filter((method) => props.methods?.includes(method)); return found.length ? found : props.methods ?? []; };
  const rest = () => props.methods?.filter((method) => !main().includes(method)) ?? [];
  return (
    <If when={props.methods?.length} else={<Entering order={0}><Wide label={t("signin.browser")} onPress={() => go()} /></Entering>}>
      <View class="gap-2.5">
        <Each of={main()} key={(method) => method}>
          {(method, index) => <Entering order={index()}><Wide method={method()} label={t("signin.with", { name: METHOD[method()].name() })} onPress={() => go(method())} /></Entering>}
        </Each>
      </View>
      <If when={rest().length}>
        <Entering order={main().length}>
          <View class="flex-row items-center gap-3.5 py-3.5">
            <View class={`h-px flex-1 ${wide() ? "bg-border" : "bg-white/30"}`} />
            <Text class={`text-sm ${wide() ? "text-muted-foreground" : "text-white/80"}`}>{t("signin.or")}</Text>
            <View class={`h-px flex-1 ${wide() ? "bg-border" : "bg-white/30"}`} />
          </View>
          <View class="flex-row justify-center gap-6">
            <Each of={rest()} key={(method) => method}>
              {(method) => (
                <Button accessibilityLabel={t("signin.with", { name: METHOD[method()].name() })} onPress={() => go(method())} android={RIPPLE} class="min-w-14 items-center gap-1.5 rounded-2xl active:opacity-70 focus-visible:ring-2 focus-visible:ring-link">
                  <View class={`h-[52px] w-[52px] items-center justify-center rounded-full bg-white ${wide() ? "border border-border" : ""}`}><MethodLogo method={method()} size={25} /></View>
                  <Text class={`text-[13px] font-medium ${wide() ? "text-foreground" : "text-white"}`}>{METHOD[method()].name()}</Text>
                </Button>
              )}
            </Each>
          </View>
        </Entering>
      </If>
    </If>
  );
}

function Wide(props: { method?: SignInMethod; label: string; onPress: () => void }) {
  return (
    <Button onPress={props.onPress} android={RIPPLE} class={`min-h-[52px] flex-row items-center justify-center rounded-full bg-white px-14 transition-transform duration-150 active:scale-[0.98] motion-reduce:active:scale-100 focus-visible:ring-2 focus-visible:ring-link ${wide() ? "border border-border" : ""}`}>
      <If when={props.method}>{(method) => <View class="absolute left-5"><MethodLogo method={method()} size={23} /></View>}</If>
      <Text class="text-center text-[17px] font-semibold text-[#111111]">{props.label}</Text>
    </Button>
  );
}

const Heading = (props: { title: string; about: string }) => (
  <View class="gap-2.5 pb-3">
    <Text role="header" class={`text-pretty text-center text-[26px] font-bold leading-8 ${wide() ? "text-foreground" : "text-white"}`}>{props.title}</Text>
    <Text class={`text-pretty text-center text-base leading-6 ${wide() ? "text-muted-foreground" : "text-white/80"}`}>{props.about}</Text>
  </View>
);

/**
 * What a computer says while the browser asks. Unlike on a phone, the browser does not cover the app, its link back may open
 * nothing, and the person may use a browser that is not the default.
 */
function InBrowser(props: { onBack: () => void }) {
  const digits = signal("");
  const busy = signal(false);
  const link = createCopy(signInPage);
  async function finish(code: string) {
    busy.set(true);
    await finishSignIn(code);
    busy.set(false);
    if (signInError()) digits.set("");
  }
  return (
    <View class="gap-2.5">
      <Heading title={t("signin.finish")} about={t("signin.finish_about")} />
      <Wide label={t("signin.open_again")} onPress={() => void openSignIn()} />
      <Wide label={t(link.copied() ? "common.copied" : "common.copy_link")} onPress={link.copy} />
      <Text class={`pt-4 text-center text-[15px] leading-5 ${wide() ? "text-muted-foreground" : "text-white/80"}`}>{t("signin.digits")}</Text>
      <OtpInput
        testID="digits"
        length={6}
        groups={2}
        value={digits()}
        disabled={busy()}
        accessibilityLabel={t("signin.digits")}
        onChange={({ value }) => { digits.set(value); if (value) signInError.set(false); }}
        onComplete={({ value }) => void finish(value)}
        class="flex-row justify-center gap-3.5 disabled:opacity-60"
        groupClass="flex-row gap-1.5"
        cellClass="h-[50px] w-[42px] items-center justify-center rounded-xl border border-border bg-white text-xl font-semibold text-[#111111] focus:border-2 focus:border-link"
        caretClass="h-5 w-0.5 bg-[#111111]"
      />
      <If when={signInError()}><Text role="alert" class={`text-pretty text-center text-[15px] font-medium leading-5 ${wide() ? "text-destructive" : "text-white"}`}>{t("signin.wrong_digits")}</Text></If>
      <Button onPress={props.onBack} class="min-h-11 items-center justify-center rounded-lg active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
        <Text class={`text-[15px] font-semibold ${wide() ? "text-link" : "text-white"}`}>{t("signin.other_way")}</Text>
      </Button>
    </View>
  );
}

const PAGES = ["terms", "privacy"] as const;

/** The sentence with its two links, in the order the language puts them. A server with only one of the pages shows its link. */
function Agree(props: { legal: SignInMethods["legal"] }) {
  const parts = () => PAGES.every((page) => props.legal[page]) ? t("signin.agree", { terms: "\u0000terms\u0000", privacy: "\u0000privacy\u0000" }).split("\u0000") : PAGES.filter((page) => props.legal[page]);
  return (
    <Text class={`text-pretty text-center text-xs leading-[18px] ${wide() ? "text-muted-foreground" : "text-white/80"}`}>
      <Each of={parts()} key="index">
        {(part) => {
          const page = () => PAGES.find((name) => name === part());
          return (
            <If when={page()} else={part()}>
              {(name) => <Text role="link" class={`font-semibold ${wide() ? "text-foreground" : "text-white"}`} onPress={() => openLink(props.legal[name()]!)}>{t(`signin.${name()}`)}</Text>}
            </If>
          );
        }}
      </Each>
    </Text>
  );
}

/**
 * Waka introduces itself with what it does, then asks who is there. Whoever has been signed out reads that instead on a
 * phone. A wide window keeps the blue to a panel beside the question, and a phone scrolls when its screen is too short for
 * the text.
 */
export function SignIn() {
  const offer = signal<SignInMethods | null>(null);
  const asked = signal(false);
  const inBrowser = signal(false);
  const load = () => void signInMethods().then(offer.set).catch(() => null).finally(() => asked.set(true));
  effect(() => { online(); if (!untracked(offer)) load(); });
  const width = () => Math.min(windowSize().width, 440) - 48;
  /** The drawing gives way on a short screen and to large text, so that the buttons stay on the screen. */
  const scale = () => Math.min(width() / SCENE.width, wide() ? 1.15 : Math.max(0.6, (windowSize().height - 350 - 240 * fontScale()) / SCENE.height), 1.15);
  const intro = () => (
    <>
      <Scene scale={scale()} />
      <If when={wide() || !signedOut()}>
        <Text role="header" class="text-pretty text-center text-[26px] font-bold leading-8 text-white">{t("signin.title")}</Text>
        <Sample />
      </If>
    </>
  );
  const question = () => (
    <>
      <If when={signedOut()}><View class="pb-2.5"><Heading title={t("signin.signed_out")} about={t("signin.signed_out_about")} /></View></If>
      <If when={signInError()}><Text role="alert" class={`pb-3 text-center text-[15px] font-medium ${wide() ? "text-destructive" : "text-white"}`}>{t("signin.failed")}</Text></If>
      <View style={{ minHeight: 124 }}>
        <If when={asked()}>
          <If when={offer() || online()} else={<NoInternet onBlue={!wide()}><Wide label={t("common.retry")} onPress={load} /></NoInternet>}>
            <Ways methods={offer()?.methods ?? null} onGone={() => inBrowser.set(platform.desktop)} />
          </If>
        </If>
      </View>
      <View class="min-h-[38px] pt-5"><If when={offer()?.legal}>{(legal) => <Agree legal={legal()} />}</If></View>
    </>
  );
  const waiting = () => <InBrowser onBack={() => { inBrowser.set(false); signInError.set(false); }} />;
  return (
    <If
      when={wide()}
      else={
        <Scroll class="flex-1 bg-[#1029d6]" contentClass="items-center" contentStyle={{ minHeight: windowSize().height, paddingTop: topSpace(), paddingBottom: Math.max(safeArea().bottom, 16) }}>
          <View class="w-full max-w-[440px] flex-1 justify-between gap-4 px-6">
            <If when={inBrowser()} else={<><View class="flex-1 justify-center gap-4">{intro()}</View><View>{question()}</View></>}>
              <View class="flex-1 items-center justify-center gap-5"><Mark size={96} paper round /><View class="w-full max-w-[340px]">{waiting()}</View></View>
            </If>
          </View>
        </Scroll>
      }
    >
      <View class="flex-1 flex-row items-center justify-center gap-16 bg-background">
        <View class="w-[440px] gap-5 overflow-hidden rounded-[32px] bg-[#1029d6] px-6 pb-6 pt-4">{intro()}</View>
        <View class="w-[340px]"><If when={inBrowser()} else={question()}>{waiting()}</If></View>
      </View>
    </If>
  );
}

/** Everything in Waka belongs to a team. Someone without one says where theirs chats, and the app goes on once the server knows of it. */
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
    await createTeam(name().trim()).then(() => { if (then === "teams") openLink("/setup?app=teams"); }).catch((error: Error) => { failed.set(error.message); Haptics.notification("error"); });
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
              <Card class="mt-5">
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
              <If when={applies()} else={<Cta label={t("team.create")} disabled={busy() || !name().trim()} onPress={() => void create()} />}>
                <Cta label={t("team.apply")} onPress={() => openLink("/onboarding/org")} />
              </If>
            }
          >
            <View class="gap-3 pt-5">
              <Field label={t("team.name_label")} value={name()} onChange={name.set} disabled={busy()} onSubmit={() => void create()} />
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
