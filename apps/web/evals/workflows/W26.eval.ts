import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { api } from "../everyday/fixture";
import { task } from "../user-cases/schedules";
import { id } from "../user-cases/fixture";

export default defineEval<typeof config>({
  description: "Selected history exports a stable CSV window and email errors preserve Web delivery.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { mapApiReminderToDemo } = await import("../../lib/api/reminder-view-model");
      const { runHistoryCsv } = await import("../../lib/reminder-view-model");
      const { dispatchDueReminders } = await import("../../agent/lib/scheduled-run");
      const { settleWebScheduledRun } = await import("../../agent/lib/web-scheduled");
      const owner = await f.member(), web = await f.web(owner), job = await task(f, owner, "personal", "task");
      const formula = '=HYPERLINK("https://example.test","open")';
      const selected = id(), turn = id();
      await f.sql(`INSERT INTO message(id,"organizationId","chatId","turnId",role,"createdByUserId",parts,status)
        VALUES ($1,$2,$3,$1,'user',$4,'[]',NULL),($5,$2,$3,$1,'assistant',NULL,$6,'done')`,
        turn, owner.orgId, job.chatId, owner.userId, id(), JSON.stringify([
          { type: "tool-post_message", toolCallId: id(), state: "output-available", input: { text: formula }, output: { ok: true } },
        ]));
      await f.sql(`INSERT INTO reminder_occurrence(id,"reminderId","messageId","scheduledAt","createdAt","executedAt",status)
        SELECT CASE WHEN n=3 THEN $1 ELSE $1||'-'||n END,$2,CASE WHEN n=3 THEN $3 END,at,at,at,'executed'
        FROM (SELECT n,now()-(70-n)*interval '1 hour' AS at FROM generate_series(1,62) n) s`, selected, job.id, turn);
      const detail = async (reminderId: string, query = "") => mapApiReminderToDemo((await
        (await api(web, "reminders/[reminderId]", "GET", undefined, { reminderId }, query)).json()).reminder);
      const history = await detail(job.id, "?run=" + selected), csv = runHistoryCsv(history.simulationHistory);
      f.check(history.runCount === 62 && history.simulationHistory.length === 51 && (await detail(job.id)).simulationHistory.length === 50,
        "only selected older run extends window");
      f.check(csv.startsWith("\uFEFFrun_number,") && csv.endsWith("\r\n"), "BOM and CRLF");
      const rows = csv.slice(1).trimEnd().split("\r\n").slice(1).map(line =>
        [...(line + ",").matchAll(/(?:"((?:[^"]|"")*)"|([^,]*)),/g)].map(m => m[1]?.replaceAll('""', '"') ?? m[2]));
      f.check(rows.map(r => Number(r[0])), "stable latest numbers plus third", [...Array.from({ length: 50 }, (_, i) => 62 - i), 3]);
      f.check(rows.every(r => r.length === 10) && rows.at(-1)?.[8] === "'" + formula, "quoted formula cell is text");
      const { email } = f.setup.userCases;
      for (const kind of ["normal", "placeholder", "rejected"]) {
        const recipient = kind === "normal" ? owner : await f.member();
        const address = id() + (kind === "placeholder" ? "@slack.invalid" : "@example.test");
        await f.sql('UPDATE "user" SET email=$1,locale=\'de\' WHERE id=$2', address, recipient.userId);
        if (kind === "rejected") email.rejected.add(address);
        const report = kind === "normal" ? job : await task(f, recipient, "personal", "task");
        const at = new Date((Math.floor(Date.now() / 60000) - 1) * 60000).toISOString();
        await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', at, report.id);
        const text = "**Total** [42](https://example.test)\n\n```\nprivate\n```";
        const posts: string[] = [];
        try {
          await dispatchDueReminders(async item => settleWebScheduledRun(item.auth, null, text,
            async message => { posts.push(message.text); }), undefined, { reminderIds: [report.id] });
        } finally { email.rejected.delete(address); }
        const run = (await detailForRecipient()).simulationHistory[0];
        async function detailForRecipient() {
          const response = await api(await f.web(recipient), "reminders/[reminderId]", "GET", undefined, { reminderId: report.id });
          return mapApiReminderToDemo((await response.json()).reminder);
        }
        f.check(posts.length === 1 && run.status === "delivered" && run.messages[0] === text, kind + " confirmed delivery survives email");
        const mail = email.messages.filter(m => m.to === address);
        f.check(mail.length === Number(kind === "normal"), kind + " inbox count");
        if (kind === "normal") f.check(mail[0]?.text.includes("Total 42") && mail[0]?.text.includes("Web-Chat öffnen: " +
          f.setup.slack.origin + "/chat") && !/private|\*\*|example\.test/.test(mail[0]?.text), "localized plain summary and chat link");
      }
    });
  },
});
