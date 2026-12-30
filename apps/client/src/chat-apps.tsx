import { batch, cleanup, Clipboard, effect, Image, lifecycle, openUrl, platform, Scroll, signal, Text, View, type JSX } from "nsh";
import { AlertDialog, Checkbox } from "nsh/base";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import type { MemberList, SlackChannel, SlackChannels, SlackJoin, SlackStatus, TeamsStatus } from "../../../packages/protocol/src/api";
import { parseImessageLinkCode, parseImessageStatus } from "../../../packages/protocol/src/imessage-link-view";
import { parseTelegramLink, parseTelegramStatus } from "../../../packages/protocol/src/telegram-link-view";
import imessageLogo from "../assets/imessage.svg";
import slackLogo from "../assets/slack.svg";
import teamsLogo from "../assets/teams.svg";
import telegramLogo from "../assets/telegram.svg";
import whatsappLogo from "../assets/whatsapp.svg";
import { Act, Box, dayText, Modal, Nothing, PlacePage, Section, Skeleton } from "./places-ui";
import { api, get, myTeam, openLink, serverUrl, teamPath as path } from "./session";
import { createSlackVisit, setAskedAdmin } from "./slack";
import { Blank, Cta, divided, Icon, Mark, Panel, panelHeight, tickBox, Trouble, wide, type Back } from "./ui";

type Body = Record<string, unknown>;
type LinkStatus = { available: boolean; linked: boolean; openUrl: string | null; pendingUntil: string | null; handle?: string | null; regions?: boolean; blocked?: boolean };
/** What the person sends from their own chat app. Without a link, an admin hands out the number and only the code is known. */
type Invite = { expiresAt: string; link?: string; qrImage?: string; code?: string };

/** The apps a member links to their own account. Slack and Teams belong to the whole team. */
const PERSONAL = {
  whatsapp: { name: "WhatsApp", logo: whatsappLogo, status: whatsappStatus, invite: whatsappInvite },
  telegram: { name: "Telegram", logo: telegramLogo, status: parseTelegramStatus as (body: Body) => LinkStatus, invite: parseTelegramLink as (body: Body) => Invite | null },
  imessage: { name: "iMessage", logo: imessageLogo, status: parseImessageStatus as (body: Body) => LinkStatus, invite: imessageInvite },
};
type PersonalId = keyof typeof PERSONAL;
const PERSONAL_IDS = Object.keys(PERSONAL) as PersonalId[];

/** What the person is doing in another app or the browser right now. */
type Waiting = { app: PersonalId; invite: Invite } | { app: "slack" | "teams" };
type Fault = "failed" | "email" | "expired" | "join";
type Problem = { app: PersonalId | "slack"; fault: Fault } | null;

const POLL_MS = 2_500;
/** One request joins at most this many channels. */
const JOIN_LIMIT = 50;

const WHATSAPP = /^https:\/\/wa\.me\/\d{6,20}(?:\?text=[^&#]+)?$/;

function whatsappStatus(body: Body): LinkStatus {
  const linked = body.linked === true;
  return {
    available: body.available === true,
    linked,
    openUrl: linked && typeof body.openUrl === "string" && WHATSAPP.test(body.openUrl) ? body.openUrl : null,
    pendingUntil: typeof body.pendingUntil === "string" ? body.pendingUntil : null,
    // Meta allows AI chat only with numbers from some countries.
    regions: body.regionRestricted === true,
    blocked: linked && body.aiChatAvailable === false,
  };
}

function whatsappInvite({ link, qrImage, expiresAt }: Body): Invite | null {
  if (typeof link !== "string" || !WHATSAPP.test(link) || typeof expiresAt !== "string") return null;
  if (typeof qrImage !== "string" || !qrImage.startsWith("data:image/png;base64,")) return null;
  return { link, qrImage, expiresAt };
}

function imessageInvite(body: Body): Invite | null {
  const issued = parseImessageLinkCode(body);
  if (!issued) return null;
  return "link" in issued ? { link: issued.link, qrImage: issued.qrImage, expiresAt: issued.expiresAt } : { code: issued.code, expiresAt: issued.expiresAt };
}

/** The chat apps this member can reach Waka from. The server says what is connected; a link back into the app never does. */
export function createChatApps() {
  const loaded = signal(false);
  const failed = signal(false);
  const links = signal<Partial<Record<PersonalId, LinkStatus>>>({});
  const slack = signal<SlackStatus | null>(null);
  const teams = signal<TeamsStatus | null>(null);
  /** Who can connect a team app, for a member who cannot. */
  const admins = signal<string[]>([]);
  const waiting = signal<Waiting | null>(null);
  const busy = signal(false);
  const problem = signal<Problem>(null);
  /** The team's public Slack channels while an admin picks some. */
  const channels = signal<SlackChannel[] | null>(null);
  const chosen = signal<string[]>([]);

  const readLink = async (id: PersonalId) => PERSONAL[id].status(await get(await path(`channels/${id}`)));
  const readSlack = async () => get<SlackStatus>(await path("channels/slack"));
  const readTeams = async () => get<TeamsStatus>(await path("channels/teams"));
  const setLink = (id: PersonalId, status: LinkStatus) => links.update((all) => ({ ...all, [id]: status }));

  async function load() {
    failed.set(false);
    problem.set(null);
    // One app that cannot be read does not hide the others.
    const [personal, nextSlack, nextTeams] = await Promise.all([
      Promise.all(PERSONAL_IDS.map((id) => readLink(id).catch(() => null))), readSlack().catch(() => null), readTeams().catch(() => null),
    ]);
    batch(() => {
      links.set(Object.fromEntries(PERSONAL_IDS.flatMap((id, index) => personal[index] ? [[id, personal[index]]] : [])));
      slack.set(nextSlack);
      teams.set(nextTeams);
      if (nextSlack?.connected) setAskedAdmin(false);
      failed.set(!nextSlack || !nextTeams || personal.includes(null));
      loaded.set(true);
    });
    if (![nextSlack, nextTeams].some((app) => app?.configured && !app.connected && !app.canManage)) return;
    const team = await path("members").then((members) => get<MemberList>(members)).catch(() => null);
    admins.set(team?.members.filter((member) => member.role === "admin").map((member) => member.user.name) ?? []);
  }

  /** One action at a time. `broken` is what went wrong when it could not even ask. */
  async function run(app: PersonalId | "slack", broken: Fault, act: () => Promise<Fault | null>) {
    if (busy()) return;
    batch(() => { busy.set(true); problem.set(null); });
    const fault = await act().catch(() => broken);
    batch(() => { busy.set(false); problem.set(fault && { app, fault }); });
    if (fault) Haptics.notification("error");
  }

  /** A code works once and not for long. A phone opens it in the chat app; a computer shows it as a QR code too. */
  const link = (id: PersonalId) => run(id, "failed", async () => {
    const response = await api(await path(`channels/${id}?from=app`), { method: "POST" });
    const body = await response.json() as Body;
    if (body.error === "email_verification_required") return "email";
    const invite = response.ok ? PERSONAL[id].invite(body) : null;
    if (!invite) return "failed";
    waiting.set({ app: id, invite });
    if (!platform.desktop && invite.link) void openUrl(invite.link);
    return null;
  });

  const unlink = (id: PersonalId) => run(id, "failed", async () => {
    const { action } = await AlertDialog.show({
      title: t("apps.unlink_title", { app: PERSONAL[id].name }), description: t(id === "telegram" ? "apps.unlink_body" : "apps.unlink_history"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "unlink", label: t("apps.unlink"), role: "destructive" }],
    });
    if (action !== "unlink") return null;
    const response = await api(await path(`channels/${id}`), { method: "DELETE" });
    if (!response.ok) return "failed";
    setLink(id, { ...links()[id]!, linked: false, openUrl: null, handle: null, blocked: false });
    return null;
  });

  const visit = createSlackVisit(() => slack()?.installUrl ? `${slack()!.installUrl}?from=app` : null, () => Boolean(slack()?.connected));

  /** Slack and Microsoft return only to an https address, so an admin connects a team app in the browser. */
  function connectTeam(app: "slack" | "teams") {
    batch(() => { waiting.set({ app }); problem.set(null); });
    if (app === "slack") visit.go();
    else void openUrl(serverUrl("/setup?app=teams"));
  }

  const pickChannels = () => run("slack", "join", async () => {
    const list = await path("channels/slack/join").then((join) => get<SlackChannels>(join)).catch(() => null);
    if (!list || list.missingScope) return "join";
    // Rooms shared with other companies are an admin's deliberate choice in the console.
    batch(() => { channels.set(list.channels.filter((channel) => !channel.isExternal)); chosen.set([]); });
    return null;
  });

  /** The chosen channels Waka is not in yet. */
  const joining = () => chosen().filter((id) => channels()?.some((channel) => channel.id === id && !channel.isMember));

  const joinChannels = () => run("slack", "join", async () => {
    const ids = joining();
    for (let start = 0; start < ids.length; start += JOIN_LIMIT) {
      const response = await api(await path("channels/slack/join"), { method: "POST", body: { channelIds: ids.slice(start, start + JOIN_LIMIT) } }).catch(() => null);
      const result = response?.ok ? await response.json() as SlackJoin : null;
      const inside = new Set([...result?.joined ?? [], ...result?.alreadyIn ?? []]);
      channels.update((list) => list?.map((channel) => inside.has(channel.id) ? { ...channel, isMember: true } : channel) ?? null);
      if (!result || result.failed.length || result.missingScope) return "join";
    }
    channels.set(null);
    Haptics.notification("success");
    return null;
  });

  /** Asks the server whether the person has finished elsewhere. */
  async function check(current: Waiting) {
    if (current.app === "slack") {
      const status = await readSlack().catch(() => null);
      if (!status?.connected || waiting() !== current) return;
      batch(() => { slack.set(status); waiting.set(null); });
      setAskedAdmin(false);
      Haptics.notification("success");
      // Waka answers only in channels it is in, so choosing them is part of connecting.
      return void pickChannels();
    }
    if (current.app === "teams") {
      const status = await readTeams().catch(() => null);
      if (!status || waiting() !== current) return;
      // Signing in to Microsoft is the first half. Teams reports the installed app later.
      batch(() => { teams.set(status); if (status.installed) waiting.set(null); });
      if (status.installed) Haptics.notification("success");
      return;
    }
    const { app, invite } = current as Extract<Waiting, { invite: Invite }>;
    const status = await readLink(app).catch(() => null);
    if (!status || waiting() !== current) return;
    if (status.linked) {
      batch(() => { setLink(app, status); waiting.set(null); });
      return Haptics.notification("success");
    }
    // A code made on another screen replaces this one on the server.
    if (Date.parse(invite.expiresAt) <= Date.now() || status.pendingUntil !== invite.expiresAt) {
      batch(() => { waiting.set(null); problem.set({ app, fault: "expired" }); });
    }
  }

  /** Checks while the page is on screen, and at once when the person comes back to the app. */
  function watch() {
    effect(() => {
      const current = waiting();
      if (!current || lifecycle() === "background") return;
      void check(current);
      const timer = setInterval(() => void check(current), POLL_MS);
      cleanup(() => clearInterval(timer));
    });
  }

  /** Ends the team's Slack connection, for everyone. */
  const disconnectSlack = () => run("slack", "failed", async () => {
    const { action } = await AlertDialog.show({
      title: t("apps.unlink_title", { app: "Slack" }), description: t("apps.unlink_slack"),
      actions: [{ id: "keep", label: t("common.cancel"), role: "cancel" }, { id: "unlink", label: t("apps.unlink"), role: "destructive" }],
    });
    if (action !== "unlink") return null;
    const response = await api(await path("channels/slack"), { method: "DELETE" });
    if (!response.ok) return "failed";
    await load();
    return null;
  });

  return { loaded, failed, links, slack, teams, admins, waiting, busy, problem, channels, chosen, joining, visit, load, watch, link, unlink, connectTeam, pickChannels, joinChannels, disconnectSlack };
}

export type ChatAppsState = ReturnType<typeof createChatApps>;

type Status = { text: string; on?: boolean };

/** One app: what it is and how it stands, and at its right what the member can do. A phone has that below. */
function AppRow(props: { lead: JSX.Element; name: string; status: Status; note?: string | null; problem?: string | null; testID: string; first?: boolean; actions?: JSX.Element; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class={`${wide() ? "px-5 py-3.5" : "p-4"} ${divided(props.first ? 0 : 1)}`}>
      <View class="flex-row items-center gap-3.5">
        <View accessibilityElementsHidden class="h-10 w-10 items-center justify-center rounded-[10px] border border-border bg-white">{props.lead}</View>
        <View class="min-w-0 shrink flex-1">
          <Text class="text-sm font-medium leading-5 text-foreground">{props.name}</Text>
          <View class="flex-row flex-wrap items-center gap-x-1.5">
            <If when={props.status.on}><View class="h-2 w-2 rounded-full bg-success" /><Text class="text-[13px] leading-5 text-success">{t("apps.connected")}</Text></If>
            <If when={props.status.text}><Text accessibilityLiveRegion="polite" class="shrink text-[13px] leading-5 text-muted-foreground">{props.status.text}</Text></If>
          </View>
        </View>
        <If when={wide()}><View class="flex-row items-center gap-3">{props.actions}</View></If>
      </View>
      <View class="pl-[54px]">
        <If when={props.note}><Text class="pt-1 text-[13px] leading-5 text-muted-foreground">{props.note}</Text></If>
        <If when={props.problem}><Text role="alert" class="pt-1 text-[13px] leading-5 text-destructive">{props.problem}</Text></If>
        {props.children}
        <If when={!wide()}><View class="flex-row flex-wrap gap-2 pt-3">{props.actions}</View></If>
      </View>
    </View>
  );
}

const AppLogo = (props: { src: typeof slackLogo }) => <Image src={props.src} style={{ width: 24, height: 24 }} />;

function Personal(props: { apps: ChatAppsState; id: PersonalId; status: LinkStatus; first: boolean }) {
  const { waiting, problem, busy, link, unlink } = props.apps;
  const app = () => PERSONAL[props.id];
  const invite = () => { const now = waiting(); return !props.status.linked && now?.app === props.id && "invite" in now ? now.invite : null; };
  const status = (): Status => {
    if (props.status.blocked) return { text: t("apps.whatsapp_blocked") };
    if (props.status.linked) return { text: props.status.handle ?? "", on: true };
    const open = invite();
    if (!open) return { text: t("apps.not_connected") };
    return { text: t(!open.link ? "apps.imessage_code" : `apps.${props.id}_${platform.desktop ? "scan" : "send"}`) };
  };
  const said = () => {
    const now = problem();
    if (now?.app !== props.id) return null;
    return now.fault === "email" ? t("apps.verify_email") : now.fault === "expired" ? t("apps.expired") : t("apps.failed", { app: app().name });
  };
  return (
    <AppRow
      first={props.first}
      testID={props.id}
      lead={<AppLogo src={app().logo} />}
      name={app().name}
      status={status()}
      note={props.status.regions && !props.status.linked ? t("apps.whatsapp_regions") : null}
      problem={said()}
      actions={
        <If when={props.status.linked} else={
          <If when={invite()} else={<Act label={t("apps.connect")} about={app().name} disabled={busy()} onPress={() => void link(props.id)} />}>
            {(open) => (
              <If when={open().link} else={<Act label={t("apps.copy_code")} onPress={() => void Clipboard.writeText(open().code ?? "")} />}>
                {(url) => <Act label={t("apps.open_app", { app: app().name })} onPress={() => void openUrl(url())} />}
              </If>
            )}
          </If>
        }>
          <If when={props.status.openUrl}>{(url) => <Act look="solid" label={t("apps.open_chat")} about={app().name} onPress={() => void openUrl(url())} />}</If>
          <Act label={t("apps.unlink")} about={app().name} disabled={busy()} onPress={() => void unlink(props.id)} />
        </If>
      }
    >
      <If when={platform.desktop ? invite()?.qrImage : null}>
        {(image) => (
          <View class="mt-3 self-start rounded-xl border border-border bg-white p-3">
            <Image src={image()} accessibilityLabel={status().text} style={{ width: 184, height: 184 }} />
          </View>
        )}
      </If>
      <If when={invite()?.code}>{(code) => <Text class="select-text pt-2 text-sm font-semibold text-foreground">{code()}</Text>}</If>
    </AppRow>
  );
}

/** For a member who cannot connect a team app: who can. */
const askAdmin = (admins: string[]) => admins.length ? t("apps.ask_admin", { names: admins.slice(0, 2).join(t("apps.or")) }) : t("apps.ask_any");

function Slack(props: { apps: ChatAppsState; status: SlackStatus; onManage: () => void }) {
  const { waiting, problem, admins, connectTeam } = props.apps;
  const status = (): Status => {
    const { connected, connectedAt, workspaceName, canManage } = props.status;
    if (connected) return { on: true, text: connectedAt ? t("apps.since", { workspace: workspaceName ?? "Slack", day: dayText(connectedAt) }) : workspaceName ?? "" };
    if (waiting()?.app === "slack") return { text: t("apps.in_browser") };
    return { text: canManage ? t("apps.not_connected") : askAdmin(admins()) };
  };
  return (
    <AppRow
      first
      testID="slack"
      lead={<AppLogo src={slackLogo} />}
      name="Slack"
      status={status()}
      problem={problem()?.app === "slack" ? t(problem()?.fault === "join" ? "apps.channels_failed" : "common.save_failed") : null}
      actions={
        <If when={props.status.connected} else={<If when={props.status.installUrl}><Act label={t("apps.connect")} about="Slack" onPress={() => connectTeam("slack")} /></If>}>
          <If when={props.status.openUrl}>{(url) => <Act look="solid" label={t("apps.open_chat")} about="Slack" onPress={() => openLink(url())} />}</If>
          <If when={props.status.canManage}><Act label={t("apps.manage")} about="Slack" onPress={props.onManage} /></If>
        </If>
      }
    />
  );
}

/** What an admin can change about the team's Slack: the channels Waka is in, and the connection itself. */
function ManageSlack(props: { apps: ChatAppsState; open: boolean; onClose: () => void }) {
  const { busy, pickChannels, disconnectSlack, slack } = props.apps;
  const leave = (next: () => void) => { props.onClose(); next(); };
  const line = (title: string, about: string, act: JSX.Element, index: number) => (
    <View class={`min-h-[66px] flex-row items-center gap-3 px-4 py-3 ${divided(index)}`}>
      <View class="min-w-0 shrink flex-1">
        <Text class="text-sm font-medium leading-5 text-foreground">{title}</Text>
        <Text class="text-pretty text-[13px] leading-5 text-muted-foreground">{about}</Text>
      </View>
      {act}
    </View>
  );
  return (
    <Modal open={props.open} testID="manage-slack" title="Slack" note={slack()?.workspaceName ?? undefined} onClose={props.onClose}>
      <Box>
        {line(t("apps.channels"), t("apps.channels_about"), <Act label={t("apps.join_none")} disabled={busy()} onPress={() => leave(() => void pickChannels())} />, 0)}
        {line(t("apps.connection"), t("apps.unlink_slack"), <Act label={t("apps.unlink")} about="Slack" disabled={busy()} onPress={() => leave(() => void disconnectSlack())} />, 1)}
      </Box>
    </Modal>
  );
}

function Teams(props: { apps: ChatAppsState; status: TeamsStatus; first: boolean }) {
  const { waiting, admins, connectTeam } = props.apps;
  /** An admin still has a step to do in the browser. */
  const unfinished = () => props.status.canManage && !props.status.installed;
  const status = (): Status => {
    const { connected, canManage } = props.status;
    if (connected && !unfinished()) return { text: "", on: true };
    if (connected) return { text: t("apps.teams_install") };
    if (waiting()?.app === "teams") return { text: t("apps.in_browser") };
    return { text: canManage ? t("apps.not_connected") : askAdmin(admins()) };
  };
  return (
    <AppRow
      first={props.first}
      testID="teams"
      lead={<AppLogo src={teamsLogo} />}
      name="Microsoft Teams"
      status={status()}
      note={props.status.canManage && !props.status.connected ? t("apps.teams_admin") : null}
      actions={
        <>
          <If when={unfinished()}><Act label={t(props.status.connected ? "apps.teams_continue" : "apps.connect")} about="Microsoft Teams" onPress={() => connectTeam("teams")} /></If>
          <If when={props.status.connected && !unfinished() ? props.status.chatUrl : null}>{(url) => <Act look="solid" label={t("apps.open_chat")} about="Microsoft Teams" onPress={() => openLink(url())} />}</If>
        </>
      }
    />
  );
}

/** The channels Waka could join, for an admin to tick. */
function Channels(props: { apps: ChatAppsState }) {
  const { channels, chosen, busy, joining, problem, joinChannels } = props.apps;
  const list = () => channels() ?? [];
  return (
    <Panel open={channels() !== null} title={t("apps.channels")} onClose={() => channels.set(null)}>
      <View testID="channels">
        <Scroll style={{ maxHeight: panelHeight() }} contentClass="px-6 pt-2">
          <If when={!list().length}><Blank text={t("apps.channels_empty")} /></If>
          <Each of={list()} key={(channel) => channel.id}>
            {(channel, index) => (
              <Checkbox
                checked={channel().isMember || chosen().includes(channel().id)}
                disabled={channel().isMember || busy()}
                onChange={({ checked }) => {
                  Haptics.selection();
                  chosen.update((ids) => checked ? [...ids, channel().id] : ids.filter((id) => id !== channel().id));
                }}
                class={`min-h-[52px] flex-row-reverse items-center gap-3 py-2.5 disabled:opacity-60 ${divided(index())}`}
                indicatorClass={tickBox}
                indicator={<If when={channel().isMember || chosen().includes(channel().id)}><Icon name="check" size={15} class="tint-white" /></If>}
              >
                <Text class="shrink flex-1 text-base text-foreground">{`#${channel().name}`}</Text>
                <If when={channel().isMember}><Text class="text-sm text-muted-foreground">{t("apps.joined")}</Text></If>
              </Checkbox>
            )}
          </Each>
          <Text class="select-text py-4 text-sm leading-5 text-muted-foreground">{t("apps.channels_private")}</Text>
        </Scroll>
        <If when={list().some((channel) => !channel.isMember)}>
          <View class="gap-2 px-4 pt-3">
            <Trouble class="px-2" text={problem()?.fault === "join" && t("apps.channels_failed")} />
            <Cta label={joining().length ? t("apps.join", { count: joining().length }) : t("apps.join_none")} disabled={busy() || !joining().length} onPress={() => void joinChannels()} />
          </View>
        </If>
      </View>
    </Panel>
  );
}

/** Where the member can reach Waka: the team's apps, and their own. */
export function ChatAppsPage(props: { back: Back | null; apps: ChatAppsState }) {
  const { apps } = props;
  const slack = () => apps.slack()?.configured ? apps.slack() : null;
  const teams = () => apps.teams()?.configured ? apps.teams() : null;
  const personal = () => PERSONAL_IDS.filter((id) => apps.links()[id]?.available);
  /** What this server could offer once someone sets it up. Teams appears only when configured and enabled for this team. */
  const unset = () => [
    ...(apps.slack()?.configured === false ? [{ id: "slack", name: "Slack", logo: slackLogo }] : []),
    ...PERSONAL_IDS.filter((id) => apps.links()[id]?.available === false).map((id) => ({ id, name: PERSONAL[id].name, logo: PERSONAL[id].logo })),
  ];
  void apps.load();
  apps.watch();
  // Leaving the page puts the channel list away.
  cleanup(() => apps.channels.set(null));
  const managing = signal(false);
  return (
    <PlacePage testID="chat-apps" back={props.back} title={t("apps.title")}>
      <If when={apps.loaded()} else={<Skeleton rows={3} class="mt-8" />}>
        <If when={slack() || teams()}>
          <Section title={t("apps.team")} note={t("apps.team_about", { team: myTeam()?.name ?? "" })}>
            <Box>
              <If when={slack()}>{(status) => <Slack apps={apps} status={status()} onManage={() => managing.set(true)} />}</If>
              <If when={teams()}>{(status) => <Teams apps={apps} status={status()} first={!slack()} />}</If>
            </Box>
          </Section>
        </If>
        <If when={personal().length}>
          <Section title={t("apps.personal")} note={t("apps.personal_see")}>
            <Box><Each of={personal()} key={(id) => id}>{(id, index) => <Personal apps={apps} id={id()} status={apps.links()[id()]!} first={!index()} />}</Each></Box>
          </Section>
        </If>
        <If when={apps.failed()}><View class="pt-8"><Nothing text={t("common.load_failed")} onRetry={() => void apps.load()} /></View></If>
        <Section title={t("apps.waka")} note={t("apps.waka_about")}>
          <Box><AppRow first testID="waka-app" lead={<Mark size={26} round />} name={t(platform.desktop ? "apps.this_computer" : "apps.this_phone")} status={{ text: t("apps.waka_now"), on: true }} /></Box>
        </Section>
        <If when={unset().length}>
          <Section testID="not-set-up" title={t("apps.not_set_up")}>
            <Box>
              <Each of={unset()} key={(app) => app.id}>
                {(app, index) => (
                  <View class={`min-h-[60px] flex-row items-center gap-3.5 ${wide() ? "px-5" : "px-4"} ${divided(index())}`}>
                    <View class="w-10 items-center"><Image src={app().logo} style={{ width: 24, height: 24, opacity: 0.5 }} /></View>
                    <Text class="text-sm leading-5 text-muted-foreground">{app().name}</Text>
                  </View>
                )}
              </Each>
            </Box>
          </Section>
        </If>
      </If>
      <ManageSlack apps={apps} open={managing()} onClose={() => managing.set(false)} />
      <Channels apps={apps} />
    </PlacePage>
  );
}
