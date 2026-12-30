import { Image, platform, Scroll, signal, Text, View, windowSize, type ImageAsset, type JSX } from "nsh";
import { AlertDialog, Button, ContextMenu, Menu, MenuItem } from "nsh/base";
import { t } from "nsh/i18n";

import type { Job } from "../../../packages/protocol/src/api";
import arrowLeft from "../assets/nav/arrow-left.svg";
import arrowUpRight from "../assets/nav/arrow-up-right.svg";
import building from "../assets/nav/building-2.svg";
import calendar from "../assets/nav/calendar-days.svg";
import chevrons from "../assets/nav/chevrons-up-down.svg";
import ellipsis from "../assets/nav/ellipsis.svg";
import file from "../assets/nav/file-text.svg";
import cap from "../assets/nav/graduation-cap.svg";
import inbox from "../assets/nav/inbox.svg";
import message from "../assets/nav/message-circle.svg";
import monitor from "../assets/nav/monitor.svg";
import plug from "../assets/nav/plug.svg";
import gear from "../assets/nav/settings.svg";
import phone from "../assets/nav/smartphone.svg";
import target from "../assets/nav/target.svg";
import user from "../assets/nav/user.svg";
import users from "../assets/nav/users.svg";
import wallet from "../assets/nav/wallet.svg";
import { createPictures } from "./files";
import { stateText, type Jobs, type OpenJob } from "./jobs";
import type { Room } from "./room";
import { isAdmin, me, myTeam, openLink, signOut, switchTeam } from "./session";
import { SetupMeter, type Setup } from "./setup";
import { Face, Icon, Mark } from "./ui";

/** How wide the sidebar of a wide window is. */
export const SIDEBAR = 248;
/** A window lower than this has no room for a list of its own, so the navigation scrolls with it. */
const LOW = 720;

/** The pages that the sidebar leads to, in its order. */
export type Place = "chat" | "activity" | "goals" | "apps" | "tasks" | "tools" | "docs" | "skills";
export const PLACES: { name: Place; icon: ImageAsset }[] = [
  { name: "chat", icon: message }, { name: "activity", icon: inbox }, { name: "goals", icon: target }, { name: "apps", icon: phone },
  { name: "tasks", icon: calendar }, { name: "tools", icon: plug }, { name: "docs", icon: file }, { name: "skills", icon: cap },
];
/** Whether the member's team has a page. The server says so for the two that not every team has. */
export const has = (name: Place) => name === "activity" ? Boolean(me()?.activity) : name === "goals" ? Boolean(me()?.goals) : true;
export const placeName = (name: Place) => t(`nav.${name}`);

/** The settings, behind the gear. `web` ones are pages of the web console. */
export type SettingsPlace = "team" | "account" | "computer";
const SETTINGS: { name: SettingsPlace | "group" | "billing"; icon: ImageAsset; web?: string }[] = [
  { name: "group", icon: building, web: "/team" }, { name: "team", icon: users }, { name: "billing", icon: wallet, web: "/billing" },
  { name: "account", icon: user }, ...(platform.desktop ? [{ name: "computer" as const, icon: monitor }] : []),
];

const FOCUS = "focus-visible:ring-2 focus-visible:ring-link";
const Glyph = (props: { src: ImageAsset; size?: number; class?: string }) => (
  <Image src={props.src} class={props.class ?? "tint-foreground"} style={{ width: props.size ?? 18, height: props.size ?? 18 }} />
);
const MENU = "rounded-lg border border-border bg-popover p-1 shadow-lg shadow-black/10";
const ITEM = "min-h-9 flex-row items-center gap-3 rounded-md px-2.5 focus:bg-muted hover:bg-muted active:bg-accent";
const Rule = () => <View class="mx-2 my-1 h-px bg-border" />;

/** One way through the app: 36 points high, with a grey block behind the open one. */
function NavRow(props: { testID?: string; icon: ImageAsset; title: string; about?: string; selected?: boolean; onPress: () => void; children?: JSX.Element }) {
  return (
    <Button
      testID={props.testID}
      selected={props.selected}
      accessibilityLabel={props.about ? `${props.title}, ${props.about}` : props.title}
      onPress={props.onPress}
      class={`h-9 flex-row items-center gap-3 rounded-md px-2.5 hover:bg-sidebar-accent/60 active:bg-sidebar-accent selected:bg-sidebar-accent ${FOCUS}`}
    >
      <Glyph src={props.icon} />
      <Text maxFontSizeMultiplier={1.3} class={`shrink flex-1 truncate text-sm text-foreground ${props.selected ? "font-medium" : ""}`}>{props.title}</Text>
      {props.children}
    </Button>
  );
}

/** How many things wait behind an entry. */
const Count = (props: { count: number }) => (
  <If when={props.count > 0}>
    <Text accessibilityElementsHidden maxFontSizeMultiplier={1.2} class="min-w-5 overflow-hidden rounded-full bg-count px-1.5 text-center text-xs font-medium leading-5 text-count-foreground">{props.count > 99 ? "99+" : String(props.count)}</Text>
  </If>
);

/** The team this session works in, and the way to the others. */
function TeamMenu(props: { onMembers: () => void }) {
  const move = (id: string) => {
    if (id === me()?.orgId) return;
    switchTeam(id).catch(() => AlertDialog.show({ title: t("common.save_failed"), actions: [{ id: "close", label: t("common.close"), role: "cancel" }] }));
  };
  return (
    <Menu
      presentation="popover"
      offset={4}
      popupClass={`w-[224px] ${MENU}`}
      trigger={
        <View testID="team-pill" role="button" accessibilityLabel={`${t("nav.switch_team")}, ${myTeam()?.name ?? "Waka"}`} class={`h-[54px] flex-row items-center gap-2.5 rounded-md px-1.5 hover:bg-sidebar-accent/60 aria-expanded:bg-sidebar-accent/60 ${FOCUS}`}>
          <Mark size={28} round />
          <View class="shrink flex-1">
            <Text maxFontSizeMultiplier={1.2} class="text-[15px] font-semibold leading-[18px] text-foreground">Waka</Text>
            <Text maxFontSizeMultiplier={1.2} class="truncate text-xs leading-4 text-muted-foreground">{myTeam()?.name ?? ""}</Text>
          </View>
          <Glyph src={chevrons} size={16} class="mr-1 tint-muted-foreground" />
        </View>
      }
    >
      <Each of={me()?.organizations ?? []} key={(team) => team.id}>
        {(team) => (
          <MenuItem role="menuitemradio" checked={team().id === me()?.orgId} accessibilityLabel={team().name} onSelect={() => move(team().id)} class={`py-1.5 ${ITEM}`}>
            <View class="h-7 w-7 items-center justify-center rounded-sm bg-pale"><Text maxFontSizeMultiplier={1} class="text-xs font-semibold text-foreground">{team().name.slice(0, 1).toUpperCase()}</Text></View>
            <View class="shrink flex-1">
              <Text class="truncate text-sm text-foreground">{team().name}</Text>
              <Text class="text-xs text-muted-foreground">{t(team().role === "admin" ? "nav.admin" : "nav.member")}</Text>
            </View>
            <If when={team().id === me()?.orgId}><Icon name="check" size={16} class="tint-foreground" /></If>
          </MenuItem>
        )}
      </Each>
      <Rule />
      <MenuItem onSelect={props.onMembers} class={ITEM}><Text class="text-sm text-foreground">{t(isAdmin() ? "nav.invite" : "nav.team")}</Text></MenuItem>
    </Menu>
  );
}

/** The member at the foot of the sidebar, and the way to the settings beside them. */
function AccountRow(props: { settings: boolean; onOpen: (place: SettingsPlace) => void }) {
  const pictures = createPictures();
  const name = () => me()?.user?.name || t("account.title");
  const face = () => me()?.user?.image && pictures.at(me()!.user!.image!)?.src;
  return (
    <View class="flex-row items-center gap-1">
      <View class="shrink flex-1">
        <Menu
          presentation="popover"
          placement="top"
          offset={4}
          popupClass={`w-[224px] ${MENU}`}
          trigger={
            <View role="button" accessibilityLabel={t("account.title")} class={`h-11 flex-row items-center gap-2.5 rounded-md px-2 hover:bg-sidebar-accent/60 aria-expanded:bg-sidebar-accent/60 ${FOCUS}`}>
              <Face round name={name()} image={face()} size={28} />
              <Text maxFontSizeMultiplier={1.3} class="shrink truncate text-sm font-medium text-foreground">{name()}</Text>
            </View>
          }
        >
          <MenuItem onSelect={() => props.onOpen("account")} class={ITEM}><Text class="text-sm text-foreground">{t("nav.account")}</Text></MenuItem>
          <Rule />
          <MenuItem onSelect={() => void signOut()} class={ITEM}><Text class="text-sm text-foreground">{t("common.sign_out")}</Text></MenuItem>
        </Menu>
      </View>
      <Button
        selected={props.settings}
        accessibilityLabel={t("nav.settings")}
        onPress={() => props.onOpen(platform.desktop ? "computer" : "account")}
        class={`h-8 w-8 items-center justify-center rounded-md hover:bg-sidebar-accent/60 active:bg-sidebar-accent selected:bg-sidebar-accent ${FOCUS}`}
      >
        <Glyph src={gear} class="tint-muted-foreground" />
      </Button>
    </View>
  );
}

/** What a conversation in the list says without words: blue when it waits for the member or has something new, and quiet while Waka works in it. */
function Dot(props: { job: Job }) {
  const calls = () => stateText(props.job).calls;
  return (
    <If when={calls() || props.job.state === "working"}>
      <View accessibilityElementsHidden class={`h-1.5 w-1.5 rounded-full ${calls() ? "bg-link" : "bg-muted-foreground/50"}`} />
    </If>
  );
}

/** What the member can do with a conversation of theirs without opening it. A right click opens it on a computer, and a held finger elsewhere. */
export function JobMenu(props: { job: Job; onDelete: () => void; children: JSX.Element }) {
  return (
    <ContextMenu
      disabled={Boolean(props.job.from)}
      popupClass={`min-w-40 ${MENU}`}
      items={[{ id: "delete", label: t("job.delete"), destructive: true }]}
      onSelect={() => props.onDelete()}
      trigger={props.children}
    >
      <DeleteItem onDelete={props.onDelete} />
    </ContextMenu>
  );
}
const DeleteItem = (props: { onDelete: () => void }) => (
  <MenuItem destructive onSelect={props.onDelete} class={ITEM}><Text class="text-sm text-destructive">{t("job.delete")}</Text></MenuItem>
);

/** A conversation in one line. */
function JobRow(props: { job: Job; selected: boolean; onPress: () => void; onDelete: () => void }) {
  const from = () => props.job.from?.name.split(/\s+/)[0];
  return (
    <JobMenu job={props.job} onDelete={props.onDelete}>
      <View class="group">
        <Button
          testID={`job-${props.job.id}`}
          selected={props.selected}
          accessibilityLabel={[props.job.title, from(), stateText(props.job).text].filter(Boolean).join(", ")}
          onPress={props.onPress}
          class={`h-8 flex-row items-center gap-2 rounded-md px-2.5 hover:bg-sidebar-accent/60 active:bg-sidebar-accent selected:bg-sidebar-accent ${FOCUS}`}
        >
          <Text maxFontSizeMultiplier={1.3} class={`shrink flex-1 truncate text-[13px] text-foreground ${props.selected ? "font-medium" : ""}`}>{props.job.title}</Text>
          <If when={from()}><Text maxFontSizeMultiplier={1.2} class="text-xs text-muted-foreground">{from()}</Text></If>
          <Dot job={props.job} />
        </Button>
        <If when={platform.desktop && !props.job.from}>
          <View class="absolute right-1 top-1 rounded-sm bg-sidebar-accent opacity-0 group-hover:opacity-100 focus-within:opacity-100">
            <Menu
              presentation="popover"
              align="end"
              offset={4}
              popupClass={`min-w-40 ${MENU}`}
              trigger={<View role="button" accessibilityLabel={t("nav.row_menu", { title: props.job.title })} class={`h-6 w-6 items-center justify-center rounded-sm ${FOCUS}`}><Glyph src={ellipsis} size={16} class="tint-muted-foreground" /></View>}
            >
              <DeleteItem onDelete={props.onDelete} />
            </Menu>
          </View>
        </If>
      </View>
    </JobMenu>
  );
}

const Label = (props: { text: string }) => <Text role="header" maxFontSizeMultiplier={1.3} class="px-2.5 pb-1 pt-4 text-xs font-medium leading-5 text-muted-foreground">{props.text}</Text>;

/** The conversations, the latest first, and under them what teammates share. */
function Recent(props: { jobs: Jobs; at: string; onJob: (job: OpenJob) => void; onDelete: (job: Job) => void }) {
  const { jobs } = props;
  const rows = (of: Job[]) => (
    <Each of={of} key={(job) => job.id}>
      {(job) => <JobRow job={job()} selected={props.at === job().id} onPress={() => props.onJob(job())} onDelete={() => props.onDelete(job())} />}
    </Each>
  );
  return (
    <>
      <Label text={t("nav.recent")} />
      <If
        when={jobs.list()}
        else={
          <If when={jobs.failed()} else={<View accessibilityElementsHidden testID="recent-waiting" class="gap-5 px-2.5 py-2.5"><Each of={[150, 180, 120]}>{(width) => <View class="h-3 rounded-full bg-sidebar-accent" style={{ width: width() }} />}</Each></View>}>
            <View class="items-start gap-1 px-2.5 py-1">
              <Text class="text-[13px] leading-5 text-muted-foreground">{t("common.load_failed")}</Text>
              <Button onPress={() => void jobs.load()} hitSlop={8} class={`rounded-sm active:opacity-60 ${FOCUS}`}><Text class="text-[13px] font-medium leading-5 text-link">{t("common.retry")}</Text></Button>
            </View>
          </If>
        }
      >
        {(list) => (
          <>
            <If when={list().mine.length} else={<Text class="px-2.5 py-1 text-[13px] leading-5 text-muted-foreground">{t("nav.recent_none")}</Text>}>{rows(list().mine)}</If>
            <If when={list().team.length}><Label text={t("nav.shared")} />{rows(list().team)}</If>
          </>
        )}
      </If>
    </>
  );
}

/** What stands beside every page of a wide window: the team, the way to each page, the conversations, and the member. `at` is the open page or conversation. */
export function Sidebar(props: {
  room: Room; jobs: Jobs; setup: Setup; at: string; counts: Partial<Record<Place, number>>; settings: boolean;
  onOpen: (place: Place) => void; onSettings: (place: SettingsPlace) => void; onBack: () => void; onJob: (job: OpenJob) => void; onNew: () => void; onDelete: (job: Job) => void; onSetup: () => void;
}) {
  const { room, jobs, setup } = props;
  const over = signal(false);
  const talks = () => props.at === "chat" || !PLACES.some(({ name }) => name === props.at);
  /** The member's main chat waits for them, or has something new, while they look at something else. */
  const calls = () => props.at !== "chat" && Boolean(room.news()) && room.mood() !== "working";
  const nav = () => (
    <View accessibilityLabel="Waka" role="navigation" class="gap-0.5 pt-2.5">
      <Each of={PLACES.filter(({ name }) => has(name))} key={({ name }) => name}>
        {(place) => (
          <If
            when={place().name === "chat"}
            else={
              <NavRow testID={`nav-${place().name}`} icon={place().icon} title={placeName(place().name)} about={props.counts[place().name] ? t("nav.waiting", { count: props.counts[place().name]! }) : undefined} selected={props.at === place().name} onPress={() => props.onOpen(place().name)}>
                <Count count={props.counts[place().name] ?? 0} />
              </NavRow>
            }
          >
            <View onMouseEnter={() => over.set(true)} onMouseLeave={() => over.set(false)}>
              <NavRow testID="ask" icon={place().icon} title={placeName("chat")} about={calls() ? room.news() ?? undefined : undefined} selected={props.at === "chat"} onPress={() => props.onOpen("chat")}>
                <If when={calls()}><View accessibilityElementsHidden class="mr-7 h-1.5 w-1.5 rounded-full bg-link" /></If>
              </NavRow>
              {/* A finger cannot hover. */}
              <If when={over() || talks() || !platform.desktop}>
                <Button testID="new-chat" accessibilityLabel={t("chat.new")} onPress={props.onNew} class={`absolute right-1 top-1 h-7 w-7 items-center justify-center rounded-md hover:bg-foreground/5 active:bg-foreground/10 ${FOCUS}`}>
                  <Icon name="plus" size={16} class="tint-foreground" />
                </Button>
              </If>
            </View>
          </If>
        )}
      </Each>
    </View>
  );
  const recent = () => <Recent jobs={jobs} at={props.at} onJob={props.onJob} onDelete={props.onDelete} />;
  return (
    <View testID="sidebar" class="flex-1 bg-sidebar px-3 pb-2.5">
      <If
        when={props.settings}
        else={
          <>
            <TeamMenu onMembers={() => props.onSettings("team")} />
            <View class="h-px bg-border" />
            <If when={windowSize().height < LOW} else={<>{nav()}<Scroll class="-mx-3 flex-1" contentClass="px-3 pb-3">{recent()}</Scroll></>}>
              <Scroll class="-mx-3 flex-1" contentClass="px-3 pb-3">{nav()}{recent()}</Scroll>
            </If>
            <View class="pt-2.5"><SetupMeter setup={setup} onPress={props.onSetup} /></View>
          </>
        }
      >
        <View class="pt-3.5"><NavRow icon={arrowLeft} title={t("nav.back")} onPress={props.onBack} /></View>
        <View class="mt-2 h-px bg-border" />
        <View role="navigation" accessibilityLabel={t("nav.settings")} class="flex-1 gap-0.5 pt-2.5">
          <Each of={SETTINGS} key={({ name }) => name}>
            {(place) => (
              <NavRow testID={`settings-${place().name}`} icon={place().icon} title={t(`nav.${place().name}`)} about={place().web && t("nav.on_web")} selected={props.at === place().name} onPress={() => { const { name, web } = place(); if (web) openLink(webPage(web)); else props.onSettings(name as SettingsPlace); }}>
                <If when={place().web}><Glyph src={arrowUpRight} size={14} class="tint-muted-foreground" /></If>
              </NavRow>
            )}
          </Each>
        </View>
      </If>
      <AccountRow settings={props.settings} onOpen={props.onSettings} />
    </View>
  );
}

/** A page of the web console, in the team this session works in. */
const webPage = (path: string) => { const orgId = me()?.orgId; return orgId ? `${path}?org=${encodeURIComponent(orgId)}` : path; };
