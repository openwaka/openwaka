import { db, tables } from "@waka/db";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import { createHash } from "node:crypto";

import { openConnectFollowUp, sealConnectFollowUp } from "./connect-link";
import type { Locale } from "./locale";

/** Whose turn it is, and in which session. */
export type AskingSession = { id: string; auth: { current?: SessionAuthContext | null } };

/**
 * The chat that asked for a connection, kept beside its link. A turn stops waiting when the person writes something else,
 * when it is stopped or after an hour, while the link itself still works. The connection then finishes with no turn to
 * resume, and this row is how that chat hears about it (agent/channels/connect-follow-up.ts).
 */
export type ConnectOrigin = {
  sessionId: string;
  /** Who asked, as the turn had them. Checked again before anything is posted. */
  auth: SessionAuthContext;
  /** What was connected, as people know it. Never an account's name: a room reads it too. */
  name: string;
  /** "ask": the turn moved on, so ask before going back to the request. "continue": nothing waited, so go on with it. */
  then: "ask" | "continue";
  /** Set once the turn stopped waiting (leaveConnectOrigin). */
  left?: boolean;
  locale: Locale;
};

export const CONNECT_FOLLOW_UP_PATH = "/eve/v1/connect-follow-up";

const cache = tables.chatStateCache;
const PREFIX = "connect-origin";
// The row holds no secret, but its key would be one: the address that resumes a turn, or a setup link's token.
const keyOf = (secret: string) => createHash("sha256").update(secret).digest("hex");
const row = (cacheKey: string) => and(eq(cache.keyPrefix, PREFIX), eq(cache.cacheKey, cacheKey));

/** `secret` is what the page that finishes the connection holds too. */
export async function rememberConnectOrigin(
  secret: string, session: AskingSession,
  origin: Pick<ConnectOrigin, "name" | "then" | "locale">, expiresAt: Date,
): Promise<void> {
  const auth = session.auth.current;
  if (!auth) return;
  const value: ConnectOrigin = { ...origin, sessionId: session.id, auth };
  const set = { value: JSON.stringify(value), expiresAt };
  try {
    await db.delete(cache).where(and(eq(cache.keyPrefix, PREFIX), lte(cache.expiresAt, new Date())));
    await db.insert(cache).values({ keyPrefix: PREFIX, cacheKey: keyOf(secret), ...set })
      .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set });
  } catch {
    // The link still works without it, and its page then says to go back and ask again.
    console.warn("Could not keep where a connection was asked for");
  }
}

/** Its turn stopped waiting. Eve still accepts a result for the session then, and drops it. */
export async function leaveConnectOrigin(secret: string): Promise<void> {
  await db.update(cache).set({ value: sql`(${cache.value}::jsonb || '{"left":true}')::text` }).where(row(keyOf(secret)));
}

export async function leftConnectOrigin(secret: string): Promise<boolean> {
  const found = await db.query.chatStateCache.findFirst({ where: { keyPrefix: PREFIX, cacheKey: keyOf(secret) }, columns: { value: true } });
  return !!found && (JSON.parse(found.value) as ConnectOrigin).left === true;
}

/** The waiting turn got the result, so there is nothing left to say. */
export async function forgetConnectOrigin(secret: string): Promise<void> {
  await db.delete(cache).where(row(keyOf(secret)));
}

/** Only our own servers can write what `sealed` opens to, and each origin is told once. */
export async function takeConnectOrigin(sealed: string): Promise<ConnectOrigin | null> {
  const key = openConnectFollowUp(sealed);
  if (!key) return null;
  const [taken] = await db.delete(cache).where(and(row(key), gt(cache.expiresAt, new Date()))).returning({ value: cache.value });
  return taken ? JSON.parse(taken.value) as ConnectOrigin : null;
}

/** Tell the chat that its connection is ready. False when no chat waits for it or the chat is gone. */
export async function tellConnectOrigin(secret: string, base: string, send: typeof fetch = fetch): Promise<boolean> {
  const key = keyOf(secret);
  try {
    if (!await db.query.chatStateCache.findFirst({ where: { keyPrefix: PREFIX, cacheKey: key }, columns: { cacheKey: true } })) return false;
    const response = await send(new URL(CONNECT_FOLLOW_UP_PATH, base), {
      method: "POST", headers: { "content-type": "text/plain" }, body: sealConnectFollowUp(key), redirect: "error", signal: AbortSignal.timeout(20_000),
    });
    await response.body?.cancel().catch(() => undefined);
    return response.ok;
  } catch {
    console.warn("Could not tell a chat about its connection");
    return false;
  }
}
