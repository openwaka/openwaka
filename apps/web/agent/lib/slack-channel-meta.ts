import { callSlackApi } from "eve/channels/slack";

import { record } from "./tool-support";

export type SlackAudience = "direct" | "public" | "private" | "group" | "external" | "unknown";

export function slackAudience(info: Record<string, unknown>, channelId: string): SlackAudience {
  if (info.id !== channelId) return "unknown";
  if (info.is_ext_shared === true || info.is_shared === true || info.is_pending_ext_shared === true) return "external";
  if (info.is_im === true && channelId.startsWith("D")) return "direct";
  if (info.is_shared !== false && info.is_ext_shared !== false) return "unknown";
  if (info.is_mpim === true) return "group";
  if (info.is_private === true && (info.is_group === true || info.is_channel === true)) return "private";
  if (info.is_channel === true && info.is_private === false) return "public";
  return "unknown";
}

export async function readSlackRoom(botToken: string, channelId: string): Promise<{ audience: SlackAudience; peer?: string; channelName?: string }> {
  let reason = "invalid_response";
  try {
    const response = await callSlackApi({ botToken, operation: "conversations.info", body: { channel: channelId } });
    if (response.ok && response.channel && typeof response.channel === "object") {
      const info = response.channel as Record<string, unknown>;
      const rawName = typeof info.name === "string" ? info.name.replace(/[\r\n\t]+/g, " ").trim() : "";
      const channelName = rawName ? rawName.slice(0, 80) : undefined;
      return {
        audience: slackAudience(info, channelId),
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

function sanitizedSlackError(error: unknown, fallback = "invalid_response"): string {
  return typeof error === "string" && /^[a-z0-9_]+$/i.test(error) ? error : fallback;
}

// A workspace channel can include restricted guests. Verify each listener before granting team access.
async function internalListeners(token: string, team: string, channel: string, verified: string[], signal: AbortSignal) {
  const listeners = new Set<string>();
  const known = new Set([...verified, "USLACKBOT"]);
  let cursor = "";
  const seen = new Set<string>();
  do {
    signal.throwIfAborted();
    const page = await callSlackApi({ botToken: token, operation: "conversations.members", body: { channel, cursor, limit: 200 } });
    if (!page.ok || !Array.isArray(page.members) || !page.members.length) {
      if (!page.ok) {
        console.warn(`Slack audience verification unavailable (conversations.members: ${sanitizedSlackError(page.error)})`);
      }
      return false;
    }
    for (const id of page.members) {
      if (typeof id !== "string") return false;
      if (!known.has(id)) listeners.add(id);
    }
    const next = record(page.response_metadata)?.next_cursor ?? "";
    if (typeof next !== "string" || seen.has(next)) return false;
    seen.add(next);
    cursor = next;
  } while (cursor);

  // Read directory pages, not one profile per listener. Stop when every listener
  // is accounted for; missing profiles, incomplete pages and lookup errors stay hidden.
  seen.clear();
  while (listeners.size) {
    signal.throwIfAborted();
    const page = await callSlackApi({ botToken: token, operation: "users.list", body: { cursor, limit: 200, team_id: team } });
    if (!page.ok || !Array.isArray(page.members)) {
      if (!page.ok) {
        console.warn(`Slack audience verification unavailable (users.list: ${sanitizedSlackError(page.error)})`);
      }
      return false;
    }
    for (const entry of page.members) {
      const user = record(entry);
      if (!user || typeof user.id !== "string" || !listeners.delete(user.id)) continue;
      if (user.deleted === true) continue;
      if (user.team_id !== team || user.is_external || user.is_stranger ||
        (user.is_bot !== true && (user.is_restricted !== false || user.is_ultra_restricted))) return false;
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
  audience: SlackAudience, token: string, team: string, channel: string, verified: string[], signal: AbortSignal,
): Promise<SlackAudience> {
  if (audience !== "public" && audience !== "private" && audience !== "group") return audience;
  const internal = await internalListeners(token, team, channel, verified, signal).catch(() => {
    signal.throwIfAborted();
    console.warn("Slack audience verification unavailable (request_failed)");
    return false;
  });
  signal.throwIfAborted();
  return internal ? audience : "unknown";
}
