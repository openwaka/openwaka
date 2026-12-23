import { pruneDocArtifacts, pruneDocData } from "@waka/db";
import { defineSchedule } from "eve/schedules";

import { pruneDocDomains } from "../../lib/api/doc-domain-cleanup";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { pruneBrowserSignIns } from "../../lib/browser-sign-in";
import { pruneExpiredSlackThreadCache } from "../lib/slack-thread-cache";

export default defineSchedule({
  cron: "0 3 * * *",
  timezone: "UTC",
  async run() {
    const domains = await pruneDocDomains().catch(() => 0);
    if (domains) console.info("Removed Doc domains", { removed: domains });
    const erased = await pruneDocData();
    const { removed } = await pruneDocArtifacts(workspaceBlobStore());
    const prunedSlackThreads = await pruneExpiredSlackThreadCache().catch(() => 0);
    console.info("Pruned Doc artifacts", { removed });
    if (erased > 0) {
      console.info("Erased expired live Doc data", { erased });
    }
    if (prunedSlackThreads > 0) {
      console.info("Pruned Slack thread cache", { removed: prunedSlackThreads });
    }
    console.info("Pruned browser sign-ins", { removed: await pruneBrowserSignIns() });
  },
});
