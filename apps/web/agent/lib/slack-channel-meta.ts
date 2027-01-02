import { callSlackApi, type SlackApiResponse, type SlackTransportOptions } from "eve/channels/slack";

import { slackRateLimitResponse } from "./slack-webhook";
import { record } from "./tool-support";

export type SlackAudience = "direct" | "public" | "private" | "group" | "external" | "unknown";

export function slackAudience(info: Record<string, unknown>, channelId: string): SlackAudience {
  if (info.id !== channelId) return "unknown";
  if (info.is_ext_shared === true || info.is_shared === true || info.is_pending_ext_shared === true) return "external";
  if (info.is_im === true && channelId.startsWith("D")) return "direct";
  if (info.is_shared !== false && info.is_ext_shared !== false) return "unknown";
  if (info.is_mpim === true) return "group";
  if (info.is_private === true && (info.is_group === true || info.is_channel === true || info.is_file === true)) return "private";
  if (info.is_channel === true && info.is_private === false) return "public";
  return "unknown";
}

// Give one shared verification its own lifetime. Individual callers may stop waiting sooner.
// The local Slack evals run on shared CI machines that can stall for longer than Slack itself takes to answer.
export const SLACK_VERIFICATION_MS = process.env.NODE_ENV !== "production" && process.env.WAKA_E2E_SLACK_ORIGIN ? 30_000 : 5_000;
export const MAX_VERIFICATION_PAGES = 20;

// Slack could not answer, which says nothing about access. Keyed by the signal of the verification that asked.
const unanswered = new WeakSet<AbortSignal>();
const limited = new WeakSet<AbortSignal>();
const callers = new WeakMap<AbortSignal, AbortSignal>();
const RETRYABLE_ERRORS = new Set(["ratelimited", "internal_error", "fatal_error", "service_unavailable", "request_timeout"]);

function markUnanswered(signal: AbortSignal | undefined, rateLimited = false) {
  for (; signal; signal = callers.get(signal)) {
    unanswered.add(signal);
    if (rateLimited) limited.add(signal);
  }
}

/** A verification's own deadline within its caller's signal, which `slackUnanswered` then understands too. */
export function verificationDeadline(signal?: AbortSignal) {
  const timeout = AbortSignal.timeout(SLACK_VERIFICATION_MS);
  if (!signal) return timeout;
  const deadline = AbortSignal.any([signal, timeout]);
  callers.set(deadline, signal);
  return deadline;
}

/** Whether a restricted result came from a failed lookup instead of an answer from Slack. */
export function slackUnanswered(signal: AbortSignal) {
  return signal.aborted || unanswered.has(signal);
}

/** Whether asking again now could get an answer. Slack's rate limits last longer than a verification. */
export function slackWorthRetrying(signal: AbortSignal) {
  return slackUnanswered(signal) && !limited.has(signal);
}

export function verificationApi(signal?: AbortSignal): SlackTransportOptions | undefined {
  if (!signal) return;
  return { async fetch(input, init) {
    signal.throwIfAborted();
    const response = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal })
      .catch(error => { markUnanswered(signal); throw error; });
    const error = response.ok ? record(await response.clone().json().catch(() => ({ error: "internal_error" })))?.error : "service_unavailable";
    if (typeof error === "string" && RETRYABLE_ERRORS.has(error)) markUnanswered(signal, error === "ratelimited" || response.status === 429);
    return response.status === 429 ? slackRateLimitResponse(response) : response;
  } };
}

/** A thread page or cached copy can omit a new reply or retain a deleted one. */
export async function readSlackThreadMessage(botToken: string, channel: string, threadTs: string, ts: string, signal?: AbortSignal) {
  const deadline = verificationDeadline(signal);
  const result: SlackApiResponse = await callSlackApi({ botToken, operation: "conversations.replies", api: verificationApi(deadline),
    body: { channel, ts: threadTs, oldest: ts, latest: ts, inclusive: true, limit: 2 } })
    .catch(error => ({ ok: false, error: deadline.aborted || error?.name === "TimeoutError" ? "request_timeout" : "service_unavailable" }));
  if (!result.ok) {
    if (result.error === "ratelimited") return { error: "ratelimited", retryAfterSeconds: result.retryAfterSeconds };
    if (result.error === "request_timeout") return { error: "timeout" };
    if (slackUnanswered(deadline)) return { error: "request_failed" };
    if (result.error === "thread_not_found" || result.error === "message_not_found") return { message: undefined };
    return { error: "unavailable" };
  }
  if (!Array.isArray(result.messages)) return { error: "request_failed" };
  const messages = result.messages.map(record);
  if (messages.some(m => m?.subtype === "tombstone" || m?.subtype === "message_deleted")) return { message: undefined };
  return { message: messages.find(m => m?.ts === ts && (m.thread_ts ?? m.ts) === threadTs) };
}

export type CanvasComment = { id: string; title: string };

export async function readSlackRoom(botToken: string, channelId: string, signal?: AbortSignal): Promise<{ audience: SlackAudience; peer?: string; channelName?: string; isMember?: boolean; isPublic?: boolean; archived?: boolean; creator?: string; isGeneral?: boolean; isGroupDm?: boolean; canvas?: CanvasComment }> {
  let reason = "invalid_response";
  try {
    const response = await callSlackApi({ botToken, api: verificationApi(signal), operation: "conversations.info", body: { channel: channelId } });
    if (response.ok && response.channel && typeof response.channel === "object") {
      const info = response.channel as Record<string, unknown>;
      const canvas = info.is_file === true && typeof info.name_normalized === "string"
        ? /^FC:(F[A-Z0-9]+):([\s\S]*)$/.exec(info.name_normalized) : null;
      const rawName = !canvas && typeof info.name === "string" ? info.name.replace(/[\r\n\t]+/g, " ").trim() : "";
      const channelName = rawName ? rawName.slice(0, 80) : undefined;
      const audience = slackAudience(info, channelId);
      return {
        audience: canvas && audience === "private" ? await canvasAudience(botToken, canvas[1], info.context_team_id, signal) : audience,
        ...(canvas && { canvas: { id: canvas[1], title: canvas[2].slice(0, 200) } }),
        isMember: info.id === channelId && typeof info.is_member === "boolean" ? info.is_member && info.is_im !== true : undefined,
        // Everyone in the workspace can open it. A channel shared with another company can be public too.
        isPublic: info.id === channelId && info.is_channel === true && info.is_private === false,
        archived: info.id === channelId && info.is_archived === true,
        creator: typeof info.creator === "string" ? info.creator : undefined,
        isGeneral: info.is_general === true,
        isGroupDm: info.is_mpim === true,
        peer: typeof info.user === "string" ? info.user : undefined,
        ...(channelName ? { channelName } : {}),
      };
    }
    if (typeof response.error === "string" && /^[a-z0-9_]+$/i.test(response.error)) reason = response.error;
  } catch {
    // Network failures have the same restricted audience as a missing conversation metadata scope.
    reason = "request_failed";
  }
  console.warn(`Slack conversation metadata unavailable (${reason})`);
  // A removed private channel can be invisible even to conversations.info.
  return { audience: "unknown", ...((reason === "channel_not_found" || reason === "not_in_channel") && { isMember: false }),
    ...(reason === "is_archived" && { archived: true }) };
}

/**
 * Who can read a canvas comment thread. Slack always describes the thread as private and lists only the people who commented,
 * so check everyone who can open the canvas instead.
 */
async function canvasAudience(botToken: string, canvasId: string, team: unknown, signal = AbortSignal.timeout(SLACK_VERIFICATION_MS)): Promise<SlackAudience> {
  const response = await callSlackApi({ botToken, api: verificationApi(signal), operation: "files.info", body: { file: canvasId } });
  const file = record(response.file);
  if (!response.ok || !file || typeof team !== "string" || !Array.isArray(file.teams_shared_with)) return "unknown";
  if (file.teams_shared_with.some(id => id !== team)) return "external";
  // Slack only counts the private channels that Waka is not in, so their members cannot be checked.
  if (file.private_channels_with_file_access_count !== 0 || file.has_more_shares !== false) return "unknown";
  const shares = record(file.shares);
  const channels = [shares?.public, shares?.private].flatMap(kind => Object.keys(record(kind) ?? {}));
  const rooms = await Promise.all(channels.map(channel => readSlackRoom(botToken, channel, signal)));
  if (rooms.some(room => room.audience === "external")) return "external";
  if (rooms.some(room => room.audience === "unknown")) return "unknown";
  const people = Array.isArray(file.dm_mpdm_users_with_file_access)
    ? file.dm_mpdm_users_with_file_access.flatMap(entry => record(entry)?.user_id ?? []).filter(id => typeof id === "string") : [];
  if (typeof file.user === "string") people.push(file.user);
  return verifiedSlackAudience("private", botToken, team, channels, [], signal, undefined, people);
}

export function sanitizedSlackError(error: unknown, fallback = "invalid_response"): string {
  return typeof error === "string" && /^[a-z0-9_]+$/i.test(error) ? error : fallback;
}

async function channelMembers(token: string, channel: string, signal: AbortSignal) {
  const listeners = new Set<string>();
  const api = verificationApi(signal);
  let pages = 0;
  let cursor = "";
  const seen = new Set<string>();
  do {
    signal.throwIfAborted();
    if (++pages > MAX_VERIFICATION_PAGES) return false;
    const page = await callSlackApi({ botToken: token, api, operation: "conversations.members", body: { channel, cursor, limit: 200 } });
    if (!page.ok || !Array.isArray(page.members) || !page.members.length) {
      if (!page.ok) {
        console.warn(`Slack audience verification unavailable (conversations.members: ${sanitizedSlackError(page.error)})`);
      }
      return false;
    }
    for (const id of page.members) {
      if (typeof id !== "string") return false;
      listeners.add(id);
    }
    const next = record(page.response_metadata)?.next_cursor ?? "";
    if (typeof next !== "string" || seen.has(next)) return false;
    seen.add(next);
    cursor = next;
  } while (cursor);

  return { listeners, pages };
}

/** Null when Slack did not return the complete member list. */
export async function slackChannelMembers(token: string, channel: string, signal: AbortSignal) {
  const result = await channelMembers(token, channel, signal).catch(() => null);
  return result ? result.listeners : null;
}

export async function slackChannelHasMember(token: string, channel: string, user: string, signal: AbortSignal) {
  return (await slackChannelMembers(token, channel, signal))?.has(user) ?? false;
}

/** Whether this person can open the channel. Everyone in the workspace can open a public one. Without `isPublic`, Slack is asked. */
export async function slackChannelVisible(token: string, channel: string, isPublic: boolean | undefined, user: string, signal: AbortSignal) {
  return (isPublic ?? (await readSlackRoom(token, channel, signal)).isPublic) || await slackChannelHasMember(token, channel, user, signal);
}

/** A channel that Waka may post in on its own: it is there, the channel is open, and only full members of the team read it. */
export async function internalSlackRoom(
  { botToken, botUserId, slackTeamId }: { botToken: string; botUserId: string; slackTeamId: string }, channel: string, signal: AbortSignal,
) {
  const room = await readSlackRoom(botToken, channel, signal);
  if (!room.isMember || room.archived || room.isGroupDm || (room.audience !== "public" && room.audience !== "private")) return null;
  return await verifiedSlackAudience(room.audience, botToken, slackTeamId, channel, [botUserId], signal) === room.audience ? room : null;
}

// Slack allows about 20 `users.list` calls a minute for a whole workspace, and every action in a channel makes one.
// While Slack limits that call, accept listeners it confirmed as full members, or as deactivated, in the last few minutes.
// The channel's member list is still read, so anyone who joined since then is refused.
const CONFIRMED_MS = 5 * 60_000;
const MAX_CONFIRMED = 20_000;
const confirmedUntil = new Map<string, number>();

// A workspace channel can include restricted guests. Verify each listener before granting team access.
async function internalListeners(
  token: string, team: string, channels: string[], verified: string[], signal: AbortSignal, requiredMember?: string, people: string[] = [],
) {
  const listeners = new Set(people);
  let pages = 0;
  for (const members of await Promise.all(channels.map(channel => channelMembers(token, channel, signal)))) {
    if (!members) return false;
    for (const id of members.listeners) listeners.add(id);
    pages += members.pages;
  }
  if (requiredMember && !listeners.has(requiredMember)) return false;
  for (const id of [...verified, "USLACKBOT"]) listeners.delete(id);
  let cursor = "";
  const seen = new Set<string>();
  const api = verificationApi(signal);
  // Read directory pages, not one profile per listener. Stop when every listener
  // is accounted for; missing profiles, incomplete pages and lookup errors stay hidden.
  while (listeners.size) {
    signal.throwIfAborted();
    if (++pages > MAX_VERIFICATION_PAGES) return false;
    const page = await callSlackApi({ botToken: token, api, operation: "users.list", body: { cursor, limit: 200, team_id: team } });
    if (!page.ok || !Array.isArray(page.members)) {
      if (!page.ok) {
        console.warn(`Slack audience verification unavailable (users.list: ${sanitizedSlackError(page.error)})`);
      }
      if (page.error === "ratelimited") return [...listeners].every(id => (confirmedUntil.get(`${team}:${id}`) ?? 0) > Date.now());
      return false;
    }
    for (const entry of page.members) {
      const user = record(entry);
      if (!user || typeof user.id !== "string" || !listeners.delete(user.id)) continue;
      confirmedUntil.delete(`${team}:${user.id}`);
      if (user.deleted !== true && (user.team_id !== team || user.is_external || user.is_stranger ||
        (user.is_bot !== true && (user.is_restricted !== false || user.is_ultra_restricted)))) return false;
      if (confirmedUntil.size >= MAX_CONFIRMED) confirmedUntil.clear();
      confirmedUntil.set(`${team}:${user.id}`, Date.now() + CONFIRMED_MS);
    }
    if (!listeners.size) return true;
    const next = record(page.response_metadata)?.next_cursor;
    if (typeof next !== "string" || !next || seen.has(next)) return false;
    seen.add(next);
    cursor = next;
  }
  return true;
}

export async function verifiedSlackAudience(
  audience: SlackAudience, token: string, team: string, channel: string | string[], verified: string[], signal: AbortSignal,
  requiredMember?: string, people?: string[],
): Promise<SlackAudience> {
  if (audience !== "public" && audience !== "private" && audience !== "group") return audience;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  const internal = await internalListeners(token, team, [channel].flat(), verified, deadline, requiredMember, people).catch(() => {
    signal.throwIfAborted();
    console.warn("Slack audience verification unavailable (request_failed)");
    return false;
  });
  signal.throwIfAborted();
  if (slackUnanswered(deadline)) markUnanswered(signal, limited.has(deadline));
  return internal && !deadline.aborted ? audience : "unknown";
}
