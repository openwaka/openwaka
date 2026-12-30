import { mount, signal, Storage, View } from "nsh";
import { Window } from "nsh/desktop";
import { Toaster } from "nsh-ui";

import "./assets/fonts/Inter-Bold.woff2";
import "./assets/fonts/Inter-Medium.woff2";
import "./assets/fonts/Inter-Regular.woff2";
import "./assets/fonts/Inter-SemiBold.woff2";

import { ActivityPage, createActivity } from "./src/activity";
import { createChatApps } from "./src/chat-apps";
import { createConnectors, ServicePanel } from "./src/connectors";
import { createGoals, GoalsPage } from "./src/goals";
import { createJobs } from "./src/jobs";
import { isAdmin, restoreSession } from "./src/session";
import { createTasks, TasksPage } from "./src/tasks";
import { wide } from "./src/ui";

/**
 * One of the pages that the app does not lead to yet, for `pages.test.tsx`: the one that the storage names, beside an empty
 * sidebar in a wide window. What a page asks the app to open goes to the storage. It goes away once `App.tsx` has the pages.
 */
function Pages(props: { name: string }) {
  const jobs = createJobs();
  const connectors = createConnectors();
  const apps = createChatApps();
  const tasks = createTasks(() => void jobs.load());
  const activity = createActivity();
  void apps.load();
  void connectors.load();
  const inSlack = () => Boolean(apps.slack()?.connected);
  const opens = (what: string) => (id: string | null = null) => void Storage.setItem("opened", id ? `${what} ${id}` : what);
  const back = () => wide() ? null : { label: "Waka", onPress: opens("home") };
  return (
    <View class="flex-1 flex-row bg-background">
      <If when={wide()}><View class="w-[248px] border-r border-border bg-sidebar" /></If>
      <View class="flex-1">
        <If when={props.name === "tasks"}>
          <TasksPage back={back()} tasks={tasks} jobs={jobs} connectors={connectors} inSlack={inSlack()} canPost={inSlack() && isAdmin()} onOpenTask={opens("task")} onTemplates={opens("updates")} />
        </If>
        <If when={props.name === "activity"}>
          <ActivityPage back={back()} activity={activity} jobs={jobs} tasks={tasks} connectors={connectors} onOpenChat={opens("chat")} onOpenTask={opens("task")} onChatApps={opens("apps")} />
        </If>
        <If when={props.name === "goals"}><GoalsPage back={back()} goals={createGoals()} /></If>
      </View>
      <ServicePanel state={connectors} />
    </View>
  );
}

function Harness() {
  const name = signal<string | null>(null);
  void restoreSession().then(() => Storage.getItem("page")).then(name.set);
  return <View class="flex-1 bg-background"><If when={name()}>{(page) => <Pages name={page()} />}</If><Toaster /></View>;
}

mount(() => <Window id="main" title="Waka" defaultSize={{ width: 1280, height: 800 }} titleBar={{ style: "hidden", height: 44 }}>{Harness}</Window>);
