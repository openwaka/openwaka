import { computed, effect, signal, Storage, Text, untracked, View } from "nsh";
import { Button } from "nsh/base";
import { t } from "nsh/i18n";

import type { SetupState } from "../../../packages/protocol/src/api";
import type { ChatAppsState } from "./chat-apps";
import type { ConnectorsState } from "./connectors";
import { peopleText, type People } from "./people";
import { get, isAdmin, language, me, serverUrl, teamPath } from "./session";
import { createCopy } from "./slack";
import { Card, Icon, IconButton, RIPPLE, Tile, wide, type IconName } from "./ui";

/** Where a teammate connects a tool. */
const TOOLS_PAGE = "/connector";

/** What keeps Waka from helping the whole team: no tool and nobody else, no tool, people without Waka, or nothing any more. */
type Need = "both" | "tool" | "people" | "done";
/** What this device has shown a team: something to do, that all is done, or nothing more since the member closed it. */
type Shown = "open" | "done" | "closed";
const shownKey = (orgId: string) => `setup:${orgId}`;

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

  /** Reads it again, as long as there is something to say. */
  async function load() {
    if (shown() === undefined || shown() === "closed" || state() && !need()) return;
    const next = await teamPath("setup").then((path) => get<SetupState>(path)).catch(() => null);
    if (next) state.set(next);
  }

  function keep(next: Shown) {
    shown.set(next);
    void Storage.setItem(shownKey(me()!.orgId!), next);
  }
  effect(() => {
    const team = me()?.orgId;
    if (team) void Storage.getItem(shownKey(team)).then((kept) => { shown.set(kept as Shown | null); void load(); });
  });
  effect(() => {
    const next = need() === "done" ? "done" : need() && "open";
    if (next && shown() !== next && shown() !== "done") untracked(() => keep(next));
  });

  return {
    need, tool, invited, joined, bonus, earned, load,
    fresh: () => people.at("new").length,
    /** The card has the way to the invitations, so nothing else needs to. */
    invites: () => need() === "both" || need() === "people",
    close: () => keep("closed"),
  };
}

export type Setup = ReturnType<typeof createSetup>;

/** One step: what to do and what it brings the team, or that it is done. */
function Step(props: { icon: IconName; title: string; detail?: string; credits?: string | null; onPress?: () => void }) {
  const inside = () => (
    <>
      <Tile size={wide() ? 32 : 40} class={props.onPress ? "bg-pale" : "bg-success/10"}><Icon name={props.icon} size={wide() ? 16 : 20} class={props.onPress ? "tint-link" : "tint-success"} /></Tile>
      <View class="shrink flex-1">
        <Text class={`font-medium text-foreground ${wide() ? "text-[15px] leading-5" : "text-[17px] leading-[22px]"}`}>{props.title}</Text>
        <If when={props.detail}><Text class={`text-muted-foreground ${wide() ? "text-[13px] leading-[18px]" : "text-[15px] leading-5"}`}>{props.detail}</Text></If>
      </View>
      <If when={props.credits}>
        {(credits) => (
          <Text maxFontSizeMultiplier={1.2} accessibilityLabel={t("setup.credits", { credits: credits() })} class={`overflow-hidden rounded-full bg-primary text-center font-semibold text-primary-foreground ${wide() ? "px-2 text-xs leading-5" : "px-3 text-[15px] leading-[26px]"}`}>{`+${credits()}`}</Text>
        )}
      </If>
    </>
  );
  const look = () => `flex-row items-center border-t border-border ${wide() ? "min-h-[52px] gap-2.5 px-3 py-2" : "min-h-[66px] gap-3.5 px-4 py-2.5"}`;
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
  const others = () => setup.joined() ? t("people.joined", { count: setup.joined(), all: setup.joined() + setup.invited() }) : setup.invited() ? t("setup.invited", { count: setup.invited() }) : setup.fresh() ? t("setup.in_slack", { people: peopleText(setup.fresh()) }) : undefined;
  return (
    <Card testID="setup" class={wide() ? "mt-2 rounded-2xl" : "mx-3 mt-3.5"}>
      <View class={wide() ? "gap-1 py-2.5 pl-3 pr-10" : "gap-1.5 py-4 pl-4 pr-12"}>
        <Text role="header" class={`text-pretty text-foreground ${wide() ? "text-[15px] font-semibold leading-5" : "text-[19px] font-bold leading-[25px]"}`}>{title()}</Text>
        <Each of={about()} key="index">{(text) => <Text class={`text-pretty text-muted-foreground ${wide() ? "text-[13px] leading-[18px]" : "text-[15px] leading-[22px]"}`}>{text()}</Text>}</Each>
      </View>
      <View class={`absolute ${wide() ? "-right-0.5 -top-0.5" : "right-1 top-1.5"}`}><IconButton icon="x" size={wide() ? 16 : 20} tint="tint-muted-foreground" label={t("common.close")} onPress={setup.close} /></View>
      <If when={props.need === "done"}>
        <Step icon="check" title={setup.tool() ? t("setup.connected", { name: setup.tool()! }) : t("setup.connected_any")} />
        <Step icon="check" title={t("setup.everyone")} />
      </If>
      <If when={props.need === "both" || props.need === "tool"}><Step icon="plug" title={t("setup.connect")} detail={t("setup.connect_about")} onPress={props.onTools} /></If>
      <If when={setup.invites()}><Step icon="userPlus" title={setup.invited() + setup.joined() ? t("setup.more", { count: setup.fresh() }) : t("people.first")} detail={others()} credits={bonus()} onPress={props.onInvite} /></If>
      <If when={props.need === "tool"}>
        <Button onPress={message.copy} android={RIPPLE} class={`justify-center border-t border-border active:bg-muted hover:bg-muted/60 focus-visible:ring-2 focus-visible:ring-link ${wide() ? "min-h-11 px-3 py-2" : "min-h-[52px] px-4 py-2.5"}`}>
          <Text accessibilityLiveRegion="polite" class={`font-semibold text-link ${wide() ? "text-[13px] leading-[18px]" : "text-base leading-[22px]"}`}>{t(message.copied() ? "setup.asked" : "setup.ask")}</Text>
        </Button>
      </If>
    </Card>
  );
}
