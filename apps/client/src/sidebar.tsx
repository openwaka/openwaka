import { Image, keymap, platform, Scroll, signal, Text, View, windowSize, type ImageAsset, type JSX } from "nsh";
import { Button as Press } from "nsh/base";
import { titleBar } from "nsh/desktop";
import { t } from "nsh/i18n";
import {
  Badge, Button, DropdownMenu, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, Kbd, Skeleton, Spinner, Tooltip,
} from "nsh-ui";

import type { Job } from "../../../packages/protocol/src/api";
import arrowLeft from "../assets/nav/arrow-left.svg";
import arrowUpRight from "../assets/arrow-up-right.svg";
import pause from "../assets/pause.svg";
import building from "../assets/nav/building-2.svg";
import calendar from "../assets/nav/calendar-days.svg";
import chevrons from "../assets/nav/chevrons-up-down.svg";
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
import { report } from "./confirm";
import { createPictures } from "./files";
import { jobChoices, JobMenu, type JobActions } from "./job-menu";
import { stateText, type Jobs, type OpenJob } from "./jobs";
import { noted } from "./notes";
import { Choices } from "./page-parts";
import type { Room } from "./room";
import { isAdmin, me, myTeam, openLink, signOut, switchTeam } from "./session";
import { SetupMeter, type Setup } from "./setup";
import { Face, Icon, Mark, TextButton, updateReady } from "./ui";

/** A window lower than this has no room for a list of its own, so the navigation scrolls with it. */
const LOW = 720;
/** The room after the last conversation. */
const END = 4;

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
/** A row that opens a menu. It is the library's button, for the keyboard's ring is not drawn on another view that a menu has as its trigger. */
const OPENS = "w-full justify-start rounded-md hover:bg-sidebar-accent/60 active:bg-sidebar-accent aria-expanded:bg-sidebar-accent/60";
/** The block behind a row. It stays while the pointer is on a button within the row, which is beside the row and not in it. */
const ground = (selected: boolean | undefined, held = false) =>
  selected ? "bg-sidebar-accent" : held ? "bg-sidebar-accent/60" : "hover:bg-sidebar-accent/60 group-hover:bg-sidebar-accent/60 active:bg-sidebar-accent";
/**
 * A button within a row: 24 points wide in a row of 32, so with 4 points of room on every side, and with no ground of its own until
 * the pointer is on it. That puts its middle 16 points from the end of the row, and so is everything else that stands there (`Last`).
 */
const WITHIN = "absolute right-1 h-6 w-6 rounded-sm hover:bg-foreground/10 active:bg-foreground/15 aria-expanded:bg-foreground/10";
/** What stands at the end of a row with `pr-1`, in one column with the buttons of the other rows. */
const Last = (props: { testID?: string; class?: string; children: JSX.Element }) => <View testID={props.testID} accessibilityElementsHidden class={`w-6 items-center ${props.class ?? ""}`}>{props.children}</View>;
const Glyph = (props: { src: ImageAsset; size?: number; class?: string }) => (
  <Image src={props.src} class={props.class ?? "tint-foreground"} style={{ width: props.size ?? 16, height: props.size ?? 16 }} />
);
const MENU = { width: 224 };
const Hint = (props: { text: string; keys?: string; over?: boolean }) => <Tooltip placement={props.over ? "top" : "bottom"}>{props.text}<If when={props.keys}>{(keys) => <Kbd>{keymap.label(keys())}</Kbd>}</If></Tooltip>;

/** One way through the app: 32 points high like the conversations, with a grey block behind the open one. */
function NavRow(props: { testID?: string; icon: ImageAsset; title: string; about?: string; selected?: boolean; onPress: () => void; children?: JSX.Element }) {
  return (
    <Press
      testID={props.testID}
      selected={props.selected}
      accessibilityLabel={props.about ? `${props.title}, ${props.about}` : props.title}
      onPress={props.onPress}
      class={`h-8 flex-row items-center gap-2.5 rounded-md pl-2.5 pr-1 ${ground(props.selected)} ${FOCUS}`}
    >
      <Glyph src={props.icon} />
      <Text maxFontSizeMultiplier={1.3} class={`shrink flex-1 truncate text-sm text-foreground ${props.selected ? "font-medium" : ""}`}>{props.title}</Text>
      {props.children}
    </Press>
  );
}

/** How many things wait behind an entry. */
const Count = (props: { count: number }) => (
  <If when={props.count > 0}>
    <Last><Badge variant="secondary" class="h-5 min-w-5 justify-center rounded-full bg-count px-1.5 tabular-nums" labelClass="text-count-foreground">{props.count > 99 ? "99+" : String(props.count)}</Badge></Last>
  </If>
);

/** The team this session works in, and the way to the others. */
function TeamMenu(props: { onMembers: () => void }) {
  const move = (id: string) => {
    if (id === me()?.orgId) return;
    switchTeam(id).catch(() => report(t("common.save_failed")));
  };
  return (
    <DropdownMenu
      contentStyle={MENU}
      trigger={
        <Button variant="ghost" testID="team-pill" accessibilityLabel={`${t("nav.switch_team")}, ${myTeam()?.name ?? "Waka"}`} class={`mb-1.5 h-11 gap-2 pl-1.5 pr-1 ${OPENS}`}>
          <Mark size={26} round />
          <View class="shrink flex-1">
            <Text maxFontSizeMultiplier={1.2} class="text-sm font-semibold leading-[18px] text-foreground">Waka</Text>
            <Text maxFontSizeMultiplier={1.2} class="truncate text-xs leading-4 text-muted-foreground">{myTeam()?.name ?? ""}</Text>
          </View>
          <Last><Glyph src={chevrons} class="tint-muted-foreground" /></Last>
        </Button>
      }
    >
      <DropdownMenuRadioGroup value={me()?.orgId ?? ""} onChange={({ value }) => move(value)}>
        <Each of={me()?.organizations ?? []} key={(team) => team.id}>
          {(team) => (
            <DropdownMenuRadioItem value={team().id} accessibilityLabel={team().name} description={t(team().role === "admin" ? "nav.admin" : "nav.member")}>
              <View class="mr-1 h-7 w-7 items-center justify-center rounded-sm bg-pale"><Text maxFontSizeMultiplier={1} class="text-xs font-semibold text-foreground">{team().name.slice(0, 1).toUpperCase()}</Text></View>
              {team().name}
            </DropdownMenuRadioItem>
          )}
        </Each>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={props.onMembers}>{t(isAdmin() ? "nav.invite" : "nav.team")}</DropdownMenuItem>
    </DropdownMenu>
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
        <DropdownMenu
          placement="top"
          contentStyle={MENU}
          trigger={
            <Button variant="ghost" accessibilityLabel={t("account.title")} class={`h-9 gap-2 px-1.5 ${OPENS}`}>
              <Face round name={name()} image={face()} size={24} />
              <View class="shrink"><Text maxFontSizeMultiplier={1.3} class="truncate text-sm font-medium text-foreground">{name()}</Text></View>
            </Button>
          }
        >
          <DropdownMenuItem onSelect={() => props.onOpen("account")}>{t("nav.account")}</DropdownMenuItem>
          <If when={platform.desktop}><DropdownMenuItem onSelect={() => props.onOpen("computer")}>{t("nav.settings")}<DropdownMenuShortcut>{keymap.label("mod+,")}</DropdownMenuShortcut></DropdownMenuItem></If>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => void signOut()}>{t("common.sign_out")}</DropdownMenuItem>
        </DropdownMenu>
      </View>
      <Button
        variant="ghost"
        iconOnly
        class="h-8 w-8"
        selected={props.settings}
        accessibilityLabel={t("nav.settings")}
        tooltip={<Hint over text={t("nav.settings")} keys={platform.desktop ? "mod+," : undefined} />}
        onPress={() => props.onOpen(platform.desktop ? "computer" : "account")}
      >
        <Glyph src={gear} class="tint-muted-foreground" />
      </Button>
    </View>
  );
}

/** The color that says what a conversation wants of the member. */
const DOTS: Partial<Record<Job["state"], string>> = { asks: "bg-warning-dot", ready: "bg-link", failed: "bg-destructive" };

/** Whether a conversation in the list has something to say about itself. */
export const says = ({ state }: Job) => state === "working" || state === "paused" || DOTS[state] !== undefined;

/** What it says without words, as in the console: it turns while Waka works, and is amber when it waits for the member, blue with something new and red after a failure. Two lines stand for a task that is paused. */
export const News = (props: { state: Job["state"]; class?: string }) => (
  <Last testID="news" class={props.class}>
    <If when={DOTS[props.state]} else={<If when={props.state === "working"} else={<Glyph src={pause} size={14} class="tint-muted-foreground" />}><Spinner size="xs" class="text-muted-foreground" /></If>}>
      {(color) => <View testID="dot" class={`h-1.5 w-1.5 rounded-full ${color()}`} />}
    </If>
  </Last>
);

/** A conversation in one line. */
function JobRow(props: { job: Job; selected: boolean; acts: JobActions; onPress: () => void }) {
  const from = () => props.job.from?.name.split(/\s+/)[0];
  const choices = () => platform.desktop ? jobChoices(props.job, props.acts) : [];
  /** The menu of its button, and the same one under a right click. The row stands out while either shows, so that it is plain what they are about. */
  const open = signal(false);
  const called = signal(false);
  /** The button takes the place of what else stands at the end. */
  const end = () => !choices().length ? "" : open() ? "hidden" : "group-hover:hidden";
  return (
    <JobMenu job={props.job} acts={props.acts} onOpen={called.set}>
      <View class="group">
        <Press
          testID={`job-${props.job.id}`}
          selected={props.selected}
          accessibilityLabel={[props.job.title, from(), stateText(props.job).text].filter(Boolean).join(", ")}
          onPress={props.onPress}
          tooltip={platform.desktop ? <Tooltip placement="right" disabled={!says(props.job) || open() || called()}>{stateText(props.job).text}</Tooltip> : undefined}
          class={`h-8 flex-row items-center gap-2 rounded-md pl-2.5 ${choices().length && open() ? "pr-9" : `${says(props.job) ? "pr-1" : "pr-2.5"} ${choices().length ? "group-hover:pr-9" : ""}`} ${ground(props.selected, open() || called())} ${FOCUS}`}
        >
          <Text maxFontSizeMultiplier={1.3} class={`shrink flex-1 truncate text-[13px] text-foreground ${props.selected || props.job.state === "ready" ? "font-medium" : ""}`}>{props.job.title}</Text>
          <If when={from()}><Text maxFontSizeMultiplier={1.2} class={`text-xs text-muted-foreground ${end()}`}>{from()}</Text></If>
          <If when={says(props.job)}><News state={props.job.state} class={end()} /></If>
        </Press>
        <If when={choices().length}>
          <View class={`absolute inset-y-0 right-0 w-9 ${open() ? "" : "opacity-0 group-hover:opacity-100 focus-within:opacity-100"}`} style={{ pointerEvents: "box-none" }}>
            <DropdownMenu
              align="end" contentClass="min-w-44" onOpenChange={(event) => open.set(event.open)}
              trigger={<Button variant="ghost" size="xs" iconOnly icon="ellipsis" iconClass="size-4 text-muted-foreground" class={`${WITHIN} top-1`} accessibilityLabel={t("nav.row_menu", { title: props.job.title })} />}
            >
              <Choices of={choices()} />
            </DropdownMenu>
          </View>
        </If>
      </View>
    </JobMenu>
  );
}

/** The way to the search, beside the name at the top of the list, whichever that is. `still` keeps its hint away, which goes where the button would be were it not held at the top. */
const Find = (props: { onPress: () => void; still?: boolean }) => (
  <Button
    testID="find" variant="ghost" size="xs" iconOnly icon="search" iconClass="size-3.5 text-muted-foreground" class={`${WITHIN} top-1`}
    accessibilityLabel={t("menu.search")} onPress={props.onPress} tooltip={props.still ? undefined : <Hint text={t("menu.search")} keys={platform.desktop ? "mod+k" : undefined} />}
  />
);

/** What names a part of the list stays at its top while the rows of that part pass below, and nothing shows through it. */
const HEAD = "sticky top-0 -mx-1 h-8 bg-sidebar px-1";
const Part = (props: { name?: string; head?: JSX.Element; children: JSX.Element }) => (
  <View class="pb-2">
    <View class={HEAD}>
      <If when={props.name} else={props.head}>{(name) => <Text role="header" maxFontSizeMultiplier={1.3} class="px-2.5 py-1.5 text-xs font-medium leading-5 text-muted-foreground">{name()}</Text>}</If>
    </View>
    {props.children}
  </View>
);

/** The conversations: those the member pinned, the others from the latest on, what teammates share, and out of the way at the end what the member archived. */
function Recent(props: { jobs: Jobs; at: string; acts: JobActions; onJob: (job: OpenJob) => void }) {
  const { jobs } = props;
  const aside = signal(false);
  /** Takes a function, or each reading of the list would make every row again and close a menu that is open on one. */
  const rows = (of: () => Job[]) => (
    <Each of={of()} key={(job) => job.id}>
      {(job) => <JobRow job={job()} selected={props.at === job().id} acts={props.acts} onPress={() => props.onJob(job())} />}
    </Each>
  );
  return (
    <View>
      <If when={jobs.groups().pinned.length}><Part name={t("nav.pinned")}>{rows(() => jobs.groups().pinned)}</Part></If>
      <If
        when={jobs.list()}
        else={
          <Part name={t("nav.recent")}>
            <If when={jobs.failed()} else={<View accessibilityElementsHidden testID="recent-waiting" class="gap-5 px-2.5 py-2.5"><Each of={[150, 180, 120]}>{(width) => <Skeleton class="h-3 rounded-full" style={{ width: width() }} />}</Each></View>}>
              <View class="items-start gap-1 px-2.5 py-1">
                <Text class="text-[13px] leading-5 text-muted-foreground">{t("common.load_failed")}</Text>
                <TextButton label={t("common.retry")} onPress={() => void jobs.load()} />
              </View>
            </If>
          </Part>
        }
      >
        <If when={jobs.groups().mine.length || !jobs.groups().pinned.length}>
          <Part name={t("nav.recent")}>
            <If when={jobs.groups().mine.length} else={<Text class="px-2.5 py-1 text-[13px] leading-5 text-muted-foreground">{t("nav.recent_none")}</Text>}>{rows(() => jobs.groups().mine)}</If>
          </Part>
        </If>
        <If when={jobs.groups().team.length}><Part name={t("nav.shared")}>{rows(() => jobs.groups().team)}</Part></If>
        <If when={jobs.archived().length}>
          <Part
            head={
              <Press
                testID="archived"
                expanded={aside()}
                onPress={() => { aside.update((open) => !open); if (aside()) void jobs.loadArchived(); }}
                class={`h-8 flex-row items-center gap-1.5 rounded-md px-2.5 hover:bg-sidebar-accent/60 active:bg-sidebar-accent ${FOCUS}`}
              >
                <Text maxFontSizeMultiplier={1.3} class="text-xs font-medium text-muted-foreground">{t("nav.archived")}</Text>
                <Icon name={aside() ? "chevronDown" : "chevronRight"} size={14} class="tint-muted-foreground" />
              </Press>
            }
          >
            <If when={aside()}>{rows(() => jobs.archived())}</If>
          </Part>
        </If>
      </If>
    </View>
  );
}

/** A list that scrolls between the pages and the foot of the sidebar, under what stays at its top. A line shows at each end behind which it goes on. */
function Edged(props: { over: JSX.Element; children: JSX.Element }) {
  const [at, height, content] = [signal(0), signal(0), signal(0)];
  const edge = (testID: string, shown: () => boolean) => <View class="h-px"><If when={shown()}><View testID={testID} class="h-px bg-border" /></If></View>;
  return (
    <View class="mt-2 flex-1">
      {edge("recent-over", () => at() > 0)}
      <Scroll
        testID="recent" class="-mx-3 flex-1" contentClass="px-3" contentStyle={{ paddingBottom: END }}
        onScroll={({ offset }) => at.set(offset.y)} onLayout={({ bounds }) => height.set(bounds.size.height)}
      >
        <View onLayout={({ bounds }) => content.set(bounds.size.height)}>{props.children}</View>
      </Scroll>
      <View class="absolute inset-x-0 top-px h-8" style={{ pointerEvents: "box-none" }}>{props.over}</View>
      {edge("recent-under", () => content() - height() - at() > 0)}
    </View>
  );
}

/** What stands beside every page of a wide window: the team, the way to each page, the conversations, and the member. `at` is the open page or conversation, and "new" one that no list has yet. */
export function Sidebar(props: {
  room: Room; jobs: Jobs; setup: Setup; at: string; counts: Partial<Record<Place, number>>; settings: boolean;
  onOpen: (place: Place) => void; onSettings: (place: SettingsPlace) => void; onBack: () => void; onJob: (job: OpenJob) => void; onNew: () => void; onSearch: () => void; acts: JobActions; onSetup: () => void;
}) {
  const { room, jobs, setup } = props;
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
            <View class="group">
              <NavRow testID="ask" icon={place().icon} title={placeName("chat")} about={calls() ? room.news() ?? undefined : undefined} selected={props.at === "chat" || props.at === "new"} onPress={() => props.onOpen("chat")}>
                <If when={calls()}><View accessibilityElementsHidden class="mr-7 h-1.5 w-1.5 rounded-full bg-link" /></If>
              </NavRow>
              <Button
                testID="new-chat" variant="ghost" size="xs" iconOnly icon="plus" iconClass="size-4 text-muted-foreground" class={`${WITHIN} top-1`}
                accessibilityLabel={t("chat.new")} onPress={props.onNew} tooltip={<Hint text={t("chat.new")} keys={platform.desktop ? "mod+n" : undefined} />}
              />
            </View>
          </If>
        )}
      </Each>
    </View>
  );
  const recent = () => <Recent jobs={jobs} at={props.at} acts={props.acts} onJob={props.onJob} />;
  /** A low window is scrolled past its navigation, whose height this is. */
  const [ways, passed] = [signal(0), signal(false)];
  return (
    <View testID="sidebar" class="flex-1 bg-sidebar px-3 pb-2.5">
      {/* The buttons of macOS stand here, unless a newer version waits: its bar is over the sidebar then. */}
      <View desktop={{ windowDrag: true }} style={{ height: titleBar().left && !updateReady() ? titleBar().height : 8 }} />
      <If
        when={props.settings}
        else={
          <>
            <TeamMenu onMembers={() => props.onSettings("team")} />
            <View class="h-px bg-border" />
            <If when={windowSize().height < LOW} else={
              <>
                {nav()}
                <Edged over={<Find onPress={props.onSearch} />}>{recent()}</Edged>
              </>
            }>
              <Scroll testID="recent" class="-mx-3 flex-1" contentClass="px-3 pb-3" onScroll={({ offset }) => passed.set(offset.y > ways())}>
                <View onLayout={({ bounds }) => ways.set(bounds.size.height)}>{nav()}</View>
                <View class="sticky top-0 z-10 -mb-8 h-8" style={{ pointerEvents: "box-none" }}><Find still={passed()} onPress={props.onSearch} /></View>
                {recent()}
              </Scroll>
            </If>
            <View class={`pt-2.5 ${noted() ? "invisible" : ""}`}>{/* A note takes the place of the card, which keeps its room. A low window keeps its own for the conversations. */}<If when={windowSize().height >= LOW}><SetupMeter setup={setup} onPress={props.onSetup} /></If></View>
          </>
        }
      >
        <View class="pt-3.5"><NavRow icon={arrowLeft} title={t("nav.back")} onPress={props.onBack} /></View>
        <View class="mt-2 h-px bg-border" />
        <View role="navigation" accessibilityLabel={t("nav.settings")} class="flex-1 gap-0.5 pt-2.5">
          <Each of={SETTINGS} key={({ name }) => name}>
            {(place) => (
              <NavRow testID={`settings-${place().name}`} icon={place().icon} title={t(`nav.${place().name}`)} about={place().web && t("nav.on_web")} selected={props.at === place().name} onPress={() => { const { name, web } = place(); if (web) openLink(webPage(web)); else props.onSettings(name as SettingsPlace); }}>
                <If when={place().web}><Last><Glyph src={arrowUpRight} size={14} class="tint-muted-foreground" /></Last></If>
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
