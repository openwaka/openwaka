import { expireEventRuns } from "@waka/db";
import { defineSchedule, type ScheduleToFn } from "eve/schedules";

import imessage, { imessageAdapterName } from "../channels/imessage";
import slack from "../channels/slack";
import teams from "../channels/teams";
import telegram from "../channels/telegram";
import web from "../channels/web";
import whatsapp from "../channels/whatsapp";
import { pollConnectorEventSources } from "../lib/connector-triggers";
import { observeReminderTick, reminderCron } from "../lib/reminder-cron";
import { expireWhatsappScheduledResults } from "../lib/scheduled-delivery";
import { dispatchDueReminders } from "../lib/scheduled-run";
import { slackThreadTarget } from "../lib/slack-auth";
import { teamsRun } from "../lib/teams-scheduled";

export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run({ to, waitUntil }) {
    await observeReminderTick(async () => {
      // Slow accounts and long scripts must not hold back the reminders that are due.
      waitUntil(pollConnectorEventSources(to).catch(() => console.warn("Connected app polling unavailable")));
      await expireWhatsappScheduledResults();
      await expireEventRuns().catch(() => console.warn("Event timeout cleanup unavailable"));
      await dispatchDueReminders(reminderSender(to));
    });
  },
});

export function reminderSender(to: ScheduleToFn): Parameters<typeof dispatchDueReminders>[0] {
  return async ({ occurrenceId, target, title, text, auth }) => {
    const options = { title, auth, turnPolicy: "queue" as const, idempotencyKey: occurrenceId };
    switch (target.platform) {
      case "web":
        return to(web, { threadId: target.threadId }).send(text, options);
      case "teams": {
        const checked = await teamsRun(auth).catch(() => undefined);
        if (!checked || target.threadId !== checked.threadId) throw new Error("teams_recipient_unavailable");
        return to(teams, {
          conversationId: checked.conversationId, conversationType: checked.scope, serviceUrl: checked.serviceUrl,
          tenantId: checked.tenant, replyToActivityId: checked.replyToActivityId ?? undefined,
        }).send(text, options);
      }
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
