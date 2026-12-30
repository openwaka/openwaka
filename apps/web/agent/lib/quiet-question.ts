import { db, scheduleFromColumns, tables, whereSql } from "@waka/db";
import { assertLockedReminderUpdateAllowed } from "@waka/db/reminder-management";
import { nextSlotAfter, weeklySlot } from "@waka/db/reminder-schedule";

import { isSlackPlaceholderEmail } from "../../lib/auth/placeholder-email";
import { emailLocale, shortDay, type Locale } from "../../lib/locale";
import { sendNotice } from "../../lib/notification-emails";
import { consoleUrl } from "../../lib/org-link";
import {
  captureQuiet, claimQuestion, closeQuestion, openQuestion, quietPace, readQuietTask, weeklyFrom, type QuietTask,
} from "../../lib/quiet-tasks";
import { editTrackedReminder } from "../../lib/reminder-analytics";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { escapeSlackTextChunk } from "./approval-ux";
import { deliverPrivately } from "./skill-review";
import { postMemberDm } from "./slack-dm";
import { requestSlack } from "./slack-webhook";

/** Asks a task's creator, privately and where the task reports, whether a task nobody reacts to is still needed. */

export const QUIET_ACTIONS = { keep: "waka_quiet_keep", pause: "waka_quiet_pause" } as const;

const copy = {
  en: {
    ask: (title: string, runs: number, since: string, by: string) =>
      `“${title}” has run ${runs} times since ${since}, and I can’t tell whether anyone reads it. Should it stay as it is? If I don’t hear back by ${by}, I’ll run it once a week.`,
    keep: "Keep", pause: "Pause", link: "Keep or pause it",
    kept: (title: string) => `“${title}” stays as it is.`, paused: (title: string) => `“${title}” is paused.`, answered: "This is already answered.",
  },
  zh: {
    ask: (title: string, runs: number, since: string, by: string) =>
      `「${title}」从 ${since}到现在运行了 ${runs} 次，我看不出有没有人在看。要保持现在这样吗？如果到 ${by}还没有收到答复，我会改成每周运行一次。`,
    keep: "保持不变", pause: "暂停", link: "保持不变或暂停",
    kept: (title: string) => `「${title}」保持不变。`, paused: (title: string) => `「${title}」已暂停。`, answered: "这个问题已经有答复了。",
  },
  "pt-BR": {
    ask: (title: string, runs: number, since: string, by: string) =>
      `A automação “${title}” foi executada ${runs} vezes desde ${since}, e não consigo saber se alguém a lê. Ela deve continuar como está? Se eu não tiver resposta até ${by}, vou executá-la uma vez por semana.`,
    keep: "Manter", pause: "Pausar", link: "Manter ou pausar",
    kept: (title: string) => `A automação “${title}” continua como está.`, paused: (title: string) => `A automação “${title}” está pausada.`, answered: "Isso já foi respondido.",
  },
  de: {
    ask: (title: string, runs: number, since: string, by: string) =>
      `„${title}“ ist seit dem ${since} ${runs}-mal gelaufen, und ich kann nicht erkennen, ob jemand die Ergebnisse liest. Soll die Automatisierung so bleiben? Wenn ich bis zum ${by} nichts höre, führe ich sie einmal pro Woche aus.`,
    keep: "Beibehalten", pause: "Pausieren", link: "Beibehalten oder pausieren",
    kept: (title: string) => `„${title}“ bleibt, wie sie ist.`, paused: (title: string) => `„${title}“ ist pausiert.`, answered: "Diese Frage ist bereits beantwortet.",
  },
} satisfies Record<Locale, unknown>;

export const oneLine = (title: string) => title.trim().replace(/\s+/g, " ");

/** Whether a person put an emoji on one of the last five results. Throws when Slack does not say, because no answer is not a no. */
export async function hasEmoji({ reminder, chat, runs }: QuietTask): Promise<boolean> {
  if (chat.platform !== "slack") return false;
  const team = await db.query.slackConnection.findFirst({ where: { organizationId: reminder.organizationId }, columns: { slackTeamId: true } });
  const connection = await slackConnectionForTeam(team?.slackTeamId);
  if (!connection) throw new Error("slack_not_configured");
  const [channel] = chat.channelId.split(":");
  const found = await Promise.all(runs.filter(run => run.status === "delivered").slice(0, 5).map(async ({ sentId }) => {
    const result = await requestSlack({ botToken: connection.botToken }, "reactions.get", { channel, timestamp: sentId, full: true });
    if (!result.ok) throw new Error("slack_reactions_unavailable");
    const { reactions = [] } = result.message as { reactions?: { users?: string[] }[] };
    return reactions.some(({ users = [] }) => users.some(user => user !== connection.botUserId));
  }));
  return found.includes(true);
}

async function deliverQuestion({ reminder, chat, member, since }: QuietTask, now: Date) {
  const [user, runs] = await Promise.all([
    db.query.user.findFirst({ where: { id: member.userId }, columns: { email: true, locale: true } }),
    db.$count(tables.reminderOccurrence, whereSql("reminderOccurrence", { reminderId: reminder.id, status: "executed", scheduledAt: { gte: since } })),
  ]);
  if (!user) throw new Error("creator_unavailable");
  const locale = emailLocale(user.locale);
  const { ask, keep, pause, link } = copy[locale];
  const day = (date: Date) => shortDay(date, reminder.timeZone, locale);
  const title = oneLine(reminder.title);
  const about = (name: string) => ask(name, runs, day(since), day(weeklyFrom(now)));
  const text = about(title);
  const path = `/reminders/${reminder.id}`;
  const url = consoleUrl(path, reminder.organizationId);
  const to = { organizationId: reminder.organizationId, ...member };
  if (chat.platform === "slack") {
    const button = (label: string, action_id: string) =>
      ({ type: "button", action_id, text: { type: "plain_text", text: label }, value: JSON.stringify({ id: reminder.id, askedAt: now.toISOString() }) });
    // Somebody Waka knows only from Slack cannot open the task's page.
    const linked = !isSlackPlaceholderEmail(user.email);
    await postMemberDm(to, { text, blocks: [
      { type: "section", text: linked ? { type: "mrkdwn", text: about(`<${url}|${escapeSlackTextChunk(title)}>`), verbatim: true } : { type: "plain_text", text, emoji: false } },
      { type: "actions", elements: [button(keep, QUIET_ACTIONS.keep), button(pause, QUIET_ACTIONS.pause)] },
    ] });
    return;
  }
  const message = `${text}\n\n[${link}](${url})`;
  if (chat.platform !== "web") return deliverPrivately(chat.platform as "teams" | "telegram" | "imessage", to, message);
  const { deliverNotice } = await import("../channels/web");
  await deliverNotice(member.memberId, `quiet-task:${reminder.id}:${now.toISOString()}`, message);
  // Web chat is only seen when opened, so the question follows its results to the creator's email.
  await sendNotice(user, { kind: "task_unread", organizationId: reminder.organizationId, task: title, detail: text, path });
}

type Reminder = QuietTask["reminder"];

/**
 * For one tick of the scheduler. `passOver` tells which slots a task at a weekly pace leaves out, and `ask` sends the
 * questions once the due runs are under way. A failed check never holds up a run and never asks.
 */
export function quietTasks(now: Date) {
  const unread: QuietTask[] = [];
  return {
    async passOver(reminder: Reminder, slot: Date): Promise<boolean> {
      try {
        const task = await readQuietTask(reminder, now);
        if (!task) return false;
        const { askedAt, chat } = task;
        if (!askedAt) {
          unread.push(task);
          return false;
        }
        // Asked at every slot, because an emoji is only looked for on the last five results.
        const sign = task.sign ?? (await hasEmoji(task) ? "emoji" : null);
        if (sign) {
          if (await closeQuestion(reminder.id, now)) captureQuiet(reminder, chat.platform, "kept", sign);
          return false;
        }
        if (slot < weeklyFrom(askedAt)) return false;
        const schedule = scheduleFromColumns(reminder)!;
        const pace = quietPace({ ...task, askedAt });
        if (nextSlotAfter(schedule, reminder.timeZone, new Date(pace.from.getTime() - 1))?.getTime() === slot.getTime()) {
          captureQuiet(reminder, chat.platform, "weekly", undefined, { key: `${reminder.id}:${askedAt.toISOString()}:weekly`, at: slot });
        }
        return weeklySlot(schedule, reminder.timeZone, slot, pace)?.getTime() !== slot.getTime();
      } catch {
        console.warn("Could not check whether a scheduled task is read", { reminderId: reminder.id });
        return false;
      }
    },
    async ask(summaryTeams?: ReadonlySet<string>) {
      for (const task of unread) {
        if (summaryTeams?.has(task.reminder.organizationId)) continue;
        const { reminder, chat } = task;
        try {
          if (await hasEmoji(task) || !await claimQuestion(reminder, now)) continue;
          await deliverQuestion(task, now);
          await openQuestion(reminder.id);
          captureQuiet(reminder, chat.platform, "asked");
        } catch {
          // A question that did not arrive stays closed, so silence never counts.
          console.warn("Could not ask about a scheduled task", { reminderId: reminder.id });
        }
      }
    },
  };
}

/** The creator's tap in Slack: what the message now says, or a note for them alone. Null for anyone else. */
export async function answerQuietQuestion(member: { orgId: string; userId: string }, value: string, pause: boolean) {
  const { id, askedAt } = JSON.parse(value) as { id: string; askedAt: string };
  const reminder = await db.query.reminder.findFirst({ where: { id, organizationId: member.orgId, createdByUserId: member.userId }, with: { createdBy: { columns: { locale: true } } } });
  if (!reminder) return null;
  const { kept, paused, answered } = copy[emailLocale(reminder.createdBy?.locale)];
  const now = new Date();
  if (!await closeQuestion(id, now, askedAt)) return { notice: answered };
  if (pause) {
    const actor = { organizationId: member.orgId, userId: member.userId };
    await editTrackedReminder(actor, "agent", "slack", id, { status: "paused" }, now, (locked, tx) => assertLockedReminderUpdateAllowed(tx, actor, locked, { status: "paused" }));
  }
  captureQuiet(reminder, "slack", pause ? "paused" : "kept", "button");
  const text = (pause ? paused : kept)(oneLine(reminder.title));
  return { card: { text, blocks: [{ type: "section", text: { type: "plain_text", text, emoji: false } }] } };
}
