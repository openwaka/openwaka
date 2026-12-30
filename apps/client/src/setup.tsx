import { batch, computed, effect, signal, Storage, Text, untracked, View, type JSX } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { SetupState } from "../../../packages/protocol/src/api";
import type { ChatAppsState } from "./chat-apps";
import type { ConnectorsState } from "./connectors";
import { peopleText, type People } from "./people";
import { get, isAdmin, language, me, myTeam, serverUrl, teamPath } from "./session";
import { createCopy } from "./slack";
import { Card, Icon, IconButton, Mark, Page, RIPPLE, Tile, wide, type Back, type IconName } from "./ui";

/** Where a teammate connects a tool. */
const TOOLS_PAGE = "/connector";

/** What keeps Waka from helping the whole team: no tool and nobody else, no tool, people without Waka, or nothing any more. */
type Need = "both" | "tool" | "people" | "done";
/** What this device has shown a team: something to do, that all is done, or nothing more since the member closed it. */
type Shown = "open" | "done" | "closed";
const shownKey = (orgId: string) => `setup:${orgId}`;
/** Whether the member has closed the meter in the sidebar. */
const meterKey = (orgId: string) => `setup-meter:${orgId}`;

/** What the team still has to do before Waka can help all of it, and the free credits that brings. */
export function createSetup(apps: ChatAppsState, connectors: ConnectorsState, people: People) {
  const state = signal<SetupState | null>(null);
  /** Undefined until it is read. */
  const shown = signal<Shown | null | undefined>(undefined);

  const invited = () => people.at("invited").length;
  const joined = () => people.at("joined").length;
  /** A connected tool, as people know it. */
  const tool = () => connectors.mine().find(({ accounts }) => accounts.active)?.displayName;

  /** The first that is true. Null while too little is known, and when there is nothing to say. */
  const need = computed((): Need | null => {
    const known = state();
    if (!known || shown() === undefined || shown() === "closed") return null;
    const tools = known.tools || Boolean(tool());
    // Only an admin can invite people.
    if (!isAdmin()) return tools ? null : "tool";
    const slack = apps.slack();
    if (!slack || slack.connected && !people.members()) return null;
    const asked = invited() + joined();
    if (!tools) return known.teammates || asked ? "tool" : "both";
    // Waka forgets an invitation after a week. The card does not ask again for what it has called done.
    if (people.at("new").length) return shown() === "done" ? null : "people";
    return asked && shown() ? "done" : null;
  });

  const reward = () => state()?.rewards?.find(({ stage }) => stage === "team");
  const creditsText = (count: number | undefined) => count ? count.toLocaleString(language()) : null;
  /** What the first teammate brings the team by joining. */
  const bonus = () => !state()?.teammates && !reward()?.unlockedAt ? creditsText(reward()?.credits) : null;
  /** What a teammate has brought it. */
  const earned = () => reward()?.unlockedAt ? creditsText(reward()?.credits) : null;

  /** Whether the member has kept the meter in this team. */
  const metered = signal(false);
  /** Only the sidebar of a wide window has the meter. */
  const measures = () => wide() && metered() && isAdmin();
  /** Whether each step is done, in the order of the setup page: a chat app, a tool, and a teammate. Null until the server says. */
  const steps = computed(() => {
    const known = state();
    if (!known) return null;
    const team = (known.apps ?? []).filter((app) => app === "slack" || app === "teams");
    const linked = known.linked ?? [];
    return [team.length ? team.some((app) => linked.includes(app)) : linked.length > 0, known.tools || Boolean(tool()), known.teammates] as const;
  });
  /** What the meter in the sidebar shows an admin until all steps are done, or they close it. */
  const meter = computed(() => {
    const now = steps();
    if (!now || !measures() || !state()?.apps?.length) return null;
    const done = now.filter(Boolean).length;
    return done === now.length ? null : { done, all: now.length };
  });
  /** The free credits that the team can still get, and those it has and could have. */
  const credits = computed(() => {
    const rewards = state()?.rewards ?? [];
    const sum = (of: typeof rewards) => of.reduce((total, reward) => total + reward.credits, 0);
    const got = sum(rewards.filter(({ unlockedAt }) => unlockedAt));
    return { got, all: sum(rewards), left: sum(rewards) - got };
  });

  /** Reads it again, as long as there is something to say. */
  async function load() {
    if (shown() === undefined || shown() === "closed" && !measures() || state() && !need() && !meter()) return;
    const next = await teamPath("setup").then((path) => get<SetupState>(path)).catch(() => null);
    if (next) state.set(next);
  }

  function keep(next: Shown) {
    shown.set(next);
    void Storage.setItem(shownKey(me()!.orgId!), next);
  }
  // The app reads who the member is more than once when it starts.
  const orgId = computed(() => me()?.orgId);
  effect(() => {
    const team = orgId();
    if (team) void Promise.all([Storage.getItem(shownKey(team)), Storage.getItem(meterKey(team))]).then(([kept, meter]) => {
      batch(() => { shown.set(kept as Shown | null); metered.set(!meter); });
      void load();
    });
  });
  // The meter comes with a wide window.
  effect(() => { if (wide()) untracked(() => { if (!state()) void load(); }); });
  effect(() => {
    const next = need() === "done" ? "done" : need() && "open";
    if (next && shown() !== next && shown() !== "done") untracked(() => keep(next));
  });

  return {
    need, tool, invited, joined, bonus, earned, load, steps, meter, credits, creditsText, apps,
    fresh: () => people.at("new").length,
    /** The card has the way to the invitations, so nothing else needs to. */
    invites: () => need() === "both" || need() === "people",
    close: () => keep("closed"),
    closeMeter: () => { metered.set(false); void Storage.setItem(meterKey(me()!.orgId!), "closed"); },
  };
}

export type Setup = ReturnType<typeof createSetup>;

/** How many of the team Waka has written to, or could. */
const invitedText = (setup: Setup) => setup.joined() ? t("people.joined", { count: setup.joined(), all: setup.joined() + setup.invited() }) : setup.invited() ? t("setup.invited", { count: setup.invited() }) : setup.fresh() ? t("setup.in_slack", { people: peopleText(setup.fresh()) }) : undefined;

/** One step: what to do and what it brings the team, or that it is done. */
function Step(props: { icon: IconName; title: string; detail?: string; credits?: string | null; onPress?: () => void }) {
  const inside = () => (
    <>
      <Tile size={40} class={props.onPress ? "bg-pale" : "bg-success/10"}><Icon name={props.icon} size={20} class={props.onPress ? "tint-link" : "tint-success"} /></Tile>
      <View class="shrink flex-1">
        <Text class="font-medium text-foreground text-[17px] leading-[22px]">{props.title}</Text>
        <If when={props.detail}><Text class="text-muted-foreground text-[15px] leading-5">{props.detail}</Text></If>
      </View>
      <If when={props.credits}>
        {(credits) => (
          <Text maxFontSizeMultiplier={1.2} accessibilityLabel={t("setup.credits", { credits: credits() })} class="overflow-hidden rounded-full bg-primary text-center font-semibold text-primary-foreground px-3 text-[15px] leading-[26px]">{`+${credits()}`}</Text>
        )}
      </If>
    </>
  );
  const look = () => `flex-row items-center border-t border-border min-h-[66px] gap-3.5 px-4 py-2.5`;
  return (
    <If when={props.onPress} else={<View class={look()}>{inside()}</View>}>
      {(press) => <Button onPress={() => press()()} android={RIPPLE} class={`active:bg-muted hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link ${look()}`}>{inside()}</Button>}
    </If>
  );
}

/** Says on the home page what the team still has to do, until it is done or the member closes it. */
export function SetupCard(props: { setup: Setup; need: Need; onTools: () => void; onInvite: () => void }) {
  const { setup } = props;
  const message = createCopy(() => `${t("setup.ask_message")}\n${serverUrl(TOOLS_PAGE)}`);
  const bonus = () => props.need === "tool" ? null : setup.bonus();
  const title = () => props.need === "people" ? setup.fresh() === 1 ? t("setup.people_one") : t("setup.people", { count: setup.fresh() }) : t(`setup.${props.need}`);
  const about = () => [
    props.need !== "done" ? t(`setup.${props.need}_about`) : setup.earned() ? t("setup.earned", { credits: setup.earned()! }) : null,
    bonus() ? t("setup.bonus", { credits: bonus()! }) : null,
  ].filter((text) => text !== null);
  return (
    <Card testID="setup" class="mx-3 mt-3.5">
      <View class="gap-1.5 py-4 pl-4 pr-12">
        <Text role="header" class="text-pretty text-foreground text-[19px] font-bold leading-[25px]">{title()}</Text>
        <Each of={about()} key="index">{(text) => <Text class="text-pretty text-muted-foreground text-[15px] leading-[22px]">{text()}</Text>}</Each>
      </View>
      <View class="absolute right-1 top-1.5"><IconButton icon="x" size={20} tint="tint-muted-foreground" label={t("common.close")} onPress={setup.close} /></View>
      <If when={props.need === "done"}>
        <Step icon="check" title={setup.tool() ? t("setup.connected", { name: setup.tool()! }) : t("setup.connected_any")} />
        <Step icon="check" title={t("setup.everyone")} />
      </If>
      <If when={props.need === "both" || props.need === "tool"}><Step icon="plug" title={t("setup.connect")} detail={t("setup.connect_about")} onPress={props.onTools} /></If>
      <If when={setup.invites()}><Step icon="userPlus" title={setup.invited() + setup.joined() ? t("setup.more", { count: setup.fresh() }) : t("people.first")} detail={invitedText(setup)} credits={bonus()} onPress={props.onInvite} /></If>
      <If when={props.need === "tool"}>
        <Button onPress={message.copy} android={RIPPLE} class="justify-center border-t border-border active:bg-muted hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link min-h-[52px] px-4 py-2.5">
          <Text accessibilityLiveRegion="polite" class="font-semibold text-link text-base leading-[22px]">{t(message.copied() ? "setup.asked" : "setup.ask")}</Text>
        </Button>
      </If>
    </Card>
  );
}

/** How far the team has come, over the member's name in the sidebar. A press opens the setup page. */
export function SetupMeter(props: { setup: Setup; onPress: () => void }) {
  const { setup } = props;
  const left = () => setup.creditsText(setup.credits().left);
  return (
    <If when={setup.meter()}>
      {(meter) => (
        <View testID="setup-meter" class="mb-2.5 rounded-xl border border-border bg-card">
          <Button
            accessibilityLabel={[t("setup.meter"), `${meter().done}/${meter().all}`, left() && t("setup.left", { credits: left()! })].filter(Boolean).join(", ")}
            onPress={props.onPress}
            class="gap-2 rounded-xl p-3 pr-9 hover:bg-muted active:bg-accent focus-visible:ring-2 focus-visible:ring-link"
          >
            <View class="flex-row items-center justify-between gap-2">
              <Text class="shrink truncate text-[13px] font-medium leading-5 text-foreground">{t("setup.meter")}</Text>
              <Text class="text-[13px] leading-5 text-muted-foreground">{`${meter().done}/${meter().all}`}</Text>
            </View>
            <View class="h-1 overflow-hidden rounded-full bg-muted"><View class="h-1 rounded-full bg-primary" style={{ width: `${meter().done / meter().all * 100}%` }} /></View>
            <If when={left()}>{(credits) => <Text class="text-xs font-medium leading-5 text-link">{t("setup.left", { credits: credits() })}</Text>}</If>
          </Button>
          <Button accessibilityLabel={t("setup.hide")} onPress={setup.closeMeter} class="absolute right-2 top-2 h-6 w-6 items-center justify-center rounded-sm hover:bg-accent focus-visible:ring-2 focus-visible:ring-link">
            <Icon name="x" size={14} class="tint-muted-foreground" />
          </Button>
        </View>
      )}
    </If>
  );
}

const Reward = (props: { credits: string | null | undefined }) => (
  <If when={props.credits}>{(credits) => <Text class="overflow-hidden rounded-full bg-pale/60 px-2.5 text-xs font-medium leading-[22px] text-link">{t("setup.plus", { credits: credits() })}</Text>}</If>
);

/** An action beside a step. */
const Act = (props: { label: string; about?: string; quiet?: boolean; onPress: () => void }) => (
  <Button accessibilityLabel={props.about} onPress={props.onPress} class={`h-9 justify-center rounded-md px-3.5 focus-visible:ring-2 focus-visible:ring-link ${props.quiet ? "border border-border bg-card hover:bg-muted active:bg-accent" : "bg-primary active:bg-primary-deep"}`}>
    <Text accessibilityLiveRegion="polite" class={`text-sm font-medium ${props.quiet ? "text-foreground" : "text-primary-foreground"}`}>{props.label}</Text>
  </Button>
);

/** A step in a wide window: 68 points high, with what it brings and its button at the right. */
const Part = (props: { icon: IconName; title: string; detail?: string | null; done?: boolean; first?: boolean; children?: JSX.Element }) => (
  <View class={`min-h-[67px] flex-row items-center gap-3 px-4 py-3 ${props.first ? "" : "border-t border-border"}`}>
    <View accessibilityElementsHidden class={`h-9 w-9 items-center justify-center rounded-md ${props.done ? "bg-success/10" : "bg-pale"}`}><Icon name={props.done ? "check" : props.icon} size={18} class={props.done ? "tint-success" : "tint-link"} /></View>
    <View class="shrink flex-1">
      <Text class="text-[15px] font-medium leading-5 text-foreground">{props.title}</Text>
      <If when={props.detail}>{(detail) => <Text class="text-[13px] leading-5 text-muted-foreground">{detail()}</Text>}</If>
    </View>
    {props.children}
  </View>
);

/** What Waka says at the end of the member's chat about what the team still has to do, until it is done or they close it. */
export function SetupNote(props: { setup: Setup; onTools: () => void; onInvite: () => void }) {
  const { setup } = props;
  const message = createCopy(() => `${t("setup.ask_message")}\n${serverUrl(TOOLS_PAGE)}`);
  const title = (need: Need) => need === "people" ? setup.fresh() === 1 ? t("setup.people_one") : t("setup.people", { count: setup.fresh() }) : t(need === "both" ? "setup.page" : `setup.${need}`);
  const said = (need: Need) => need === "done" ? t("setup.done_say", { team: myTeam()?.name ?? "" }) : t(`setup.${need}_say`);
  return (
    <If when={setup.need()}>
      {(need) => (
        <View testID="setup" class="flex-row items-start gap-3.5 pt-1.5">
          <Mark size={28} round />
          <View class="shrink flex-1 gap-3">
            <Text class="text-pretty text-[15px] leading-[28px] text-foreground">{said(need())}</Text>
            <View class="overflow-hidden rounded-xl border border-border bg-card">
              <View class="h-[52px] flex-row items-center gap-2 border-b border-border pl-4 pr-2.5">
                <Text role="header" class="shrink flex-1 truncate text-[15px] font-semibold text-foreground">{title(need())}</Text>
                <Button accessibilityLabel={t("common.close")} onPress={setup.close} class="h-8 w-8 items-center justify-center rounded-md hover:bg-muted focus-visible:ring-2 focus-visible:ring-link"><Icon name="x" size={16} class="tint-foreground" /></Button>
              </View>
              <If when={need() === "done"}>
                <Part first done icon="check" title={setup.tool() ? t("setup.connected", { name: setup.tool()! }) : t("setup.connected_any")} />
                <Part done icon="check" title={t("setup.everyone")} detail={setup.earned() && t("setup.added", { credits: setup.earned()! })} />
              </If>
              <If when={need() === "both" || need() === "tool"}>
                <Part first icon="plug" title={t("setup.connect")} detail={t("setup.connect_about")}>
                  <If when={need() === "tool"}><Act quiet label={t(message.copied() ? "common.copied" : "setup.ask_short")} about={t(message.copied() ? "setup.asked" : "setup.ask")} onPress={message.copy} /></If>
                  <Act label={t("setup.connect_act")} about={t("setup.connect")} onPress={props.onTools} />
                </Part>
              </If>
              <If when={setup.invites()}>
                <Part first={need() === "people"} icon="userPlus" title={setup.invited() + setup.joined() ? t("setup.more", { count: setup.fresh() }) : t("people.first")} detail={invitedText(setup)}>
                  <Reward credits={setup.bonus()} />
                  <Act label={t("people.invite_action")} about={t("people.first")} onPress={props.onInvite} />
                </Part>
              </If>
            </View>
          </View>
        </View>
      )}
    </If>
  );
}

/** The steps that get Waka working for the whole team, done or not, and the free credits they bring. */
export function SetupPage(props: { back: Back | null; setup: Setup; onApps: () => void; onTools: () => void; onInvite: () => void; onDone: () => void }) {
  const { setup } = props;
  const slack = () => setup.apps.slack()?.configured !== false;
  const done = (step: number) => Boolean(setup.steps()?.[step]);
  const all = () => setup.creditsText(setup.credits().all);
  return (
    <Page testID="setup-page" back={props.back} title={t("setup.page")} note={all() ? t("setup.unlocked", { credits: setup.creditsText(setup.credits().got) ?? "0", all: all()! }) : undefined}>
      <View class="mt-6 overflow-hidden rounded-xl border border-border bg-card">
        <Part first done={done(0)} icon="messageCircle" title={t(slack() ? "setup.step_slack" : "setup.step_app")} detail={t("setup.step_app_about")}>
          <If when={!done(0)}><Act label={t("setup.connect_act")} about={t(slack() ? "setup.step_slack" : "setup.step_app")} onPress={props.onApps} /></If>
        </Part>
        <Part done={done(1)} icon="plug" title={t("setup.connect")} detail={t("setup.step_tool_about")}>
          <If when={!done(1)}><Act label={t("setup.connect_act")} about={t("setup.connect")} onPress={props.onTools} /></If>
        </Part>
        <Part done={done(2)} icon="userPlus" title={t("people.first")} detail={t("setup.step_team_about")}>
          <If when={!done(2)}><Reward credits={setup.bonus()} /><Act label={t("people.invite_action")} about={t("people.first")} onPress={props.onInvite} /></If>
        </Part>
      </View>
      <View class="flex-row justify-end pt-4"><Act quiet label={t("setup.finish")} onPress={() => { setup.closeMeter(); props.onDone(); }} /></View>
    </Page>
  );
}
