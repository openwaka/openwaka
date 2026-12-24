import { callSlackApi, type SlackTransportOptions } from "eve/channels/slack";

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
const RETRYABLE_ERRORS = new Set(["ratelimited", "internal_error", "fatal_error", "service_unavailable", "request_timeout"]);

/** Whether a restricted result came from a failed lookup instead of an answer from Slack. */
export function slackUnanswered(signal: AbortSignal) {
  return signal.aborted || unanswered.has(signal);
}

export function verificationApi(signal?: AbortSignal): SlackTransportOptions | undefined {
  if (!signal) return;
  return { async fetch(input, init) {
    signal.throwIfAborted();
    const response = await fetch(input, { ...init, signal: init?.signal ? AbortSignal.any([signal, init.signal]) : signal })
      .catch(error => { unanswered.add(signal); throw error; });
    const error = response.ok ? record(await response.clone().json().catch(() => ({ error: "internal_error" })))?.error : "service_unavailable";
    if (typeof error === "string" && RETRYABLE_ERRORS.has(error)) unanswered.add(signal);
    // Eve otherwise sleeps for Retry-After, beyond the lifetime of this check.
    if (response.status !== 429) return response;
    await response.body?.cancel();
    return Response.json({ ok: false, error: "ratelimited" });
  } };
}

export type CanvasComment = { id: string; title: string };

export async function readSlackRoom(botToken: string, channelId: string, signal?: AbortSignal): Promise<{ audience: SlackAudience; peer?: string; channelName?: string; isMember?: boolean; archived?: boolean; creator?: string; isGeneral?: boolean; isGroupDm?: boolean; canvas?: CanvasComment }> {
  let reason = "invalid_response";
  try {
    const response = await callSlackApi({ botToken, api: verificationApi(signal), operation: "conversations.info", body: { channel: channelId } });
    if (response.ok && response.channel && typeof response.channel === "object") {
      const info = response.channel as Record<string, unknown>;
      const canvas = info.is_file === true && typeof info.name_normalized === "string"
        ? /^FC:(F[A-Z0-9]+):([\s\S]*)$/.exec(info.name_normalized) : null;
      const rawName = !canvas && typeof info.name === "string" ? info.name.replace(/[\r\n\t]+/g, " ").trim() : "";
      const channelName = rawName ? rawName.slice(0, 80) : undefined;
      return {
        audience: slackAudience(info, channelId),
        ...(canvas && { canvas: { id: canvas[1], title: canvas[2].slice(0, 200) } }),
        isMember: info.id === channelId && info.is_member === true && info.is_im !== true,
        archived: info.is_archived === true,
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
  return { audience: "unknown" };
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

// Slack allows about 20 `users.list` calls a minute for a whole workspace, and every action in a channel makes one.
// While Slack limits that call, accept listeners it confirmed as full members, or as deactivated, in the last few minutes.
// The channel's member list is still read, so anyone who joined since then is refused.
const CONFIRMED_MS = 5 * 60_000;
const MAX_CONFIRMED = 20_000;
const confirmedUntil = new Map<string, number>();

// A workspace channel can include restricted guests. Verify each listener before granting team access.
async function internalListeners(token: string, team: string, channel: string, verified: string[], signal: AbortSignal, requiredMember?: string) {
  const members = await channelMembers(token, channel, signal);
  if (!members || (requiredMember && !members.listeners.has(requiredMember))) return false;
  const { listeners } = members;
  for (const id of [...verified, "USLACKBOT"]) listeners.delete(id);
  let pages = members.pages;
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
  audience: SlackAudience, token: string, team: string, channel: string, verified: string[], signal: AbortSignal, requiredMember?: string,
): Promise<SlackAudience> {
  if (audience !== "public" && audience !== "private" && audience !== "group") return audience;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(SLACK_VERIFICATION_MS)]);
  const internal = await internalListeners(token, team, channel, verified, deadline, requiredMember).catch(() => {
    signal.throwIfAborted();
    console.warn("Slack audience verification unavailable (request_failed)");
    return false;
  });
  signal.throwIfAborted();
  if (slackUnanswered(deadline)) unanswered.add(signal);
  return internal && !deadline.aborted ? audience : "unknown";
}
