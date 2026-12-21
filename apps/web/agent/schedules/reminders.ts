import { db } from "@waka/db";
import { defineSchedule, type ScheduleToFn } from "eve/schedules";

import imessage, { imessageAdapterName } from "../channels/imessage";
import slack from "../channels/slack";
import telegram from "../channels/telegram";
import { requestSender } from "../channels/team-requests";
import web from "../channels/web";
import whatsapp from "../channels/whatsapp";
import { observeReminderTick, reminderCron } from "../lib/reminder-cron";
import { expireWhatsappScheduledResults } from "../lib/scheduled-delivery";
import { dispatchDueReminders } from "../lib/scheduled-run";
import { slackThreadTarget } from "../lib/slack-auth";
import { remindTeamRequests } from "../lib/team-request-delivery";
import { runTeamRequest } from "../lib/team-request-run";

export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run({ to }) {
    await observeReminderTick(async () => {
      await expireWhatsappScheduledResults();
      await dispatchDueReminders(reminderSender(to));
    });
    await remindTeamRequests();
    // Also pick up accepted work if the browser closed before the Eve handoff.
    const jobs = await db.query.teamRequestRecipient.findMany({
      where: { status: "accepted" }, columns: { id: true }, orderBy: { decidedAt: "asc" }, limit: 50,
    });
    await Promise.all(jobs.map(job => runTeamRequest(job.id, requestSender(to))));
  },
});

export function reminderSender(to: ScheduleToFn): Parameters<typeof dispatchDueReminders>[0] {
  return ({ occurrenceId, target, title, text, auth }) => {
    const options = { title, auth, turnPolicy: "queue" as const, idempotencyKey: occurrenceId };
    switch (target.platform) {
      case "web":
        return to(web, { threadId: target.threadId }).send(text, options);
      case "slack":
        return to(slack, slackThreadTarget(target.threadId)).send(text, options);
      case "imessage":
        return to(imessage, { adapterName: imessageAdapterName(), threadId: target.threadId }).send(text, options);
      case "telegram":
        return to(telegram, { chatId: target.telegramUserId }).send(text, options);
      case "whatsapp":
        return to(whatsapp, { adapterName: "whatsapp", threadId: target.threadId }).send(text, options);
    }
  };
}
