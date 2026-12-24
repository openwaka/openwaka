import { billingEnabled, changeOwnGoal, db, listOwnGoals, readCreditUsd, readOwnGoal, tables, type GoalRow } from "@waka/db";
import { and, asc, eq } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";
import { z } from "zod";

import { slackThreadTarget } from "../../agent/lib/slack-auth";
import { readSlackRoom, SLACK_VERIFICATION_MS, verificationApi } from "../../agent/lib/slack-channel-meta";
import type { ActivityGoal } from "../activity";
import { captureProductEvent } from "../analytics/product-server";
import { creditsToMicros } from "../billing-model";
import { wholeCredits } from "../credits";
import type { GoalDetail, GoalState, GoalSummary, GoalWatch } from "../goals";
import { slackConnectionForTeam, slackOpenUrl } from "../slack-connection";
import type { OrgActor } from "./org-context";

const changeSchema = z.union([
  z.strictObject({ action: z.enum(["pause", "resume", "stop"]) }),
  z.strictObject({ action: z.literal("cap"), capCredits: z.number().int().positive().max(1_000_000_000) }),
]);

/** Goals belong to one member, so every read and change takes the caller's current membership. */
async function creatorOf({ organizationId, userId }: OrgActor) {
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
  return member ? { organizationId, userId, memberId: member.id } : null;
}

function stateOf({ status, board }: GoalRow): GoalState {
  if (status === "completed") return "done";
  if (status === "cancelled") return "stopped";
  if (status === "paused") return "paused";
  return board?.approval || board?.waitingFor ? "waiting" : "active";
}

/** The team's Slack for these pages. Without a readable token, goals still show, without channel names and thread links. */
async function slackOf(organizationId: string) {
  const connection = await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true, appId: true } }) ?? null;
  const live = connection && await slackConnectionForTeam(connection.slackTeamId).catch(() => null);
  return { openUrl: slackOpenUrl(connection), botToken: live?.botToken ?? null, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) };
}
type Slack = Awaited<ReturnType<typeof slackOf>>;

async function channelNames({ botToken, signal }: Slack, channelIds: Iterable<string>) {
  const names = await Promise.all([...new Set(channelIds)].map(async (id) => {
    if (!botToken || id.startsWith("D")) return [id, null] as const;
    return [id, (await readSlackRoom(botToken, id, signal)).channelName ?? null] as const;
  }));
  return new Map(names);
}

async function threadUrl({ openUrl, botToken, signal }: Slack, { channelId, threadTs }: ReturnType<typeof slackThreadTarget>) {
  const link = botToken && await callSlackApi({
    botToken, api: verificationApi(signal), operation: "chat.getPermalink", body: { channel: channelId, message_ts: threadTs },
  }).catch(() => null);
  return link && link.ok && typeof link.permalink === "string" ? link.permalink : openUrl;
}

function summaryOf(row: GoalRow, channelId: string, names: Map<string, string | null>): GoalSummary {
  const state = stateOf(row);
  return {
    id: row.id, title: row.title, state,
    progress: row.board?.progress ?? null,
    nextCheckAt: row.nextRunAt?.toISOString() ?? null,
    // A closed goal takes no more changes, so its last change is the end.
    endedAt: state === "done" || state === "stopped" ? row.updatedAt.toISOString() : null,
    direct: channelId.startsWith("D"),
    channelName: names.get(channelId) ?? null,
  };
}

/** The member's own goals: unfinished first, then newest first. */
export async function listGoalsForMember(actor: OrgActor): Promise<{ goals: GoalSummary[]; slackUrl: string | null }> {
  const creator = await creatorOf(actor);
  const [rows, slack] = await Promise.all([creator ? listOwnGoals(creator) : [], slackOf(actor.organizationId)]);
  const chats = await db.query.chat.findMany({
    where: { organizationId: actor.organizationId, id: { in: rows.flatMap((row) => row.chatId ?? []) } }, columns: { id: true, channelId: true },
  });
  const channels = new Map(chats.map((chat) => [chat.id, slackThreadTarget(chat.channelId).channelId]));
  const names = await channelNames(slack, channels.values());
  const goals = rows.map((row) => summaryOf(row, channels.get(row.chatId!)!, names));
  return { goals: [...goals.filter((goal) => !goal.endedAt), ...goals.filter((goal) => goal.endedAt)], slackUrl: slack.openUrl };
}

/** The member's goals that wait for an answer in Slack. One that waits on a card is listed with the approvals. */
export async function listGoalQuestions(actor: OrgActor): Promise<ActivityGoal[]> {
  const creator = await creatorOf(actor);
  const rows = creator ? (await listOwnGoals(creator)).filter((row) => row.status === "active" && row.board?.waitingFor && !row.board.approval) : [];
  if (!rows.length) return [];
  const [slack, chats] = await Promise.all([slackOf(actor.organizationId), db.query.chat.findMany({
    where: { organizationId: actor.organizationId, id: { in: rows.flatMap((row) => row.chatId ?? []) } }, columns: { id: true, channelId: true },
  })]);
  const channels = new Map(chats.map((chat) => [chat.id, slackThreadTarget(chat.channelId).channelId]));
  const names = await channelNames(slack, channels.values());
  return rows.map((row) => {
    const channelId = channels.get(row.chatId!)!;
    return { id: row.id, title: row.title, question: row.board!.waitingFor!, direct: channelId.startsWith("D"), room: names.get(channelId) ?? null };
  });
}

/** What wakes the goal before its next check. Match values are provider IDs, so only their field names are used. */
async function watchesOf({ organizationId, id }: GoalRow): Promise<GoalWatch[]> {
  const { eventHandler: handler, eventSource: source } = tables;
  const rows = await db.select({ match: handler.match, kind: source.kind, name: source.name, trigger: source.appTriggerId })
    .from(handler).innerJoin(source, eq(source.id, handler.sourceId))
    .where(and(eq(handler.organizationId, organizationId), eq(handler.reminderId, id), eq(handler.status, "active"), eq(source.status, "active")))
    .orderBy(asc(handler.createdAt));
  return rows.map(({ match, kind, name, trigger }) => ({
    name,
    on: trigger === "gmail.on_message_received" ? "email" : kind !== "slack_channel" ? "event" : match?.threadId ? "reply" : "message",
  }));
}

/** One of the member's own goals. Null for anyone else's, also for an admin. */
export async function getGoalForMember(actor: OrgActor, id: string): Promise<GoalDetail | null> {
  const creator = await creatorOf(actor);
  const row = creator && await readOwnGoal(creator, id);
  if (!row) return null;
  const [chat, slack, watches] = await Promise.all([
    db.query.chat.findFirst({ where: { organizationId: actor.organizationId, id: row.chatId! }, columns: { channelId: true } }),
    slackOf(actor.organizationId),
    watchesOf(row),
  ]);
  const thread = slackThreadTarget(chat!.channelId);
  const [names, slackUrl] = await Promise.all([channelNames(slack, [thread.channelId]), threadUrl(slack, thread)]);
  const { board } = row;
  const creditUsd = readCreditUsd();
  return {
    ...summaryOf(row, thread.channelId, names),
    doneWhen: row.instruction, waitingFor: board?.approval ?? board?.waitingFor ?? null, plan: board?.plan ?? [],
    log: [...board?.log ?? []].reverse(), result: board?.result ?? null, watches, slackUrl,
    ...(billingEnabled() ? { credits: { used: wholeCredits(row.spentMicros, creditUsd), cap: wholeCredits(row.capMicros!, creditUsd) } } : {}),
  };
}

type ChangeError = "invalid_input" | "not_found" | "conflict" | "goal_cap_too_low";

/** Pause, resume, stop or change the credit cap. The goal service decides; its refusal is named here for the page. */
export async function changeGoalForMember(actor: OrgActor, id: string, body: unknown): Promise<{ ok: true } | { ok: false; error: ChangeError }> {
  const input = changeSchema.safeParse(body);
  if (!input.success) return { ok: false, error: "invalid_input" };
  const creator = await creatorOf(actor);
  if (!creator) return { ok: false, error: "not_found" };
  const change = input.data;
  const capMicros = change.action === "cap" ? BigInt(creditsToMicros(change.capCredits, readCreditUsd())) : null;
  try {
    const row = await changeOwnGoal(creator, id, change.action === "cap" ? { action: "cap", capMicros: capMicros! } : change);
    captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: row.updatedAt }, { action: change.action });
    return { ok: true };
  } catch (error) {
    const goal = await readOwnGoal(creator, id);
    if (!goal) return { ok: false, error: "not_found" };
    if (goal.status !== "active" && goal.status !== "paused") return { ok: false, error: "conflict" };
    if ((change.action === "cap" || change.action === "resume") && goal.spentMicros >= (capMicros ?? goal.capMicros!)) return { ok: false, error: "goal_cap_too_low" };
    throw error;
  }
}
