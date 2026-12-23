import { billingEnabled, db, ensureGoalCheck, goalSpend, pauseGoal, readCreditUsd, setGoalApproval, type GoalActor, type GoalRow } from "@waka/db";
import { defineState } from "eve/context";
import { callSlackApi } from "eve/channels/slack";
import { openInteractions, type SessionView } from "eve/events";
import type { Locale } from "../../lib/locale";
import { formatCredits } from "../../lib/credits";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { isSlackGoalWake, slackThreadTarget } from "./slack-auth";
import { finishScheduledRun } from "./scheduled-result";
import { memberScope, type MemberAuth } from "./tool-support";

// Eve persists these reviewed account fingerprints in the original thread. A new goal
// or a reconnected account cannot inherit them. Losing the session requires new consent.
export const goalAccounts = defineState("waka.goal.accounts", () => ({ id: "", grants: [] as string[] }));

export async function goalActor(auth: MemberAuth, room?: Awaited<ReturnType<typeof chatAudience>>): Promise<GoalActor | null> {
  const current = auth.current;
  const scope = memberScope(auth);
  if (current?.authenticator !== "waka-slack" || !scope?.memberId || !scope.userId) return null;
  const { slackThreadId, slackTeamId, scheduledOccurrenceId, goalId } = current.attributes;
  if (typeof slackThreadId !== "string" || !/^[DCG][A-Z0-9]+:\d+\.\d+$/.test(slackThreadId) ||
      typeof slackTeamId !== "string" || (scheduledOccurrenceId && !isSlackGoalWake(current))) return null;
  const audience = room ?? await chatAudience(auth);
  if (!audience.teamAllowed || audience.isGroupDm ||
      !["direct", "public", "private"].includes(audience.audience)) return null;
  return { organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, teamId: slackTeamId,
    threadId: slackThreadId, ...(audience.personalAccountsOnly && { personalAccountsOnly: true }), ...(typeof goalId === "string" && { wakeId: goalId }) };
}

// Only the creator's page shows the card, so this needs no live audience check.
export async function trackGoalApproval(auth: MemberAuth, view: SessionView) {
  const scope = memberScope(auth);
  const { slackThreadId, slackTeamId, goalId } = auth.current?.attributes ?? {};
  if (auth.current?.authenticator !== "waka-slack" || !scope?.memberId || !scope.userId ||
      typeof slackThreadId !== "string" || typeof slackTeamId !== "string") return;
  const card = openInteractions(view, { kind: "approval" }).at(-1);
  await setGoalApproval({ organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, teamId: slackTeamId,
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
  return actor.threadId.startsWith("D") ? [] : [disclosure[locale]];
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

const capNotice = {
  en: "I paused this goal at its credit cap. To continue, tell me the new, higher cap in this thread.",
  zh: "目标已达到积分上限，已暂停。请在本话题告诉我新的更高上限，我就能继续。",
  "pt-BR": "Pausei a meta ao atingir o limite de créditos. Para continuar, diga aqui qual é o novo limite mais alto.",
  de: "Ich habe das Ziel am Kreditlimit pausiert. Nenne mir hier ein höheres Limit, damit ich weitermachen kann.",
};

export async function postGoalReply(actor: GoalActor, text: string) {
  const connection = await slackConnectionForTeam(actor.teamId, true);
  if (connection?.organizationId !== actor.organizationId) throw new Error("slack_not_configured");
  const { channelId, threadTs } = slackThreadTarget(actor.threadId);
  const response = await callSlackApi({ botToken: connection.botToken, operation: "chat.postMessage",
    body: { channel: channelId, thread_ts: threadTs, markdown_text: text } });
  if (!response.ok) throw new Error("slack_send_failed");
}

// Re-check after Eve dequeues the turn, including after an approval. Never cancel an interactive turn.
export async function goalMayRun(auth: MemberAuth) {
  const current = auth.current;
  if (!current || !isSlackGoalWake(current)) return true;
  const { orgId, goalId, scheduledChatId, scheduledSegmentId } = current.attributes as Record<string, string>;
  const actor = await goalActor(auth).catch(() => null);
  if (!actor) await pauseGoal(orgId, goalId);
  else {
    const row = await db.query.reminder.findFirst({
      where: { id: goalId, chatId: scheduledChatId, organizationId: orgId, createdByUserId: actor.userId,
        capMicros: { isNotNull: true }, status: "active" },
    });
    if (row?.capMicros) {
      if (!billingEnabled() || await goalSpend(orgId, goalId) < row.capMicros) return true;
      if (await pauseGoal(orgId, goalId, row.capMicros)) {
        await postGoalReply(actor, capNotice[await memberLocale(actor.userId)]).catch(() => console.warn("Goal cap notice delivery failed."));
      }
    }
  }
  await finishScheduledRun(scheduledSegmentId, null);
  return false;
}

export async function settleGoal(auth: MemberAuth) {
  if (!isSlackGoalWake(auth.current) || !await goalMayRun(auth)) return;
  const { orgId, goalId } = auth.current!.attributes as Record<string, string>;
  await ensureGoalCheck(orgId, goalId);
}
