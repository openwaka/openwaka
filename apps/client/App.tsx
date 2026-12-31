import { cleanup, colorScheme, computed, effect, keymap, mount, Notifications, platform, signal, Storage, untracked, View, wakeCount, type JSX } from "nsh";
import { createNavStack, NavPage, NavStack } from "nsh/base";
import { Menu, titleBar, Window } from "nsh/desktop";
import { t } from "nsh/i18n";
import { setTranslator } from "nsh-ui";

import "./assets/fonts/Inter-Bold.woff2";
import "./assets/fonts/Inter-Medium.woff2";
import "./assets/fonts/Inter-Regular.woff2";
import "./assets/fonts/Inter-SemiBold.woff2";

import type { Job, JobList } from "../../packages/protocol/src/api";
import { newsOf } from "../../packages/protocol/src/news";
import { AccountPage, AccountPanel } from "./src/account";
import { ActivityPage, createActivity } from "./src/activity";
import { ChatAppsPage, createChatApps } from "./src/chat-apps";
import { createChat, type Kept } from "./src/chat";
import { sidebarWidth } from "./src/chat-parts";
import { ComputerPage, hideWindow, NotifyPanel, showWindow, startOnComputer, stays, UpdateBar } from "./src/computer";
import { ConfirmDialog, report } from "./src/confirm";
import { createConnectors, ServicePanel } from "./src/connectors";
import { DocPage, DocsPage, forgetDocs, type Doc } from "./src/docs";
import { createNewChat, keepDraft, type Drafts } from "./src/drafts";
import { createGoals, GoalsPage } from "./src/goals";
import { Home, NewJobPanel } from "./src/home";
import { AskPage, JobPage } from "./src/job";
import { RenamePanel, type JobActions } from "./src/job-menu";
import { createJobs, newsText, type OpenJob } from "./src/jobs";
import { Mark } from "./src/mark";
import { MembersPage } from "./src/members";
import { Notes } from "./src/notes";
import { tell } from "./src/notify";
import { OfferSheet } from "./src/page-parts";
import { createPeople, InvitePage, TeamPage } from "./src/people";
import { hearFromServer } from "./src/push";
import { createRequests } from "./src/requests";
import { createRoom } from "./src/room";
import { forgetShared } from "./src/saving";
import { SearchPanel } from "./src/search";
import { isAdmin, me, moves, online, openLink, restoreSession, saveDefaults, signedOut, token, webPage, whileOpen } from "./src/session";
import { createSetup, FirstUpdateRow, SetupPage } from "./src/setup";
import { Sidebar, type SettingsPlace } from "./src/sidebar";
import { NoTeam, Offline, SignIn } from "./src/sign-in";
import { SkillsPage } from "./src/skills";
import { AskAdmin, SlackTrouble } from "./src/slack";
import { createTasks, TasksPage } from "./src/tasks";
import { ToolsPage } from "./src/tools";
import { Cta, NoInternet, barred, buttonsOverPage, TOP, topSpace, updateReady, wide, type Back } from "./src/ui";
import { PickPage, UpdatePage, type FirstUpdate } from "./src/updates";
import { createVisit, FilesPage, folderName, forgetTold, PicturePage, type OpenPicture, type Visit } from "./src/workspace-files";
import { keepWritten, wrote } from "./src/written";

type Route =
  | { name: "home" | "chat" | "activity" | "goals" | "tasks" | "team" | "tools" | "apps" | "docs" | "skills" | "account" | "computer" | "setup" | "admin" }
  | { name: "job"; job: OpenJob }
  | { name: "doc"; doc: Doc }
  /** Each open folder is a page over the one that it is in. All pages of a visit share what they have read. */
  | { name: "files"; visit?: Visit; folder?: string }
  | { name: "picture"; visit: Visit; picture: OpenPicture }
  /** `first` greets a new member, who has nowhere to go back to. */
  | { name: "updates"; first?: boolean }
  | { name: "update"; update: FirstUpdate }
  /** `begins` follows the member's first report. */
  | { name: "invite"; begins?: boolean };

const HOME: Route = { name: "home" };
const ASK: Route = { name: "chat" };

/** Which team a member has been greeted in. */
const welcomed = (orgId: string) => `welcomed:${orgId}`;

/** The signed-in app. A phone shows one page over another, from its home page on. A wide window has the sidebar beside the open page. */
function Shell() {
  const kept: Kept = new Map();
  const drafts: Drafts = new Map();
  const jobs = createJobs();
  const begins = createNewChat(kept, drafts, (id) => jobs.find(id) !== null);
  const connectors = createConnectors();
  const apps = createChatApps();
  const people = createPeople(() => Boolean(apps.slack()?.connected));
  const setup = createSetup(apps, connectors, people);
  const tasks = createTasks(jobs.taskChanged);
  const activity = createActivity();
  const goals = createGoals();
  /** How much waits for the member on a page. */
  const counts = () => ({ activity: activity.count(), goals: goals.list()?.filter(({ mine, state }) => mine && state === "waiting").length ?? 0 });
  const requests = createRequests(() => void jobs.load());
  const room = createRoom(createChat(null, kept, () => void jobs.load()), requests);
  keepDraft(room, kept, drafts);
  keepWritten(kept, drafts);
  const nav = createNavStack<Route>([HOME]);
  cleanup(forgetDocs);
  // The app may have been closed before it could.
  void forgetShared();
  cleanup(() => void forgetShared());
  cleanup(forgetTold);
  const sheet = signal<"new" | "account" | "search" | null>(null);
  void apps.load();
  void connectors.load();
  void saveDefaults().catch(() => null);
  effect(() => { if (apps.slack()?.connected && isAdmin()) untracked(() => void people.load()); });

  /** Opens a page from the home page. */
  const open = (route: Route) => wide() ? nav.setRoutes([HOME, route]) : nav.push(route);
  function newChat() {
    const job = begins.open();
    sheet.set(null);
    if (wide()) nav.setRoutes([HOME, { name: "job", job }]);
    else if (sideOf(beside()) !== job.id) nav.routes().length === 1 ? nav.push({ name: "job", job }) : nav.setRoutes([HOME, { name: "job", job }]);
  }
  /** Whatever a phone's home page leads to stands beside the sidebar of a wide window, in place of what was there. */
  const go = (route: Route) => {
    sheet.set(null);
    // The page may hold what the member was writing.
    if (route !== beside() && (route.name !== "job" || sideOf(beside()) !== route.job.id)) nav.setRoutes(route === ASK && wide() ? [HOME] : [HOME, route]);
  };
  const settings = (name: SettingsPlace = platform.desktop ? "computer" : "account") => go({ name });
  const search = () => sheet.set("search");
  const closeWindow = () => stays() ? hideWindow() : Window.get("main")?.close();
  /** The member's main chat, and the conversations under it in the order of the sidebar, by the digit that opens each. */
  const goTo = (digit: number) => { const job = jobs.all()[digit - 2]; if (digit === 1) go(ASK); else if (job) go({ name: "job", job }); };
  /** One string, so that the menu is not made again each time the list is read. */
  const numbered = computed(() => JSON.stringify([t("nav.chat"), ...jobs.all().slice(0, 8).map(({ title }) => title.length > 48 ? `${title.slice(0, 47)}…` : title)]));
  if (platform.desktop) {
    keymap.bind("mod+n", newChat);
    keymap.bind("mod+k", search);
    keymap.bind("mod+,", () => settings());
    // On a Mac the Window menu has them.
    if (platform.os !== "macos") for (let at = 1; at <= 9; at++) keymap.bind(`mod+${at}`, () => goTo(at));
  }
  if (platform.os === "macos") {
    effect(() => Menu.setApplicationMenu([
      { label: "Setall", submenu: [
        { role: "about" }, { type: "separator" }, { label: t("nav.settings"), shortcut: "mod+,", onSelect: () => { showWindow(); settings(); } }, { type: "separator" },
        { role: "hide" }, { role: "hideOthers" }, { role: "showAll" }, { type: "separator" }, { role: "quit" },
      ] },
      { label: t("menu.file"), submenu: [
        { label: t("chat.new"), shortcut: "mod+n", onSelect: () => { showWindow(); newChat(); } }, { label: t("menu.search"), shortcut: "mod+k", onSelect: () => { showWindow(); search(); } },
        { type: "separator" }, { label: t("common.close"), shortcut: "mod+w", onSelect: closeWindow },
      ] },
      { label: t("menu.edit"), submenu: [{ role: "undo" }, { role: "redo" }, { type: "separator" }, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" }] },
      { label: t("menu.window"), submenu: [
        { role: "minimize" }, { role: "zoom" }, { role: "toggleFullScreen" }, { type: "separator" },
        ...(JSON.parse(numbered()) as string[]).map((label, at) => ({ label, shortcut: `mod+${at + 1}`, onSelect: () => { showWindow(); goTo(at + 1); } })),
      ] },
    ]));
    cleanup(() => Menu.setApplicationMenu(null));
  }
  /** Leaves everything for the home page, or in a wide window for what stands beside it. */
  const home = () => nav.popToRoot();
  /** The page beside the home page. */
  const beside = () => nav.routes().length === 1 ? ASK : nav.routes().at(-1)!;
  /** Where the member was before they opened the settings, for the way back. */
  let outside = nav.routes();
  effect(() => { const routes = nav.routes(); if (!inSettings(routes.at(-1)!)) outside = routes; });
  const deep = () => nav.routes().length > (wide() ? 2 : 1);
  const back = (label = t("home.title")): Back | null => deep() ? { label, onPress: () => nav.pop() } : null;
  /** What the sidebar marks. A new chat is in no list until its first message has made it. */
  const marked = () => { const route = beside(); return route.name === "job" && route.job.start && !jobs.find(route.job.id) ? "new" : sideOf(route); };
  const pop = () => deep() ? () => nav.pop() : undefined;
  const ask = (text: string) => { nav.setRoutes([HOME, ASK]); room.write(text); };
  room.bindReader((doc) => nav.push({ name: "doc", doc }));
  // The member may have done a step on the page they come from, or outside the app.
  effect(() => { beside(); wakeCount(); untracked(() => { void setup.load(); if (me()?.activity) void activity.load(); }); });
  // The page of the goals reads them itself.
  const hasGoals = computed(() => Boolean(me()?.goals));
  effect(() => { if (hasGoals() && beside().name !== "goals") whileOpen(60_000, () => void goals.load()); });

  const inSlack = () => Boolean(apps.slack()?.connected);
  const canPost = () => inSlack() && isAdmin();
  const canInvite = () => canPost() && people.at("new").length > 0;

  /** A new member starts with something to see every morning, before Setall introduces itself. The app asks once in each team. */
  const greets = signal(false);
  /** They have not chosen that yet. The sidebar may have led them away from the choice. */
  const choosing = signal(false);
  let asked = false;
  effect(() => {
    const team = me()?.orgId;
    if (asked || !team || !(jobs.list() || jobs.failed()) || !(room.chat.loaded() || room.chat.failed())) return;
    asked = true;
    const fresh = jobs.list()?.mine.length === 0 && room.chat.loaded() && room.chat.untouched();
    void (fresh ? Storage.getItem(welcomed(team)) : Promise.resolve("1")).then((seen) => {
      if (seen) return greets.set(true);
      // nsh on iOS takes back a page that is pushed before the first one has appeared.
      setTimeout(() => {
        if (nav.routes().length === 1) { choosing.set(true); nav.push({ name: "updates", first: true }); }
        greets.set(true);
      }, 300);
    });
  });
  const settle = () => { choosing.set(false); const team = me()?.orgId; if (team) void Storage.setItem(welcomed(team), "1"); };

  // What waits for the member, or is new to them, reaches them while they look elsewhere. What went to a chat app has its notification there.
  tell(() => jobs.list() && jobs.list()!.mine.filter(({ state }) => state === "asks" || state === "ready" || state === "failed")
    .map((job) => ({ id: job.id, ...newsText(job), mark: `${job.state} ${job.at}` })));
  tell(() => {
    const { chat } = room;
    if (!chat.loaded()) return null;
    const last = chat.items().at(-1);
    if (chat.sending() || last?.role !== "assistant") return [];
    // Windows itself writes the app's name over a notification.
    const [title, body] = platform.os === "windows" ? [t("job.ready"), ""] : ["Setall", t("job.ready")];
    return [{ id: "chat", title, body, ...newsOf(last.text, title), mark: last.id }];
  });
  /** The conversation whose notification the member pressed, and the jobs that the app knew then. */
  const called = signal<{ id: string; seen: JobList | null } | null>(null);
  function call(id: string) {
    called.set({ id, seen: jobs.heard() });
    if (id === "chat") void room.chat.refresh();
    else if (!jobs.find(id)) void jobs.load();
  }
  effect(() => {
    const press = called();
    const job = press && jobs.find(press.id);
    // A phone may not have heard of a new job yet. The next list says.
    if (!press || press.id !== "chat" && !job && jobs.heard() === press.seen) return;
    untracked(() => {
      called.set(null);
      sheet.set(null);
      if (press.id === "chat") nav.setRoutes([HOME, ASK]);
      // Its page may hold what the member was writing.
      else if (job && sideOf(beside()) !== press.id) nav.setRoutes([HOME, { name: "job", job }]);
    });
  });
  if (platform.desktop) cleanup(Notifications.on("press", ({ id }) => { showWindow(); call(id); }));

  /** Opens a scheduled task natively inside the app when listed in jobs, falling back to its web console page. */
  async function openTask(taskId: string) {
    let found = jobs.ofTask(taskId);
    if (!found) {
      await Promise.all([jobs.load(), jobs.loadArchived()]);
      // Only a task that nobody has talked about yet opens by itself. Otherwise the member would write past their conversation.
      found = jobs.ofTask(taskId) ?? await jobs.read(taskId);
    }
    if (found) return open({ name: "job", job: found });
    openLink(webPage(`/reminders/${taskId}`));
  }

  /** Colleagues come after a first report, as long as none of them has heard from Setall. */
  const next = () => canInvite() && !people.at("invited").length && !people.at("joined").length ? nav.setRoutes([HOME, { name: "invite", begins: true }]) : home();

  /** Deletes a conversation from a list, once the member has said yes. */
  async function remove(job: Job) {
    if (!await jobs.remove(job, Boolean(job.from))) {
      const failed = jobs.unsaved();
      if (failed?.id === job.id) report(failed.text);
      return;
    }
    kept.delete(job.id);
    drafts.delete(job.id);
    wrote();
    if (sideOf(beside()) === job.id) home();
  }
  const renaming = signal<Job | null>(null);
  const acts: JobActions = {
    pin: jobs.pin, unarchive: jobs.unarchive, rename: (job) => renaming.set(job), remove: (job) => void remove(job),
    // Its page goes with it.
    archive: (job) => { if (sideOf(beside()) === job.id) home(); void jobs.archive(job); },
  };

  const page = (route: Route): JSX.Element => {
    switch (route.name) {
      case "home": return (
        <Home
          room={room} jobs={jobs} apps={apps} people={people} setup={setup}
          onOpen={(name) => open(name === "chat" ? ASK : { name })}
          onJob={(job) => open({ name: "job", job })}
          acts={acts}
          onNew={() => sheet.set("new")}
          onAccount={() => sheet.set("account")}
        />
      );
      case "chat": return <AskPage room={room} greets={greets()} tools={connectors.mine().map(({ service }) => service)} setup={setup} onBack={pop()} onTools={() => wide() ? go({ name: "tools" }) : nav.push({ name: "tools" })} onInvite={() => nav.push({ name: setup.fresh() ? "invite" : "team" })} onOpenTask={(taskId) => void openTask(taskId)} onSkills={() => go({ name: "skills" })} onNew={newChat} />;
      case "activity": return (
        <ActivityPage
          back={back()} activity={activity} jobs={jobs} tasks={tasks} connectors={connectors}
          onOpenChat={(id) => { if (id) void openTask(id); else open(ASK); }} onOpenTask={(taskId) => void openTask(taskId)} onChatApps={() => nav.push({ name: "apps" })}
        />
      );
      case "goals": return <GoalsPage back={back()} goals={goals} />;
      case "tasks": return <TasksPage back={back()} tasks={tasks} jobs={jobs} connectors={connectors} inSlack={inSlack()} canPost={canPost()} onOpenTask={(taskId) => void openTask(taskId)} onTemplates={() => nav.push({ name: "updates" })} />;
      case "skills": return <SkillsPage back={back()} onAsk={ask} />;
      case "account": return <AccountPage back={back()} />;
      case "setup": return <SetupPage back={back()} setup={setup} onApps={() => go({ name: "apps" })} onTools={() => go({ name: "tools" })} onInvite={() => nav.push({ name: setup.fresh() ? "invite" : "team" })} onDone={home} />;
      case "job": return <JobPage job={route.job} jobs={jobs} acts={acts} requests={requests} kept={kept} drafts={drafts} inSlack={inSlack()} canPost={canPost()} chatIn={apps.chatIn} onBack={pop()} onAsk={() => { void room.chat.refresh(); open(ASK); }} onDoc={(doc) => nav.push({ name: "doc", doc })} onOpenTask={(taskId) => void openTask(taskId)} onSkills={() => go({ name: "skills" })} onNew={newChat} onGone={home} />;
      case "doc": return <DocPage doc={route.doc} back={back(wide() && nav.routes().at(-2)?.name === "docs" ? t("docs.title") : t("common.back")) ?? { label: t("common.back"), onPress: home }} onAsk={() => ask(t("docs.about", { title: route.doc.title }))} />;
      case "docs": return <DocsPage back={back()} onOpen={(doc) => nav.push({ name: "doc", doc })} />;
      case "files": {
        const visit = route.visit ??= createVisit();
        const above = route.folder?.split("/").slice(0, -1).join("/");
        return (
          <FilesPage
            visit={visit} folder={route.folder ?? ""}
            back={back(above === undefined ? undefined : folderName(above))}
            onOpen={(folder) => nav.push({ name: "files", visit, folder })}
            onUp={(folder) => nav.setRoutes(nav.routes().slice(0, nav.routes().findIndex((at) => at.name === "files" && (at.folder ?? "") === folder) + 1))}
            onPicture={(picture) => nav.push({ name: "picture", visit, picture })}
          />
        );
      }
      case "picture": return <PicturePage visit={route.visit} picture={route.picture} back={back(folderName(route.picture.folder)) ?? { label: t("common.back"), onPress: home }} />;
      case "tools": return <ToolsPage state={connectors} onBack={pop()} onAsk={ask} jobs={jobs} onJob={(job) => open({ name: "job", job })} banner={choosing() ? <FirstUpdateRow tools={connectors.mine().filter(({ accounts }) => accounts.active).length} onPress={() => nav.setRoutes([HOME, { name: "updates", first: true }])} /> : undefined} />;
      case "apps": return <ChatAppsPage back={back()} apps={apps} />;
      case "computer": return <ComputerPage back={back()} />;
      case "team": return wide() ? <MembersPage back={back()} people={people} /> : <TeamPage back={back()} people={people} onInvite={() => nav.push({ name: "invite" })} />;
      case "admin": return <AskAdmin back={back(t("common.back")) ?? { label: t("common.back"), onPress: home }} visit={apps.visit} onSetUp={home} />;
      case "invite": return wide() && !route.begins ? <MembersPage back={back()} people={people} inviting /> : <InvitePage back={route.begins ? null : back()} people={people} begins={route.begins} onDone={() => wide() && !route.begins && deep() ? nav.pop() : home()} />;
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
          update={route.update} jobs={jobs} kept={kept} inSlack={inSlack()}
          onTalk={() => nav.setRoutes([HOME, { name: "job", job: route.update.job }])}
          onNext={next}
          onAnother={() => nav.setRoutes([HOME, { name: "updates" }])}
          onLeave={home}
        />
      );
    }
  };

  /** Nothing has been read yet, and nothing can be. */
  const stranded = () => !online() && jobs.failed() && !jobs.list();
  const again = () => Promise.all([jobs.load(), room.chat.refresh()]);
  /** The first report and the invitations after it come first. */
  const settled = () => greets() && !stranded() && !["updates", "update", "invite"].includes(beside().name);
  hearFromServer({
    // On the home page, once Setall does something for them.
    ready: () => settled() && nav.routes().length === 1 && !sheet() && Boolean(jobs.list()?.mine.length),
    // A phone shows nothing beside its home page.
    open: () => wide() || nav.routes().length > 1 ? sideOf(beside()) : null,
    onPress: call,
  });

  return (
    <View class="flex-1">
      <If when={updateReady()}><UpdateBar /></If>
      <If
        when={stranded()}
        else={
          <If
            when={wide()}
            else={
              <NavStack state={nav} class="flex-1">
                {(route) => <NavPage headerVisible={false} statusBar={{ foreground: colorScheme() === "light" ? "dark" : "light" }}>{page(route)}</NavPage>}
              </NavStack>
            }
          >
            <View class="flex-1 flex-row bg-background">
              <View class="border-r border-border" style={{ width: sidebarWidth() }}>
                <Sidebar
                  room={room} jobs={jobs} setup={setup} counts={counts()} at={marked()} settings={inSettings(beside())}
                  onOpen={(name) => name === "chat" && beside() === ASK ? room.follow() : go(name === "chat" ? ASK : { name })}
                  onSettings={settings} onBack={() => nav.setRoutes([...outside])} onJob={(job) => go({ name: "job", job })} onNew={newChat} onSearch={search} acts={acts} onSetup={() => go({ name: "setup" })}
                />
              </View>
              <View class="flex-1">
                {/* The buttons of Windows stand at the right, over the page. It begins under them, so that nothing scrolls behind them. A conversation's bar has them at its end. */}
                <If when={buttonsOverPage() && !barred()}><View testID="under-buttons" desktop={{ windowDrag: true }} style={{ height: titleBar().height }} /></If>
                <Each of={[beside()]}>{(route) => page(route())}</Each>
              </View>
            </View>
          </If>
        }
      >
        <If
          when={platform.desktop}
          else={
            <View class="flex-1 items-center justify-center gap-5 bg-background px-6">
              <Mark size={72} mood="paused" />
              <NoInternet><Cta class="px-8" label={t("common.retry")} onPress={() => void again()} /></NoInternet>
            </View>
          }
        >
          <Offline onRetry={again} />
        </If>
      </If>
      <NewJobPanel open={sheet() === "new"} left={begins.left} onClose={() => sheet.set(null)} onUpdate={() => open({ name: "updates" })} onJob={(job) => { open({ name: "job", job }); }} />
      <SearchPanel open={sheet() === "search"} jobs={jobs} onJob={(job) => go({ name: "job", job })} onOpen={(name) => go(name === "chat" ? ASK : { name })} onNew={newChat} onUpdates={() => go({ name: "updates" })} onSettings={() => settings()} onClose={() => sheet.set(null)} />
      <AccountPanel open={sheet() === "account"} connectors={connectors} apps={apps} counts={counts()} onOpen={(name) => open({ name })} onClose={() => sheet.set(null)} />
      <ServicePanel state={connectors} onAsk={beside().name === "updates" && canInvite() ? () => nav.push({ name: "invite" }) : undefined} />
      <SlackTrouble visit={apps.visit} onAsk={() => nav.push({ name: "admin" })} onLater={() => null} />
      <RenamePanel job={renaming()} onSave={(job, title) => void jobs.rename(job, title)} onClose={() => renaming.set(null)} />
      <NotifyPanel ready={settled()} />
    </View>
  );
}

/** The words that the component library says itself, in the member's language. */
const WORDS: Record<string, () => string> = {
  loading: () => t("common.loading"), close: () => t("common.close"), back: () => t("common.back"), cancel: () => t("common.cancel"),
  done: () => t("common.done"), search: () => t("tools.search"), clear: () => t("common.clear"), "select-all": () => t("common.select_all"),
  "no-items": () => t("common.no_results"), "show-password": () => t("common.show_password"),
};

/** What the sidebar marks as open: a conversation, or the page that a deeper one belongs to. */
const PARENT: Partial<Record<Route["name"], Route["name"]>> = { doc: "docs", picture: "files", updates: "tasks", update: "tasks", admin: "apps", invite: "team" };
const sideOf = (route: Route) => route.name === "job" ? route.job.id : PARENT[route.name] ?? route.name;
const inSettings = (route: Route) => route.name === "invite" ? !route.begins : ["team", "account", "computer"].includes(route.name);

function App() {
  void restoreSession();
  startOnComputer();
  effect(() => { t("common.language"); setTranslator((key) => WORDS[key]?.() ?? null); });
  /** Signed in, and in a team as far as the app knows. */
  const inside = () => Boolean(token()) && me()?.orgId !== null;
  // On a computer the notifications end with the session, and the window that says so may be closed.
  tell(() => token() === undefined ? null : signedOut() ? [{ id: "signed-out", title: t("signin.signed_out"), body: t("signin.signed_out_about"), mark: "" }] : []);
  if (platform.desktop) effect(() => { if (signedOut()) cleanup(Notifications.on("press", showWindow)); });
  return (
    <View class="flex-1 bg-background">
      <If when={token() !== undefined && !inside()}>
        <NavStack state={createNavStack([0])} class="flex-1">
          {() => (
            // The first page is dark in either look.
            <NavPage headerVisible={false} statusBar={{ foreground: colorScheme() === "light" && token() ? "dark" : "light" }}>
              <If when={token()} else={<SignIn />}><NoTeam /></If>
            </NavPage>
          )}
        </NavStack>
      </If>
      <If when={inside()}><Each of={[moves()]}>{() => <Shell />}</Each></If>
      <ConfirmDialog />
      <OfferSheet />
      <Notes />
      {/* The window has no title bar. What is above the first line of every page moves it. */}
      <If when={titleBar().height && !updateReady() && !barred()}><View desktop={{ windowDrag: true }} class="absolute inset-x-0 top-0" style={{ height: Math.min(titleBar().height, topSpace()) }} /></If>
    </View>
  );
}

mount(() => (
  <Window id="main" title="Setall" defaultSize={{ width: 1280, height: 800 }} minSize={{ width: 680, height: 520 }} restoreBounds titleBar={{ style: "hidden", height: TOP, ...(platform.os === "macos" && { controlsOffset: { x: 18, y: 17 } }) }} closeOnPress={!stays()} onClosePress={() => { if (stays()) hideWindow(); }}>
    {App}
  </Window>
));
