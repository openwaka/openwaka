import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { workflow } from "./fixture";
import { api } from "../everyday/fixture";
import { id, contains } from "../user-cases/fixture";
import { telegram } from "../user-cases/telegram";
import { linq } from "../user-cases/linq";
import { bounded, until } from "../slack/observe";

export default defineEval<typeof config>({
  description: "Private scheduled deliveries hide content and failed Telegram destinations offer recovery.",
  tags: ["workflows-protocol", "workflows-core"],
  timeoutMs: 150_000,
  async test(t) {
    await workflow(t, async f => {
      const { startImessageBinding } = await import("@waka/db");
      const { dispatchDueReminders } = await import("../../agent/lib/scheduled-run");
      const { plainReasonKey, reasonDetail } = await import("../../lib/channel-view");
      const { isChannelProblem, runHistoryCsv } = await import("../../lib/reminder-view-model");
      const { mapApiReminderToDemo } = await import("../../lib/api/reminder-view-model");
      const actor = await f.member(), web = await f.web(actor), peer = await f.web(await f.teammate(actor.orgId, "admin"));
      const tg = await telegram(f, actor), chat = id(), handle = "+14155550132";
      await linq(f, chat, handle, (await startImessageBinding(actor.memberId)).code);
      await linq(f, chat, handle, "YES");
      const path = "reminders/[reminderId]";
      const detail = async (reminderId: string) => mapApiReminderToDemo((await (await api(web, path, "GET", undefined, { reminderId })).json()).reminder);
      async function due(platform: string) {
        const created = await api(web, "reminders", "POST", { title: "Review", instruction: "Review orders " + f.key,
          schedule: { kind: "once", at: new Date(Date.now() + 86400000).toISOString().slice(0, 16) + "Z" },
          platform, visibility: "personal", contextMode: "task" });
        if (!created.ok) throw new Error("Private task creation " + (await created.json()).error);
        const { reminder } = await created.json();
        const at = new Date((Math.floor(Date.now() / 60000) - 1) * 60000).toISOString();
        await f.sql('UPDATE reminder SET "nextRunAt"=$1,"localStart"=$1 WHERE id=$2', at, reminder.id);
        return reminder.id as string;
      }
      for (const platform of ["telegram", "imessage"]) {
        const reminderId = await due(platform), params = { reminderId };
        const denied = await api(web, path + "/run", "POST", {}, params);
        f.check(denied.status === 400 && (await denied.json()).error === "private_chat_task", platform + " manual run denied");
        f.check((await api(peer, path, "GET", undefined, params)).status === 404, platform + " invisible to peer");
        f.check((await api(web, path, "PATCH", { instruction: "Check inventory " + f.key }, params)).ok, platform + " creator edits");
        f.check(!(await api(web, path, "PATCH", { chatId: null }, params)).ok, platform + " cannot retarget");
        const value = "Private total " + platform;
        f.script = () => value;
        const { sessionIds } = await bounded(f.t.target.dispatchSchedule("reminders"), platform + " dispatch", f.signal);
        if (sessionIds.length !== 1) throw new Error("Expected one private scheduled session");
        const session = f.t.target.attach(sessionIds[0]);
        const turn = await bounded(session.nextTurn(), "private settlement", f.signal);
        const sent = await until("confirmed private delivery", async () => {
          const item = await detail(reminderId);
          return item.simulationHistory[0]?.status === "delivered" ? item : null;
        }, f.signal);
        const calls = platform === "telegram" ? tg.calls("sendMessage") : f.setup.userCases.messages.filter(m => m.chat === chat);
        f.check(turn.status === "completed" && contains(calls, value), platform + " scheduled result delivered");
        const run = sent.simulationHistory[0];
        f.check(!run.messages.length && !run.files.length && !runHistoryCsv(sent.simulationHistory).includes(value),
          platform + " history and CSV redacted");
      }
      const reasons = [];
      for (const reason of ["telegram_not_configured", "telegram_not_linked"]) {
        const reminderId = await due("telegram"), token = process.env.TELEGRAM_BOT_TOKEN!;
        if (reason === "telegram_not_configured") delete process.env.TELEGRAM_BOT_TOKEN;
        else await tg.unlink();
        let calls = 0;
        try { await dispatchDueReminders(async () => { calls++; }, undefined, { reminderIds: [reminderId] }); }
        finally { process.env.TELEGRAM_BOT_TOKEN = token; }
        const run = (await detail(reminderId)).simulationHistory[0];
        f.check(calls === 0 && run.status === "failed" && run.reason === reason, reason + " claimed failure before turn");
        const label = plainReasonKey(run.reason);
        reasons.push(label);
        f.check(label !== "remindersReasonGeneric" && !reasonDetail(run.reason), reason + " localized reason");
        f.check(isChannelProblem(run.reason), reason + " offers Chat apps recovery");
      }
      f.check(reasons[0] !== reasons[1], "configuration and relinking guidance differ");
      f.check(!isChannelProblem("execute_failed"), "unrelated execution failure has no reconnect");
    });
  },
});
