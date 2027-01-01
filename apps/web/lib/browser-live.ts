import { createHmac, randomUUID } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret, writeTaskSessionState } from "@waka/db";
import { sql } from "drizzle-orm";

import { appBaseURL } from "./auth/origin";

/**
 * A cloud browser its requester can watch and use on `/browser/<session>`. The row lives while the browser does. It says
 * whose browser it is and holds the key that signs tickets for its live view, so it is encrypted.
 */
export type LiveBrowser = {
  orgId: string;
  userId: string;
  /** The live view's WebSocket address (agent/lib/browser-guard.ts) and the key it checks tickets with. */
  address: string;
  key: string;
  /** Whether the person may stay signed in here for their next tasks (agent/lib/cloud-browser.ts). */
  keep?: boolean;
  /** Set while the agent waits for the person: why, and the URL that ends the wait. */
  waiting?: { reason: string; callback: string };
};

const PREFIX = "browser-live";
const TTL_MS = 60 * 60_000;
const TICKET_TTL_MS = 30_000;

export async function saveLiveBrowser(sessionId: string, live: LiveBrowser, webThreadId?: unknown) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${PREFIX} AND expires_at <= now()`);
  return writeTaskSessionState(webThreadId, sessionId, tx => tx.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${PREFIX}, ${sessionId}, ${sealChannelSecret(JSON.stringify(live))}, ${new Date(Date.now() + TTL_MS).toISOString()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `));
}

export async function readLiveBrowser(sessionId: string): Promise<LiveBrowser | null> {
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${PREFIX} AND cache_key = ${sessionId} AND expires_at > now()
  `, "objects");
  return row ? JSON.parse(openChannelSecret(row.value)) as LiveBrowser : null;
}

export async function removeLiveBrowser(sessionId: string): Promise<void> {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${PREFIX} AND cache_key = ${sessionId}`);
}

/** Opens the live view once, within 30 seconds. Only the server makes one, after it checked who asks. */
export function liveBrowserTicket(key: string, now = Date.now()): string {
  const body = Buffer.from(JSON.stringify({ id: randomUUID(), expires: now + TICKET_TTL_MS })).toString("base64url");
  return `${body}.${createHmac("sha256", key).update(body).digest("base64url")}`;
}

/** The page for one browser. It is no secret: the page opens only for the person the browser works for. */
export function liveBrowserUrl(sessionId: string, env: Record<string, string | undefined> = process.env): string | null {
  const base = appBaseURL(env) ?? (env.NODE_ENV === "production" ? undefined : "http://localhost:3000");
  return base ? new URL(`/browser/${encodeURIComponent(sessionId)}`, base).toString() : null;
}
