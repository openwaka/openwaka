import { createHash } from "node:crypto";
import { db, openChannelSecret, openRequestPrefix, sealChannelSecret, tables } from "@waka/db";
import { and, eq, gt, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import type { InteractionOpenedData, InteractionRequest } from "eve/events";
import { sessions } from "eve/server";
import type { SessionReader } from "eve/sessions";
import { z } from "zod";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { batchRows } from "../../lib/batch-selection";
import { shownPart } from "../../lib/shown-part";
import { ownPrivateChat, storedPrincipal, type PrivateChatMember } from "./private-chats";
import { agentActor, agentDimensions } from "./product-events";
import { requireMember } from "./tool-support";

const cache = tables.chatStateCache;
const TTL_MS = 30 * 24 * 60 * 60_000;
/** Terms of an earlier press. They must never ride along with the answer to another request. */
const PRESSED = new Set(["alwaysApprove", "alwaysSession", "budgetInteraction", "budgetMicros", "budgetSession",
  "batchInteraction", "batchSelection", "batchSession", "batchPreviewHash"]);

const stored = z.object({ sessionId: z.string(), interactionId: z.string(), auth: storedPrincipal });
type Stored = z.infer<typeof stored>;

const keyOf = (sessionId: string, interactionId: string) => createHash("sha256").update(JSON.stringify([sessionId, interactionId])).digest("hex");

/** Remembers where a request from a member's private chat waits, so that they can answer it in the Waka app too. */
export async function rememberOpenRequest(session: { id: string; auth: { current?: SessionAuthContext | null } }, data: InteractionOpenedData) {
  const auth = session.auth.current;
  if (data.request.kind !== "approval" && data.request.kind !== "budget") return;
  // Web chat shows its own requests.
  const chat = ownPrivateChat(auth);
  if (!auth || !chat) return;
  if (data.audience && !data.audience.principalIds.includes(auth.principalId)) return;
  const attributes = Object.fromEntries(Object.entries(auth.attributes).filter(([name]) => !PRESSED.has(name)));
  const value = sealChannelSecret(JSON.stringify({ sessionId: session.id, interactionId: data.interactionId, auth: { ...auth, attributes } }));
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix LIKE ${openRequestPrefix("%")} AND expires_at <= now()`);
  // Eve can run a hook again after a crash.
  await db.insert(cache).values({
    keyPrefix: openRequestPrefix(chat.memberId), cacheKey: keyOf(session.id, data.interactionId), value, expiresAt: new Date(Date.now() + TTL_MS),
  }).onConflictDoNothing();
}

export async function forgetOpenRequest(sessionId: string, interactionId: string) {
  await db.delete(cache).where(and(sql`${cache.keyPrefix} LIKE ${openRequestPrefix("%")}`, eq(cache.cacheKey, keyOf(sessionId, interactionId))));
}

/** The request as the session recorded it, or undefined once it no longer waits. */
export async function waitingRequest(session: Pick<SessionReader, "stream">, interactionId: string) {
  let found: { request: InteractionRequest; at?: string } | undefined;
  for await (const event of session.stream({ follow: false })) {
    if (event.type === "interaction.opened" && event.data.interactionId === interactionId) found = { request: event.data.request, at: event.meta?.at };
    if ((event.type === "interaction.settled" && event.data.interactionId === interactionId) ||
        event.type === "session.ended" || event.type === "turn.settled") found = undefined;
  }
  return found;
}

/** Checks everything again on each read: the row's owner, their link to the chat app, and that the request still waits. */
async function resolve(member: PrivateChatMember, row: { cacheKey: string; value: string }) {
  let item: Stored;
  try {
    item = stored.parse(JSON.parse(openChannelSecret(row.value)));
  } catch {
    return null;
  }
  const { auth, sessionId, interactionId } = item;
  const chat = ownPrivateChat(auth);
  if (!chat || row.cacheKey !== keyOf(sessionId, interactionId) || chat.userId !== member.userId ||
      chat.orgId !== member.orgId || chat.memberId !== member.memberId) return null;
  if (!await requireMember({ current: auth }).catch(() => null)) return null;
  const waiting = await waitingRequest(sessions.attach(sessionId), interactionId);
  return waiting && { ...waiting, ...item, key: row.cacheKey, platform: chat.app };
}

const rowsOf = (member: PrivateChatMember, key?: string) => db.select({ cacheKey: cache.cacheKey, value: cache.value }).from(cache).where(and(
  eq(cache.keyPrefix, openRequestPrefix(member.memberId)), gt(cache.expiresAt, new Date()), key === undefined ? undefined : eq(cache.cacheKey, key),
));

/** The rows of a batch are chosen, and all of a shortened Slack request is read, only on the request's own card. */
export const needsOwnCard = (prompt: string) => Boolean(batchRows(prompt) || shownPart(prompt));

/** What waits for this member in their private chats with Waka, oldest first. */
export async function openRequestsOf(member: PrivateChatMember) {
  const found = await Promise.all((await rowsOf(member)).map((row) => resolve(member, row).catch(() => null)));
  return found.filter((item) => item != null).sort((a, b) => (a.at ?? "").localeCompare(b.at ?? ""));
}

/**
 * Answers as the person did in the chat app the request came from, because its tools accept only their requester there.
 * False when the request no longer waits or does not offer this answer.
 */
export async function answerOpenRequest(member: PrivateChatMember, answer: { key: string; optionId: string }) {
  const [row] = await rowsOf(member, answer.key);
  const item = row && await resolve(member, row);
  if (!item || needsOwnCard(item.request.prompt) || !item.request.options?.some((option) => option.id === answer.optionId)) return false;
  await sessions.respond(item.sessionId, [{ interactionId: item.interactionId, optionId: answer.optionId }], {
    // Two devices can answer at once. The first one counts, and the request's own card still works if Eve refuses it.
    auth: item.auth, idempotencyKey: `open-request:${answer.key}`,
  });
  captureProductEvent("waka_approval_answered_in_app", agentActor(item.auth, answer.key), {
    ...agentDimensions(item.auth), decision: answer.optionId === "approve" ? "approve" : "deny",
  });
  return true;
}
