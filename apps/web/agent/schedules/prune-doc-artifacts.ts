import { pruneActivityItems, pruneDocArtifacts, pruneDocData } from "@waka/db";
import { defineSchedule } from "eve/schedules";

import { syncAllSites } from "../../lib/api/sites";
import { pruneDocDomains } from "../../lib/api/doc-domain-cleanup";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { pruneBrowserSignIns } from "../../lib/browser-sign-in";
import { pruneQuietTasks } from "../../lib/quiet-tasks";
import { pruneTaskSummaries } from "../../lib/task-summaries";
import { pruneEarlyAccessApplications } from "../../lib/auth/early-access";
import { pruneExpiredSlackThreadCache } from "../lib/slack-thread-cache";

export default defineSchedule({
  cron: "0 3 * * *",
  timezone: "UTC",
  async run() {
    // First, so a failing Doc step cannot keep a sign-in past the 30 days people are promised.
    console.info("Pruned browser sign-ins", { removed: await pruneBrowserSignIns() });
    console.info("Pruned early access applications", { removed: await pruneEarlyAccessApplications() });
    console.info("Pruned Activity history", { removed: await pruneActivityItems().catch(() => 0) });
    const domains = await pruneDocDomains().catch(() => 0);
    if (domains) console.info("Removed Doc domains", { removed: domains });
    await syncAllSites();
    const erased = await pruneDocData();
    const { removed } = await pruneDocArtifacts(workspaceBlobStore());
    const prunedSlackThreads = await pruneExpiredSlackThreadCache().catch(() => 0);
    await pruneQuietTasks().catch(() => console.warn("Could not prune questions about quiet tasks"));
    await pruneTaskSummaries().catch(() => console.warn("Could not prune scheduled task summaries"));
    console.info("Pruned Doc artifacts", { removed });
    if (erased > 0) {
      console.info("Erased expired live Doc data", { erased });
    }
    if (prunedSlackThreads > 0) {
      console.info("Pruned Slack thread cache", { removed: prunedSlackThreads });
    }
  },
});
