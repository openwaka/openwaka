import { billingEnabled, changeVisibleGoal, db, goalSpend, listOwnGoals, parseWebThreadId, readCreditUsd, setGoalPeople, tables, visibleGoals, type GoalRow } from "@waka/db";
import { and, asc, eq, inArray } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";
import { z } from "zod";

import { slackThreadTarget } from "../../agent/lib/slack-auth";
import { readSlackRoom, SLACK_VERIFICATION_MS, verificationApi } from "../../agent/lib/slack-channel-meta";
import type { ActivityGoal } from "../activity";
import { captureProductEvent } from "../analytics/product-server";
import { creditsToMicros } from "../billing-model";
import { wholeCredits } from "../credits";
import { isWebGoalsEnabled } from "../feature-flags";
import type { GoalDetail, GoalState, GoalSummary, GoalWatch } from "../goals";
import { bestEffortNotice, sendNotice } from "../notification-emails";
import { slackConnectionForTeam, slackOpenUrl } from "../slack-connection";
import type { OrgActor } from "./org-context";

const changeSchema = z.union([
  z.strictObject({ action: z.literal("people"), memberIds: z.array(z.string().min(1)).max(20) }),
  z.strictObject({ action: z.literal("visibility"), visibility: z.enum(["personal", "org"]) }),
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

type Visible = Awaited<ReturnType<typeof visibleGoals>>[number];

async function peopleOf(rows: Visible[], actor: { userId: string; memberId: string }) {
  const ids = rows.flatMap(({ row, memberId, platform, participant }) =>
    platform === "web" && (participant || (actor.userId === row.createdByUserId && actor.memberId === memberId)) && row.chatId ? [row.chatId] : []);
  const people = new Map<string, NonNullable<GoalSummary["people"]>>();
  if (ids.length) {
    const { chatParticipant: grant, member, user } = tables;
    const members = await db.select({ chatId: grant.chatId, memberId: member.id, name: user.name }).from(grant)
      .innerJoin(member, and(eq(member.id, grant.memberId), eq(member.organizationId, grant.organizationId)))
      .innerJoin(user, eq(user.id, member.userId)).where(inArray(grant.chatId, ids)).orderBy(grant.createdAt, member.id);
    for (const { chatId, ...person } of members) people.set(chatId, [...people.get(chatId) ?? [], person]);
  }
  return people;
}

function summaryOf({ row, platform, threadId, name, memberId, participant }: Visible, actor: { userId: string; memberId: string },
  people: Awaited<ReturnType<typeof peopleOf>>, names?: Map<string, string | null>): GoalSummary {
  const mine = row.createdByUserId === actor.userId && memberId === actor.memberId;
  const access = mine ? "owner" : participant ? "participant" : "team";
  const state = stateOf(row);
  const board: GoalRow["board"] = row.board;
  const channelId = platform === "slack" ? slackThreadTarget(threadId).channelId : null;
  return {
    id: row.id, title: row.title, state, app: channelId ? "slack" : "web",
    mine, access, ...(access !== "team" && { people: people.get(row.chatId!) ?? [] }),
    owner: { name }, visibility: row.visibility === "org" ? "org" : "personal",
    waitingSince: state === "waiting" ? board?.waitingSince ?? null : null,
    // What a goal asks can name people and mail, so only those who read its conversation get it.
    ...(access !== "team" && { waitingFor: state === "waiting" ? board?.approval ?? board?.waitingFor ?? null : null }),
    ...(access !== "team" && state === "waiting" && board?.approval && { approval: true as const }),
    steps: { done: board?.plan.filter(step => step.done).length ?? 0, total: board?.plan.length ?? 0 },
    progress: board?.progress ?? null, nextCheckAt: row.nextRunAt?.toISOString() ?? null,
    endedAt: state === "done" || state === "stopped" ? row.updatedAt.toISOString() : null,
    ...(channelId && { direct: channelId.startsWith("D"), channelName: names?.get(channelId) ?? null }),
  };
}

export async function listGoalsForMember(actor: OrgActor) {
  const creator = await creatorOf(actor);
  const [rows, slack, webGoals] = await Promise.all([
    creator ? visibleGoals(creator) : [], slackOf(actor.organizationId), isWebGoalsEnabled(actor.organizationId),
  ]);
  const [names, people] = await Promise.all([
    channelNames(slack, rows.filter(item => item.platform === "slack").map(item => slackThreadTarget(item.threadId).channelId)),
    peopleOf(rows, creator!),
  ]);
  return { goals: rows.map(item => summaryOf(item, creator!, people, names)), slackUrl: slack.openUrl, webGoals };
}

/** The member's goals that wait for an answer. One that waits on a card is listed with the approvals. */
export async function listGoalQuestions(actor: OrgActor): Promise<ActivityGoal[]> {
  const creator = await creatorOf(actor);
  const rows = creator ? (await listOwnGoals(creator)).filter((row) => row.status === "active" && row.board?.waitingFor && !row.board.approval) : [];
  if (!rows.length) return [];
  const [slack, chats] = await Promise.all([slackOf(actor.organizationId), db.query.chat.findMany({
    where: { organizationId: actor.organizationId, id: { in: rows.flatMap((row) => row.chatId ?? []) } }, columns: { id: true, channelId: true },
  })]);
  const channels = new Map(chats.filter(chat => !parseWebThreadId(chat.channelId)).map(chat => [chat.id, slackThreadTarget(chat.channelId).channelId]));
  const names = await channelNames(slack, channels.values());
  return rows.map((row) => {
    const channelId = channels.get(row.chatId!);
    if (!channelId) return { app: "web" as const, id: row.id, title: row.title, question: row.board!.waitingFor!, direct: true, room: null };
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

/** Build the team view from an allowlist before loading any of the private fields. */
export async function getGoalForMember(actor: OrgActor, id: string): Promise<GoalDetail | null> {
  const creator = await creatorOf(actor);
  const [item] = creator ? await visibleGoals(creator, id) : [];
  if (!item) return null;
  const { row, threadId, platform } = item;
  const { board } = row;
  const creditUsd = readCreditUsd();
  const shared = {
    ...summaryOf(item, creator!, await peopleOf([item], creator!)), plan: board?.plan.map(({ step, done }) => ({ step, done })) ?? [], result: board?.result ?? null,
    ...(billingEnabled() ? { credits: {
      used: wholeCredits(await goalSpend(actor.organizationId, id), creditUsd), cap: wholeCredits(row.capMicros!, creditUsd),
    } } : {}),
  };
  if (shared.access === "team") return shared;
  const own = {
    ...shared, doneWhen: row.instruction,
    log: [...board?.log ?? []].reverse(), watches: await watchesOf(row),
  };
  if (platform === "web") return { ...own, conversation: shared.access === "participant" ? threadId : parseWebThreadId(threadId)?.conversation ?? undefined };
  const slack = await slackOf(actor.organizationId);
  const thread = slackThreadTarget(threadId);
  const [names, slackUrl] = await Promise.all([channelNames(slack, [thread.channelId]), threadUrl(slack, thread)]);
  return { ...own, channelName: names.get(thread.channelId) ?? null, slackUrl };
}

type ChangeError = "invalid_input" | "not_found" | "conflict" | "goal_cap_too_low";

/** Pause, resume, stop or change the credit cap. The goal service decides; its refusal is named here for the page. */
export async function changeGoalForMember(actor: OrgActor, id: string, body: unknown): Promise<{ ok: true } | { ok: false; error: ChangeError }> {
  const input = changeSchema.safeParse(body);
  if (!input.success) return { ok: false, error: "invalid_input" };
  const creator = await creatorOf(actor);
  if (!creator) return { ok: false, error: "not_found" };
  const change = input.data;
  if (change.action === "people") {
    const result = await setGoalPeople(creator, id, change.memberIds);
    if (result.error) return { ok: false, error: result.error };
    captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: new Date() }, { action: "people" });
    await bestEffortNotice(() => sendNotice(result.recipients, {
      kind: "goal_shared", owner: result.owner, title: result.title, path: `/goals/${id}`,
    }));
    return { ok: true };
  }
  const capMicros = change.action === "cap" ? BigInt(creditsToMicros(change.capCredits, readCreditUsd())) : null;
  try {
    const row = await changeVisibleGoal(creator, id, change.action === "cap" ? { action: "cap", capMicros: capMicros! } : change);
    captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: change.action === "visibility" ? new Date() : row.updatedAt }, { action: change.action });
    return { ok: true };
  } catch (error) {
    const [item] = await visibleGoals(creator, id);
    if (!item || ((item.row.createdByUserId !== actor.userId || item.memberId !== creator.memberId) && !(actor.role === "admin" && change.action === "cap" &&
        item.row.visibility === "org" && !await db.query.chatParticipant.findFirst({ where: { chatId: item.row.chatId! } })))) return { ok: false, error: "not_found" };
    if (change.action === "visibility" && item.platform !== "web") return { ok: false, error: "invalid_input" };
    const goal = item.row;
    if (goal.status !== "active" && goal.status !== "paused") return { ok: false, error: "conflict" };
    if ((change.action === "cap" || change.action === "resume") && await goalSpend(actor.organizationId, id) >= (capMicros ?? goal.capMicros!)) return { ok: false, error: "goal_cap_too_low" };
    throw error;
  }
}
