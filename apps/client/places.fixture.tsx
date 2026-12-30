import { mount, signal, Storage, Text, View } from "nsh";
import { Window } from "nsh/desktop";
import { Toaster } from "nsh-ui";

import { createConnectors, ServicePanel } from "./src/connectors";
import { createJobs } from "./src/jobs";
import { restoreSession } from "./src/session";
import { SkillsPage } from "./src/skills";
import { ToolsPage } from "./src/tools";

/* One page on its own, for the tests of what the app's shell does not lead to yet. `page` in the storage says which. */
function Fixture() {
  const page = signal<string | null>(null);
  /** What the page would write to Waka or open. */
  const said = signal("");
  void restoreSession().then(() => Storage.getItem("page")).then(page.set);
  const connectors = createConnectors();
  const jobs = createJobs();
  return (
    <View class="flex-1 bg-background">
      <If when={page() === "skills"}><SkillsPage onAsk={said.set} /></If>
      <If when={page() === "tools"}>
        {(() => {
          void jobs.load();
          return <ToolsPage state={connectors} jobs={jobs} onJob={(job) => said.set(job.title)} banner={<Text>Setting up Waka</Text>} onAsk={said.set} />;
        })()}
      </If>
      <View testID="said"><Text>{said()}</Text></View>
      <ServicePanel state={connectors} />
      <Toaster />
    </View>
  );
}

mount(() => <Window id="main" title="Waka" defaultSize={{ width: 1280, height: 800 }}>{Fixture}</Window>);
