import { pruneDocArtifacts } from "@waka/db";
import { defineSchedule } from "eve/schedules";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { pruneExpiredTeamsState } from "../lib/teams-thread-cache";
import { pruneExpiredSlackThreadCache } from "../lib/slack-thread-cache";

export default defineSchedule({
  cron: "0 3 * * *",
  timezone: "UTC",
  async run() {
    const { removed } = await pruneDocArtifacts(workspaceBlobStore());
    await pruneExpiredTeamsState().catch(() => console.warn("Could not prune Teams cache"));
    const prunedSlackThreads = await pruneExpiredSlackThreadCache().catch(() => 0);
    console.info("Pruned Doc artifacts", { removed });
    if (prunedSlackThreads > 0) {
      console.info("Pruned Slack thread cache", { removed: prunedSlackThreads });
    }
  },
});
