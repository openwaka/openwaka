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
import { api, get, openLink, serverUrl, teamPath as path } from "./session";
import { createSlackVisit, setAskedAdmin } from "./slack";
import { Blank, Card, Chip, Cta, divided, Icon, Page, Panel, panelHeight, tickBox, Trouble, Waiting as Loading, type Back } from "./ui";

type Body = Record<string, unknown>;
type LinkStatus = { available: boolean; linked: boolean; openUrl: string | null; pendingUntil: string | null; handle?: string | null; regions?: boolean; blocked?: boolean };
/** What the person sends from their own chat app. Without a link, an admin hands out the number and only the code is known. */
type Invite = { expiresAt: string; link?: string; qrImage?: string; code?: string };

/** The apps a member links to their own account. Slack and Teams belong to the whole team. */
const PERSONAL = {
  telegram: { name: "Telegram", logo: telegramLogo, status: parseTelegramStatus as (body: Body) => LinkStatus, invite: parseTelegramLink as (body: Body) => Invite | null },
  whatsapp: { name: "WhatsApp", logo: whatsappLogo, status: whatsappStatus, invite: whatsappInvite },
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

function AppRow(props: { logo: typeof slackLogo; name: string; status: string; problem?: string | null; testID: string; first?: boolean; children?: JSX.Element }) {
  return (
    <View testID={props.testID} class={`flex-row gap-3.5 p-4 ${props.first ? "" : "border-t border-border"}`}>
      <Image src={props.logo} style={{ width: 32, height: 32 }} />
      <View class="shrink flex-1">
        <Text class="text-base font-semibold leading-[22px] text-foreground">{props.name}</Text>
        <Text accessibilityLiveRegion="polite" class="text-sm leading-5 text-muted-foreground">{props.status}</Text>
        <If when={props.problem}><Text role="alert" class="pt-1 text-sm leading-5 text-destructive">{props.problem}</Text></If>
        {props.children}
      </View>
    </View>
  );
}

function Personal(props: { apps: ChatAppsState; id: PersonalId; status: LinkStatus; first: boolean }) {
  const { waiting, problem, busy, link, unlink } = props.apps;
  const app = () => PERSONAL[props.id];
  const invite = () => { const now = waiting(); return !props.status.linked && now?.app === props.id && "invite" in now ? now.invite : null; };
  const status = () => {
    if (props.status.blocked) return t("apps.whatsapp_blocked");
    if (props.status.linked) return props.status.handle ? t("apps.connected_to", { workspace: props.status.handle }) : t("apps.connected");
    const open = invite();
    if (!open) return t("apps.personal_about", { app: app().name });
    return t(!open.link ? "apps.imessage_code" : `apps.${props.id}_${platform.desktop ? "scan" : "send"}`);
  };
  const said = () => {
    const now = problem();
    if (now?.app !== props.id) return null;
    return now.fault === "email" ? t("apps.verify_email") : now.fault === "expired" ? t("apps.expired") : t("apps.failed", { app: app().name });
  };
  return (
    <AppRow first={props.first} testID={props.id} logo={app().logo} name={app().name} status={status()} problem={said()}>
      <If when={props.status.regions && !props.status.linked}>
        <Text class="pt-1 text-sm leading-5 text-muted-foreground">{t("apps.whatsapp_regions")}</Text>
      </If>
      <If when={platform.desktop ? invite()?.qrImage : null}>
        {(image) => (
          <View class="mt-4 self-start rounded-[20px] border border-border bg-white p-3">
            <Image src={image()} accessibilityLabel={status()} style={{ width: 184, height: 184 }} />
          </View>
        )}
      </If>
      <If when={invite()?.code}>{(code) => <Text class="select-text pt-3 text-base font-semibold text-foreground">{code()}</Text>}</If>
      <View class="mt-3 flex-row flex-wrap gap-2">
        <If when={props.status.linked}>
          <If when={props.status.openUrl}>{(url) => <Chip label={t("apps.open")} about={app().name} onPress={() => void openUrl(url())} />}</If>
          <Chip label={t("apps.unlink")} about={app().name} disabled={busy()} onPress={() => void unlink(props.id)} />
        </If>
        <If when={!props.status.linked}>
          <If when={invite()} else={<Chip solid label={t("apps.connect")} about={app().name} disabled={busy()} onPress={() => void link(props.id)} />}>
            {(open) => (
              <If when={open().link} else={<Chip label={t("apps.copy_code")} onPress={() => void Clipboard.writeText(open().code ?? "")} />}>
                {(url) => <Chip label={t("apps.open_app", { app: app().name })} onPress={() => void openUrl(url())} />}
              </If>
            )}
          </If>
        </If>
      </View>
    </AppRow>
  );
}

/** For a member who cannot connect a team app: who can. */
const askAdmin = (admins: string[]) => admins.length ? t("apps.ask_admin", { names: admins.slice(0, 2).join(t("apps.or")) }) : t("apps.ask_any");

function Slack(props: { apps: ChatAppsState; status: SlackStatus }) {
  const { waiting, problem, busy, admins, connectTeam, pickChannels, disconnectSlack } = props.apps;
  const status = () => {
    const { connected, workspaceName, canManage } = props.status;
    if (connected) return t("apps.connected_to", { workspace: workspaceName ?? "Slack" });
    if (waiting()?.app === "slack") return t("apps.in_browser");
    return canManage ? t("apps.slack_about") : askAdmin(admins());
  };
  return (
    <AppRow first testID="slack" logo={slackLogo} name="Slack" status={status()} problem={problem()?.app === "slack" ? t(problem()?.fault === "join" ? "apps.channels_failed" : "common.save_failed") : null}>
      <If when={props.status.connected || props.status.installUrl}>
        <View class="mt-3 flex-row flex-wrap gap-2">
          <If when={props.status.connected} else={<Chip solid={waiting()?.app !== "slack"} label={t("apps.connect")} about="Slack" onPress={() => connectTeam("slack")} />}>
            <If when={props.status.openUrl}>{(url) => <Chip label={t("apps.open")} about="Slack" onPress={() => openLink(url())} />}</If>
            <If when={props.status.canManage}>
              <Chip label={t("apps.channels")} disabled={busy()} onPress={() => void pickChannels()} />
              <Chip label={t("apps.unlink")} about="Slack" disabled={busy()} onPress={() => void disconnectSlack()} />
            </If>
          </If>
        </View>
      </If>
    </AppRow>
  );
}

function Teams(props: { apps: ChatAppsState; status: TeamsStatus; first: boolean }) {
  const { waiting, admins, connectTeam } = props.apps;
  /** An admin still has a step to do in the browser. */
  const unfinished = () => props.status.canManage && !props.status.installed;
  const status = () => {
    const { connected, canManage } = props.status;
    if (connected && !unfinished()) return t("apps.connected");
    if (connected) return t("apps.teams_install");
    if (waiting()?.app === "teams") return t("apps.in_browser");
    return canManage ? t("apps.teams_about") : askAdmin(admins());
  };
  return (
    <AppRow first={props.first} testID="teams" logo={teamsLogo} name="Microsoft Teams" status={status()}>
      <View class="mt-3 flex-row flex-wrap gap-2">
        <If when={unfinished()}>
          <Chip solid={waiting()?.app !== "teams"} label={t(props.status.connected ? "apps.teams_continue" : "apps.connect")} about="Microsoft Teams" onPress={() => connectTeam("teams")} />
        </If>
        <If when={props.status.connected && !unfinished() ? props.status.chatUrl : null}>
          {(url) => <Chip label={t("apps.open")} about="Microsoft Teams" onPress={() => openLink(url())} />}
        </If>
      </View>
    </AppRow>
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
  /** What this server could offer once someone sets it up. The console lists the same apps, and leaves out Teams while it is a pilot. */
  const unset = () => [
    ...(apps.slack()?.configured === false ? [{ id: "slack", name: "Slack", logo: slackLogo }] : []),
    ...PERSONAL_IDS.filter((id) => apps.links()[id]?.available === false).map((id) => ({ id, name: PERSONAL[id].name, logo: PERSONAL[id].logo })),
  ];
  void apps.load();
  apps.watch();
  // Leaving the page puts the channel list away.
  cleanup(() => apps.channels.set(null));
  return (
    <Page back={props.back} title={t("apps.title")} note={t("apps.about")}>
      <If when={apps.loaded()} else={<Loading class="py-6" />}>
        <If when={slack() || teams() || personal().length}>
          <Card class="mt-5">
            <If when={slack()}>{(status) => <Slack apps={apps} status={status()} />}</If>
            <If when={teams()}>{(status) => <Teams apps={apps} status={status()} first={!slack()} />}</If>
            <Each of={personal()} key={(id) => id}>
              {(id, index) => <Personal apps={apps} id={id()} status={apps.links()[id()]!} first={!index() && !slack() && !teams()} />}
            </Each>
          </Card>
        </If>
        <If when={apps.failed()}><Blank text={t("common.load_failed")} onRetry={() => void apps.load()} /></If>
        <If when={unset().length}>
          <View testID="not-set-up" class="gap-4 px-1 pt-7">
            <Text class="text-[15px] font-medium leading-5 text-muted-foreground">{t("apps.not_set_up")}</Text>
            <Each of={unset()} key={(app) => app.id}>
              {(app) => (
                <View class="flex-row items-center gap-3.5 px-3">
                  <Image src={app().logo} style={{ width: 32, height: 32, opacity: 0.5 }} />
                  <Text class="text-base leading-[22px] text-muted-foreground">{app().name}</Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </If>
      <Channels apps={apps} />
    </Page>
  );
}
