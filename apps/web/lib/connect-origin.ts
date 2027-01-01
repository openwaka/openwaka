import { db, tables, writeTaskSessionState } from "@waka/db";
import { and, eq, gt, lte, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import { openConnectFollowUp, sealConnectFollowUp } from "./connect-link";
import type { Locale } from "./locale";

/** Whose turn it is, and in which session. `parent` is set in the session of a delegated task. */
export type AskingSession = { id: string; auth: { current?: SessionAuthContext | null }; parent?: { rootSessionId: string } };

/**
 * The chat that asked for a connection, kept beside its link. A turn stops waiting when the person writes something else,
 * when it is stopped or after an hour, while the link itself still works. The connection then finishes with no turn to
 * resume, and this row is how that chat hears about it (agent/channels/connect-follow-up.ts).
 */
export type ConnectOrigin = {
  /** The chat itself. A delegated task's own session ends with the task, and nobody reads it. */
  sessionId: string;
  /** Who asked, as the turn had them. Checked again before anything is posted. */
  auth: SessionAuthContext;
  /** What was connected, as people know it. Never an account's name: a room reads it too. */
  name: string;
  /** What the sign-in was for (signInTarget). Absent for a setup that has none. */
  signIn?: string;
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
  origin: Pick<ConnectOrigin, "name" | "signIn" | "then" | "locale">, expiresAt: Date,
): Promise<void> {
  const auth = session.auth.current;
  if (!auth) return;
  const value: ConnectOrigin = { ...origin, sessionId: session.parent?.rootSessionId ?? session.id, auth };
  const set = { value: JSON.stringify(value), expiresAt };
  try {
    await db.delete(cache).where(and(eq(cache.keyPrefix, PREFIX), lte(cache.expiresAt, new Date())));
    await writeTaskSessionState(auth.attributes.webThreadId, value.sessionId, tx =>
      tx.insert(cache).values({ keyPrefix: PREFIX, cacheKey: keyOf(secret), ...set })
        .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set }));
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

/**
 * Only our own servers can write what `sealed` opens to, and each origin is told once. When the chat could not be told,
 * `restore` keeps it for another try. `idempotencyKey` stays the same then, so the chat gets one message at most.
 */
export async function takeConnectOrigin(sealed: string): Promise<{ origin: ConnectOrigin; idempotencyKey: string; restore(): Promise<void> } | null> {
  const key = openConnectFollowUp(sealed);
  if (!key) return null;
  const [taken] = await db.delete(cache).where(and(row(key), gt(cache.expiresAt, new Date()))).returning();
  if (!taken) return null;
  const origin = JSON.parse(taken.value) as ConnectOrigin;
  return {
    origin,
    idempotencyKey: `${PREFIX}:${key}`,
    restore: async () => {
      await writeTaskSessionState(origin.auth.attributes.webThreadId, origin.sessionId, tx => tx.insert(cache).values(taken).onConflictDoNothing());
    },
  };
}

/**
 * Tell the chat that its connection is ready. "ended": no chat waits for it, or the chat is gone. "failed": nobody could
 * be asked, so the chat may still wait.
 */
export async function tellConnectOrigin(
  secret: string, base: string, { send = fetch, retryAfterMs = [1000, 2000] }: { send?: typeof fetch; retryAfterMs?: number[] } = {},
): Promise<"asked" | "ended" | "failed"> {
  const key = keyOf(secret);
  // The page that finished the connection waits for this.
  const signal = AbortSignal.timeout(20_000);
  let unheard = false;
  try {
    if (!await db.query.chatStateCache.findFirst({ where: { keyPrefix: PREFIX, cacheKey: key }, columns: { cacheKey: true } })) return "ended";
    for (const wait of [0, ...retryAfterMs]) {
      if (wait) await sleep(wait, undefined, { signal });
      const response = await send(new URL(CONNECT_FOLLOW_UP_PATH, base), {
        method: "POST", headers: { "content-type": "text/plain" }, body: sealConnectFollowUp(key), redirect: "error", signal,
      }).catch(() => null);
      await response?.body?.cancel().catch(() => undefined);
      if (response?.ok) return "asked";
      // After a try without an answer, 404 may mean that the same try took the origin and is still at work.
      if (response && response.status < 500 && !(unheard && response.status === 404)) return "ended";
      unheard ||= !response;
    }
  } catch {
    // The database did not answer, or time ran out.
  }
  console.warn("Could not tell a chat about its connection");
  return "failed";
}
