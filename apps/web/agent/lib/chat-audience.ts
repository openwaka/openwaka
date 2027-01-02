import { db, eventSourceAllowsExternal, parseWebThreadId } from "@waka/db";

import { cloudBrowserSwitch, isMemberCustomToolsAllowed } from "../../lib/api/team-settings";
import { resolveSlackChannelPolicy } from "../../lib/slack-channel-policy";
import { slackConnectionForTeam } from "../../lib/slack-connection";
import { patientTeamsCheck, teamsChecked, teamsUnanswered, teamsVerificationDeadline } from "./teams-channel-members";
import { verifiedTeamsConversation } from "./teams-directory";
import { scheduledTeamsPrincipal, teamsRun } from "./teams-scheduled";
import { isGoalWake } from "./goal-auth";
import { hasSlackReview } from "./slack-external-review";
import { slackThreadTarget } from "./slack-auth";
import { readSlackRoom, slackChannelMembers, SLACK_VERIFICATION_MS, slackUnanswered, slackWorthRetrying, verifiedSlackAudience, type CanvasComment, type SlackAudience } from "./slack-channel-meta";
import { resolveSlackMember, scheduledSlackMember } from "./slack-member";
import { isExternalSlackSender, isSlackGuest, memberScope, requireMember, verifiedExternalSlackRoom, type MemberAuth } from "./tool-support";
import { webGoalRoom } from "./web-conversation";

export type SlackReviewRecipient = { userId: string; memberId: string; slackUserId: string };
type ChatAudience = {
  audience: SlackAudience;
  room?: [string, string];
  channelName?: string;
  canvas?: CanvasComment;
  isGroupDm?: boolean;
  teamAllowed: boolean;
  /** Who could not answer, so an unknown audience does not mean that access ended. */
  unanswered?: "Slack" | "Teams";
  /** An external Teams room where only the connections an admin marked for external channels may be used. */
  connectionsAllowed?: true;
  personalAccountsOnly?: boolean;
  policy?: Awaited<ReturnType<typeof resolveSlackChannelPolicy>>;
  recipient?: SlackReviewRecipient;
};
const unknown: ChatAudience = { audience: "unknown", teamAllowed: false };

async function slackRoom(auth: MemberAuth, signal: AbortSignal): Promise<ChatAudience> {
  const identity = memberScope(auth);
  const attrs = auth.current?.attributes;
  if (!identity || !attrs || typeof attrs.slackTeamId !== "string") return unknown;
  if (isExternalSlackSender(auth)) {
    const verified = await verifiedExternalSlackRoom(auth, signal);
    return verified ? { ...verified, audience: "external", teamAllowed: true } : unknown;
  }
  const team = attrs.slackTeamId;
  const scheduled = !!attrs.scheduledOccurrenceId;
  const thread = scheduled ? attrs.threadId : attrs.slackThreadId;
  if (typeof thread !== "string") return unknown;
  const { channelId, threadTs } = slackThreadTarget(thread);
  const connection = await slackConnectionForTeam(team, true);
  if (connection?.organizationId !== identity.orgId) return unknown;
  // Never let a shared turn from a disconnected/swapped installation load accounts.
  if (auth.current?.issuer?.startsWith("slack:") && !auth.current.issuer.startsWith(`slack:${connection.id}:`)) return unknown;
  const { botToken, botUserId } = connection;
  const room = await readSlackRoom(botToken, channelId, signal);
  if (channelId.startsWith("D") && room.audience !== "direct") return unknown;
  const verified = [botUserId];
  let reviewRecipient: SlackReviewRecipient | undefined;
  if (scheduled) {
    // Thread replies need the same live room checks as new posts. A DM is bound to its peer below.
    if (room.audience !== "direct" && (room.archived || (room.isGroupDm ? !threadTs : !room.isMember))) return unknown;
    await requireMember(auth);
    const recipient = identity.memberId ?? attrs.scheduledRecipientMemberId;
    if (recipient === undefined && attrs.scheduledVisibility === "org") {
      // Installation-bound tasks have no member to authorize workspace discovery.
      if (room.audience === "public" || room.audience === "private") {
        const audience = await verifiedSlackAudience(room.audience, botToken, team, channelId, verified, signal);
        return { audience, room: [team, channelId], teamAllowed: teamAudience(audience),
          personalAccountsOnly: false };
      }
      if (room.audience !== "external") return unknown;
      const policy = await resolveSlackChannelPolicy(identity.orgId, team, channelId);
      return { audience: "external", room: [team, channelId], policy, personalAccountsOnly: false,
        teamAllowed: policy.enabled && policy.workspaceAllowExternal && policy.allowExternalPrompt };
    }
    if (typeof recipient !== "string" || (room.audience === "direct" && !room.peer)) return unknown;
    const member = await db.query.member.findFirst({
      where: { id: recipient, organizationId: identity.orgId, ...(identity.userId && { userId: identity.userId }) },
      columns: { userId: true }, with: { user: { columns: { email: true } } },
    });
    if (!member) return unknown;
    const peer = room.audience === "direct" ? room.peer : undefined;
    const linked = await scheduledSlackMember(botToken, team, identity.orgId, member.user.email, peer, signal);
    if (linked?.id !== recipient) return unknown;
    if (attrs.goalId) {
      if (attrs.slackUserId && linked.slackUserId !== attrs.slackUserId) return unknown;
      if (room.audience !== "direct" && (room.isGroupDm || (room.audience !== "public" && room.audience !== "private"))) return unknown;
    }
    // Goals require membership even in public channels. Ordinary tasks may use a public channel.
    if (room.audience !== "direct" && (attrs.goalId || room.audience !== "public")) {
      // For group DMs Slack omits is_member. Check both participants in the same list.
      const members = await slackChannelMembers(botToken, channelId, signal);
      if (!members?.has(linked.slackUserId) || (room.isGroupDm && !members.has(botUserId))) return unknown;
    }
    reviewRecipient = { userId: member.userId, memberId: recipient, slackUserId: linked.slackUserId };
  } else {
    const sender = attrs.slackUserId;
    if (typeof sender !== "string" || (room.audience === "direct" && room.peer !== sender)) return unknown;
    const linked = await resolveSlackMember(sender, team, false, true, signal);
    if (!linked || linked.memberId !== identity.memberId || linked.userId !== identity.userId || linked.orgId !== identity.orgId) return unknown;
    verified.push(sender);
  }
  const audience = await verifiedSlackAudience(room.audience, botToken, team, channelId, verified, signal);
  const policy = audience === "external" ? await resolveSlackChannelPolicy(identity.orgId, team, channelId) : undefined;
  const teamAllowed = teamAudience(audience) || !!(policy?.enabled && policy.workspaceAllowExternal);
  return { audience, room: [team, channelId], ...(room.isGroupDm && { isGroupDm: true }),
    ...(room.canvas && threadTs && !scheduled && { canvas: room.canvas }),
    ...(room.channelName ? { channelName: room.channelName } : {}), teamAllowed, policy, recipient: reviewRecipient,
    personalAccountsOnly: false };
}

// Leave `room` unset: callers read it as a Slack workspace and channel.
async function teamsRoom(auth: MemberAuth, signal: AbortSignal): Promise<ChatAudience> {
  const principal = auth.current;
  if (!principal) return unknown;
  const { teamsExternalFingerprint, teamsConnectionId } = principal.attributes;
  if (teamsExternalFingerprint !== undefined) {
    const { orgId } = memberScope(auth) ?? {};
    if (!orgId || typeof teamsConnectionId !== "string" || !await db.query.teamsConnection.findFirst({
      where: { id: teamsConnectionId, organizationId: orgId, allowExternalConnections: true }, columns: { id: true },
    })) return unknown;
    // Checks that the requester is still a member and the room still has the audience that was admitted.
    await requireMember(auth);
    return { audience: "external", teamAllowed: false, connectionsAllowed: true };
  }
  let verified: { scope: string } | undefined;
  if (scheduledTeamsPrincipal(principal)) {
    const checked = await patientTeamsCheck(() => teamsRun(principal), signal);
    if (checked.unanswered) teamsUnanswered();
    verified = checked.value;
  } else {
    const { orgId, userId, memberId } = await requireMember(auth);
    if (!userId || !memberId) return unknown;
    verified = await verifiedTeamsConversation(orgId, userId, principal.attributes, signal);
  }
  if (!verified) return unknown;
  return { audience: verified.scope === "personal" ? "direct" : "group", teamAllowed: true };
}

const TURN_CACHE_TTL_MS = 10 * 60_000;
const MAX_TURN_CACHE_ENTRIES = 512;
// Definitions assembled together share a failed Teams check instead of each retrying it. A later step checks again.
const TEAMS_FAILURE_TTL_MS = 10_000;

export function principalCacheKey(principal: NonNullable<MemberAuth["current"]>): string {
  const attrs = principal.attributes ?? {};
  return JSON.stringify([
    principal.authenticator,
    principal.principalType,
    principal.principalId,
    principal.issuer ?? null,
    attrs.orgId ?? null,
    attrs.memberId ?? null,
    attrs.userId ?? null,
    ...(principal.authenticator === "waka-teams" ? [
      attrs.teamsConnectionId, attrs.teamsTenantId, attrs.teamsUserId, attrs.teamsAadObjectId,
      attrs.teamsConversationType, attrs.teamsConversationId, attrs.teamsReplyToId, attrs.teamsServiceUrl,
      attrs.teamsExternalFingerprint, attrs.teamsFollow,
      attrs.scheduledTurnId, attrs.scheduledChatId, attrs.scheduledPlatform, attrs.scheduledContextMode,
    ] : []),
    attrs.webThreadId ?? null,
    attrs.webAudience ?? null,
    attrs.slackTeamId ?? null,
    attrs.slackUserId ?? null,
    attrs.slackThreadId ?? null,
    attrs.threadId ?? null,
    attrs.slackExternalSender ?? null,
    attrs.scheduledOccurrenceId ?? null,
    attrs.scheduledSegmentId ?? null,
    attrs.scheduledReminderId ?? null,
    attrs.scheduledVisibility ?? null,
    attrs.scheduledRecipientMemberId ?? null,
  ]);
}

function readTurnCache(key: string): Promise<ChatAudience> | undefined {
  const entry = turnReads.get(key);
  if (!entry) return undefined;
  if (entry.expiresAt <= Date.now()) {
    turnReads.delete(key);
    return undefined;
  }
  // Refresh LRU recency.
  turnReads.delete(key);
  turnReads.set(key, entry);
  return entry.promise;
}

function writeTurnCache(key: string, promise: Promise<ChatAudience>): void {
  turnReads.delete(key);
  if (turnReads.size >= MAX_TURN_CACHE_ENTRIES) {
    const oldest = turnReads.keys().next().value;
    if (oldest !== undefined) turnReads.delete(oldest);
  }
  turnReads.set(key, { promise, expiresAt: Date.now() + TURN_CACHE_TTL_MS });
}

// Share directory reads for one principal and turn across concurrent and sequential evaluations.
// Execution and delivery omit the cache key so live writes always perform a fresh check
// (coalescing only simultaneous in-flight lookups for the exact same principal).
const signalReads = new WeakMap<AbortSignal, Map<string, Promise<ChatAudience>>>();
const turnReads = new Map<string, { promise: Promise<ChatAudience>; expiresAt: number }>();
const inFlightReads = new Map<string, Promise<ChatAudience>>();

function withAbortSignal<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new DOMException("The operation was aborted.", "AbortError"));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => { signal.removeEventListener("abort", onAbort); resolve(value); },
      (error) => { signal.removeEventListener("abort", onAbort); reject(error); },
    );
  });
}

async function readRoom(auth: MemberAuth, retry = true): Promise<ChatAudience> {
  const teams = auth.current?.authenticator === "waka-teams";
  // A scheduled run waits out a rate limit. Each of its checks still has the usual deadline.
  const deadline = scheduledTeamsPrincipal(auth.current) ? AbortSignal.timeout(5 * 60_000)
    : teams ? teamsVerificationDeadline() : AbortSignal.timeout(SLACK_VERIFICATION_MS);
  const platform = teams ? "Teams" : "Slack";
  const { value: room, unanswered } = await teamsChecked(() => withAbortSignal((teams ? teamsRoom : slackRoom)(auth, deadline), deadline).catch(() => {
    console.warn(`${platform} audience lookup failed; falling back to restricted mode`);
    return unknown;
  }));
  if (room.audience !== "unknown") return room;
  // Every call of a step shares this check, so one slow answer from Slack would refuse them all. Ask once more from the start.
  if (!teams && retry && slackWorthRetrying(deadline)) return readRoom(auth, false);
  return (teams ? unanswered || deadline.aborted : slackUnanswered(deadline)) ? { ...room, unanswered: platform } : room;
}

function readRoomOnce(auth: MemberAuth, principalKey: string, signal?: AbortSignal): Promise<ChatAudience> {
  let pending = inFlightReads.get(principalKey);
  if (!pending) {
    pending = readRoom(auth).finally(() => {
      if (inFlightReads.get(principalKey) === pending) inFlightReads.delete(principalKey);
    });
    inFlightReads.set(principalKey, pending);
  }
  return signal ? withAbortSignal(pending, signal) : pending;
}

export async function chatAudience(auth: MemberAuth, readScope?: AbortSignal | { id: string } | null): Promise<ChatAudience> {
  const principal = auth.current;
  if (!principal) return unknown;
  // Set at admission when the goal has colleagues. The turn keeps it, whoever is added or removed meanwhile.
  if (principal.authenticator === "waka-web" && principal.attributes.webAudience) return { audience: "private", teamAllowed: true };
  if (principal.authenticator !== "waka-slack" && principal.authenticator !== "waka-teams") {
    return ["waka-web", "waka-telegram", "waka-whatsapp", "waka-imessage", "waka-email"].includes(principal.authenticator) ? { audience: "direct", teamAllowed: true } : unknown;
  }
  const key = principalCacheKey(principal) + (auth.refusedSlackGoal ? "\0reply" : "");
  if (readScope instanceof AbortSignal) {
    readScope.throwIfAborted();
    let cache = signalReads.get(readScope);
    if (!cache) signalReads.set(readScope, cache = new Map());
    let result = cache.get(key);
    if (!result) cache.set(key, result = readRoomOnce(auth, key, readScope));
    return result;
  }
  if (readScope && typeof readScope.id === "string" && readScope.id) {
    const turnKey = `${readScope.id}\0${key}`;
    const cached = readTurnCache(turnKey);
    if (cached) return cached;
    const result = readRoomOnce(auth, key);
    writeTurnCache(turnKey, result);
    if (principal.authenticator === "waka-teams") void result.then((room) => {
      const entry = turnReads.get(turnKey);
      if (room.audience === "unknown" && entry?.promise === result) entry.expiresAt = Date.now() + TEAMS_FAILURE_TTL_MS;
    });
    return result;
  }
  return readRoomOnce(auth, key);
}

type TurnAudienceContext = {
  session: { auth: MemberAuth };
  turn?: { id: string } | null;
  memo?: <T>(key: unknown, read: () => Promise<T>) => Promise<T>;
};

const turnAudienceByMemo = new WeakMap<NonNullable<TurnAudienceContext["memo"]>, Map<string, Promise<ChatAudience>>>();

/**
 * Resolve the Slack or Teams room audience once per turn for `defineDynamic` assembly.
 * Uses Eve's durable `ctx.memo` (surviving serverless step boundaries) plus per-evaluation
 * deduplication keyed on `ctx.memo` so composed definitions (such as `tools/integrations.ts`)
 * never invoke `ctx.memo` twice with the same key in one evaluation, and string-keyed
 * single-flight deduplication in `chatAudience` across concurrent definitions.
 */
export async function turnChatAudience(ctx: TurnAudienceContext): Promise<ChatAudience> {
  const principal = ctx.session.auth.current;
  const memo = ctx.memo;
  if (!principal || (principal.authenticator !== "waka-slack" && principal.authenticator !== "waka-teams") || !ctx.turn?.id || !memo) {
    return chatAudience(ctx.session.auth, ctx.turn);
  }
  const turn = ctx.turn;
  const principalKey = principalCacheKey(principal);
  const dedupeKey = `${principalKey}\0${turn.id}`;
  let byKey = turnAudienceByMemo.get(memo);
  const existing = byKey?.get(dedupeKey);
  if (existing) return existing;
  if (!byKey) {
    byKey = new Map();
    turnAudienceByMemo.set(memo, byKey);
  }
  const key = ["chat-audience", principalKey, turn.id];
  const pending = principal.authenticator === "waka-slack"
    ? memo(key, () => chatAudience(ctx.session.auth, turn))
    : (() => {
        // Teams throttles roster reads. Eve saves no result when a memo throws, so one failure does not limit the whole turn.
        const failed = new Error("Teams room unverified");
        return memo(key, async () => {
          const room = await chatAudience(ctx.session.auth, turn);
          if (room.audience === "unknown") throw failed;
          return room;
        }).catch((error) => {
          if (error === failed) return unknown;
          throw error;
        });
      })();
  byKey.set(dedupeKey, pending);
  return pending;
}

export function teamAudience(audience: SlackAudience) {
  return audience === "direct" || audience === "public" || audience === "private" || audience === "group";
}

/** Personal connector actions in rooms are limited to the current interactive Slack speaker. */
export function interactiveSlackRoom(auth: MemberAuth, room: ChatAudience) {
  return auth.current?.authenticator === "waka-slack" && auth.current.principalType === "user"
    && !automatedTurn(auth) && !auth.current.attributes.eventRunId
    && room.teamAllowed && room.audience !== "direct" && teamAudience(room.audience);
}

export function automatedTurn(auth: MemberAuth) {
  return Boolean(auth.current?.attributes.webIntroduction) || scheduledTurn(auth);
}

export function scheduledTurn(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  return Boolean(attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || attrs?.scheduledReminderId);
}

/** A scheduled run of someone's own task, which reports to them alone. Not a run that an event from outside started. */
export function ownScheduledRun(auth: MemberAuth) {
  const attrs = auth.current?.attributes;
  return Boolean(attrs?.scheduledOccurrenceId) && attrs?.scheduledVisibility === "personal" && !attrs.eventRunId;
}

const memberChecks = new Map<string, Promise<boolean>>();

async function checkInteractiveMember(
  session: { id?: string; auth: MemberAuth },
  turnId: string | undefined,
  scope: { orgId: string; memberId: string; userId: string },
) {
  const verify = () => requireMember(session.auth).then(() => true, () => false);
  if (!session.id || !turnId) return verify();
  const key = `${session.id}:${turnId}:${scope.orgId}:${scope.memberId}:${scope.userId}`;
  let pending = memberChecks.get(key);
  if (!pending) {
    pending = verify().finally(() => {
      if (memberChecks.get(key) === pending) memberChecks.delete(key);
    });
    memberChecks.set(key, pending);
  }
  return pending;
}

export async function verifiedInteractiveChat(
  session: { id?: string; auth: MemberAuth; schedule?: unknown }, turnId: string | undefined,
  audience: () => ReturnType<typeof chatAudience>,
) {
  const { auth } = session;
  const scope = memberScope(auth);
  if (!scope?.memberId || !scope.userId || session.schedule || automatedTurn(auth)) return null;
  if (!await requireMember(auth).catch(() => null)) return null;
  const room = await audience();
  if (!room.teamAllowed || !teamAudience(room.audience) || (session.id && await hasSlackReview({ id: session.id, auth }, turnId))) return null;
  return { organizationId: scope.orgId, userId: scope.userId, id: scope.memberId, sharedRoom: room.audience !== "direct" };
}

type TurnInteractiveContext = TurnAudienceContext & {
  session: { id?: string; auth: MemberAuth; schedule?: unknown };
};

/**
 * Resolve verified interactive chat for `defineDynamic` assembly without nesting or sharing `ctx.memo` across definitions.
 * Each caller resolves `turnChatAudience(ctx)` on its own context, while concurrent `requireMember` DB lookups share one in-flight query.
 * The web introduction is offered the same tools as the member's first message, which then reads its prompt cache. Nobody
 * asked for anything there, so `verifiedInteractiveChat` refuses it when a tool runs.
 */
export async function turnVerifiedInteractiveChat(ctx: TurnInteractiveContext) {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope?.memberId || !scope.userId || ctx.session.schedule || scheduledTurn(auth)) return null;
  const [isMember, room] = await Promise.all([
    checkInteractiveMember(ctx.session, ctx.turn?.id, { orgId: scope.orgId, memberId: scope.memberId, userId: scope.userId }),
    turnChatAudience(ctx),
  ]);
  if (!isMember || !room.teamAllowed || !teamAudience(room.audience)) return null;
  if (ctx.session.id && await hasSlackReview({ id: ctx.session.id, auth }, ctx.turn?.id)) return null;
  return { organizationId: scope.orgId, userId: scope.userId, id: scope.memberId, sharedRoom: room.audience !== "direct" };
}

/** The person whose private notes a turn may read: the verified speaker, or the owner of a personal task that reports to them alone. */
export async function turnNotesReader(ctx: TurnInteractiveContext) {
  const { auth } = ctx.session;
  if (!ownScheduledRun(auth)) return automatedTurn(auth) ? null : turnVerifiedInteractiveChat(ctx);
  const scope = memberScope(auth);
  if (!scope?.memberId || !scope.userId) return null;
  const [isMember, room] = await Promise.all([requireMember(auth).then(() => true, () => false), turnChatAudience(ctx)]);
  if (!isMember || !room.teamAllowed || room.audience !== "direct") return null;
  return { organizationId: scope.orgId, userId: scope.userId, id: scope.memberId, sharedRoom: false };
}

/** Standing instructions apply in verified internal rooms and internal-member turns in enabled Slack Connect rooms; never for external speakers, personal tasks, guest rooms or unverified rooms. */
export function workspaceGuidanceAllowed(auth: MemberAuth, room: ChatAudience) {
  const attrs = auth.current?.attributes;
  if (!room.teamAllowed || isSlackGuest(auth)) return false;
  if (teamAudience(room.audience)) {
    return attrs?.scheduledOccurrenceId ? attrs.scheduledVisibility === "org" : Boolean(memberScope(auth)?.memberId);
  }
  if (room.audience === "external") {
    return attrs?.scheduledOccurrenceId
      ? attrs.scheduledVisibility === "org" && Boolean(memberScope(auth)?.memberId || attrs.scheduledRecipientMemberId)
      : Boolean(memberScope(auth)?.memberId);
  }
  return false;
}

/** Brand styling applies anywhere team files are available, except personal scheduled runs. */
export function brandGuidanceAllowed(auth: MemberAuth, room: ChatAudience) {
  const attrs = auth.current?.attributes;
  if (!room.teamAllowed || isSlackGuest(auth)) return false;
  if (teamAudience(room.audience)) {
    return attrs?.scheduledOccurrenceId ? attrs.scheduledVisibility === "org" : Boolean(memberScope(auth)?.memberId);
  }
  if (room.audience === "external") {
    return attrs?.scheduledOccurrenceId ? attrs.scheduledVisibility === "org" : Boolean(memberScope(auth)?.memberId);
  }
  return false;
}

/** Private 1:1 web chats and privately-reporting solo web goals may access the caller's private/shared Slack channels; shared or externally-reporting web goals stay isolated to public channels. */
export async function webSlackAudience(
  auth: MemberAuth,
  member: { orgId: string; userId: string; memberId: string },
): Promise<"direct" | "private"> {
  const attrs = auth.current?.attributes;
  if (attrs?.webAudience) return "private";
  if (isGoalWake(auth.current)) {
    if (!attrs?.goalReportsPrivately) return "private";
    if (await webGoalRoom(member, String(attrs.webThreadId))) return "private";
  }
  return "direct";
}

/** Interactive web chat or a web goal wake (timer or event trigger). Ordinary web scheduled tasks/event runs stay excluded. */
export function isWebSlackCaller(current: MemberAuth["current"]) {
  if (current?.authenticator !== "waka-web") return false;
  const attrs = current.attributes;
  if (!attrs.scheduledOccurrenceId && !attrs.eventRunId) return true;
  return isGoalWake(current);
}

/** The member a Slack tool called from the web acts for. The introduction is offered these tools for its prompt cache but may not use them. */
export async function webSlackMember(auth: MemberAuth, room: ChatAudience) {
  if (auth.current?.attributes.webIntroduction || !room.teamAllowed) return null;
  const { orgId, userId, memberId } = await requireMember(auth);
  return userId && memberId ? { orgId, userId, memberId } : null;
}

/** Fast turn-assembly check for built-in Slack tools in web chat and web goals (no Slack API call). */
export async function hasWebSlackTools(auth: MemberAuth, room: ChatAudience) {
  const scope = memberScope(auth);
  if (!scope?.userId || !scope.memberId || !room.teamAllowed || !isWebSlackCaller(auth.current)) return false;
  const connected = await db.query.slackConnection.findFirst({
    where: { organizationId: scope.orgId },
    columns: { id: true },
  });
  return Boolean(connected);
}

// Team resources can also be enabled in Slack Connect. Workspace discovery and DMs cannot.
export function internalSlackMember(auth: MemberAuth, room: ChatAudience) {
  const scope = memberScope(auth);
  const current = auth.current;
  const sender = current?.attributes.slackUserId;
  if (current?.authenticator !== "waka-slack" || current.attributes.scheduledOccurrenceId ||
      current.attributes.scheduledSegmentId || isExternalSlackSender(auth) || !scope?.userId || !scope.memberId ||
      typeof sender !== "string" || !sender || !room.room || !teamAudience(room.audience)) return null;
  return { orgId: scope.orgId, userId: scope.userId, slackUserId: sender, teamId: room.room[0] };
}

// Only read tools may reuse the recipient verified by slackRoom. Interactive writes still require the sender.
export async function slackReadAccess(auth: MemberAuth, room: ChatAudience) {
  const attrs = auth.current?.attributes;
  if (!attrs?.scheduledOccurrenceId) return { member: internalSlackMember(auth, room) };
  const scope = memberScope(auth);
  if (auth.current?.authenticator !== "waka-slack" || !scope || !room.room || !teamAudience(room.audience)) return null;
  try {
    await requireScheduledSlackAudience(auth, room);
  } catch {
    return null;
  }
  const recipient = room.recipient;
  if (!recipient) return { member: null };
  if (scope.userId === null) {
    if (typeof attrs.scheduledReminderId !== "string") return { member: null };
    const task = await db.query.reminder.findFirst({
      where: { id: attrs.scheduledReminderId, organizationId: scope.orgId, visibility: "org", createdByUserId: recipient.userId },
      columns: { id: true },
    });
    if (!task) return { member: null };
  }
  return { member: { orgId: scope.orgId, userId: recipient.userId, slackUserId: recipient.slackUserId, teamId: room.room[0] } };
}

export async function liveInternalSlackChat(auth: MemberAuth, checked?: ChatAudience) {
  const room = checked ?? await chatAudience(auth);
  const member = internalSlackMember(auth, room);
  if (!member || !room.room) return null;
  const connection = await slackConnectionForTeam(member.teamId, true);
  return connection?.organizationId === member.orgId
    ? { ...member, connection, channelId: room.room[1], channelName: room.channelName, audience: room.audience, canvas: room.canvas } : null;
}

/** The channel thread that an interactive request came from. Null for a direct message, a group DM or a comment on a canvas. */
export function slackOriginThread(auth: MemberAuth, chat: NonNullable<Awaited<ReturnType<typeof liveInternalSlackChat>>>) {
  const thread = auth.current?.attributes.slackThreadId;
  const threadTs = typeof thread === "string" ? slackThreadTarget(thread).threadTs : undefined;
  if (!threadTs || chat.canvas || (chat.audience !== "public" && chat.audience !== "private")) return null;
  return { channelId: chat.channelId, threadTs };
}

/** Why team resources are refused. A check that Slack or Teams did not answer says nothing about access. */
export function teamRefusal(room: Pick<ChatAudience, "unanswered">) {
  return room.unanswered
    ? `${room.unanswered} did not answer the check of who is in this chat, so this call did not run. Access has not changed. Wait a minute, then try again.`
    : "Team resources are unavailable in this chat.";
}

export async function requireTeamAudience(auth: MemberAuth) {
  const room = await chatAudience(auth);
  if (!room.teamAllowed) throw new Error(teamRefusal(room));
  return room.audience;
}

export function slackNeedsReview(room: ChatAudience, scheduled = false) {
  return !room.teamAllowed || (room.audience === "external" &&
    (scheduled ? room.policy?.newPostsMode : room.policy?.threadReplyMode) !== "auto");
}

export async function requireScheduledSlackAudience(auth: MemberAuth, room?: ChatAudience) {
  const current = room ?? await chatAudience(auth);
  const { audience, policy, teamAllowed, recipient } = current;
  if (policy?.enabled && !policy.workspaceAllowExternal) throw new Error("slack_external_paused");
  if (!teamAllowed || (auth.current?.attributes.scheduledVisibility !== "org" && audience !== "direct")) {
    throw new Error(current.unanswered ? "slack_unavailable" : "slack_task_audience_unavailable");
  }
  const eventRunId = auth.current?.attributes.eventRunId;
  if (audience === "external" && eventRunId !== undefined) {
    const organizationId = memberScope(auth)?.orgId;
    const run = organizationId && typeof eventRunId === "string" && await db.query.eventHandlerRun.findFirst({
      where: { organizationId, id: eventRunId }, columns: { sourceId: true },
    });
    if (!run || !await eventSourceAllowsExternal(organizationId, run.sourceId)) throw new Error("slack_task_audience_unavailable");
  }
  if (slackNeedsReview(current, true)) {
    if (!recipient) throw new Error("slack_preview_requires_member");
    return recipient;
  }
}

/** Where connected accounts, MCP servers and REST APIs may be used. In an external room, only those marked for external channels. */
export async function connectionRoom(auth: MemberAuth, turn?: TurnAudienceContext): Promise<ChatAudience> {
  const room = turn ? await turnChatAudience(turn) : await chatAudience(auth);
  return room.connectionsAllowed ? { ...room, teamAllowed: true } : room;
}

/**
 * Returns the owner's `memberId` when this turn may discover or use their personal MCP servers and custom REST APIs.
 * Phase 1 allows only verified 1:1 direct chats (excluding Goals and event triggers) and personal scheduled tasks
 * delivering to the owner's 1:1 direct chat, while the team's `allowMemberCustomTools` switch is on.
 */
export async function personalCustomToolsMember(auth: MemberAuth, room: ChatAudience): Promise<string | undefined> {
  if (!room.teamAllowed || room.audience !== "direct" || room.personalAccountsOnly) return undefined;
  if (isExternalSlackSender(auth)) return undefined;
  const scope = memberScope(auth);
  if (!scope?.orgId || !scope.memberId || !scope.userId) return undefined;
  const attrs = auth.current?.attributes;
  if (attrs?.goalId || attrs?.webAudience || attrs?.eventRunId) return undefined;
  if (auth.current?.authenticator === "waka-web") {
    const parsed = parseWebThreadId(attrs?.webThreadId);
    if (!parsed || parsed.conversation) return undefined;
  }
  const isScheduled = Boolean(attrs?.scheduledOccurrenceId || attrs?.scheduledSegmentId || attrs?.scheduledReminderId || attrs?.scheduledTurnId);
  if (isScheduled && attrs?.scheduledVisibility !== "personal") return undefined;
  if (!await isMemberCustomToolsAllowed(scope.orgId)) return undefined;
  return scope.memberId;
}

export function sharedTeamsChat(auth: MemberAuth) {
  return auth.current?.authenticator === "waka-teams" && auth.current.attributes.teamsConversationType !== "personal";
}

/** Where a member's connected accounts may be used. */
export async function connectorRoom(auth: MemberAuth, turn?: Parameters<typeof turnChatAudience>[0]): ReturnType<typeof chatAudience> {
  if (auth.current?.authenticator !== "waka-teams") return turn ? turnChatAudience(turn) : chatAudience(auth);
  if (sharedTeamsChat(auth)) return connectionRoom(auth, turn);
  if (!await requireMember(auth).catch(() => null)) {
    return { audience: "unknown", teamAllowed: false };
  }
  return { audience: "direct", teamAllowed: true };
}

/** Where the cloud browser may be used: as connected accounts, except scheduled tasks in shared Teams chats, where it is untested. */
export async function browserRoom(auth: MemberAuth, turn?: TurnAudienceContext): ReturnType<typeof chatAudience> {
  const attrs = auth.current?.attributes;
  // A browser from before sharing may still have the owner's cookies.
  if (auth.current?.authenticator === "waka-web" && attrs?.webAudience) return unknown;
  if (sharedTeamsChat(auth) && (attrs?.scheduledOccurrenceId !== undefined || attrs?.scheduledSegmentId !== undefined)) return unknown;
  return connectorRoom(auth, turn);
}

/** Whether the team has the cloud browser switched on, for this turn. Null where nobody can use it: not offered to the team, or not in this room. */
export async function turnCloudBrowser(ctx: TurnAudienceContext & Required<Pick<TurnAudienceContext, "memo">>): Promise<boolean | null> {
  const { auth } = ctx.session;
  const scope = memberScope(auth);
  if (!scope) return null;
  const enabled = await ctx.memo(["cloud-browser", scope.orgId, ctx.turn?.id ?? null], () => cloudBrowserSwitch(scope.orgId));
  if (enabled === null) return null;
  const { teamAllowed, audience } = await browserRoom(auth, ctx);
  return teamAllowed && teamAudience(audience) ? enabled : null;
}
