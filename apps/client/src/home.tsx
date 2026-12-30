import { Image, keyboardFrame, platform, safeArea, Scroll, signal, Text, View, type InputRef, type JSX, type Signal } from "nsh";
import { AlertDialog, Button, Input, Menu, MenuItem } from "nsh/base";
import { t } from "nsh/i18n";

import type { Job, TemplateList } from "../../../packages/protocol/src/api";
import slackLogo from "../assets/slack.svg";
import type { ChatAppsState } from "./chat-apps";
import { createPictures } from "./files";
import { agoText, isPrivate, newJob, stateText, type Jobs, type OpenJob } from "./jobs";
import { moreText, peopleText, type People } from "./people";
import type { Room } from "./room";
import { ServiceTile } from "./services";
import { get, isAdmin, me, myTeam, switchTeam, teamPath } from "./session";
import { SetupCard, type Setup } from "./setup";
import { askedAdmin } from "./slack";
import { android, Blank, Face, FLOATS, Icon, IconButton, Idea, Mark, menuBox, menuRow, onOpening, Option, Options, Panel, panelHeight, RIPPLE, Tile, topSpace, updateReady, Waiting, wide } from "./ui";

/** Where the home page leads. */
export type HomePlace = "chat" | "team" | "invite" | "tools";

/** The team this session works in, and the way to its people. With several teams a press offers the others first. */
function TeamPill(props: { onOpen: () => void }) {
  const teams = () => me()?.organizations ?? [];
  const name = () => myTeam()?.name ?? "Setall";
  const move = (id: string) => {
    if (id === me()?.orgId) return;
    switchTeam(id).catch(() => AlertDialog.show({ title: t("common.save_failed"), actions: [{ id: "close", label: t("common.close"), role: "cancel" }] }));
  };
  const look = `h-[46px] shrink flex-row items-center gap-2.5 rounded-full pl-1.5 pr-4 focus-visible:ring-2 focus-visible:ring-link ${FLOATS}`;
  const inside = () => (
    <>
      <View accessibilityElementsHidden class="h-8 w-8 items-center justify-center rounded-full bg-[#223c31]"><Text maxFontSizeMultiplier={1} class="text-[15px] font-bold text-white">{name().slice(0, 1).toUpperCase()}</Text></View>
      <Text maxFontSizeMultiplier={1.2} class="shrink truncate text-lg font-semibold text-foreground">{name()}</Text>
      <Icon name="chevronDown" size={18} class="tint-muted-foreground" />
    </>
  );
  return (
    <If when={teams().length > 1} else={<Button testID="team-pill" onPress={props.onOpen} android={RIPPLE} class={look}>{inside()}</Button>}>
      <Menu
        presentation="popover"
        popupClass={menuBox()}
        trigger={<View testID="team-pill" role="button" class={look}>{inside()}</View>}
      >
        <Each of={teams()} key={(team) => team.id}>
          {(team) => (
            <MenuItem role="menuitemradio" checked={team().id === me()?.orgId} accessibilityLabel={team().name} onSelect={() => move(team().id)} class={menuRow()}>
              <View class="w-5"><If when={team().id === me()?.orgId}><Icon name="check" size={18} class="tint-foreground" /></If></View>
              <Text class="shrink text-[17px] text-foreground">{team().name}</Text>
            </MenuItem>
          )}
        </Each>
        <View class="mx-3 my-1 h-px bg-border" />
        <MenuItem onSelect={props.onOpen} class={menuRow()}>
          <Icon name="userPlus" size={20} class="tint-foreground" />
          <Text class="text-[17px] text-foreground">{t("team.people")}</Text>
        </MenuItem>
      </Menu>
    </If>
  );
}

/**
 * A row of the home page: what it is about, how it stands, and since when. `lock` marks what only the member sees. In the
 * narrow sidebar of a wide window the time and the lock end the two lines, so that each line gets the rest of the width.
 */
function Line(props: { testID?: string; tile: JSX.Element; title: string; about?: string; at?: string; lock?: boolean; calls?: boolean; link?: boolean; selected?: boolean; onPress: () => void }) {
  const lock = () => <If when={props.lock}><Icon name="lock" size={14} class="tint-muted-foreground" /></If>;
  return (
    <Button
      testID={props.testID}
      selected={props.selected}
      onPress={props.onPress}
      android={RIPPLE}
      class={`min-h-[62px] flex-row items-center gap-3 rounded-2xl py-1.5 active:bg-accent/60 selected:bg-accent hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-link ${wide() ? "px-2.5" : "px-3"}`}
    >
      {props.tile}
      <View class="shrink flex-1">
        <View class="flex-row items-center gap-2">
          <Text class={`shrink flex-1 truncate font-medium leading-[22px] ${wide() ? "text-[15px]" : "text-[17px]"} ${props.link ? "text-link" : "text-foreground"}`}>{props.title}</Text>
          <If when={wide() && props.at}>{(at) => <Text class="text-[13px] text-muted-foreground">{at()}</Text>}</If>
        </View>
        <If when={props.about}>
          <View class="flex-row items-center gap-2">
            <Text class={`shrink flex-1 truncate leading-5 ${wide() ? "text-[13px]" : "text-[15px]"} ${props.calls ? "font-semibold text-link" : "text-muted-foreground"}`}>{props.about}</Text>
            <If when={wide()}>{lock()}</If>
          </View>
        </If>
      </View>
      <If when={!wide() && props.at}>
        {(at) => <View class="flex-row items-center gap-3">{lock()}<Text class="min-w-8 text-right text-sm text-muted-foreground">{at()}</Text></View>}
      </If>
    </Button>
  );
}

const TILE = 40;
/** A teammate's color stays theirs. */
const COLORS = ["#f0703f", "#3f9a69", "#111111", "#e7b53c", "#6fa9e6"];
const colorOf = (name: string) => COLORS[Array.from(name).reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % COLORS.length]!;

function JobLine(props: { job: Job; selected: boolean; onPress: () => void }) {
  const state = () => stateText(props.job);
  const from = () => props.job.from?.name.split(/\s+/)[0];
  return (
    <Line
      testID={`job-${props.job.id}`}
      tile={<If when={props.job.from && !props.job.service} else={<ServiceTile service={props.job.service} size={TILE} />}><Mark size={TILE} color={colorOf(props.job.from?.name ?? "")} /></If>}
      title={props.job.title}
      about={from() ? `${from()} · ${state().text}` : state().text}
      at={agoText(props.job.at)}
      lock={!props.job.from && isPrivate(props.job)}
      calls={state().calls}
      selected={props.selected}
      onPress={props.onPress}
    />
  );
}

function Section(props: { title: string; count: number; action?: JSX.Element; children: JSX.Element }) {
  const open = signal(true);
  return (
    <View class={wide() ? "pt-4" : "pt-5"}>
      <View class={`min-h-11 flex-row items-center justify-between ${wide() ? "pl-2.5" : "pl-3 pr-1"}`}>
        <Button expanded={open()} onPress={() => open.update((now) => !now)} android={RIPPLE} class="min-h-11 shrink flex-row items-center gap-2.5 rounded-lg pr-2 active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
          <Text role="header" class={`shrink font-semibold text-foreground ${wide() ? "text-[15px]" : "text-lg"}`}>{props.title}</Text>
          <If when={props.count}><Text maxFontSizeMultiplier={1.2} class="min-w-6 overflow-hidden rounded-full bg-accent px-1.5 text-center text-[13px] font-medium leading-6 text-muted-foreground">{String(props.count)}</Text></If>
          <Icon name={open() ? "chevronDown" : "chevronRight"} size={18} class="tint-muted-foreground" />
        </Button>
        {props.action}
      </View>
      <If when={open()}>{props.children}</If>
    </View>
  );
}

/** What teammates share, and what there is to say about the team's Slack and who has joined through it. The invitations are not here while the card above has them. */
function TeamSection(props: { jobs: Job[]; row: (job: () => Job) => JSX.Element; apps: ChatAppsState; people: People; setup: Setup; onInvite: () => void; onTeam: () => void }) {
  const { apps, people } = props;
  const unconnected = () => { const slack = apps.slack(); return Boolean(slack?.configured && !slack.connected && slack.canManage); };
  const asked = (state: "new" | "invited" | "joined") => apps.slack()?.connected && isAdmin() ? people.at(state).length : 0;
  const invited = () => asked("invited");
  const joined = () => asked("joined");
  const fresh = () => props.setup.invites() ? 0 : asked("new");
  const tile = (icon: "send" | "userPlus") => <Tile size={TILE} class="bg-pale"><Icon name={icon} size={20} class="tint-link" /></Tile>;
  return (
    <If when={props.jobs.length || unconnected() || invited() && !joined() || fresh()}>
      <Section title={t("home.team")} count={props.jobs.length}>
        <Each of={props.jobs} key={(job) => job.id}>{props.row}</Each>
        <If when={unconnected()}>
          <Line
            link
            tile={<Tile size={TILE}><Image src={slackLogo} style={{ width: 24, height: 24 }} /></Tile>}
            title={t(askedAdmin() ? "slack.waiting" : "slack.connect")}
            about={t(askedAdmin() ? "home.slack_approved" : "home.slack_about")}
            onPress={apps.visit.go}
          />
        </If>
        <If when={invited() && !joined()}><Line tile={tile("send")} title={t("people.sent", { people: peopleText(invited()) })} about={t("people.nobody_joined")} onPress={props.onTeam} /></If>
        <If when={fresh()}>
          <Line link tile={tile("userPlus")} title={invited() + joined() ? moreText(fresh()) : t("people.first")} about={joined() ? t("people.joined", { count: joined(), all: joined() + invited() }) : undefined} onPress={props.onInvite} />
        </If>
      </Section>
    </If>
  );
}

/** Where the member writes a new job. On a computer Enter sends it, as in a conversation. */
function NewJobField(props: { testID: string; text: Signal<string>; class: string; onJob: (job: OpenJob) => void }) {
  const { text } = props;
  let input: InputRef | undefined;
  const send = () => {
    const words = text().trim();
    if (!words) return;
    // The keyboard would stay with this field, under the job's page.
    input?.blur();
    text.set("");
    props.onJob(newJob({ text: words }));
  };
  return (
    <View class={`min-h-[56px] flex-row items-end rounded-[28px] border border-border bg-card p-[5px] pl-5 ${props.class}`}>
      <Input
        ref={(ref) => { input = ref; }}
        testID={props.testID}
        accessibilityLabel={t("job.give")}
        placeholder={t("job.give")}
        multiline
        submitBehavior={platform.desktop ? "submit" : "newline"}
        onSubmit={send}
        value={text()}
        onChange={({ value }) => text.set(value)}
        class="max-h-28 min-h-[46px] flex-1 py-3 text-base text-foreground caret-link placeholder:text-muted-foreground"
      />
      {/* A wide window shows the conversation and its Send beside this. */}
      <IconButton icon="arrowUp" label={t("job.give")} disabled={!text().trim()} onPress={send} tint="tint-white" class={`h-[46px] w-[46px] ${text().trim() ? "bg-primary" : "bg-foreground/40"}`} />
    </View>
  );
}

/** Everything Waka does for the member, on a phone's first page and in the sidebar of a wide window. `at` is the open page beside that sidebar. */
export function Home(props: {
  room: Room; jobs: Jobs; apps: ChatAppsState; people: People; setup: Setup; at?: string; draft: Signal<string>;
  onOpen: (place: HomePlace) => void; onJob: (job: OpenJob) => void; onNew: () => void; onAccount: () => void;
}) {
  const { room, jobs, setup } = props;
  const mine = () => jobs.list()?.mine ?? [];
  const pictures = createPictures();
  const face = () => me()?.user?.image && pictures.at(me()!.user!.image!)?.src;
  const row = (job: () => Job) => <JobLine job={job()} selected={props.at === job().id} onPress={() => props.onJob(job())} />;
  return (
    <View testID="home" class={`flex-1 pb-[env(keyboard-inset-height)] ${wide() ? "bg-sidebar" : "bg-background"}`} desktop={{ windowDrag: true }} style={{ paddingTop: wide() && !updateReady() ? 44 : wide() ? 8 : topSpace() }}>
      <View class={`flex-row items-center justify-between gap-3 pb-1 ${wide() ? "px-3" : "px-4"}`}>
        <TeamPill onOpen={() => props.onOpen("team")} />
        <Button accessibilityLabel={t("account.title")} onPress={props.onAccount} class="rounded-full active:opacity-70 focus-visible:ring-2 focus-visible:ring-link"><Face round name={me()?.user?.name || "?"} image={face()} size={wide() ? 40 : 46} /></Button>
      </View>
      <Scroll class="flex-1" contentClass={wide() ? "px-3 pb-4 pt-3" : "px-2 pb-4 pt-3"} keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled">
        <Line
          testID="ask"
          tile={
            <View>
              <Mark size={wide() ? 44 : 57} mood={room.mood()} />
              <View class={`absolute -bottom-1 -right-1 h-[15px] w-[15px] rounded-full border-[3px] ${wide() ? "border-sidebar" : "border-background"} ${room.chat.failed() && !room.chat.loaded() ? "bg-muted-foreground" : "bg-[#4caf6d]"}`} />
            </View>
          }
          title={t("home.ask")}
          about={room.news() || undefined}
          calls={room.mood() !== "working"}
          selected={props.at === "chat"}
          onPress={() => props.onOpen("chat")}
        />
        <If when={setup.need()}>
          {(need) => <SetupCard setup={setup} need={need()} onTools={() => props.onOpen("tools")} onInvite={() => props.onOpen(setup.fresh() ? "invite" : "team")} />}
        </If>
        <Section title={t("home.mine")} count={mine().length} action={<IconButton icon="plus" size={24} label={t("job.new")} onPress={props.onNew} />}>
          <If when={jobs.list()} else={<If when={jobs.failed()} else={<Waiting class="px-3 py-3" />}><Blank text={t("common.load_failed")} onRetry={() => void jobs.load()} /></If>}>
            <Each of={mine()} key={(job) => job.id}>{row}</Each>
            <If when={!mine().length}><View class={`flex-row ${wide() ? "pl-2.5" : "pl-3"}`}><Idea text={t("job.idea")} onPress={() => props.onJob(newJob({ title: t("job.idea"), quiet: true, text: t("job.idea_ask") }))} /></View></If>
          </If>
        </Section>
        <TeamSection jobs={jobs.list()?.team ?? []} row={row} apps={props.apps} people={props.people} setup={setup} onInvite={() => props.onOpen("invite")} onTeam={() => props.onOpen("team")} />
      </Scroll>
      <View class={`pt-1 ${wide() ? "px-2.5" : "px-3"}`} style={{ paddingBottom: keyboardFrame().height ? 10 : Math.max(safeArea().bottom + (android() ? 10 : 0), 14) }}>
        <NewJobField testID="give-job" text={props.draft} class="shadow-lg shadow-black/5" onJob={props.onJob} />
      </View>
    </View>
  );
}

/** The connector service of a template's first tool, for the job's logo. */
const SERVICE: Record<string, string> = { google_calendar: "googlecalendar" };

/** Gives Waka something new: work it knows how to do, or what the member writes. */
export function NewJobPanel(props: { open: boolean; onUpdate: () => void; onJob: (job: OpenJob) => void; onClose: () => void }) {
  const templates = signal<TemplateList["items"] | null>(null);
  const text = signal("");
  onOpening(() => props.open, () => {
    text.set("");
    if (!templates()) void teamPath("automation-templates").then((path) => get<TemplateList>(path)).then(({ items }) => templates.set(items)).catch(() => templates.set([]));
  });
  const begin = (job: OpenJob) => { props.onClose(); props.onJob(job); };
  return (
    <Panel open={props.open} title={t("job.new")} onClose={props.onClose}>
      <Scroll style={{ maxHeight: panelHeight() }} contentClass="pb-1" keyboardShouldPersistTaps="handled">
        <Options>
          <Option title={t("update.kind")} detail={t("update.kind_about")} onPress={() => { props.onClose(); props.onUpdate(); }} />
          <Each of={templates() ?? []} key={(item) => item.id}>
            {(item) => (
              <Option
                title={item().title}
                detail={item().suggestedCadence}
                onPress={() => { const [tool] = item().recommendedTools; begin(newJob({ title: item().title, service: tool && (SERVICE[tool] ?? tool), quiet: true, text: item().setupPrompt })); }}
              />
            )}
          </Each>
        </Options>
      </Scroll>
      <NewJobField testID="new-job" text={text} class="mx-4 mt-4" onJob={begin} />
    </Panel>
  );
}
