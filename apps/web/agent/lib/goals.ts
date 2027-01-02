import { visibleGoalBoard, billingEnabled, claimGoalGrants, db, parseWebThreadId, ensureGoalCheck, goalFailures, goalSpend, goalStartedBy, pauseGoal, readCreditUsd, setGoalApproval, webThreadId as mainWebThread, type ConnectionAccount, type GoalActor, type GoalRow } from "@waka/db";
import { defineState } from "eve/context";
import { interaction, openInteractions, type InteractionRequest, type SessionView } from "eve/events";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { authBaseURL } from "../../lib/auth/origin";
import { goalLinkPath } from "../../lib/goals";
import type { Locale } from "../../lib/locale";
import { sendNotice } from "../../lib/notification-emails";
import { formatCredits } from "../../lib/credits";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience } from "./chat-audience";
import { connectorFingerprint } from "./connector-batch";
import { memberLocale } from "./connector-sign-in";
import { adminsForCredits } from "./credit-notice";
import { deliverFinalReply, RefusedDelivery, slackRefused } from "./final-reply";
import { buildSlackReplyPayload, linkifySlackMarkdown } from "./slack-markdown";
import type { SlackGoalLoss } from "./slack-event-access";
import { tellGoalOwner } from "./slack-run-notice";
import { requestSlack } from "./slack-webhook";
import { goalWakeStatus, isGoalWake } from "./goal-auth";
import { webGoalRoom } from "./web-conversation";
import { slackThreadTarget } from "./slack-auth";
import { finishScheduledRun } from "./scheduled-result";
import { teamsGoalGuidance } from "./teams-credits";
import { readTeamsDestination, teamsDestination } from "./teams-scheduled";
import { memberScope, type MemberAuth } from "./tool-support";

// Eve persists these reviewed account fingerprints in the original thread. A new goal
// or a reconnected account cannot inherit them. Losing the session requires new consent.
export const goalAccounts = defineState("waka.goal.accounts", () => ({ id: "", grants: [] as string[] }));

/** Whether the owner approved this account for this goal, on its start card or later. */
export function approvedForGoal(goalId: unknown, account: ConnectionAccount) {
  const { id, grants } = goalAccounts.get();
  return id === goalId && grants.includes(connectorFingerprint(null, account));
}

/**
 * Whether the checks of a goal may use an account: every team account and the owner's own, never one that a teammate shares
 * with the owner. When others read what a check finds, an account of the owner's own needs their approval for this goal first.
 */
export function goalMayUse(goalId: unknown, account: ConnectionAccount, othersRead: boolean) {
  return account.scope === "team" || (account.isOwner && (!othersRead || approvedForGoal(goalId, account)));
}

/** For the model, when a check of a web goal is refused one of the owner's own accounts. */
export const ACCOUNT_NEEDS_APPROVAL = "The owner's own account for this is connected, but others read what this goal finds and the owner has not approved the account for this goal. " +
  "Get its connectionId with goal action accounts, then call goal with action authorize. The owner answers once on a card.";

export async function goalActor(auth: MemberAuth, room?: Awaited<ReturnType<typeof chatAudience>>): Promise<GoalActor | null> {
  const current = auth.current;
  const scope = memberScope(auth);
  if (!current || !scope?.memberId || !scope.userId) return null;
  const { slackThreadId, slackTeamId, scheduledOccurrenceId, goalId, webThreadId } = current.attributes;
  if (scheduledOccurrenceId && !isGoalWake(current)) return null;
  if (current.authenticator === "waka-web") {
    if (typeof webThreadId !== "string" || parseWebThreadId(webThreadId)?.memberId !== scope.memberId ||
        !await db.query.member.findFirst({ where: { id: scope.memberId, organizationId: scope.orgId, userId: scope.userId }, columns: { id: true } })) return null;
    return { app: "web", organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId, threadId: webThreadId,
      ...(typeof current.attributes.webShare === "string" && { webShare: current.attributes.webShare }),
      ...(typeof current.attributes.webAudience === "string" && { webAudience: current.attributes.webAudience }),
      ...(typeof goalId === "string" && { wakeId: goalId }) };
  }
  if (current.authenticator === "waka-teams") {
    // The goal is a web goal. Teams is only where it starts and where it reports.
    const place = teamsDestination(current.attributes);
    if (!place || !(room ?? await chatAudience(auth)).teamAllowed) return null;
    return { app: "web", organizationId: scope.orgId, userId: scope.userId, memberId: scope.memberId,
      threadId: mainWebThread(scope.memberId), postTo: place.channelId };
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

// Only the creator's page shows the card, so this needs no live audience check.
export async function trackGoalApproval(auth: MemberAuth, view: SessionView, interactionId: string) {
  const scope = memberScope(auth);
  if (auth.current?.authenticator === "waka-web") {
    if (!parseWebThreadId(auth.current.attributes.webThreadId)?.conversation) return;
    const actor = await goalActor(auth);
    if (!actor) return;
    const asked = interaction(view, interactionId), kind = asked?.request.kind;
    if (kind !== "approval" && kind !== "question") return;
    const card = openInteractions(view, { kind })[0];
    // A question that takes the place of an open one says nothing about how that one ended.
    const ended = !asked?.outcome ? null : asked.outcome === "accepted" ? "answered" : "withdrawn";
    const started = await setGoalApproval(actor, card?.request.prompt?.trim().split("\n")[0] || null, kind, ended);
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
  en: "Everyone in the channel or group chat can read what I find.",
  zh: "群聊或频道内所有人都能看到我查到的内容。",
  "pt-BR": "Todos no canal ou no chat em grupo poderão ler o que eu encontrar.",
  de: "Alle im Kanal oder Gruppenchat können lesen, was ich finde.",
};

const peopleDisclosure = {
  en: "Everyone in this goal can read what I find.",
  zh: "加入这个目标的人都能看到我查到的内容。",
  "pt-BR": "Todos nesta meta poderão ler o que eu encontrar.",
  de: "Alle an diesem Ziel Beteiligten können lesen, was ich finde.",
};

const teamDisclosure = {
  en: "The whole team can read what I find.",
  zh: "全团队都能看到我查到的内容。",
  "pt-BR": "Toda a equipe poderá ler o que eu encontrar.",
  de: "Das ganze Team kann lesen, was ich finde.",
};

/** The Teams group chat or channel that gets the result, or null for a goal that reports to its owner alone. */
export function goalRoom(postTo: string | undefined) {
  const place = postTo ? readTeamsDestination(postTo) : null;
  return place?.chatType === "group" ? JSON.stringify([place.fields.teamsConnectionId, place.room]) : null;
}

/** Who reads the results, for a card. A colleague can join while the card waits, and then its approval must be given again. */
export async function channelNotice(actor: GoalActor, locale: Locale, postTo = actor.postTo) {
  if (actor.app === "web") {
    const room = await webGoalRoom({ ...actor, orgId: actor.organizationId }, actor.threadId);
    return [...goalRoom(postTo) ? [disclosure[locale]] : [], ...room ? [(room.team ? teamDisclosure : peopleDisclosure)[locale]] : []];
  }
  return actor.threadId.startsWith("D") ? [] : [disclosure[locale]];
}

/** The language of an approval card or a notice in the goal: the one buttons take from the goal's own text, or else the member's. */
export async function goalCardLocale(userId: string, ...text: string[]) {
  // Buttons see this text below a heading, so rules for the start of a prompt must not match here.
  return inferApprovalLocale(["", ...text].join("\n"), await memberLocale(userId));
}

// Keep the console history out of wake messages and repeated tool results.
export function currentBoard(board: GoalRow["board"]) {
  if (!board) return null;
  const { plan, progress, waitingFor, result, postTo } = visibleGoalBoard(board)!;
  return { plan, progress, waitingFor, result, ...(postTo && readTeamsDestination(postTo) && { shownInTeams: teamsGoalGuidance() }), ...(goalRoom(postTo) && { resultReaders: "Everyone in the Teams group chat or channel where the goal started. They see only the result, not this conversation or files sent here, and cannot open a private Doc. Link only a Doc they can open. If the content is not for the whole team, write it in the result instead of a Doc for the team." }) };
}

export const goalUrl = (organizationId: string, id: string) => new URL(goalLinkPath(organizationId, id), authBaseURL()).href;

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
    en: "I paused this goal because your team is out of credits. {admins} After a top-up, say “Resume” in this thread.",
    zh: "团队积分已用完，目标已暂停。{admins}充值后，请在本话题说“继续”。",
    "pt-BR": "Pausei a meta porque sua equipe está sem créditos. {admins} Depois da recarga, diga “Retome” aqui.",
    de: "Ich habe das Ziel pausiert, weil das Team keine Credits mehr hat. {admins} Schreiben Sie nach dem Aufladen hier „Fortsetzen“.",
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

/** After the access notice in a Slack channel, where others may still need the goal. */
const startAgain = {
  en: "Anyone else here can ask me in a new thread to start the goal again.",
  zh: "这里的其他人也可以开一个新话题，让我重新开始这个目标。",
  "pt-BR": "Qualquer outra pessoa aqui pode me pedir em uma nova thread para começar a meta de novo.",
  de: "Alle anderen hier können mich in einem neuen Thread bitten, das Ziel neu zu starten.",
};

export type OpenRequest = { sessionId: string; interactionId: string; request: Pick<InteractionRequest, "kind" | "prompt" | "options"> };

/** A web goal with its owner, while they are in the team. */
async function webGoalWithOwner(id: string) {
  const goal = await db.query.reminder.findFirst({ where: { id, capMicros: { isNotNull: true } },
    columns: { organizationId: true, createdByUserId: true, title: true, board: true, status: true },
    with: { chat: { columns: { channelId: true, platform: true, threadRootId: true } } } });
  const chat = goal?.chat;
  if (chat?.platform !== "web" || !goal?.createdByUserId) return;
  const owner = { organizationId: goal.organizationId, userId: goal.createdByUserId, memberId: chat.threadRootId };
  const [present, member] = await Promise.all([
    db.query.chatStateCache.findFirst({ where: {
      keyPrefix: "web", cacheKey: `present:${chat.channelId}`, expiresAt: { gt: new Date() },
    }, columns: { cacheKey: true } }),
    db.query.member.findFirst({ where: { organizationId: owner.organizationId, id: owner.memberId, userId: owner.userId },
      columns: {}, with: { user: { columns: { email: true, locale: true, name: true } } } }),
  ]);
  const board: GoalRow["board"] = goal.board;
  return member && { id, title: goal.title, status: goal.status, board, threadId: chat.channelId, owner, user: member.user, present: !!present };
}

export type WebGoal = NonNullable<Awaited<ReturnType<typeof webGoalWithOwner>>>;

/**
 * Presence is the owner's recent history refresh or reply in this conversation only. It silences what only asks for them.
 * The result of a goal started in Teams still goes there, where others may wait for it.
 */
export async function notifyWebGoal(id: string, state: "waiting" | "paused" | "finished", reason?: keyof typeof pauseNotice) {
  try {
    const goal = await webGoalWithOwner(id);
    if (!goal || (state === "waiting" && goal.status !== "active")) return;
    const { board, owner, present } = goal;
    if (!present) await sendNotice(goal.user, { kind: "goal", title: goal.title, state, path: goalLinkPath(owner.organizationId, id) });
    if (board?.postTo && (!present || state === "finished")) {
      const { postTeamsGoal } = await import("./teams-goals");
      await postTeamsGoal(goal, state === "paused" && (reason === "cap" || reason === "credits") ? reason : state);
    }
  } catch {
    console.warn("Goal notice unavailable.");
  }
}

/**
 * Let the owner of a goal that was started in Teams answer it there: the request that is open in its conversation, or else
 * the question on its board. The email and the goal page do not depend on it.
 */
export async function askInTeams(id: string, open?: OpenRequest) {
  try {
    const goal = await webGoalWithOwner(id);
    if (!goal?.board?.postTo || goal.present || goal.status !== "active") return;
    const { sendTeamsGoalCard } = await import("./teams-goals");
    await sendTeamsGoalCard(goal, open);
  } catch {
    console.warn("Goal card in Teams unavailable.");
  }
}

export async function postGoalReply(actor: Pick<GoalActor, "organizationId" | "teamId" | "threadId" | "app"> & { webShare?: string }, text: string, messageId: string) {
  if (actor.app === "web") {
    const { postWebGoalReply } = await import("../channels/web");
    return postWebGoalReply(actor.threadId, messageId, text, actor.webShare);
  }
  if (!actor.teamId) throw new Error("slack_not_configured");
  const connection = await slackConnectionForTeam(actor.teamId, true);
  if (connection?.organizationId !== actor.organizationId) throw new Error("slack_not_configured");
  const { channelId, threadTs } = slackThreadTarget(actor.threadId);
  const markdown = linkifySlackMarkdown(text);
  const table = buildSlackReplyPayload(markdown);
  await deliverFinalReply("slack", async () => {
    const response = await requestSlack(connection, "chat.postMessage", {
      channel: channelId, thread_ts: threadTs,
      ...table ? { blocks: table.blocks, text: table.markdown } : { markdown_text: markdown },
    });
    if (slackRefused(response)) throw new RefusedDelivery("Slack refused the goal reply.");
    if (!response.ok || !response.ts) throw new Error("Slack goal delivery unconfirmed.");
  }, undefined, undefined, "rate-limit");
}

/** A lost Slack destination cannot reliably carry its own notice. */
export async function postGoalPaused(id: string, reason: keyof typeof pauseNotice, loss?: SlackGoalLoss) {
  try {
    const goal = await db.query.reminder.findFirst({ where: { id }, columns: { organizationId: true, createdByUserId: true, title: true, scheduleVersion: true },
      with: { chat: { columns: { channelId: true, platform: true, threadRootId: true } } } });
    if (!goal?.chat) return;
    const { organizationId } = goal;
    const threadId = goal.chat.channelId;
    const locale = goal.createdByUserId ? await goalCardLocale(goal.createdByUserId, goal.title) : "en";
    const messageId = `pause:${id}:${goal.scheduleVersion}`;
    const admins = reason === "credits" ? await adminsForCredits(organizationId, locale) : "";
    let notice = pauseNotice[reason][locale].replace("{admins}", () => admins);
    if (goal.chat.platform === "web") {
      await postGoalReply({ app: "web", organizationId, threadId }, notice, messageId);
      await notifyWebGoal(id, "paused", reason);
      return;
    }
    const connection = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true } });
    if (reason === "access") {
      const userId = goal.createdByUserId, memberId = goal.chat.threadRootId;
      if (!userId || !await db.query.member.findFirst({ where: { organizationId, userId, id: memberId }, columns: { id: true } })) {
        if (threadId.startsWith("D")) return;
        if (!connection) return console.warn("Goal pause notice delivery failed.");
        notice += "\n\n" + startAgain[locale];
      } else if (loss || !threadId.startsWith("D")) {
        await tellGoalOwner({ organizationId, memberId, userId }, goal.title, threadId, messageId, locale, connection?.slackTeamId, loss);
        return;
      }
    }
    if (connection) await postGoalReply({ app: "slack", organizationId, teamId: connection.slackTeamId, threadId }, notice, messageId);
  } catch {
    console.warn("Goal pause notice delivery failed.");
  }
}

/** Pause a goal the system cannot continue. Only the pause that takes effect posts the notice. */
export async function pauseGoalWithNotice(organizationId: string, id: string, reason: "access" | "cap" | "credits", cap?: bigint, loss?: SlackGoalLoss) {
  if (await pauseGoal(organizationId, id, { cap, reason: reason === "cap" ? "credits" : reason })) await postGoalPaused(id, reason, loss);
}

/** Schedule the next check after a wake that chose none, later after each failure in a row. */
export async function retryGoal(organizationId: string, id: string, segmentId: string, { failed = true, missed = false } = {}) {
  await ensureGoalCheck(organizationId, id, failed ? (await goalFailures(id, segmentId)).length : 0, missed);
}

// Re-check after Eve dequeues the turn, including after an approval. Never cancel an interactive turn.
export async function goalMayRun(auth: MemberAuth, continuing = false) {
  const current = auth.current;
  if (!current || !isGoalWake(current)) return true;
  const { orgId, goalId, scheduledChatId, scheduledSegmentId } = current.attributes as Record<string, string>;
  const room = current.authenticator === "waka-slack" ? await chatAudience(auth) : undefined;
  const actor = await goalActor(auth, room).catch(() => null);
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
        capMicros: { isNotNull: true }, ...goalWakeStatus(auth, continuing) },
    });
    if (row?.capMicros) {
      if (!billingEnabled() || await goalSpend(orgId, goalId) < row.capMicros) return true;
      await pauseGoalWithNotice(orgId, goalId, "cap", row.capMicros);
    }
  }
  await finishScheduledRun(scheduledSegmentId, null);
  return false;
}

/**
 * The turn that started a goal goes on to work on it, and the cap counts that work without stopping it halfway. When the turn
 * ends at the cap, the goal pauses as a check would.
 */
export async function settleGoalStart(auth: MemberAuth, turn: string) {
  const orgId = memberScope(auth)?.orgId;
  const goal = orgId && billingEnabled() && !isGoalWake(auth.current) && await goalStartedBy(orgId, turn);
  if (goal && await goalSpend(orgId, goal.id) >= goal.capMicros!) await pauseGoalWithNotice(orgId, goal.id, "cap", goal.capMicros!);
}

export async function settleGoal(auth: MemberAuth, failed = false) {
  if (!isGoalWake(auth.current) || !await goalMayRun(auth)) return;
  const { orgId, goalId, scheduledSegmentId } = auth.current!.attributes as Record<string, string>;
  await retryGoal(orgId, goalId, scheduledSegmentId, { failed });
}
