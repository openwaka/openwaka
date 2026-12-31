import { Image, keyboardFrame, safeArea, Scroll, signal, Text, View, type InputRef, type JSX, type Signal } from "nsh";
import { Button, Input, Menu, MenuItem } from "nsh/base";
import { t } from "nsh/i18n";

import type { Job, TemplateList } from "../../../packages/protocol/src/api";
import users from "../assets/nav/users.svg";
import slackLogo from "../assets/slack.svg";
import type { ChatAppsState } from "./chat-apps";
import { Round } from "./chat-parts";
import { report } from "./confirm";
import type { Left } from "./drafts";
import { createPictures } from "./files";
import { JobMenu, type JobActions } from "./job-menu";
import { agoText, isPrivate, newJob, seenText, stateText, type Jobs, type OpenJob } from "./jobs";
import { Mark } from "./mark";
import { moreText, peopleText, type People } from "./people";
import { createPull } from "./pull";
import type { Room } from "./room";
import { createFinder, Excerpt, FindField, SearchFailed, type Finder } from "./search";
import { ServiceTile } from "./services";
import { get, isAdmin, me, myTeam, switchTeam, teamPath } from "./session";
import { SetupCard, type Setup } from "./setup";
import { askedAdmin } from "./slack";
import { Blank, dense, Face, FLOATS, Icon, IconButton, Idea, menuBox, menuRow, onOpening, Option, Options, Panel, panelHeight, RIPPLE, Tile, topSpace, Waiting } from "./ui";

/** Where the home page leads. */
export type HomePlace = "chat" | "team" | "invite" | "tools";

/** The team this session works in, and the way to its people. With several teams a press offers the others first. */
function TeamPill(props: { onOpen: () => void }) {
  const teams = () => me()?.organizations ?? [];
  const name = () => myTeam()?.name ?? "Setall";
  const move = (id: string) => {
    if (id === me()?.orgId) return;
    switchTeam(id).catch(() => report(t("common.save_failed")));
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
        <View class="mx-3 my-1 h-px bg-border dark:bg-input" />
        <MenuItem onSelect={props.onOpen} class={menuRow()}>
          <Icon name="userPlus" size={20} class="tint-foreground" />
          <Text class="text-[17px] text-foreground">{t("team.people")}</Text>
        </MenuItem>
      </Menu>
    </If>
  );
}

/** What a row says when the member should look: Setall needs an answer, has something new, or did not manage. The console and a computer have the same colors. */
const TONES = { needs: "text-warning", news: "text-link", problem: "text-destructive" };
type Tone = keyof typeof TONES;

/**
 * A row of the home page: what it is about, how it stands, and since when. Most of the member's jobs are theirs alone, so `seen` marks
 * the others and says who sees them.
 */
function Line(props: { testID?: string; tile: JSX.Element; title: string; about?: string; excerpt?: JSX.Element; at?: string; seen?: string; tone?: Tone; link?: boolean; onPress: () => void }) {
  return (
    <Button
      testID={props.testID}
      accessibilityLabel={props.seen ? [props.title, props.seen, props.about, props.at].filter(Boolean).join(", ") : undefined}
      onPress={props.onPress}
      android={RIPPLE}
      class="min-h-16 flex-row items-center gap-3 rounded-2xl px-3 py-1.5 active:bg-accent/60 hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-link"
    >
      {props.tile}
      <View class="shrink flex-1">
        <Text class={`truncate text-[17px] font-medium leading-[22px] ${props.link ? "text-link" : "text-foreground"}`}>{props.title}</Text>
        <If when={props.about || props.seen}>
          <View class="flex-row items-center gap-1.5">
            <If when={props.seen}><Image src={users} class="tint-muted-foreground" style={{ width: 15, height: 15 }} /></If>
            <Text class={`shrink truncate text-[15px] leading-5 ${props.tone ? `font-semibold ${TONES[props.tone]}` : "text-muted-foreground"}`}>{props.about}</Text>
          </View>
        </If>
        {props.excerpt}
      </View>
      <If when={props.at}>
        {(at) => <Text class="min-w-8 text-right text-sm text-muted-foreground">{at()}</Text>}
      </If>
    </Button>
  );
}

const TILE = 40;
/** A teammate's color stays theirs. */
const COLORS = ["#f0703f", "#3f9a69", "#111111", "#e7b53c", "#6fa9e6"];
const colorOf = (name: string) => COLORS[Array.from(name).reduce((sum, letter) => sum + letter.codePointAt(0)!, 0) % COLORS.length]!;

function JobLine(props: { job: Job; acts: JobActions; onPress: () => void }) {
  const state = () => stateText(props.job);
  const tone = (): Tone | undefined => !state().calls ? undefined : props.job.state === "failed" ? "problem" : props.job.state === "asks" ? "needs" : "news";
  const mine = () => !props.job.from;
  const from = () => props.job.from?.name.split(/\s+/)[0];
  return (
    <JobMenu job={props.job} acts={props.acts}>
      <Line
        testID={`job-${props.job.id}`}
        tile={<If when={props.job.from && !props.job.service} else={<ServiceTile service={props.job.service} size={TILE} />}><Mark size={TILE} color={colorOf(props.job.from?.name ?? "")} /></If>}
        title={props.job.title}
        about={from() ? `${from()} · ${state().text}` : state().text}
        at={agoText(props.job.at)}
        seen={mine() && !isPrivate(props.job) ? seenText(props.job) : undefined}
        tone={tone()}
        onPress={props.onPress}
      />
    </JobMenu>
  );
}

/** `quiet` is for what the member has put away: closed at first, and `onOpen` may read it again. */
function Section(props: { testID?: string; title: string; count: number; quiet?: boolean; action?: JSX.Element; onOpen?: () => void; children: JSX.Element }) {
  const open = signal(!props.quiet);
  return (
    <View class="pt-5">
      <View class="min-h-11 flex-row items-center justify-between pl-3 pr-1">
        <Button testID={props.testID} expanded={open()} onPress={() => { open.update((now) => !now); if (open()) props.onOpen?.(); }} android={RIPPLE} class="min-h-11 shrink flex-row items-center gap-2.5 rounded-lg pr-2 active:opacity-60 focus-visible:ring-2 focus-visible:ring-link">
          <Text role="header" class={`shrink ${props.quiet ? "text-[15px] font-medium text-muted-foreground" : "text-lg font-semibold text-foreground"}`}>{props.title}</Text>
          <If when={props.count}><Text maxFontSizeMultiplier={1.2} class="min-w-6 overflow-hidden rounded-full bg-accent px-1.5 text-center text-[13px] font-medium leading-6 text-muted-foreground">{String(props.count)}</Text></If>
          <If when={props.count}><Icon name={open() ? "chevronDown" : "chevronRight"} size={18} class="tint-muted-foreground" /></If>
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
          <Line link tile={tile("userPlus")} title={invited() + joined() ? moreText(fresh()) : t("people.first")} about={joined() ? t("people.came", { count: joined(), all: joined() + invited() }) : undefined} onPress={props.onInvite} />
        </If>
      </Section>
    </If>
  );
}

/** Where the member writes a new job. On a computer Enter sends it, as in a conversation. */
function NewJobField(props: { text: Signal<string>; onJob: (job: OpenJob) => void }) {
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
    <View class={`mt-4 flex-row items-end border bg-card ${dense() ? "mx-5 rounded-2xl border-input p-2 pl-3.5" : "mx-4 min-h-[56px] rounded-[28px] border-border p-[5px] pl-5"}`}>
      <Input
        ref={(ref) => { input = ref; }}
        testID="new-job"
        accessibilityLabel={t("job.give")}
        placeholder={t("job.give")}
        multiline
        submitBehavior="newline"
        onSubmit={send}
        value={text()}
        onChange={({ value }) => text.set(value)}
        class={`max-h-28 flex-1 text-foreground caret-link placeholder:text-muted-foreground ${dense() ? "min-h-9 py-2 text-[15px] leading-5" : "min-h-[46px] py-3 text-base"}`}
      />
      <Round icon="arrowUp" label={t("job.give")} disabled={!text().trim()} look={text().trim() ? "solid" : "quiet"} onPress={send} />
    </View>
  );
}

/** What the search found, in place of the lists. */
function Results(props: { finder: Finder; jobs: Jobs; room: Room; onChat: () => void; onJob: (job: OpenJob) => void }) {
  const { finder, jobs } = props;
  return (
    <View testID="results" class="pt-3">
      <Each of={finder.items()} key={({ id }) => id}>
        {(match) => {
          const job = () => jobs.find(match().id);
          const chat = () => match().id === "chat";
          return (
            <Line
              testID={`found-${match().id}`}
              tile={<If when={chat()} else={<ServiceTile service={job()?.service ?? null} size={TILE} />}><Mark size={TILE} mood={props.room.mood()} label={props.room.news() || undefined} /></If>}
              title={chat() ? t("home.ask") : match().title}
              about={match().excerpt ? undefined : job()?.archivedAt ? t("nav.archived") : job() ? stateText(job()!).text : undefined}
              excerpt={<If when={match().excerpt}>{(text) => <Excerpt text={text()} words={finder.words()} class="text-[15px] leading-5" />}</If>}
              at={match().at && agoText(match().at)}
              onPress={() => chat() ? props.onChat() : props.onJob(job() ?? { id: match().id, title: match().title, service: null })}
            />
          );
        }}
      </Each>
      <If when={finder.busy()}><Waiting class="px-3 py-3" /></If>
      <If when={finder.failed()}><SearchFailed finder={finder} class="justify-between px-3 py-2" /></If>
      <If when={!finder.items().length && !finder.busy() && !finder.failed()}><Blank text={t("nav.search_none")} /></If>
    </View>
  );
}

/** Everything Setall does for the member, on a phone's first page. A wide window has the sidebar for it (./sidebar.tsx). */
export function Home(props: {
  room: Room; jobs: Jobs; apps: ChatAppsState; people: People; setup: Setup;
  onOpen: (place: HomePlace) => void; onJob: (job: OpenJob) => void; acts: JobActions; onNew: () => void; onAccount: () => void;
}) {
  const { room, jobs, setup } = props;
  const finder = createFinder(jobs);
  /** Puts the keyboard of the search away. */
  let rest = () => {};
  const mine = () => jobs.groups().mine;
  const pictures = createPictures();
  const face = () => me()?.user?.image && pictures.at(me()!.user!.image!)?.src;
  // A server that keeps no conversations cannot search them either, which only a conversation of its list tells.
  const searches = () => jobs.keeps() || ![...jobs.all(), ...jobs.archived()].length;
  const pull = createPull(() => Promise.all([jobs.load(), room.chat.refresh(), props.apps.load()]), () => jobs.failed() && Boolean(jobs.list()));
  const asks = (): Tone | undefined => {
    const mood = room.mood();
    return mood === "working" ? undefined : mood === "needs" || mood === "problem" ? mood : "news";
  };
  const row = (job: () => Job) => <JobLine job={job()} acts={props.acts} onPress={() => props.onJob(job())} />;
  return (
    <View testID="home" class="flex-1 bg-background" desktop={{ windowDrag: true }} style={{ paddingTop: topSpace() }}>
      <View class="flex-row items-center justify-between gap-3 px-4 pb-1">
        <TeamPill onOpen={() => props.onOpen("team")} />
        <Button accessibilityLabel={t("account.title")} onPress={props.onAccount} class="rounded-full active:opacity-70 focus-visible:ring-2 focus-visible:ring-link"><Face round name={me()?.user?.name || "?"} image={face()} size={46} /></Button>
      </View>
      {pull.sign()}
      <Scroll
        class="flex-1" contentClass="px-2 pt-3" contentStyle={{ paddingBottom: Math.max(safeArea().bottom, 16) + (finder.words() ? keyboardFrame().height : 0) }}
        keyboardShouldPersistTaps="handled" keyboardDismissMode="on-drag" fadingEdgeLength={{ start: 20 }} refreshing={pull.busy()} onRefresh={pull.start}
        pullValue={pull.pulled} refreshIndicator={pull.room}
      >
        <If when={searches()}><View class="px-3 pb-3"><FindField finder={finder} leave={(blur) => { rest = blur; }} /></View></If>
        <If when={!finder.words()} else={<Results finder={finder} jobs={jobs} room={room} onChat={() => { rest(); props.onOpen("chat"); }} onJob={(job) => { rest(); props.onJob(job); }} />}>
          <Line
            testID="ask"
            tile={
              <View>
                <Mark size={57} mood={room.mood()} />
                <View class="absolute bottom-0 right-0 h-[15px] w-[15px] items-center justify-center rounded-full bg-background">
                  <View class={`h-[9px] w-[9px] rounded-full ${room.chat.failed() && !room.chat.loaded() ? "bg-muted-foreground" : "bg-[#22c777]"}`} />
                </View>
              </View>
            }
            title={t("home.ask")}
            about={room.news() || undefined}
            tone={asks()}
            onPress={() => props.onOpen("chat")}
          />
          <If when={setup.need()}>
            {(need) => <SetupCard setup={setup} need={need()} onTools={() => props.onOpen("tools")} onInvite={() => props.onOpen(setup.fresh() ? "invite" : "team")} />}
          </If>
          <If when={jobs.groups().pinned.length}><Section title={t("nav.pinned")} count={jobs.groups().pinned.length}><Each of={jobs.groups().pinned} key={(job) => job.id}>{row}</Each></Section></If>
          <Section title={t("home.mine")} count={mine().length} action={<IconButton icon="plus" size={24} label={t("job.new")} onPress={props.onNew} />}>
            <If when={jobs.list()} else={<If when={jobs.failed()} else={<Waiting class="px-3 py-3" />}><Blank text={t("common.load_failed")} onRetry={() => void jobs.load()} /></If>}>
              <Each of={mine()} key={(job) => job.id}>{row}</Each>
              <If when={!mine().length && !jobs.groups().pinned.length}><View class="flex-row pl-3"><Idea text={t("job.idea")} onPress={() => props.onJob(newJob({ title: t("job.idea"), quiet: true, text: t("job.idea_ask") }))} /></View></If>
            </If>
          </Section>
          <TeamSection jobs={jobs.groups().team} row={row} apps={props.apps} people={props.people} setup={setup} onInvite={() => props.onOpen("invite")} onTeam={() => props.onOpen("team")} />
          <If when={jobs.archived().length}><Section quiet testID="archived" title={t("nav.archived")} count={jobs.archived().length} onOpen={() => void jobs.loadArchived()}><Each of={jobs.archived()} key={(job) => job.id}>{row}</Each></Section></If>
        </If>
      </Scroll>
    </View>
  );
}

/** The connector service of a template's first tool, for the job's logo. */
const SERVICE: Record<string, string> = { google_calendar: "googlecalendar" };

/** Gives Setall something new: work it knows how to do, or what the member writes. What they wrote for one that did not begin stands first, because no list has it. */
export function NewJobPanel(props: { open: boolean; left: () => Left[]; onUpdate: () => void; onJob: (job: OpenJob) => void; onClose: () => void }) {
  const templates = signal<TemplateList["items"] | null>(null);
  const text = signal("");
  const left = signal<Left[]>([]);
  onOpening(() => props.open, () => {
    text.set("");
    left.set(props.left());
    if (!templates()) void teamPath("automation-templates").then((path) => get<TemplateList>(path)).then(({ items }) => templates.set(items)).catch(() => templates.set([]));
  });
  const begin = (job: OpenJob) => { props.onClose(); props.onJob(job); };
  return (
    <Panel open={props.open} title={t("job.new")} onClose={props.onClose}>
      <Scroll style={{ maxHeight: panelHeight() }} contentClass="pb-1" keyboardShouldPersistTaps="handled">
        <Options>
          <Each of={left()} key={({ job }) => job.id}>{(one) => <Option title={one().words} detail={t("face.failed")} onPress={() => begin(one().job)} />}</Each>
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
      <NewJobField text={text} onJob={begin} />
    </Panel>
  );
}
