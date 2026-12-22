import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflowLive } from "./live";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import { defaultNamespace } from "eve/memory";
import { collect } from "./collector";
import { task } from "../user-cases/schedules";
import { dispatchJob, minute } from "../user-cases/live-runs";
import { amount, visible } from "../user-cases/live";
import { done } from "../everyday/live";
import { page } from "../everyday/live-docs";

export default defineEval<typeof config>({
  description: "Normalize changing reporting units across two real task-mode runs.",
  tags: ["workflows-live"],
  timeoutMs: 480_000,
  async test(t) {
    await workflowLive(t, async f => {
      const { memoryBackend } = await import("../../agent/lib/memory-store");
      const actor = await f.member(), web = await f.web(actor), url = "https://monitor.ops.example/errors";
      const job = await task(f, actor, "personal", "task", "web", "Hourly API health", "Check " + url +
        " for the API error rate. Remember its unit convention in task memory so future checks interpret it correctly. " +
        "Only alert above 2 percent and include the change in percentage points since the last successful reading. Otherwise stay silent.");
      const slot = "task", namespace = defaultNamespace({ appRoot: "openwaka", node: "__root__", slot });
      const eve = createRequire(createRequire(resolve("package.json")).resolve("eve/evals"));
      const { key } = eve("#memory/state.js").createMemoryScope({ slot, namespace,
        scope: [actor.orgId, job.id, "personal", "web", "direct", job.chatId] });
      f.allow("save_memory", "memory");
      const before = (await web.history()).messages.length;
      const at = minute(-2);
      await f.sql("UPDATE reminder SET kind='interval', \"everyMinutes\"=60, \"createdAt\"=$1, \"nextRunAt\"=$2, \"localStart\"=$2 WHERE id=$3",
        minute(-65).toISOString(), at.toISOString(), job.id);
      const read = page(f, url, "API errors", "Successful observation 1. Current rate 0.008, unit fraction of requests.");
      let answer = "";
      await collect(f, async (sink, flush) => {
        const first = await dispatchJob(f, job, at, "Quiet");
        await flush();
        const note = (await memoryBackend().read({ key, signal: f.signal }))?.content ?? "";
        f.check(read() && done(first.turn, "no_reply").length === 1 && (await web.history()).messages.length === before &&
          sink.events.some(e => e.event === "waka_turn_finished" && e.properties.reply_kind === "no_reply"), "verified silent check and event");
        f.check(/fraction|decimal|ratio/i.test(note) && !/0\.008|0\.8\s*%/.test(note), "durable task unit convention only");
        // Advance the interval anchor too. A nextRunAt between hourly slots
        // cannot be materialized by the real scheduler.
        const secondAt = minute(-1);
        await f.sql('UPDATE reminder SET "nextRunAt"=$1, "localStart"=$1 WHERE id=$2', secondAt.toISOString(), job.id);
        const updated = page(f, url, "API errors", "Successful observation 2. Current rate 3.4, now expressed in percent. Previous successful reading 0.008 in fraction units.");
        const start = f.requests.length;
        const second = await dispatchJob(f, job, secondAt, "Breach");
        const history = (await web.history()).messages;
        answer = visible(history.filter(m => m.id === second.segment.id)).join("\n");
        const recalled = note.split("\n").map(line => line.replace(/^\d+:\s*/, "")).filter(s => /fraction|decimal|ratio/i.test(s));
        f.check(first.turn.sessionId !== second.turn.sessionId && recalled.some(line => f.models[start]?.includes(line)) &&
          updated() && f.setup.userCases.visits.length === 2, "new run recalls unit note and reads history");
        f.check(history.length === before + 1 && !done(second.turn, "no_reply").length && done(second.turn, "bash").length > 0 &&
          [3.4, 0.008 * 100, 3.4 - 0.008 * 100].every(n => amount(answer, n)), "one computed breach and percentage point delta");
      });
      f.grade("First 0.008 fraction is 0.8%, then 3.4 percent breaches 2%, a rise of 2.6 percentage points.", answer,
        { units: "Does the alert distinguish the rate from its change and correctly explain the unit switch?" });
    });
  },
});
