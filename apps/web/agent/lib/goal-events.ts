import { createEventTrigger, db, eventTriggers, listConnectionAccounts, listGoals, removeGoalWatch, type GoalActor } from "@waka/db";
import { z } from "zod";
import { syncSubscription } from "../../lib/app-subscriptions";
import { planAppTrigger, saveAppTrigger } from "./app-triggers";
import { ACCOUNT_NEEDS_APPROVAL, approvedForGoal, channelNotice, goalCardLocale, goalMayUse, goalRoom } from "./goals";
import { readableSlackSource } from "./slack-event-access";
import { webGoalRoom } from "./web-conversation";

const GMAIL_MESSAGE = "gmail.on_message_received";
const id = z.string().trim().min(1);
export const watchInput = z.object({
  action: z.literal("watch"), sourceId: id.optional(), slackChannel: id.optional(), webhook: id.optional(),
  connectionId: id.optional(), triggerId: id.optional(), config: z.record(z.string(), z.unknown()).optional(),
  match: z.record(id, z.array(z.union([id, z.number(), z.boolean()])).min(1))
    .describe("Exact fields, all must match one of their values. For Gmail use threadId only: connectionId and match are then enough to watch for replies. For Slack use threadId or channel. Checks never see what a Slack message says, so if the person wants only some messages by content, tell them this is not possible before starting or watching. For Teams use replyTo or channel."),
});

const copy = {
  en: "Continue this goal when a matching event arrives?",
  zh: "当匹配的事件发生时继续这个目标？",
  "pt-BR": "Continuar a meta quando chegar um evento correspondente?",
  de: "Das Ziel bei einem passenden Ereignis fortsetzen?",
};

const replyNotice = {
  en: "Waka can reply once per matching Slack message in its thread and mention you.",
  zh: "Waka 可以在每条匹配消息的 Slack 话题里回复一次并提及你。",
  "pt-BR": "A Waka pode responder uma vez na conversa de cada mensagem correspondente no Slack e mencionar você.",
  de: "Waka kann zu jeder passenden Slack-Nachricht einmal im Thread antworten und Sie erwähnen.",
};

export async function goalWatches(organizationId: string, reminderId: string) {
  return db.query.eventHandler.findMany({ where: { organizationId, reminderId }, columns: { sourceId: true, match: true, status: true } });
}

/** A Gmail account and thread IDs can only mean replies in those threads, so the watch needs no trigger lookup. */
async function emailReplyTrigger(actor: GoalActor, { connectionId, match }: z.infer<typeof watchInput>) {
  if (!connectionId || Object.keys(match).some(key => key !== "threadId")) return;
  const [account] = await listConnectionAccounts(actor.organizationId, "gmail", actor.userId, connectionId);
  return account && GMAIL_MESSAGE;
}

export async function planWatch(actor: GoalActor, input: z.infer<typeof watchInput>) {
  const row = (await listGoals(actor)).find(item => item.status === "active" && item.createdByUserId === actor.userId);
  if (!row || !Object.keys(input.match).length) throw new Error("Choose an active goal and exact fields.");
  if (actor.app === "web" && actor.webAudience && input.webhook && !input.sourceId) {
    throw new Error("Create a webhook in private chat first. Setup links cannot be sent from a shared goal.");
  }
  const owner = { ...actor, privateChat: true };
  const instruction = { title: row.title, instruction: "Continue the goal.", goal: { id: row.id, match: input.match } };
  const { sources } = await eventTriggers(actor);
  const existing = input.sourceId && sources.find(item => item.id === input.sourceId && item.canManage);
  if (input.sourceId && !existing) throw new Error("Source unavailable.");
  const kind = existing ? existing.kind : input.slackChannel ? "slack_channel" : input.webhook ? "webhook" : "app";
  if (kind === "app") {
    const triggerId = input.triggerId ?? (existing ? undefined : await emailReplyTrigger(actor, input));
    const options = { ...instruction, sourceId: input.sourceId, connectionId: input.connectionId, triggerId, config: input.config };
    const { target, pin } = await planAppTrigger(owner, options, true);
    if (target.appTriggerId === GMAIL_MESSAGE && Object.keys(input.match).some(key => key !== "threadId")) {
      throw new Error("Match Gmail by threadId only.");
    }
    const [account] = await listConnectionAccounts(actor.organizationId, undefined, actor.userId, target.connectionId);
    const allowed = account && (actor.app === "web" ? goalMayUse(row.id, account, !!goalRoom(row.board?.postTo) || !!await webGoalRoom({ ...actor, orgId: actor.organizationId }, actor.threadId))
      : (account.scope === "team" ? !actor.personalAccountsOnly : account.isOwner) && approvedForGoal(row.id, account));
    if (!allowed) throw new Error(actor.app === "web" && account?.isOwner ? ACCOUNT_NEEDS_APPROVAL : "Ask the goal creator to approve this account first.");
    return { review: null, save: () => saveAppTrigger(owner, options, current => {
      if (current !== pin) throw new Error("The account changed. Request consent again.");
    }) };
  }
  const channel = !existing && input.slackChannel && await readableSlackSource(actor.organizationId, actor.memberId, input.slackChannel, actor.teamId);
  const target = existing ? { sourceId: existing.id } : channel ? { kind: "slack_channel" as const, ...channel }
    : input.webhook ? { kind: "webhook" as const, name: input.webhook, authMode: "hmac_sha256" as const } : null;
  if (!target) throw new Error("Source unavailable.");
  const locale = await goalCardLocale(actor.userId, row.title);
  const replies = kind === "slack_channel" && (!existing || existing.slackChannelId);
  const prompt = [copy[locale], ...replies ? [replyNotice[locale]] : [], ...await channelNotice(actor, locale, row.board?.postTo), row.title, existing ? existing.name : channel ? channel.name : input.webhook,
    JSON.stringify(input.match)].join("\n");
  if (prompt.length > 2500) throw new Error("Shorten the filter to fit the approval.");
  return { review: { actor, pin: JSON.stringify([actor, instruction, target, prompt]), prompt }, save: async () => {
    const { token, ...created } = await createEventTrigger(actor, target, instruction);
    if (token) {
      const { sendSetup } = await import("../tools/event_triggers");
      // A goal that Teams started belongs to web chat, but the person is in Teams.
      const setup = await sendSetup({ ...actor, app: actor.postTo ? "teams" : actor.app, privateChat: actor.threadId.startsWith("D") }, created.sourceId, token);
      return { ...created, ...setup };
    }
    return created;
  } };
}

export async function stopWatch(actor: GoalActor, reminderId: string, sourceId: string) {
  return { removed: await removeGoalWatch(actor, reminderId, sourceId, syncSubscription) };
}
