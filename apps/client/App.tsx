import { batch, colorScheme, effect, mount, signal, Storage, untracked, View, type JSX } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { titleBar, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { Haptics } from "nsh/mobile";

import { AccountPanel } from "./src/account";
import { ChatAppsPage, createChatApps } from "./src/chat-apps";
import { createChat, type Kept } from "./src/chat";
import { createConnectors, ServicePanel } from "./src/connectors";
import { DocPage, DocsPage, type Doc } from "./src/docs";
import { Home, NewJobPanel } from "./src/home";
import { AskPage, JobPage } from "./src/job";
import { createJobs, type OpenJob } from "./src/jobs";
import { createPeople, InvitePage, TeamPage } from "./src/people";
import { createRequests } from "./src/requests";
import { createRoom, SIDEBAR } from "./src/room";
import { isAdmin, me, moves, restoreSession, saveTimeZone, token } from "./src/session";
import { NoTeam, SignIn } from "./src/sign-in";
import { AskAdmin, SlackTrouble } from "./src/slack";
import { ToolsPage } from "./src/tools";
import { wide, type Back } from "./src/ui";
import { PickPage, UpdatePage, type FirstUpdate, type Scheduled } from "./src/updates";

type Route =
  | { name: "home" | "chat" | "team" | "tools" | "apps" | "docs" | "admin" }
  | { name: "job"; job: OpenJob }
  | { name: "doc"; doc: Doc }
  /** `first` greets a new member, who has nowhere to go back to. */
  | { name: "updates"; first?: boolean }
  | { name: "update"; update: FirstUpdate }
  | { name: "invite"; scheduled?: Scheduled };

const HOME: Route = { name: "home" };
const ASK: Route = { name: "chat" };

/** Which team a member has been greeted in. */
const welcomed = (orgId: string) => `welcomed:${orgId}`;

/** The signed-in app. A phone shows one page over another, and a wide window keeps the home page beside the open one. */
function Shell() {
  const kept: Kept = new Map();
  const jobs = createJobs();
  const connectors = createConnectors();
  const apps = createChatApps();
  const people = createPeople(() => Boolean(apps.slack()?.connected));
  const refresh = () => void jobs.load();
  const room = createRoom(createChat(null, kept, refresh), createRequests());
  const nav = createNavStack<Route>([HOME]);
  const sheet = signal<"new" | "account" | null>(null);
  void apps.load();
  void connectors.load();
  void saveTimeZone().catch(() => null);
  effect(() => { if (apps.slack()?.connected && isAdmin()) untracked(() => void people.load()); });

  /** Opens a page from the home page. */
  const open = (route: Route) => wide() ? nav.setRoutes([HOME, route]) : nav.push(route);
  /** Leaves everything for the home page, or in a wide window for what stands beside it. */
  const home = () => nav.popToRoot();
  /** The page beside the home page. */
  const beside = () => nav.routes().length === 1 ? ASK : nav.routes().at(-1)!;
  const deep = () => nav.routes().length > (wide() ? 2 : 1);
  const back = (label = t("home.title")): Back | null => deep() ? { label, onPress: () => nav.pop() } : null;
  const pop = () => deep() ? () => nav.pop() : undefined;
  const ask = (text: string) => { nav.setRoutes([HOME, ASK]); room.write(text); };
  room.bindReader((doc) => nav.push({ name: "doc", doc }));

  const canPost = () => Boolean(apps.slack()?.connected && isAdmin());
  const canInvite = () => canPost() && people.at("new").length > 0;

  /** A new member starts with something to see every morning, before Waka introduces itself. The app asks once in each team. */
  const greets = signal(false);
  let asked = false;
  effect(() => {
    const team = me()?.orgId;
    if (asked || !team || !(jobs.list() || jobs.failed()) || !(room.chat.loaded() || room.chat.failed())) return;
    asked = true;
    const fresh = jobs.list()?.mine.length === 0 && room.chat.loaded() && !room.chat.items().length;
    void (fresh ? Storage.getItem(welcomed(team)) : Promise.resolve("1")).then((seen) => {
      if (seen) return greets.set(true);
      // nsh on iOS takes back a page that is pushed before the first one has appeared.
      setTimeout(() => {
        if (nav.routes().length === 1) nav.push({ name: "updates", first: true });
        greets.set(true);
      }, 300);
    });
  });
  const settle = () => { const team = me()?.orgId; if (team) void Storage.setItem(welcomed(team), "1"); };

  function scheduled(result: Scheduled) {
    Haptics.notification("success");
    refresh();
    // Colleagues come next as long as none of them has heard from Waka.
    if (canInvite() && !people.at("invited").length && !people.at("joined").length) nav.setRoutes([HOME, { name: "invite", scheduled: result }]);
    else home();
  }

  const page = (route: Route): JSX.Element => {
    switch (route.name) {
      case "home": return (
        <Home
          room={room} jobs={jobs} apps={apps} people={people}
          at={wide() ? sideOf(beside()) : undefined}
          onOpen={(name) => name !== "chat" ? open({ name }) : wide() && beside() === ASK ? room.follow() : open(ASK)}
          onJob={(job) => open({ name: "job", job })}
          onNew={() => sheet.set("new")}
          onAccount={() => sheet.set("account")}
        />
      );
      case "chat": return <AskPage room={room} greets={greets()} tools={connectors.mine().map(({ service }) => service)} onBack={pop()} onTools={() => nav.push({ name: "tools" })} />;
      case "job": return <JobPage job={route.job} jobs={jobs} kept={kept} canPost={canPost()} onBack={pop()} onDoc={(doc) => nav.push({ name: "doc", doc })} onGone={home} />;
      case "doc": return <DocPage doc={route.doc} back={back(t("common.back")) ?? { label: t("common.back"), onPress: home }} onAsk={() => ask(t("docs.about", { title: route.doc.title }))} />;
      case "docs": return <DocsPage back={back()} onOpen={(doc) => nav.push({ name: "doc", doc })} />;
      case "tools": return <ToolsPage state={connectors} onBack={pop()} onAsk={ask} />;
      case "apps": return <ChatAppsPage back={back()} apps={apps} />;
      case "team": return <TeamPage back={back()} people={people} onInvite={() => nav.push({ name: "invite" })} />;
      case "admin": return <AskAdmin back={back(t("common.back")) ?? { label: t("common.back"), onPress: home }} visit={apps.visit} onSetUp={home} />;
      case "invite": return <InvitePage back={route.scheduled ? null : back()} people={people} scheduled={route.scheduled} onDone={home} />;
      case "updates": return (
        <PickPage
          back={route.first ? null : back()}
          state={connectors}
          onStart={(update) => { settle(); nav.push({ name: "update", update }); }}
          onSkip={route.first ? () => { settle(); home(); } : undefined}
        />
      );
      case "update": return (
        <UpdatePage
          back={{ label: t("update.another"), onPress: () => nav.pop() }}
          update={route.update} kept={kept} canPost={canPost()}
          onChange={refresh}
          onTalk={() => nav.setRoutes([HOME, { name: "job", job: route.update.job }])}
          onScheduled={scheduled}
          onLeave={home}
        />
      );
    }
  };

  return (
    <View class="flex-1">
      <If
        when={wide()}
        else={
          <NavStack state={nav} class="flex-1">
            {(route) => <NavPage headerVisible={false} statusBar={{ foreground: colorScheme() === "light" ? "dark" : "light" }}>{page(route)}</NavPage>}
          </NavStack>
        }
      >
        <View class="flex-1 flex-row bg-background">
          <View class="border-r border-border" style={{ width: SIDEBAR }}>{page(HOME)}</View>
          <View class="flex-1"><Each of={[beside()]}>{(route) => page(route())}</Each></View>
        </View>
      </If>
      <NewJobPanel open={sheet() === "new"} onClose={() => sheet.set(null)} onUpdate={() => open({ name: "updates" })} onJob={(job) => { open({ name: "job", job }); }} />
      <AccountPanel open={sheet() === "account"} connectors={connectors} apps={apps} onOpen={(name) => open({ name })} onClose={() => sheet.set(null)} />
      <ServicePanel state={connectors} onAsk={beside().name === "updates" && canInvite() ? () => nav.push({ name: "invite" }) : undefined} />
      <SlackTrouble visit={apps.visit} onAsk={() => nav.push({ name: "admin" })} onLater={() => null} />
    </View>
  );
}

/** What the sidebar marks as open. */
const sideOf = (route: Route) => route.name === "job" ? route.job.id : route.name;

function App() {
  void restoreSession();
  /** Signed in, and in a team as far as the app knows. */
  const inside = () => Boolean(token()) && me()?.orgId !== null;
  return (
    <View class="flex-1 bg-background">
      <If when={token() !== undefined && !inside()}>
        <NavStack state={createNavStack([0])} class="flex-1">
          {() => (
            // The first page is blue on a phone.
            <NavPage headerVisible={false} statusBar={{ foreground: colorScheme() === "light" && (token() || wide()) ? "dark" : "light" }}>
              <If when={token()} else={<SignIn />}><NoTeam /></If>
            </NavPage>
          )}
        </NavStack>
      </If>
      <If when={inside()}><Each of={[moves()]}>{() => <Shell />}</Each></If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Waka" defaultSize={{ width: 1280, height: 800 }} minSize={{ width: 390, height: 600 }} restoreBounds titleBar={{ style: "hidden", height: 44 }}>
    {App}
  </Window>
));
