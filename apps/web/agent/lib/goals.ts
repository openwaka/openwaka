import { billingEnabled, claimGoalGrants, db, parseWebThreadId, ensureGoalCheck, goalFailures, goalSpend, pauseGoal, readCreditUsd, setGoalApproval, type GoalActor, type GoalRow } from "@waka/db";
import { defineState } from "eve/context";
import { callSlackApi } from "eve/channels/slack";
import { interaction, openInteractions, type SessionView } from "eve/events";
import { inferApprovalLocale } from "../../lib/approval-copy";
import type { Locale } from "../../lib/locale";
import { sendNotice } from "../../lib/notification-emails";
import { formatCredits } from "../../lib/credits";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { webTurnAllowed } from "./web-conversation";
import { isGoalWake } from "./goal-auth";
import { slackThreadTarget } from "./slack-auth";
import { finishScheduledRun } from "./scheduled-result";
import { memberScope, type MemberAuth } from "./tool-support";

// Eve persists these reviewed account fingerprints in the original thread. A new goal
// or a reconnected account cannot inherit them. Losing the session requires new consent.
export const goalAccounts = defineState("waka.goal.accounts", () => ({ id: "", grants: [] as string[] }));

export async function goalActor(auth: MemberAuth, room?: Awaited<ReturnType<typeof chatAudience>>): Promise<GoalActor | null> {
  const current = auth.current;
  const scope = memberScope(auth);
  if (!current || !scope?.memberId || !scope.userId) return null;
  const { slackThreadId, slackTeamId, scheduledOccurrenceId, goalId, webThreadId } = current.attributes;
  if (scheduledOccurrenceId && !isGoalWake(current)) return null;
  if (current.authenticator === "waka-web") {
    if (typeof webThreadId !== "string" || parseWebThreadId(webThreadId)?.memberId !== scope.memberId || !await webTurnAllowed(current) ||
        !await db.query.member.findFirst({ where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId }, columns: { id: true } })) return null;
    return { app: "web", organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, threadId: webThreadId,
      ...(typeof current.attributes.webAudience === "string" && { webAudience: current.attributes.webAudience }),
      ...(typeof goalId === "string" && { wakeId: goalId }) };
  }
  if (current.authenticator !== "waka-slack") return null;
  if (typeof slackThreadId !== "string" || !/^[DCG][A-Z0-9]+:\d+\.\d+$/.test(slackThreadId) ||
      typeof slackTeamId !== "string") return null;
  const audience = room ?? await chatAudience(auth);
  if (!audience.teamAllowed || audience.isGroupDm ||
      !["direct", "public", "private"].includes(audience.audience)) return null;
  return { app: "slack", organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, teamId: slackTeamId,
    threadId: slackThreadId, ...(audience.personalAccountsOnly && { personalAccountsOnly: true }), ...(typeof goalId === "string" && { wakeId: goalId }) };
}

export async function receiveGoalGrants(auth: MemberAuth) {
  if (auth.current?.authenticator !== "waka-web" || !isGoalWake(auth.current)) return;
  const actor = await goalActor(auth);
  if (!actor?.wakeId) return;
  const id = actor.wakeId;
  const grants = await claimGoalGrants(actor);
  if (grants.length) goalAccounts.update(previous => ({ id, grants: [...new Set([...(previous.id === id ? previous.grants : []), ...grants])] }));
}

/** Sent with each message in a goal conversation until its goal starts. The page opens it for that purpose, so a request there is not a one-off. */
export const GOAL_DRAFT = "The person opened this conversation to start one goal that you finish on your own over time. No goal has started yet. " +
  "Ask only what you need to agree on the result, then call goal with action start. Its approval card shows the plan, so do not write the plan out as well. " +
  "Do not do the work itself before they approve.";

// Only the creator receives waiting badges. Clear them even if the readers changed during the wait.
export async function trackGoalApproval(auth: MemberAuth, view: SessionView, interactionId: string) {
  const scope = memberScope(auth);
  if (auth.current?.authenticator === "waka-web") {
    if (!parseWebThreadId(auth.current.attributes.webThreadId)?.conversation) return;
    const item = interaction(view, interactionId);
    if (auth.current.attributes.webParticipant || !scope?.userId || !scope.memberId) return;
    const threadId = String(auth.current.attributes.webThreadId);
    const actor = item?.status === "open" ? await goalActor(auth) : {
      app: "web" as const, organizationId: scope.orgId, memberId: scope.memberId, userId: scope.userId, threadId,
    };
    if (!actor) return;
    const kind = item?.request.kind;
    if (kind !== "approval" && kind !== "question") return;
    const card = openInteractions(view, { kind })[0];
    const started = await setGoalApproval(actor, card?.request.prompt?.trim().split("\n")[0] || null, kind);
    if (started) await notifyWebGoal(started, "waiting");
    return;
  }
  const { slackThreadId, slackTeamId, goalId } = auth.current?.attributes ?? {};
  if (auth.current?.authenticator !== "waka-slack" || !scope?.memberId || !scope.userId ||
      typeof slackThreadId !== "string" || typeof slackTeamId !== "string") return;
  const card = openInteractions(view, { kind: "approval" }).at(-1);
  await setGoalApproval({ app: "slack", organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, teamId: slackTeamId,
    threadId: slackThreadId, ...(typeof goalId === "string" && { wakeId: goalId }) },
  card?.request.prompt?.trim().split("\n")[0] || null);
}

const disclosure = {
  en: "Everyone in the channel can read what I find.",
  zh: "频道内所有人都能看到我查到的内容。",
  "pt-BR": "Todos no canal poderão ler o que eu encontrar.",
  de: "Alle im Kanal können lesen, was ich finde.",
};

export function channelNotice(actor: GoalActor, locale: Locale) {
  if (actor.app === "web") return actor.webAudience ? [{
    en: "Everyone in this goal can read what I find.",
    zh: "加入这个目标的人都能看到我查到的内容。",
    "pt-BR": "Todos nesta meta poderão ler o que eu encontrar.",
    de: "Alle an diesem Ziel Beteiligten können lesen, was ich finde.",
  }[locale]] : [];
  return actor.threadId.startsWith("D") ? [] : [disclosure[locale]];
}

/** The language of an approval card: the one its buttons take from the goal's own text, or else the member's. */
export async function goalCardLocale(userId: string, ...text: string[]) {
  // Buttons see this text below a heading, so rules for the start of a prompt must not match here.
  return inferApprovalLocale(["", ...text].join("\n"), await memberLocale(userId));
}

// Keep the console history out of wake messages and repeated tool results.
export function currentBoard(board: GoalRow["board"]) {
  if (!board) return null;
  const { plan, progress, waitingFor, result } = board;
  return { plan, progress, waitingFor, result };
}

export async function goalView(row: GoalRow) {
  const { id, title, instruction, status, board, nextRunAt } = row;
  const usd = readCreditUsd();
  return { id, title, instruction, status, nextRunAt: nextRunAt?.toISOString(), board: currentBoard(board),
    ...(billingEnabled() ? { capCredits: formatCredits(row.capMicros!, "en", usd),
      spentCredits: formatCredits(await goalSpend(row.organizationId, id), "en", usd) } : { billing: "off" }) };
}

const pauseNotice = {
  cap: {
    en: "I paused this goal at its credit cap. To continue, tell me the new, higher cap in this thread.",
    zh: "目标已达到积分上限，已暂停。请在本话题告诉我新的更高上限，我就能继续。",
    "pt-BR": "Pausei a meta ao atingir o limite de créditos. Para continuar, diga aqui qual é o novo limite mais alto.",
    de: "Ich habe das Ziel am Kreditlimit pausiert. Nenne mir hier ein höheres Limit, damit ich weitermachen kann.",
  },
  credits: {
    en: "I paused this goal because your team is out of credits. After an admin adds credits, say “Resume” in this thread.",
    zh: "团队积分已用完，目标已暂停。管理员充值后，请在本话题说“继续”。",
    "pt-BR": "Pausei a meta porque sua equipe está sem créditos. Depois que um administrador adicionar créditos, diga “Retome” aqui.",
    de: "Ich habe das Ziel pausiert, weil das Team keine Credits mehr hat. Schreib hier „Fortsetzen“, sobald ein Admin Credits aufgeladen hat.",
  },
  access: {
    en: "I paused this goal because the person who started it can no longer use it here. If they get access back, they can say “Resume” in this thread.",
    zh: "目标的发起人已无法在这里使用它，目标已暂停。发起人恢复权限后，可以在本话题说“继续”。",
    "pt-BR": "Pausei a meta porque quem a iniciou não tem mais acesso a ela aqui. Quando recuperar o acesso, essa pessoa pode dizer “Retome” aqui.",
    de: "Ich habe das Ziel pausiert, weil die Person, die es gestartet hat, hier keinen Zugriff mehr hat. Sobald sie wieder Zugriff hat, kann sie hier „Fortsetzen“ schreiben.",
  },
  asked: {
    en: "I paused this goal. To continue, say “Resume” here.",
    zh: "目标已暂停。想继续时，在这里说“继续”。",
    "pt-BR": "Pausei esta meta. Para continuar, diga “Retome” aqui.",
    de: "Ich habe dieses Ziel pausiert. Schreib hier „Fortsetzen“, wenn ich weitermachen soll.",
  },
};

/** Presence is the owner's recent history refresh or reply in this conversation only. */
export async function notifyWebGoal(id: string, state: "waiting" | "paused" | "finished") {
  try {
    const goal = await db.query.reminder.findFirst({ where: { id, capMicros: { isNotNull: true } },
      columns: { organizationId: true, createdByUserId: true, title: true },
      with: { chat: { columns: { channelId: true, platform: true, threadRootId: true } } } });
    const chat = goal?.chat;
    if (chat?.platform !== "web" || !goal?.createdByUserId) return;
    const present = await db.query.chatStateCache.findFirst({ where: {
      keyPrefix: "web", cacheKey: `present:${chat.channelId}`, expiresAt: { gt: new Date() },
    }, columns: { cacheKey: true } });
    if (present) return;
    const member = await db.query.member.findFirst({ where: { organizationId: goal.organizationId, id: chat.threadRootId, userId: goal.createdByUserId },
      columns: {}, with: { user: { columns: { email: true, locale: true } } } });
    if (member) await sendNotice(member.user, { kind: "goal", title: goal.title, state, path: `/goals/${id}` });
  } catch {
    console.warn("Goal email unavailable.");
  }
}

export async function postGoalReply(actor: Pick<GoalActor, "organizationId" | "teamId" | "threadId" | "app">, text: string, messageId: string) {
  if (actor.app === "web") {
    const { postWebGoalReply } = await import("../channels/web");
    return postWebGoalReply(actor.threadId, messageId, text);
  }
  if (!actor.teamId) throw new Error("slack_not_configured");
  const connection = await slackConnectionForTeam(actor.teamId, true);
  if (connection?.organizationId !== actor.organizationId) throw new Error("slack_not_configured");
  const { channelId, threadTs } = slackThreadTarget(actor.threadId);
  const response = await callSlackApi({ botToken: connection.botToken, operation: "chat.postMessage",
    body: { channel: channelId, thread_ts: threadTs, markdown_text: text } });
  if (!response.ok) throw new Error("slack_send_failed");
}

/** Say in the goal's thread why it is paused. */
export async function postGoalPaused(id: string, reason: keyof typeof pauseNotice) {
  try {
    const goal = await db.query.reminder.findFirst({ where: { id }, columns: { organizationId: true, createdByUserId: true, scheduleVersion: true },
      with: { chat: { columns: { channelId: true, platform: true } } } });
    if (!goal?.chat) return;
    const { organizationId } = goal;
    const threadId = goal.chat.channelId;
    const locale = goal.createdByUserId ? await memberLocale(goal.createdByUserId) : "en";
    const messageId = `pause:${id}:${goal.scheduleVersion}`;
    if (goal.chat.platform === "web") {
      await postGoalReply({ app: "web", organizationId, threadId }, pauseNotice[reason][locale], messageId);
      await notifyWebGoal(id, "paused");
      return;
    }
    const connection = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
    if (connection) await postGoalReply({ app: "slack", organizationId, teamId: connection.slackTeamId, threadId }, pauseNotice[reason][locale], messageId);
  } catch {
    console.warn("Goal pause notice delivery failed.");
  }
}

/** Pause a goal the system cannot continue. Only the pause that takes effect posts the notice. */
export async function pauseGoalWithNotice(organizationId: string, id: string, reason: keyof typeof pauseNotice, cap?: bigint) {
  if (await pauseGoal(organizationId, id, cap)) await postGoalPaused(id, reason);
}

/** Schedule the next check after a wake that chose none, later after each failure in a row. */
export async function retryGoal(organizationId: string, id: string, segmentId: string, { failed = true, missed = false } = {}) {
  await ensureGoalCheck(organizationId, id, failed ? (await goalFailures(id, segmentId)).length : 0, missed);
}

// Re-check after Eve dequeues the turn, including after an approval. Never cancel an interactive turn.
export async function goalMayRun(auth: MemberAuth) {
  const current = auth.current;
  if (!current || !isGoalWake(current)) return true;
  const { orgId, goalId, scheduledChatId, scheduledSegmentId } = current.attributes as Record<string, string>;
  const room = current.authenticator === "waka-slack" ? await chatAudience(auth) : undefined;
  const actor = await goalActor(auth, room).catch(() => null);
  if (!actor && current.authenticator === "waka-web" && !await webTurnAllowed(current)) {
    // The owner still has the goal. Re-run in the same thread for the new readers.
    await retryGoal(orgId, goalId, scheduledSegmentId, { missed: true });
    await finishScheduledRun(scheduledSegmentId, "audience_changed");
    return false;
  }
  if (!actor && room?.unanswered) {
    // Access may be fine. Skip this wake and look again later.
    await retryGoal(orgId, goalId, scheduledSegmentId, { missed: true });
    await finishScheduledRun(scheduledSegmentId, "slack_unavailable");
    return false;
  }
  if (!actor) await pauseGoalWithNotice(orgId, goalId, "access");
  else {
    const row = await db.query.reminder.findFirst({
      where: { id: goalId, chatId: scheduledChatId, organizationId: orgId, createdByUserId: actor.userId,
        capMicros: { isNotNull: true }, status: "active" },
    });
    if (row?.capMicros) {
      if (!billingEnabled() || await goalSpend(orgId, goalId) < row.capMicros) return true;
      await pauseGoalWithNotice(orgId, goalId, "cap", row.capMicros);
    }
  }
  await finishScheduledRun(scheduledSegmentId, null);
  return false;
}

export async function settleGoal(auth: MemberAuth, failed = false) {
  if (!isGoalWake(auth.current) || !await goalMayRun(auth)) return;
  const { orgId, goalId, scheduledSegmentId } = auth.current!.attributes as Record<string, string>;
  await retryGoal(orgId, goalId, scheduledSegmentId, { failed });
}
