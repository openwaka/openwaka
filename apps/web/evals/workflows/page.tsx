import "../../instrumentation-client";
import { createRoot } from "react-dom/client";
import { BatchApprovalChoices } from "../../components/chat-approval-choices";
import { webBatchCard } from "@waka/protocol/batch-selection";
import { ChatView } from "../../components/chat-view";
import { SetupView } from "../../components/setup-view";
import { DocReader } from "../../components/doc-reader";
import { LocaleProvider } from "../../lib/i18n";
import { OrgDataScope } from "../../lib/org-data";
import { analyticsClient } from "../../lib/analytics/client";

const root = createRoot(document.getElementById("root")!);
const reader = document.documentElement.dataset.publicDocs ? location.pathname.split("/").at(-1) : undefined;
const surface = {
  org: "",
  render(org: string, setup: boolean) {
    surface.org = org;
    root.render(<LocaleProvider initialLocale="en">
      {reader ? <DocReader docId={reader} publicDocs publicOrigin={location.origin} /> :
        <OrgDataScope scope={org}>
          {setup && <aside><SetupView /></aside>}
          <main><ChatView chatApps={[]} /></main>
        </OrgDataScope>}
    </LocaleProvider>);
  },
  showBatch(body: string) {
    const card = webBatchCard(body);
    if (!card) throw new Error("Invalid approval prompt");
    root.render(<BatchApprovalChoices key={card.id} card={card} disabled={false}
      onSelect={option => Object.assign(window, { choice: option.batch })} />);
  },
  async ready() {
    if (reader) return;
    // PostHog drops automated browser events by default. Use its documented local E2E setting.
    const client = await analyticsClient();
    client?.set_config({ opt_out_useragent_filter: true });
    return !!client;
  },
  async drain() {
    if (reader) return;
    const client = await analyticsClient();
    await client?.shutdown();
  },
};
Object.assign(window, { surface });
