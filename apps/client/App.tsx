import { colorScheme, createMotion, mount, safeAreaInsets, signal, Text, View, windowSize, type JSX } from "nsh";
import { AlertDialog, Button, createNavStack, Menu, MenuItem, NavPage, NavStack } from "nsh/base";
import { titleBar, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { BackHandler } from "nsh/mobile";

import { ChatApps, chatAppsHead, createChatApps, JoinChannels, type ChatAppsState } from "./src/chat-apps";
import { createChat } from "./src/chat";
import { ConnectorAction, Connectors, connectorsHead, createConnectors, type ConnectorsState } from "./src/connectors";
import { DocPage, Docs, Schedule } from "./src/library";
import { createRequests } from "./src/requests";
import { createRoom, Dock, Head, headSpace, Stream, type Room } from "./src/room";
import { loadMe, me, moves, openLink, restoreSession, signInError, signOut, startSignIn, switchTeam, token, whileOpen } from "./src/session";
import { Blank, Chip, Cta, Half, Icon, Mark, Title, wide, type IconName, type Mood } from "./src/ui";
import { createWorkspace, type Doc, type Workspace } from "./src/workspace";

type Shelf = "schedule" | "docs" | "apps" | "connectors";
type Route = { name: "room" } | { name: "doc"; doc: Doc };

/** A page before the conversation: what Waka says, and at the foot the way on. */
function Gate(props: { mood: Mood; title: string; text: string; alert?: string | false; children: JSX.Element }) {
  const insets = safeAreaInsets();
  return (
    <View class="flex-1 items-center bg-background px-6" style={{ paddingTop: insets().top, paddingBottom: insets().bottom + 20 }}>
      <View class={`w-full max-w-md flex-1 ${wide() ? "justify-center" : ""}`}>
        <View class={wide() ? "" : "flex-1 justify-center"}>
          <Mark mood={props.mood} size={64} />
          <Text role="header" class="mt-6 text-[32px] font-semibold leading-[43px] text-foreground">{props.title}</Text>
          <Text class="mt-3 text-pretty text-[17px] leading-[27px] text-muted-foreground">{props.text}</Text>
          <If when={props.alert}>{(text) => <Text role="alert" class="mt-3 text-[15px] font-medium text-destructive">{text()}</Text>}</If>
        </View>
        <View class="mt-8 gap-2">{props.children}</View>
      </View>
    </View>
  );
}

function SignIn() {
  return (
    <Gate mood={signInError() ? "problem" : "done"} title={t("signin.hello")} text={t("signin.promise")} alert={signInError() && t("signin.failed")}>
      <Cta label={t("signin.action")} onPress={() => void startSignIn()} />
    </Gate>
  );
}

/** Everything in Waka belongs to a team, so someone without one starts there. The app goes on once the server knows of it. */
function NoTeam() {
  whileOpen(5_000, () => void loadMe().catch(() => null));
  return (
    <Gate mood="needs" title={t("team.none")} text={t("team.none_about")}>
      <Cta label={t("team.create")} onPress={() => openLink("/onboarding/org")} />
      <Cta look="quiet" label={t("common.sign_out")} onPress={() => void signOut()} />
    </Gate>
  );
}

function MenuRow(props: { icon: IconName; label: string; onSelect: () => void }) {
  return (
    <MenuItem onSelect={props.onSelect} class="min-h-12 flex-row items-center gap-3 rounded-2xl px-4 focus:bg-muted active:bg-muted">
      <Icon name={props.icon} class="tint-foreground" />
      <Text class="text-base text-foreground">{props.label}</Text>
    </MenuItem>
  );
}

/** The round button beside the capsule. It pops in after the capsule lands. */
function MenuButton() {
  const pop = createMotion({ enter: "popIn", delay: 260 });
  return (
    <View role="button" accessibilityLabel={t("common.menu")} class="h-11 w-11 items-center justify-center rounded-full border border-border bg-card shadow-lg shadow-black/10 active:bg-muted" style={pop.style}>
      <Icon name="menu" size={20} class="tint-foreground" />
    </View>
  );
}

/** `onOpen` makes it the whole menu of a conversation on a phone, where the lists have no buttons of their own. */
function TeamMenu(props: { work: Workspace; onOpen?: (shelf: Shelf) => void }) {
  const team = () => props.work.team()?.name ?? "Waka";
  /** The member's teams, when there is a choice. */
  const teams = () => (me()?.organizations.length ?? 0) > 1 ? me()!.organizations : [];
  const move = (id: string) => {
    if (id === me()?.orgId) return;
    switchTeam(id).catch(() => AlertDialog.show({ title: t("common.save_failed"), actions: [{ id: "close", label: t("common.close"), role: "cancel" }] }));
  };
  return (
    <Menu
      placement={wide() ? "top" : "bottom"}
      popupClass="min-w-48 rounded-[20px] border border-border bg-card p-2 pb-[calc(env(safe-area-inset-bottom)+8px)] shadow-xl"
      backdropClass="bg-black/40"
      trigger={
        <If
          when={props.onOpen}
          else={
            <View role="button" class="min-h-11 flex-row items-center gap-1 rounded-xl px-2.5 hover:bg-accent/60 active:bg-accent">
              {/* On a phone the face stands in the middle of the same line. */}
              <Text maxFontSizeMultiplier={1.2} class="truncate text-[15px] font-medium text-foreground" style={{ maxWidth: wide() ? 180 : windowSize().width / 2 - 88 }}>{team()}</Text>
              <Icon name="chevronDown" size={16} class="tint-muted-foreground" />
            </View>
          }
        >
          <MenuButton />
        </If>
      }
    >
      <If when={props.onOpen}>
        <If when={!teams().length}><Text class="px-4 pb-1 pt-2 text-[13px] text-muted-foreground">{team()}</Text></If>
        <MenuRow icon="calendarClock" label={t("schedule.title")} onSelect={() => props.onOpen?.("schedule")} />
        <MenuRow icon="fileText" label={t("docs.title")} onSelect={() => props.onOpen?.("docs")} />
        <MenuRow icon="messagesSquare" label={t("apps.title")} onSelect={() => props.onOpen?.("apps")} />
        <MenuRow icon="plug" label={t("connectors.title")} onSelect={() => props.onOpen?.("connectors")} />
        <View class="mx-4 my-1 h-px bg-border" />
      </If>
      <If when={teams().length}>
        <Each of={teams()} key={(item) => item.id}>
          {(item) => {
            const current = () => item().id === me()?.orgId;
            return (
              <MenuItem role="menuitemradio" checked={current()} accessibilityLabel={item().name} onSelect={() => move(item().id)} class="min-h-12 flex-row items-center gap-3 rounded-2xl px-4 focus:bg-muted active:bg-muted">
                <View class="w-5 items-center"><If when={current()}><Icon name="check" size={18} class="tint-foreground" /></If></View>
                <Text class={`shrink text-base text-foreground ${current() ? "font-medium" : ""}`}>{item().name}</Text>
              </MenuItem>
            );
          }}
        </Each>
        <View class="mx-4 my-1 h-px bg-border" />
      </If>
      <MenuRow icon="logOut" label={t("common.sign_out")} onSelect={() => void signOut()} />
    </Menu>
  );
}

/** A phone: one conversation under Waka's face, and everything else in sheets over it. */
function Phone(props: { room: Room; work: Workspace; apps: ChatAppsState; connectors: ConnectorsState }) {
  const { room, work, apps, connectors } = props;
  const nav = createNavStack<Route>([{ name: "room" }]);
  const shelf = signal<Shelf | null>(null);
  const open = (next: Shelf) => {
    shelf.set(next);
    void { docs: work.loadDocs, schedule: work.loadTasks, apps: apps.load, connectors: connectors.load }[next]();
  };
  const ask = (text?: string) => {
    shelf.set(null);
    nav.popToRoot();
    room.write(text);
  };
  room.bindReader((doc) => nav.push({ name: "doc", doc }));
  // Android's back button takes the cursor out of the composer before it leaves the app.
  BackHandler.on("press", () => nav.routes().length === 1 && room.rest());
  const { height } = headSpace(room);
  return (
    <NavStack state={nav} class="flex-1">
      {(route) => (
        <NavPage headerVisible={false} statusBar={{ foreground: colorScheme() === "light" ? "dark" : "light" }}>
          <If
            when={route.name === "doc" ? route.doc : null}
            else={
              <View class="flex-1 bg-background pb-[env(keyboard-inset-height)]">
                <Head room={room} menu={<TeamMenu work={work} onOpen={room.talking() ? open : undefined} />} />
                <View class="flex-1" style={{ marginTop: -height() }}><Stream room={room} top={height()} /></View>
                <Dock
                  room={room}
                  chips={
                    <If when={!room.talking()}>
                      <View class="flex-row flex-wrap gap-2 px-4">
                        <Chip label={t("schedule.title")} onPress={() => open("schedule")} />
                        <Chip label={t("docs.title")} onPress={() => open("docs")} />
                        <Chip label={t("apps.title")} onPress={() => open("apps")} />
                        <Chip label={t("connectors.title")} onPress={() => open("connectors")} />
                      </View>
                    </If>
                  }
                />
                <Half open={shelf() === "schedule"} title={t("schedule.title")} onClose={() => shelf.set(null)} footer={<Cta look="quiet" label={t("schedule.ask")} onPress={() => ask()} />}>
                  <Schedule work={work} />
                </Half>
                <Half open={shelf() === "docs"} title={t("docs.title")} onClose={() => shelf.set(null)}>
                  <Docs work={work} onOpen={(doc) => { shelf.set(null); nav.push({ name: "doc", doc }); }} />
                </Half>
                <Half open={shelf() === "apps"} {...chatAppsHead(apps)} onClose={() => shelf.set(null)} footer={<JoinChannels apps={apps} />}>
                  <ChatApps apps={apps} />
                </Half>
                <Half open={shelf() === "connectors"} {...connectorsHead(connectors)} onClose={() => shelf.set(null)} footer={<ConnectorAction state={connectors} />}>
                  <Connectors state={connectors} />
                </Half>
              </View>
            }
          >
            {(doc) => (
              <DocPage doc={doc()} onBack={() => nav.pop()}>
                <View class="px-6 pt-2 pb-[calc(env(safe-area-inset-bottom)+12px)]"><Cta look="quiet" label={t("docs.ask")} onPress={() => ask(t("docs.about", { title: doc().title }))} /></View>
              </DocPage>
            )}
          </If>
        </NavPage>
      )}
    </NavStack>
  );
}

function Place(props: { icon: IconName; label: string; selected: boolean; onPress: () => void }) {
  return (
    <Button
      selected={props.selected}
      onPress={props.onPress}
      class="h-10 flex-row items-center gap-3 rounded-xl px-2.5 transition-colors duration-150 hover:bg-accent/60 active:bg-accent selected:bg-accent focus-visible:ring-2 focus-visible:ring-link"
    >
      <Icon name={props.icon} size={18} class="tint-foreground" />
      <Text class={`text-[15px] text-foreground ${props.selected ? "font-medium" : ""}`}>{props.label}</Text>
    </Button>
  );
}

/** How wide the sidebar of a desktop window is. */
const SIDEBAR = 248;

/** A desktop window: the sidebar, and beside it the conversation or a list. */
function Desk(props: { room: Room; work: Workspace; apps: ChatAppsState; connectors: ConnectorsState }) {
  const { room, work, apps, connectors } = props;
  const place = signal<"chat" | Shelf>("chat");
  /** The doc on top of the place it was opened from. */
  const doc = signal<Doc | null>(null);
  const at = (name: "chat" | Shelf) => !doc() && place() === name;
  room.bindReader((next) => doc.set(next));
  /** The conversation keeps a readable width in the middle of what the sidebar leaves. */
  const sides = () => Math.max(24, (windowSize().width - SIDEBAR - 760) / 2);
  const go = (next: "chat" | Shelf) => {
    doc.set(null);
    place.set(next);
    if (next === "docs") void work.loadDocs();
    if (next === "schedule") void work.loadTasks();
    if (next === "apps") void apps.load();
    if (next === "connectors") void connectors.load();
  };
  const ask = (text?: string) => {
    go("chat");
    room.write(text);
  };
  const shelf = (head: () => { title: string; onBack?: () => void }, list: JSX.Element, foot?: JSX.Element) => (
    <View class="w-full max-w-[808px] flex-1 self-center pt-6">
      <Title class="min-h-11 pb-2" text={head().title} onBack={head().onBack} />
      {list}
      {foot}
    </View>
  );
  return (
    <View class="flex-1 flex-row bg-background">
      <View class="gap-0.5 bg-sidebar px-3 pb-3" desktop={{ windowDrag: true }} style={{ width: SIDEBAR, paddingTop: titleBar().height + 4 }}>
        {/* Waka gives its name, and says something only when there is news. */}
        <Button testID="face" onPress={() => { go("chat"); room.follow(); }} class="mb-3 min-h-12 flex-row items-center gap-2.5 rounded-xl px-2 py-1 hover:bg-accent/60 active:bg-accent focus-visible:ring-2 focus-visible:ring-link">
          <Mark mood={room.mood()} size={32} />
          <Text accessibilityLiveRegion="polite" class={`shrink flex-1 text-[15px] font-semibold leading-5 ${room.mood() === "needs" ? "text-link" : "text-foreground"}`}>{room.news() || "Waka"}</Text>
        </Button>
        <Place icon="messageCircle" label={t("chat.title")} selected={place() === "chat"} onPress={() => go("chat")} />
        <Place icon="calendarClock" label={t("schedule.title")} selected={place() === "schedule"} onPress={() => go("schedule")} />
        <Place icon="fileText" label={t("docs.title")} selected={place() === "docs"} onPress={() => go("docs")} />
        <Place icon="messagesSquare" label={t("apps.title")} selected={place() === "apps"} onPress={() => go("apps")} />
        <Place icon="plug" label={t("connectors.title")} selected={place() === "connectors"} onPress={() => go("connectors")} />
        <View class="flex-1" />
        <View class="flex-row"><TeamMenu work={work} /></View>
      </View>
      <View class="flex-1">
        <If when={at("chat")}>
          <If when={room.chat.failed() && !room.chat.loaded()} else={<Stream room={room} sides={sides()} />}>
            <View class="flex-1 justify-center"><Blank text={t("common.load_failed")} onRetry={() => void room.chat.refresh()} /></View>
          </If>
          <View class="w-full max-w-[808px] self-center px-2"><Dock room={room} /></View>
        </If>
        <If when={at("schedule")}>
          {shelf(() => ({ title: t("schedule.title") }), <Schedule work={work} />, <View class="px-6 py-4"><Cta look="quiet" label={t("schedule.ask")} onPress={() => ask()} /></View>)}
        </If>
        <If when={at("apps")}>{shelf(() => chatAppsHead(apps), <ChatApps apps={apps} />, <View class="px-6 py-4"><JoinChannels apps={apps} /></View>)}</If>
        <If when={at("connectors")}>{shelf(() => connectorsHead(connectors), <Connectors state={connectors} />, <View class="px-6 py-4"><ConnectorAction state={connectors} /></View>)}</If>
        <If when={at("docs")}>{shelf(() => ({ title: t("docs.title") }), <Docs work={work} onOpen={(next) => doc.set(next)} />)}</If>
        <If when={doc()}>
          {(open) => (
            <DocPage doc={open()} onBack={() => doc.set(null)}>
              <View class="w-full max-w-[808px] self-center px-6 py-4"><Cta look="quiet" label={t("docs.ask")} onPress={() => ask(t("docs.about", { title: open().title }))} /></View>
            </DocPage>
          )}
        </If>
      </View>
    </View>
  );
}

function Home() {
  const room = createRoom(createChat(), createRequests());
  const work = createWorkspace();
  const apps = createChatApps(work);
  const connectors = createConnectors(work);
  return <If when={wide()} else={<Phone room={room} work={work} apps={apps} connectors={connectors} />}><Desk room={room} work={work} apps={apps} connectors={connectors} /></If>;
}

function App() {
  void restoreSession();
  /** Signed in, and in a team as far as the app knows. */
  const inside = () => Boolean(token()) && me()?.orgId !== null;
  return (
    <View class="flex-1 bg-background">
      <If when={token() !== undefined && !inside()}>
        <NavStack state={createNavStack([0])} class="flex-1">
          {() => (
            <NavPage headerVisible={false} statusBar={{ foreground: colorScheme() === "light" ? "dark" : "light" }}>
              <If when={token()} else={<SignIn />}><NoTeam /></If>
            </NavPage>
          )}
        </NavStack>
      </If>
      <If when={inside()}><Each of={[moves()]}>{() => <Home />}</Each></If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Waka" defaultSize={{ width: 1280, height: 800 }} minSize={{ width: 390, height: 600 }} restoreBounds titleBar={{ style: "hidden", height: 44 }}>
    {App}
  </Window>
));
