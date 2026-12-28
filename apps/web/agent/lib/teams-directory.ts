import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { db } from "@waka/db";
import { teamsChannel, teamsContinuationToken, type TeamsChannelContext, type TeamsChannelState, type TeamsHandle } from "eve/channels/teams";
import { z } from "zod";

import { readTeamsSettings, teamsEnabled } from "../../lib/teams-config";
import { teamsChecked, teamsUnanswered, teamsVerificationDeadline } from "./teams-channel-members";
import { teamsFollowEnabled } from "./teams-history";
import { currentTeamsRoster, teamsPersonAllowed, teamsProfileMatchesUser, teamsRoster, teamsUserColumns } from "./teams-member";

// Access can change during a Connector Retry-After delay.
export const teamsRetryCheck = new AsyncLocalStorage<() => Promise<boolean>>();

export function validService(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const url = URL.parse(value);
  return !!url && url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash && !url.port &&
    (url.hostname === "smba.trafficmanager.net" || url.hostname.endsWith(".botframework.com"));
}

// Reuse the installed adapter for Connector calls outside an inbound message.
export function teamsHandle(channel: ReturnType<typeof teamsChannel>, state: Partial<TeamsChannelState>) {
  const adapter = Reflect.get(channel, "adapter") as {
    state: TeamsChannelState;
    createAdapterContext(input: { state: TeamsChannelState }): { teams: TeamsHandle };
  };
  return adapter.createAdapterContext({ state: { ...adapter.state, ...state } }).teams;
}

export function installedTeamsHandle(settings: NonNullable<ReturnType<typeof readTeamsSettings>>, state: Partial<TeamsChannelState>, signal: AbortSignal, fetcher: typeof fetch = fetch) {
  const channel = teamsChannel({
    credentials: { appId: settings.appId, appPassword: settings.appPassword, tenantId: settings.connectorTenant },
    api: { fetch: (url, options) => fetcher(url, { ...options, signal, redirect: "error" }) },
  });
  return teamsHandle(channel, state);
}

/**
 * One session per thread, installation, member and Teams sender. `isolate` separates external drafts.
 * Hashed because Teams conversation and user IDs alone can exceed the length that Vercel Workflow accepts for a hook token.
 */
export function teamsSessionAddress({ tenantId, conversationId, replyToActivityId, connectionId, memberId, senderId, isolate = [] }: {
  tenantId: string; conversationId: string; replyToActivityId: string | null | undefined;
  connectionId: string; memberId: string; senderId: string; isolate?: string[];
}) {
  const token = teamsContinuationToken({ tenantId, conversationId, replyToActivityId });
  return createHash("sha256").update(JSON.stringify([token, connectionId, memberId, senderId, ...isolate])).digest("hex");
}

const conversation = z.object({
  teamsConversationType: z.enum(["personal", "channel", "groupChat"]),
  teamsConversationId: z.string().min(1), teamsConnectionId: z.string().min(1),
  teamsTenantId: z.string().min(1), teamsUserId: z.string().min(1), teamsAadObjectId: z.string().min(1),
});

// Progress and approval callbacks can exhaust the Connector roster quota just before
// a final reply. Retry only member GETs within the original verification deadline.
export const verificationFetch: typeof fetch = async (input, init) => {
  const read = () => fetch(input, init);
  // Without a token nobody can ask who is in the room. Any other status is Microsoft refusing the bot's own sign-in.
  if (typeof input === "string" && new URL(input).hostname === "login.microsoftonline.com") {
    const response = await read().catch(error => {
      teamsUnanswered();
      throw error;
    });
    if (response.status === 429 || response.status >= 500) teamsUnanswered();
    return response;
  }
  if (init?.method !== "GET" || typeof input !== "string" ||
      !/\/v3\/conversations\/[^/]+\/(?:members(?:\/[^/]+)?|pagedmembers)$/.test(new URL(input).pathname)) return read();
  const signal = init.signal ?? undefined;
  let retryAfterMs: number | undefined;
  try {
    let response = await read();
    for (const fallback of [2000, 4000]) {
      if (response.status !== 429) break;
      const header = response.headers.get("retry-after")?.trim();
      const delay = !header ? fallback : /^\d+$/.test(header) ? Number(header) * 1000 : Date.parse(header) - Date.now();
      if (!Number.isFinite(delay)) break;
      if (delay > 20_000) {
        retryAfterMs = delay;
        break;
      }
      await response.body?.cancel();
      await sleep(Math.max(0, delay), undefined, { signal });
      signal?.throwIfAborted();
      response = await read();
    }
    // Only 403 and 404 say that the person or the bot is not in the room.
    if (!response.ok && response.status !== 403 && response.status !== 404) teamsUnanswered(retryAfterMs);
    return response;
  } catch (error) {
    teamsUnanswered();
    throw error;
  }
};

// Callers must verify current workspace membership. Never auto-enroll anyone on a resumed turn.
export async function verifyRoom(orgId: string, userId: string, attrs: Record<string, unknown>, signal?: AbortSignal) {
  const settings = readTeamsSettings();
  if (attrs.teamsExternalFingerprint !== undefined) return;
  const id = conversation.safeParse(attrs).data;
  if (!settings || !id || signal?.aborted) return;
  const scope = id.teamsConversationType;
  const timeout = teamsVerificationDeadline(signal);
  if (!await teamsEnabled(orgId)) return;
  const room = id.teamsConversationId.split(";messageid=")[0];
  if (!room || (scope !== "channel" && id.teamsConversationId !== room)) return;
  const link = await db.query.teamsConnection.findFirst({
    where: { id: id.teamsConnectionId, organizationId: orgId, teamsTenantId: id.teamsTenantId },
    columns: { botId: true, serviceUrl: true },
  });
  // Scheduled destinations and pre-upgrade turns lack an activity endpoint.
  const serviceUrl = attrs.teamsServiceUrl ?? link?.serviceUrl;
  if (!link?.botId || !validService(serviceUrl)) return;
  const from = { id: id.teamsUserId, aadObjectId: id.teamsAadObjectId };
  const recipient = { id: link.botId };
  const handle = installedTeamsHandle(settings, {
    tenantId: id.teamsTenantId, conversationId: room, conversationType: scope,
    serviceUrl, bot: recipient, triggeringUser: from,
  }, timeout, verificationFetch);
  const roster = await currentTeamsRoster({ from, recipient, scope, conversation: { id: room } }, handle,
    { teamsTenantId: id.teamsTenantId, teamsConnectionId: id.teamsConnectionId, userId }, timeout);
  if (timeout.aborted && !signal?.aborted) console.warn("Teams room verification timed out", { scope });
  if (timeout.aborted) teamsUnanswered();
  if (!roster || timeout.aborted) return;
  // A queued ambient turn may finish after an admin has required mentions.
  if (scope === "channel" && attrs.teamsFollow === "true" && !attrs.scheduledOccurrenceId && !attrs.scheduledSegmentId &&
      !await teamsFollowEnabled({ orgId, connectionId: id.teamsConnectionId, room })) return;
  return { roster, destination: { room, tenant: id.teamsTenantId, installation: id.teamsConnectionId, scope, serviceUrl, botId: link.botId } };
}

/** This member among the people in a room right now. It does not matter who wrote there first or whether they are still in it. */
export async function roomPerson(orgId: string, userId: string, { teamsConnectionId, teamsTenantId, teamsConversationType, teamsConversationId }: z.infer<typeof conversation>) {
  const settings = readTeamsSettings(), room = teamsConversationId.split(";messageid=")[0]!;
  const link = await db.query.teamsConnection.findFirst({
    where: { id: teamsConnectionId, organizationId: orgId, teamsTenantId }, columns: { botId: true, serviceUrl: true },
  });
  if (!settings || !link?.botId || !validService(link.serviceUrl) || !await teamsEnabled(orgId)) return;
  const signal = teamsVerificationDeadline();
  const handle = installedTeamsHandle(settings, {
    tenantId: teamsTenantId, conversationId: room, conversationType: teamsConversationType, serviceUrl: link.serviceUrl, bot: { id: link.botId },
  }, signal, verificationFetch);
  const [roster, user] = await Promise.all([
    teamsRoster(handle, room, teamsTenantId, link.botId, signal), db.query.user.findFirst({ where: { id: userId }, ...teamsUserColumns }),
  ]);
  const person = user && roster?.find(entry => teamsProfileMatchesUser(entry, user));
  return person && await teamsPersonAllowed(teamsConnectionId, person) ? person : undefined;
}

const recentRooms = new Map<string, { read: ReturnType<typeof verifyRoom>; expiresAt: number }>();

/**
 * One check shared by the memory slots. They load before every model call, and Teams limits how often a member list can
 * be read. Memory writes must use a live check. Tools and instructions are chosen with turnChatAudience.
 * Rejects when Teams did not answer, and asks again after a shorter wait.
 */
export function recentTeamsRoom(orgId: string, userId: string, attrs: Record<string, unknown>): ReturnType<typeof verifyRoom> {
  const key = JSON.stringify([orgId, userId, { ...attrs, teamsMessageId: undefined }]), now = Date.now();
  for (const [id, { expiresAt }] of recentRooms) if (expiresAt <= now) recentRooms.delete(id);
  const recent = recentRooms.get(key);
  if (recent) return recent.read;
  const entry = { expiresAt: now + 60_000, read: teamsChecked(() => verifyRoom(orgId, userId, attrs)).then(({ value, unanswered }) => {
    if (!value && unanswered) throw new Error("Teams did not answer");
    return value;
  }) };
  recentRooms.set(key, entry);
  entry.read.catch(() => { entry.expiresAt = Date.now() + 20_000; });
  return entry.read;
}

export async function verifiedTeamsConversation(...args: Parameters<typeof verifyRoom>) {
  return (await verifyRoom(...args))?.destination;
}

// Keep contacts out of the destination object used for delivery and scheduling.
export async function teamsRoomContacts(...args: Parameters<typeof verifyRoom>) {
  const result = await verifyRoom(...args);
  if (!result?.roster.length) return;
  const contacts = result.roster.map(({ name, email }) => ({
    name: name?.trim() || "Teams member", ...(email?.trim() && { email: email.trim() }),
  }));
  return { contacts, destination: result.destination };
}

// Use the same destination checks for replies and private-chat hints.
export async function matchesTeamsThread(orgId: string, userId: string, attrs: Record<string, unknown>, { teams, state }: TeamsChannelContext) {
  const attributes = { ...attrs, teamsServiceUrl: attrs.teamsServiceUrl ?? teams.serviceUrl };
  const current = await verifiedTeamsConversation(orgId, userId, attributes).catch(() => undefined);
  return !!current && current.tenant === teams.tenantId && current.scope === teams.conversationType &&
    current.room === teams.conversationId.split(";messageid=")[0] && current.serviceUrl === teams.serviceUrl &&
    current.botId === state.bot?.id && attrs.teamsReplyToId === (teams.replyToActivityId ?? "");
}
