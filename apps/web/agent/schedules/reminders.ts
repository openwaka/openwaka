import { defineSchedule } from "eve/schedules";

import imessage, { imessageAdapterName } from "../channels/imessage";
import teams from "../channels/teams";
import { teamsThreadTarget } from "../lib/teams-auth";
import slack from "../channels/slack";
import telegram from "../channels/telegram";
import web from "../channels/web";
import whatsapp from "../channels/whatsapp";
import { observeReminderTick, reminderCron } from "../lib/reminder-cron";
import { expireWhatsappScheduledResults } from "../lib/scheduled-delivery";
import { dispatchDueReminders } from "../lib/scheduled-run";
import { slackThreadTarget } from "../lib/slack-auth";

export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run({ to }) {
    await observeReminderTick(async () => {
      await expireWhatsappScheduledResults();
      await dispatchDueReminders(({ occurrenceId, target, title, text, auth }) => {
        const options = { title, auth, turnPolicy: "queue" as const, idempotencyKey: occurrenceId };
        switch (target.platform) {
          case "web":
            return to(web, { threadId: target.threadId }).send(text, options);
          case "teams":
            return to(teams, { ...teamsThreadTarget(target.threadId), serviceUrl: String((auth.attributes as Record<string, string>).teamsServiceUrl) }).send(text, options);
          case "slack":
            return to(slack, slackThreadTarget(target.threadId)).send(text, options);
          case "imessage":
            return to(imessage, { adapterName: imessageAdapterName(), threadId: target.threadId }).send(text, options);
          case "telegram":
            return to(telegram, { chatId: target.telegramUserId }).send(text, options);
          case "whatsapp":
            return to(whatsapp, { adapterName: "whatsapp", threadId: target.threadId }).send(text, options);
        }
      });
    });
  },
});
