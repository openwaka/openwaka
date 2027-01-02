import { acceptGoal, billingEnabled, changeVisibleGoal, db, endGoalOffer, goalChannels, goalCheckCost, goalOffer, goalSpend, goalSpends, goalTalkSpend, listOwnGoals, offerGoal, parseWebThreadId, readCreditUsd, changeGoalReaders, pendingGoalShare, type ShareAttempt, tables, untitledGoals, visibleGoalReplacements, visibleGoals, GoalThreadBusy, type GoalRow } from "@waka/db";
import { GOAL_CHECK_CREDITS } from "@waka/protocol/goal-plan";
import { and, asc, eq, inArray } from "drizzle-orm";
import { callSlackApi } from "eve/channels/slack";
import { z } from "zod";

import { reviewGoalShare } from "./goal-share-review";
import { goalDeliveries } from "./chat-file";
import { webGoalRoom } from "../../agent/lib/web-conversation";
import { handoverEntry, handoverRoom } from "../../agent/lib/goal-handover";
import { slackThreadTarget } from "../../agent/lib/slack-auth";
import { readSlackRoom, slackChannelMembers, SLACK_VERIFICATION_MS, verificationApi } from "../../agent/lib/slack-channel-meta";
import { clearDeniedSlackWatches } from "../../agent/lib/slack-event-access";
import { scheduledSlackMember } from "../../agent/lib/slack-member";
import { verifiedTeamsConversation } from "../../agent/lib/teams-directory";
import { conversationLink } from "../../agent/lib/teams-private-chat";
import { readTeamsDestination } from "../../agent/lib/teams-scheduled";
import { captureProductEvent } from "../analytics/product-server";
import { syncSubscription } from "../app-subscriptions";
import { creditsToMicros } from "../billing-model";
import { wholeCredits } from "../credits";
import { isUnifiedGoalsEnabled, isWebGoalsEnabled } from "../feature-flags";
import { goalLinkPath, waitsLong, type GoalDetail, type GoalOrigin, type GoalState, type GoalSummary, type GoalWatch, type TeamGoals } from "../goals";
import { bestEffortNotice, sendNotice } from "../notification-emails";
import { slackConnectionForTeam, slackOpenUrl } from "../slack-connection";
import type { OrgActor } from "./org-context";

const capCredits = z.number().int().positive().max(1_000_000_000);
const handoverSchema = z.union([
  // Without a person, the owner takes the offer back or the offered person declines.
  z.strictObject({ action: z.literal("offer"), memberId: z.string().min(1).nullable() }),
  // A new cap counts only when the old goal has no credits left to pass on.
  z.strictObject({ action: z.literal("accept"), capCredits: capCredits.optional() }),
]);

const changeSchema = z.union([
  handoverSchema,
  z.strictObject({ action: z.literal("preview_restart") }),
  z.strictObject({ action: z.literal("restart_share"), revision: z.string().regex(/^[a-f0-9]{64}$/) }),
  z.strictObject({ action: z.literal("cancel_share"), id: z.uuid() }),
  z.strictObject({ action: z.literal("people"), memberIds: z.array(z.string().min(1)).max(20) }),
  z.strictObject({ action: z.literal("visibility"), visibility: z.enum(["personal", "org"]) }),
  z.strictObject({ action: z.enum(["pause", "complete", "resume", "stop"]) }),
  z.strictObject({ action: z.literal("reopen"), capCredits: capCredits.optional() }),
  z.strictObject({ action: z.literal("cap"), capCredits }),
]);

/** Goals belong to one member, so every read and change takes the caller's current membership. */
async function creatorOf({ organizationId, userId }: OrgActor) {
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
  return member ? { organizationId, userId, memberId: member.id } : null;
}
type Creator = NonNullable<Awaited<ReturnType<typeof creatorOf>>>;

function stateOf({ status, board }: Pick<GoalRow, "status" | "board">): GoalState {
  if (status === "completed") return "done";
  if (status === "cancelled") return "stopped";
  if (status === "paused") return "paused";
  return board?.approval || board?.waitingFor ? "waiting" : "active";
}

const connectionOf = async (organizationId: string) =>
  await db.query.slackConnection.findFirst({ where: { organizationId }, columns: { slackTeamId: true, appId: true } }) ?? null;

/** The team's Slack for these pages. Without a readable token, goals still show, without channel names and thread links. */
async function slackOf(organizationId: string) {
  const connection = await connectionOf(organizationId);
  const live = connection && await slackConnectionForTeam(connection.slackTeamId).catch(() => null);
  return { openUrl: slackOpenUrl(connection), botToken: live?.botToken ?? null, teamId: connection?.slackTeamId, signal: AbortSignal.timeout(SLACK_VERIFICATION_MS) };
}
type Slack = Awaited<ReturnType<typeof slackOf>>;

// Slack answers about 50 of these a minute for a workspace, and Waka needs the same call before it speaks in a channel.
const ROOM_TTL_MS = 60_000;
const rooms = new Map<string, { room: Awaited<ReturnType<typeof readSlackRoom>>; expiresAt: number }>();

async function channelRoom(botToken: string, teamId: string, channel: string, signal: AbortSignal) {
  const key = `${teamId}:${channel}`, now = Date.now(), kept = rooms.get(key);
  if (kept && kept.expiresAt > now) return kept.room;
  const room = await readSlackRoom(botToken, channel, signal);
  for (const [id, { expiresAt }] of rooms) if (expiresAt <= now) rooms.delete(id);
  if (room.audience !== "unknown") rooms.set(key, { room, expiresAt: now + ROOM_TTL_MS });
  return room;
}

/**
 * The Slack channels with goals that this member can open with their linked account, which Slack must confirm as a
 * full member: public channels, and those the account is in now. A group DM is a private chat like a DM. Whatever Slack does
 * not answer in time is left out, so its goals and private channel names stay hidden.
 */
async function openChannelDetails({ organizationId, userId }: Creator, channels: string[], slack?: Slack): Promise<Map<string, string | null>> {
  const unique = [...new Set(channels.filter((channel) => Boolean(channel) && !channel.startsWith("D")))];
  if (!unique.length) return new Map();
  const { botToken, teamId, signal } = slack ?? await slackOf(organizationId);
  if (!botToken || !teamId) return new Map();
  const linked = async () => {
    const user = await db.query.user.findFirst({ where: { id: userId }, columns: { email: true } });
    return user && (await scheduledSlackMember(botToken, teamId, organizationId, user.email, undefined, signal))?.slackUserId;
  };
  let account: ReturnType<typeof linked> | undefined;
  const entries = await Promise.all(unique.map(async (channel) => {
    const room = await channelRoom(botToken, teamId, channel, signal);
    if (room.audience === "unknown" || room.isGroupDm) return null;
    const [slackUserId, members] = await Promise.all([
      account ??= linked().catch(() => undefined), room.isPublic ? null : slackChannelMembers(botToken, channel, signal),
    ]);
    if (!slackUserId || (!room.isPublic && !members?.has(slackUserId))) return null;
    return [channel, room.channelName ?? null] as const;
  }));
  return new Map(entries.filter((entry): entry is readonly [string, string | null] => entry !== null));
}

async function openChannels(creator: Creator, channels: string[]) {
  const accessible = await openChannelDetails(creator, channels);
  return channels.filter((channel) => accessible.has(channel));
}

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

/** Only resolve an original thread on demand. A destination for new posts has no message to open. */
export async function taskThreadUrl(actor: OrgActor, chat: { platform: string; channelId: string }) {
  // Share one deadline across directory checks and link resolution. A slow provider must not block the detail view.
  const signal = AbortSignal.timeout(1_500);
  return Promise.race([
    resolveTaskThread(actor, chat, signal),
    new Promise<undefined>(resolve => signal.addEventListener("abort", () => resolve(undefined), { once: true })),
  ]);
}

async function resolveTaskThread(actor: OrgActor, chat: { platform: string; channelId: string }, signal: AbortSignal) {
  if (chat.platform === "teams") {
    const target = readTeamsDestination(chat.channelId);
    if (!target?.fields.teamsReplyToId || !await verifiedTeamsConversation(actor.organizationId, actor.userId, target.fields, signal)) return;
    return (await conversationLink({ ...target.fields, orgId: actor.organizationId }, "en"))?.url;
  }
  if (chat.platform !== "slack") return;
  const target = slackThreadTarget(chat.channelId);
  if (!target.threadTs) return;
  const creator = await creatorOf(actor);
  if (!creator) return;
  const slack = { ...await slackOf(actor.organizationId), signal };
  if (!target.channelId.startsWith("D") && !(await openChannelDetails(creator, [target.channelId], slack)).has(target.channelId)) return;
  const link = await threadUrl(slack, target);
  if (link && link !== slack.openUrl && link.startsWith("https://")) return link;
}

type Visible = Awaited<ReturnType<typeof visibleGoals>>[number];

async function peopleOf(rows: Visible[]) {
  const ids = rows.flatMap(({ row, platform }) => platform === "web" && row.chatId ? [row.chatId] : []);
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

const accessOf = ({ row, memberId, participant }: Visible, actor: { userId: string; memberId: string }) =>
  row.createdByUserId === actor.userId && memberId === actor.memberId ? "owner" : participant ? "participant" : "team";
/** Who reads the whole conversation here, of those who see the title. For a goal in Slack others get the overview and the way to its thread. */
const readsAll = (item: Visible, actor: { userId: string; memberId: string }) => item.platform === "web" || accessOf(item, actor) === "owner";

/** Batch the extra lookups for all rows, including on pages that poll the list. */
async function summaryData(actor: Creator, rows: Visible[], allSpends?: string[]) {
  const [people, replacements, spends] = await Promise.all([
    peopleOf(rows),
    visibleGoalReplacements(actor, rows.filter(({ row }) => row.status === "cancelled").map(({ row }) => row.id)),
    billingEnabled() ? goalSpends(actor.organizationId, allSpends ?? rows.filter(({ row }) => row.status === "paused").map(({ row }) => row.id)) : null,
  ]);
  return { people, replacements, spends };
}

function originOf(
  item: Visible,
  unified: boolean,
  accessibleChannels?: ReadonlyMap<string, string | null>,
): GoalOrigin | undefined {
  if (!unified) return undefined;
  if (item.platform === "slack") {
    const { channelId } = slackThreadTarget(item.threadId);
    const channelName = !channelId.startsWith("D") && accessibleChannels?.has(channelId)
      ? accessibleChannels.get(channelId) ?? undefined
      : undefined;
    return { app: "slack", ...(channelName ? { channelName } : {}) };
  }
  const board: GoalRow["board"] = item.row.board;
  if (item.platform === "web" && board?.postTo && readTeamsDestination(board.postTo)) {
    return { app: "teams" };
  }
  return undefined;
}

function summaryOf(
  item: Visible,
  actor: Creator,
  { people, replacements, spends }: Awaited<ReturnType<typeof summaryData>>,
  options?: { unified?: boolean; accessibleChannels?: ReadonlyMap<string, string | null>; slackUrl?: string | null },
): GoalSummary {
  const { row, platform, name, takeOver } = item, access = accessOf(item, actor), reads = readsAll(item, actor);
  // Without its owner no check runs. The next one that is due saves that.
  const state = takeOver ? "paused" : stateOf(row);
  const board: GoalRow["board"] = row.board;
  const replacedBy = replacements.get(row.id);
  const capped = Boolean(spends && row.capMicros !== null && (spends.get(row.id) ?? BigInt(0)) >= row.capMicros);
  const source = originOf(item, options?.unified === true, options?.accessibleChannels);
  return {
    createdAt: row.createdAt.toISOString(), ...(replacedBy && { replacedBy }), ...(capped && { capped: true as const }),
    pausedFor: takeOver ? "access" : state !== "paused" ? null : board?.pausedFor === "complete" ? "owner" : board?.pausedFor ?? (capped ? "credits" : "owner"),
    id: row.id, title: row.title, state, app: platform === "slack" ? "slack" : "web",
    mine: access === "owner", access, ...(takeOver && { takeOver: row.createdByUserId === actor.userId ? "returned" as const : "left" as const }), ...(reads && { people: people.get(row.chatId!) ?? [] }),
    ...(board?.shareId && { protectedHistory: true as const }),
    owner: { name, userId: row.createdByUserId }, visibility: row.visibility === "org" ? "org" : "personal",
    waitingSince: state === "waiting" ? board?.waitingSince ?? null : null,
    // What a goal asks can name people and mail, so only those who read its conversation get it.
    ...(reads && { waitingFor: state === "waiting" ? board?.approval ?? board?.waitingFor ?? null : null }),
    ...(reads && state === "waiting" && board?.approval && { approval: true as const }),
    steps: { done: board?.plan.filter(step => step.done).length ?? 0, total: board?.plan.length ?? 0 },
    progress: board?.progress ?? null, nextCheckAt: row.nextRunAt?.toISOString() ?? null,
    endedAt: state === "done" || state === "stopped" ? row.updatedAt.toISOString() : null,
    ...(source ? { source } : {}),
    ...(options?.unified && options.slackUrl !== undefined ? { slackUrl: options.slackUrl } : {}),
  };
}

export async function listGoalsForMember(actor: OrgActor, id?: string) {
  const creator = await creatorOf(actor);
  // Every page of the console reads this once a minute, so nothing here asks Slack.
  const [rows, slack, webGoals, unified] = await Promise.all([
    creator ? visibleGoals(creator, id) : [], connectionOf(actor.organizationId), isWebGoalsEnabled(actor.organizationId), isUnifiedGoalsEnabled(actor.organizationId),
  ]);
  const data = creator && await summaryData(creator, rows);
  return { goals: rows.map(item => summaryOf(item, creator!, data!, { unified })), slackUrl: slackOpenUrl(slack), webGoals };
}

/** The goals others have in Slack channels this member can open. Slack is asked about each channel, so only the Goals page reads this. */
export async function listChannelGoals(actor: OrgActor) {
  const [creator, unified] = await Promise.all([creatorOf(actor), isUnifiedGoalsEnabled(actor.organizationId)]);
  if (!creator) return unified ? { goals: [], ownSources: {} } : { goals: [] };
  const [otherChannels, ownRows] = await Promise.all([
    goalChannels(creator),
    unified ? visibleGoals(creator).then((rows) => rows.filter((item) => item.platform === "slack" && accessOf(item, creator) === "owner")) : Promise.resolve([]),
  ]);
  const ownChannelIds = ownRows
    .map((item) => slackThreadTarget(item.threadId).channelId)
    .filter((channelId) => !channelId.startsWith("D"));
  const accessible = await openChannelDetails(creator, [...otherChannels, ...ownChannelIds]);
  const allowedOtherChannels = otherChannels.filter((channel) => accessible.has(channel));
  const rows = allowedOtherChannels.length ? await visibleGoals(creator, undefined, allowedOtherChannels) : [];
  const others = rows.filter(item => item.platform === "slack" && accessOf(item, creator) !== "owner");
  const data = await summaryData(creator, others);
  if (!unified) return { goals: others.map(item => summaryOf(item, creator, data)) };

  const slack = (others.length > 0 || ownRows.length > 0) ? await slackOf(actor.organizationId) : null;
  const [goals, ownSourceEntries] = await Promise.all([
    Promise.all(others.map(async (item) =>
      summaryOf(item, creator, data, {
        unified: true,
        accessibleChannels: accessible,
        slackUrl: slack ? await threadUrl(slack, slackThreadTarget(item.threadId)) : null,
      }),
    )),
    Promise.all(ownRows.map(async (item) => {
      const origin = originOf(item, true, accessible);
      const url = slack ? await threadUrl(slack, slackThreadTarget(item.threadId)) : null;
      return [
        item.row.id,
        { app: "slack" as const, ...(origin?.channelName ? { channelName: origin.channelName } : {}), slackUrl: url },
      ] as const;
    })),
  ]);
  return { goals, ownSources: Object.fromEntries(ownSourceEntries) };
}

const STAGE: Record<GoalState, number> = { waiting: 0, active: 1, paused: 2, done: 3, stopped: 3 };

/** The team's goals for an admin: those whose title they may see, and of the others only how many each person has. */
export async function listTeamGoals(actor: OrgActor): Promise<TeamGoals> {
  const creator = await creatorOf(actor);
  if (!creator) return { goals: [], private: [] };
  const channels = await openChannels(creator, await goalChannels(creator));
  const [rows, untitled] = await Promise.all([visibleGoals(creator, undefined, channels), untitledGoals(creator, channels)]);
  const data = await summaryData(creator, rows, [...rows.map(({ row }) => row.id), ...untitled.map(({ id }) => id)]);
  const { spends } = data;
  const credits = (ids: string[]) => spends && { creditsUsed: wholeCredits(ids.reduce((sum, id) => sum + (spends.get(id) ?? BigInt(0)), BigInt(0)), readCreditUsd()) };
  const time = (at: string | null, missing: number) => at ? Date.parse(at) : missing;
  // What has waited longest, then what is checked next, then what is paused, then what ended.
  const goals = rows.map(item => ({ ...summaryOf(item, creator, data), ...credits([item.row.id]) })).sort((a, b) => STAGE[a.state] - STAGE[b.state]
    || (a.state === "waiting" ? time(a.waitingSince, 0) - time(b.waitingSince, 0)
      : a.state === "active" ? time(a.nextCheckAt, Number.MAX_SAFE_INTEGER) - time(b.nextCheckAt, Number.MAX_SAFE_INTEGER) : 0));
  const owners = Map.groupBy(untitled, ({ userId }) => userId);
  return { goals, private: [...owners.values()].map(own => ({
    name: own[0].name, open: own.length, ...credits(own.map(({ id }) => id)),
    waitingLong: own.filter((row) => {
      const board: GoalRow["board"] = row.board;
      return waitsLong({ state: stateOf(row), waitingSince: board?.waitingSince ?? null });
    }).length,
  })).sort((a, b) => b.waitingLong - a.waitingLong || b.open - a.open || a.name.localeCompare(b.name)) };
}

/** The names of these channels that Slack tells Waka. */
export async function slackChannelNames(organizationId: string, channelIds: Iterable<string>) {
  return channelNames(await slackOf(organizationId), channelIds);
}

/** The member's goals that wait for an answer. One that waits on a card is listed with the approvals. */
export async function goalsWithQuestion(actor: OrgActor) {
  const creator = await creatorOf(actor);
  return creator ? (await listOwnGoals(creator)).filter((row) => row.status === "active" && row.board?.waitingFor && !row.board.approval) : [];
}

/** The same goals for Activity, with the place each one runs in. */
export async function listGoalQuestions(actor: OrgActor, options?: { unified?: boolean }) {
  const rows = await goalsWithQuestion(actor);
  if (!rows.length) return [];
  const unified = options?.unified === true;
  const [slack, chats, creator] = await Promise.all([
    slackOf(actor.organizationId),
    db.query.chat.findMany({
      where: { organizationId: actor.organizationId, id: { in: rows.flatMap((row) => row.chatId ?? []) } },
      columns: { id: true, channelId: true },
    }),
    unified ? creatorOf(actor) : Promise.resolve(null),
  ]);
  const chatById = new Map(chats.map((chat) => [chat.id, chat]));
  const channels = new Map(chats.filter(chat => !parseWebThreadId(chat.channelId)).map(chat => [chat.id, slackThreadTarget(chat.channelId).channelId]));
  if (!unified) {
    const names = await channelNames(slack, channels.values());
    return rows.map((row) => {
      const channelId = channels.get(row.chatId!);
      return {
        goal: row,
        direct: !channelId || channelId.startsWith("D"),
        room: channelId ? names.get(channelId) ?? null : null,
        origin: undefined as "web" | "slack" | "teams" | undefined,
        slackUrl: null as string | null,
      };
    });
  }

  // Verify Slack channel access with the same permission check used on Goals pages so private channels or
  // permalinks are never exposed to anyone who cannot currently open the channel.
  const nonDmChannels = [...channels.values()].filter((id) => !id.startsWith("D"));
  const accessible = creator && nonDmChannels.length ? await openChannelDetails(creator, nonDmChannels) : new Map<string, string | null>();
  return Promise.all(
    rows.map(async (row) => {
      const chat = row.chatId ? chatById.get(row.chatId) : undefined;
      const channelId = row.chatId ? channels.get(row.chatId) : undefined;
      if (channelId && chat) {
        const isDm = channelId.startsWith("D");
        const canOpen = isDm || accessible.has(channelId);
        const room = isDm ? null : (accessible.get(channelId) ?? null);
        const slackUrl = canOpen ? await threadUrl(slack, slackThreadTarget(chat.channelId)) : null;
        return { goal: row, direct: isDm, room, origin: "slack" as const, slackUrl };
      }
      const isTeams = Boolean(row.board?.postTo && readTeamsDestination(row.board.postTo));
      return {
        goal: row,
        direct: true,
        room: null,
        origin: (isTeams ? "teams" : "web") as "web" | "teams",
        slackUrl: null as string | null,
      };
    }),
  );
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

async function creditsOf({ organizationId, id, status, capMicros }: GoalRow, owner: boolean, spent: bigint): Promise<NonNullable<GoalDetail["credits"]>> {
  const usd = readCreditUsd(), open = status === "active" || status === "paused";
  const [check, talk] = await Promise.all([
    open ? goalCheckCost(organizationId, id) : null, owner ? goalTalkSpend(organizationId, id) : null,
  ]);
  const left = capMicros! - spent;
  const reference = BigInt(creditsToMicros(GOAL_CHECK_CREDITS, usd));
  const estimate = check !== null && check > reference ? check : reference;
  return {
    used: wholeCredits(spent, usd), cap: wholeCredits(capMicros!, usd),
    ...(open && left > 0 && { checksLeft: Number(left / estimate) }),
    ...(talk && { talk: wholeCredits(talk, usd) }),
  };
}

/** Build the overview from an allowlist before loading any of the private fields. */
export async function getGoalForMember(actor: OrgActor, id: string): Promise<GoalDetail | null> {
  const [creator, unified] = await Promise.all([creatorOf(actor), isUnifiedGoalsEnabled(actor.organizationId)]);
  const otherChannels = creator ? await goalChannels(creator, id) : [];
  const accessible = creator ? await openChannelDetails(creator, otherChannels) : new Map<string, string | null>();
  const [item] = creator ? await visibleGoals(creator, id, otherChannels.filter((channel) => accessible.has(channel))) : [];
  if (!item) return null;
  const { row, threadId, platform } = item;
  const board: GoalRow["board"] = row.board;
  let detailChannels = accessible;
  if (unified && platform === "slack") {
    const { channelId } = slackThreadTarget(threadId);
    if (!channelId.startsWith("D") && !detailChannels.has(channelId)) {
      detailChannels = await openChannelDetails(creator!, [channelId]);
    }
  }
  const offer = platform === "web" ? await goalOffer(id) : null;
  const data = await summaryData(creator!, [item], [id]);
  const summary = summaryOf(item, creator!, data, { unified, accessibleChannels: detailChannels });
  const shared = {
    ...summary, plan: board?.plan.map(({ step, done }) => ({ step, done })) ?? [], result: board?.result ?? null,
    ...(data.spends ? { credits: await creditsOf(row, summary.mine && platform === "web", data.spends.get(id) ?? BigInt(0)) } : {}),
  };
  const slackUrl = async () => ({ slackUrl: await threadUrl(await slackOf(actor.organizationId), slackThreadTarget(threadId)) });
  if (!readsAll(item, creator!)) return { ...shared, ...await slackUrl() };
  const [earlier] = board?.takenFrom ? await visibleGoals(creator!, board.takenFrom) : [];
  const own = {
    ...shared, doneWhen: row.instruction,
    log: [...board?.log ?? []].reverse(), watches: await watchesOf(row),
    ...(offer && (shared.mine || offer.memberId === creator!.memberId) && { offer: { name: offer.name } }),
    ...(earlier && readsAll(earlier, creator!) && { earlier: earlier.row.id }),
  };
  if (platform === "web") {
    const room = board?.shareId ? await webGoalRoom({ ...creator!, orgId: actor.organizationId }, threadId) : null;
    if (board?.shareId && !shared.mine && (!room || room.share?.id !== board.shareId)) return null;
    const audience = shared.mine && board?.shareId ? { owner: true } as const : room?.share && { share: room.share.id };
    const deliveries = audience && row.chatId ? await goalDeliveries(actor.organizationId, row.chatId, audience) : undefined;
    const pending = shared.mine && unified && !room ? await pendingGoalShare(threadId, id) : undefined;
    const lost = shared.mine && unified && board?.shareId && await db.query.chatStateCache.findFirst({
      where: { keyPrefix: "web", cacheKey: "goal-history-lost:" + threadId, value: "true" }, columns: { value: true },
    });
    return { ...own, ...(lost && { historyLost: true }), ...(item.partialHistory && !room && { partialHistory: true }), ...(pending && { pendingShare: pending }), ...(shared.mine && unified && room?.share && { shareId: room.share.id }), ...(deliveries?.length && { deliveries }), conversation: shared.mine ? parseWebThreadId(threadId)?.conversation ?? undefined : threadId };
  }
  return { ...own, ...await slackUrl() };
}

type ChangeError = "invalid_input" | "not_found" | "conflict" | "goal_cap_too_low";
/** `goalId`: the new goal of the person who took one over. */
type ChangeResult = { ok: true; goalId?: string; preview?: import("../goals").GoalSharePreview; pending?: ShareAttempt; shared?: true; cancelled?: true } | { ok: false; error: ChangeError };

/** Offer a goal to someone in it, end that offer, or take the goal over: when it was offered, or once its owner left the team or came back. */
async function handOver(actor: OrgActor, creator: Creator, id: string, change: z.infer<typeof handoverSchema>): Promise<ChangeResult> {
  const [item] = await visibleGoals(creator, id);
  if (!item) return { ok: false, error: "not_found" };
  const done = (action: "offer" | "take_back" | "decline" | "accept" | "take_over", goalId?: string) => {
    captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: new Date() }, { action });
    return { ok: true, ...(goalId && { goalId }) } as const;
  };
  if (change.action === "accept") {
    const offer = await goalOffer(id), offered = offer?.memberId === creator.memberId;
    const { title, instruction, createdByUserId } = item.row, board: GoalRow["board"] = item.row.board;
    const [entry, postTo] = await Promise.all([
      handoverEntry(actor.userId, offered ? "offered" : createdByUserId === actor.userId ? "returned" : "left", item.name, title, instruction),
      handoverRoom(actor.organizationId, actor.userId, board?.postTo),
    ]);
    const result = await acceptGoal(creator, id, { entry, postTo,
      capMicros: change.capCredits === undefined ? undefined : BigInt(creditsToMicros(change.capCredits, readCreditUsd())) });
    return result.error ? { ok: false, error: result.error } : done(offered ? "accept" : "take_over", result.id);
  }
  if (change.memberId === null) {
    const result = await endGoalOffer(creator, id);
    return result.error ? { ok: false, error: result.error } : done(result.by === "owner" ? "take_back" : "decline");
  }
  const result = await offerGoal(creator, id, change.memberId);
  if (result.error) return { ok: false, error: result.error };
  await bestEffortNotice(() => sendNotice(result.recipients, {
    kind: "goal_shared", offer: true, owner: result.owner, title: result.title, path: goalLinkPath(actor.organizationId, id),
  }));
  return done("offer");
}

/** Pause, resume, stop, hand over or change the credit cap. The goal service decides; its refusal is named here for the page. */
export async function changeGoalForMember(actor: OrgActor, id: string, body: unknown, after?: (work: () => Promise<void>) => void): Promise<ChangeResult> {
  const input = changeSchema.safeParse(body);
  if (!input.success) return { ok: false, error: "invalid_input" };
  const creator = await creatorOf(actor);
  if (!creator) return { ok: false, error: "not_found" };
  const change = input.data;
  if (change.action === "offer" || change.action === "accept") return handOver(actor, creator, id, change);
  if (change.action === "preview_restart" || change.action === "restart_share") {
    if (!await isUnifiedGoalsEnabled(actor.organizationId)) return { ok: false, error: "invalid_input" };
    const result = await reviewGoalShare(creator, id, change.action === "restart_share" ? change.revision : undefined);
    if (result.ok && "shared" in result) {
      captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: new Date() }, { action: "restart_share" });
    }
    return result;
  }
  if (change.action === "cancel_share") {
    if (!await isUnifiedGoalsEnabled(actor.organizationId)) return { ok: false, error: "invalid_input" };
    const result = await changeGoalReaders(creator, id, [], { action: "cancel", id: change.id });
    if ("shared" in result || "cancelled" in result) return { ok: true, ...result };
    return { ok: false, error: ("error" in result && result.error) || "conflict" };
  }
  const enabled = (change.action === "people" || (change.action === "visibility" && change.visibility === "org")) &&
    await isUnifiedGoalsEnabled(actor.organizationId);
  if (change.action === "people" || (enabled && change.action === "visibility" && change.visibility === "org")) {
    const readers = change.action === "people" ? change.memberIds : null;
    const save = async (commit?: string): Promise<ChangeResult> => {
      const result = await changeGoalReaders(creator, id, readers, commit ? { action: "commit", id: commit } : enabled ? { action: "queue" } : undefined);
      if ("error" in result && result.error) return { ok: false, error: result.error };
      if ("pending" in result) {
        // This work belongs to the request, even after the browser navigates away. Reads never run it.
        const finish = async () => {
          await new Promise(resolve => setTimeout(resolve, 6000));
          return save(result.pending.id);
        };
        if (!after) return finish();
        after(async () => {
          try { await finish(); } catch { console.warn("Goal sharing did not complete"); }
        });
        return { ok: true, pending: result.pending };
      }
      if (!("recipients" in result)) return { ok: false, error: "conflict" };
      captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: new Date() }, { action: change.action });
      if (result.recipients.length) await bestEffortNotice(() => sendNotice(result.recipients, {
        kind: "goal_shared", owner: result.owner, title: result.title, path: goalLinkPath(actor.organizationId, id),
      }));
      return { ok: true };
    };
    return save();
  }
  const capMicros = "capCredits" in change && change.capCredits !== undefined ? BigInt(creditsToMicros(change.capCredits, readCreditUsd())) : undefined;
  try {
    const command = change.action === "cap" ? { action: change.action, capMicros: capMicros! }
      : change.action === "reopen" ? { action: change.action, capMicros } : change;
    const row = await changeVisibleGoal(creator, id, command, syncSubscription);
    if (change.action === "resume" || change.action === "reopen") await clearDeniedSlackWatches(id);
    captureProductEvent("waka_goal_changed", { userId: actor.userId, orgId: actor.organizationId, at: change.action === "visibility" ? new Date() : row.updatedAt }, { action: change.action });
    return { ok: true };
  } catch (error) {
    const [item] = await visibleGoals(creator, id);
    if (!item || ((item.row.createdByUserId !== actor.userId || item.memberId !== creator.memberId) && !(actor.role === "admin" && change.action === "cap" && item.row.visibility === "org"))) return { ok: false, error: "not_found" };
    if (change.action === "visibility" && item.platform !== "web") return { ok: false, error: "invalid_input" };
    const goal = item.row;
    const eligible = change.action === "reopen" ? ["completed", "paused"] : change.action === "complete" ? ["active"] : ["active", "paused"];
    if (!eligible.includes(goal.status) || error instanceof GoalThreadBusy) return { ok: false, error: "conflict" };
    if (billingEnabled() && (change.action === "cap" || change.action === "resume" || change.action === "reopen") && await goalSpend(actor.organizationId, id) >= (capMicros ?? goal.capMicros!)) return { ok: false, error: "goal_cap_too_low" };
    throw error;
  }
}
