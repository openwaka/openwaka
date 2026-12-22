import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, id } from "../user-cases/fixture";
import { task } from "../user-cases/schedules";
import { bounded, until } from "../slack/observe";
import { record } from "../slack/assertions";
import { bash, send, download } from "./files";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "A delivered Web report appears once with its filename in run history.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const { dispatchDueReminders } = await import("../../agent/lib/scheduled-run");
      const { settleWebScheduledRun } = await import("../../agent/lib/web-scheduled");
      const actor = await f.member(), web = await f.web(actor);
      const detail = async (reminderId: string) => {
        const r = await api(web, "reminders/[reminderId]", "GET", undefined, { reminderId });
        if (!r.ok) throw new Error("History " + r.status);
        return (await r.json()).reminder.runs as { status: string; files: string[]; messages: string[] }[];
      };
      const due = async (title: string) => {
        const job = await task(f, actor, "personal", "task", "web", title, "Report " + f.key);
        const at = new Date((Math.floor(Date.now() / 60000) - 1) * 60000).toISOString();
        await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', at, job.id);
        return job;
      };
      const lock = await f.setup.pool.connect();
      try {
        await bounded(lock.query("SELECT pg_advisory_lock(hashtext('eval-reminders'))"), "schedule lock", f.signal);
        const report = await due("Inventory"), value = id(), filename = "report.csv";
        const steps = [bash("mkdir -p outputs && printf " + value + " > outputs/report.csv"), send("outputs/report.csv")];
        f.script = (_, i) => steps[i] ?? "Inventory complete";
        const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), "dispatch Web report", f.signal);
        if (sessionIds.length !== 1) throw new Error("Expected one scheduled session");
        const session = f.t.target.attach(sessionIds[0]);
        const turn = await bounded(session.nextTurn(), "scheduled reply", f.signal);
        const files = turn.toolCalls.filter(c => c.name === "send_file" && c.status === "completed");
        const output = record(files[0]?.output);
        f.check(turn.status === "completed" && files.length === 1 && output.filename === filename, "single real file send");
        const [segment] = await until("assistant segment settlement", async () => {
          const rows = await f.sql(`SELECT m.id,m.parts,m.status,o.id AS occurrence FROM reminder_occurrence o JOIN message m
            ON m."turnId"=o."messageId" WHERE o."reminderId"=$1 AND m.role='assistant' AND m.status <> 'unknown'`, report.id);
          return rows.length ? rows : null;
        }, f.signal);
        f.check(segment.status === "done" && session.events.filter(e => e.type === "delivery.admitted" &&
          e.data.principal?.issuer === "scheduled:" + segment.occurrence && e.data.principal.id === actor.userId).length === 1, "scheduled identity and settlement");
        const url = String(output.url);
        const history = await detail(report.id);
        const delivered = (await web.history()).messages.filter(m => contains(m.parts, url));
        f.check(delivered.length === 1 && delivered[0].id === segment.id && history.length === 1 &&
          history[0].status === "delivered" && history[0].messages.join("").split(url).length === 2, "one history link and delivery");
        f.check(await (await download(web, url)).text(), "recipient retrieves exact report", value);
        f.check(history[0].files, "web.history-delivered-filenames", [filename]);
        const failed = await due("Failed append");
        let attempts = 0;
        await dispatchDueReminders(async job => {
          await settleWebScheduledRun(job.auth, null, "Report " + url, async () => { attempts++; throw new Error("Append unavailable"); });
        }, undefined, { reminderIds: [failed.id] });
        const [failure] = await detail(failed.id);
        f.check(attempts > 0 && failure.status === "failed" && !failure.files.length && !failure.messages.length, "failed append has no delivery metadata");
      } finally {
        try { await lock.query("SELECT pg_advisory_unlock(hashtext('eval-reminders'))"); } finally { lock.release(); }
      }
      // Inject populated parts at the history boundary so redaction cannot pass on an empty payload.
      const { db, tables } = await import("@waka/db");
      for (const type of ["group", "p2p"]) {
        const job = await task(f, actor, type === "group" ? "org" : "personal", "task", "slack");
        await f.sql('UPDATE chat SET "chatType"=$1 WHERE id=$2', type, job.chatId);
        const turnId = id(), row = { organizationId: actor.orgId, chatId: job.chatId, turnId };
        await db.insert(tables.message).values({ ...row, id: turnId, role: "user", parts: [] });
        await db.insert(tables.message).values({ ...row, id: id(), role: "assistant", status: "done", parts: [
          { type: "tool-post_message", toolCallId: id(), state: "output-available", input: { text: "Hidden" }, output: { ok: true } },
          { type: "tool-send_file", toolCallId: id(), state: "output-available", input: {}, output: { filename: "private.csv" } },
        ] as never });
        const at = new Date();
        await db.insert(tables.reminderOccurrence).values({ reminderId: job.id, scheduledAt: at, executedAt: at, status: "executed", messageId: turnId });
        const [run] = await detail(job.id);
        f.check(run.status === "delivered" && !run.files.length && !run.messages.length, "Slack " + type + " status and redaction");
      }
    });
  },
});
