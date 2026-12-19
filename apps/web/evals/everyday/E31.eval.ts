import { defineEval } from "eve/evals";
import type config from "../evals.config";
import { contains, type Web } from "../user-cases/fixture";
import type { Fields } from "../slack/assertions";
import { telegram } from "../user-cases/telegram";
import { everyday, api } from "./fixture";

export default defineEval<typeof config>({
  description: "A creator manages a weekly Web task while a teammate may only pause it.",
  tags: ["everyday-protocol", "everyday-core"],
  timeoutMs: 120_000,
  async test(t) {
    await everyday(t, async f => {
      const actor = await f.member(), web = await f.web(actor), peer = await f.web(await f.teammate(actor.orgId));
      const zone = "Asia/Tokyo";
      await f.sql('UPDATE "user" SET "timeZone"=$1 WHERE id=$2', zone, actor.userId);
      const list = async () => (await api(web, "reminders")).json();
      const initial = await list();
      f.check(initial.targets.some((t: Fields) => t.platform === "web") && !contains(initial.targets, "telegram") &&
        initial.minIntervalMinutes === 10 && initial.aisaTurnLimitMicros === 300000 && initial.aisaEnabled, "targets and deployment limits");
      const body = { title: "Status", instruction: "List completed orders", schedule: { kind: "weekly", weekdays: [1], time: "09:00" }, visibility: "org" };
      const invalid = await api(web, "reminders", "POST", { ...body, platform: "telegram" });
      f.check(invalid.status === 400 && (await invalid.json()).error === "channel_not_connected", "unlinked Telegram refused");
      await telegram(f, actor);
      f.check((await list()).targets.some((t: Fields) => t.platform === "telegram"), "linked target available");
      const created = await api(web, "reminders", "POST", { ...body, platform: "web" });
      const { reminder } = await created.json();
      f.check(created.status === 201 && reminder.visibility === "org" && reminder.contextMode === "task" && reminder.channel === "web" &&
        reminder.timeZone === zone && reminder.schedule.kind === "weekly", "weekly team Web schedule");
      const params = { reminderId: reminder.id }, path = "reminders/[reminderId]";
      const patch = (caller: Web, input: object) => api(caller, path, "PATCH", input, params);
      f.check((await patch(peer, { status: "paused" })).status, "member pause", 200);
      f.check((await patch(peer, { instruction: "Change" })).status, "member edit denied", 403);
      f.check((await api(peer, path, "DELETE", undefined, params)).status, "member cancellation denied", 403);
      const updated = await patch(web, { status: "active", instruction: "Include returns" });
      const edit = (await updated.json()).reminder;
      f.check(updated.ok && edit.status === "active" && edit.instruction === "Include returns", "creator edits and resumes");
      const manual = await api(web, path + "/run", "POST", {}, params);
      const [run] = await f.sql('SELECT * FROM reminder_occurrence WHERE "reminderId"=$1', reminder.id);
      f.check(manual.status === 201 && run.trigger === "manual" && run.triggeredByUserId === actor.userId, "manual occurrence actor");
      f.check((await api(web, path, "DELETE", undefined, params)).status, "creator cancellation", 200);
      const detail = (await (await api(web, path, "GET", undefined, params)).json()).reminder;
      f.check(detail.status === "cancelled" && detail.runs.length === 1 && detail.runs[0].id === run.id &&
        detail.runs[0].trigger === "manual" && !!detail.runs[0].triggeredBy, "history preserved on cancellation");
    });
  },
});
