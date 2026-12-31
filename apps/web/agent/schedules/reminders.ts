import { retrySubscriptionDeletions, syncSubscription } from "../../lib/app-subscriptions";
import { expireEventRuns, pruneExpiredNextStepActions } from "@waka/db";
import { defineSchedule, type ScheduleToFn } from "eve/schedules";

import imessage, { imessageAdapterName } from "../channels/imessage";
import slack from "../channels/slack";
import teams from "../channels/teams";
import telegram from "../channels/telegram";
import web from "../channels/web";
import whatsapp from "../channels/whatsapp";
import { checkAisaSignIns } from "../lib/aisa-sign-in";
import { continueStoppedRequests } from "../lib/continue-stopped-requests";
import { endDeletedChats } from "../lib/end-deleted-chats";
import { noticePausedHandler } from "../lib/event-dispatch";
import { expireFirstQuestions } from "../lib/first-question";
import { checkPages } from "../lib/page-check";
import { observeReminderTick, reminderCron } from "../lib/reminder-cron";
import { expireWhatsappScheduledResults } from "../lib/scheduled-delivery";
import { expireScheduledBudgets } from "../lib/scheduled-budget";
import { dispatchDueReminders } from "../lib/scheduled-run";
import { runScheduledTaskSummaries, summaryTeamsForTick } from "../lib/task-summaries";
import { slackThreadTarget } from "../lib/slack-auth";
import { cleanSlackProgress } from "../lib/slack-progress";
import { expireAllSlackReviews } from "../lib/slack-external-review";
import { sendAccountNotices } from "../lib/team-account-notices";
import { teamsRun } from "../lib/teams-scheduled";
import { checkWaitingApprovals } from "../lib/waiting-approvals";
import { flushPrivateStorageCleanup } from "../../lib/api/blob-runtime";
import { retryPlaidRemovals } from "../../lib/plaid/connector";
import { purgeDueSlackData } from "../../lib/slack-purge";

export default defineSchedule({
  cron: reminderCron(process.env),
  timezone: "UTC",
  async run({ to }) {
    await observeReminderTick(async () => {
      await expireWhatsappScheduledResults();
      await expireFirstQuestions().catch(() => console.warn("Pre-link message cleanup unavailable"));
      await expireScheduledBudgets().catch(() => console.warn("Scheduled continuation cleanup unavailable"));
      const paused = await expireEventRuns(syncSubscription).catch(() => console.warn("Event timeout cleanup unavailable"));
      // Resolve once per tick so the two notification paths are mutually exclusive.
      const summaryTeams = await summaryTeamsForTick();
      const departedIds: string[] = [];
      try {
        await dispatchDueReminders(reminderSender(to), new Date(), { summaryTeams, departedIds });
      } finally {
        // These call other services. They run last so a slow one cannot delay a due task.
        for (const run of paused ?? []) await noticePausedHandler(run);
        await checkAisaSignIns().catch(() => console.warn("Ad and social sign-in check unavailable"));
        await sendAccountNotices().catch(() => console.warn("Connected account notices unavailable"));
        await checkPages(to).catch(() => console.warn("Page check unavailable"));
        await cleanSlackProgress().catch(() => console.warn("Slack progress cleanup unavailable"));
        await expireAllSlackReviews().catch(() => console.warn("Slack review expiry cleanup unavailable"));
        await checkWaitingApprovals().catch(() => console.warn("Waiting approval check unavailable"));
        await retrySubscriptionDeletions().catch(() => console.warn("App subscription cleanup unavailable"));
        await retryPlaidRemovals().catch(() => console.warn("Bank connection cleanup unavailable"));
        await purgeDueSlackData().catch(() => console.warn("Slack data purge unavailable"));
        await pruneExpiredNextStepActions().catch(() => console.warn("Next-step action cleanup unavailable"));
        await continueStoppedRequests().catch(() => console.warn("Stopped requests could not be continued"));
        await endDeletedChats().catch(() => console.warn("Sessions of deleted chats could not be ended"));
        if (summaryTeams.size) await runScheduledTaskSummaries({ summaryTeams, departedIds }).catch(() => console.warn("Scheduled task summaries unavailable"));
      }
    }).finally(flushPrivateStorageCleanup);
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
