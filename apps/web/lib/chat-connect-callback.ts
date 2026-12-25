import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import { deliverConnectCallback, type CallbackDelivery, type ChatAppChannel } from "./connect-link";
import { forgetConnectOrigin, leftConnectOrigin, tellConnectOrigin } from "./connect-origin";

/**
 * Pure Node/DB callback helpers shared between Next.js /connect API routes and Eve's agent
 * runtime (e.g. telegram-intake). Kept free of `next/*` imports so Eve can load it directly.
 */

type Deliver = typeof deliverConnectCallback;
let deliverOverride: Deliver | null = null;

/** Test hook: replace the call that resumes the chat turn. */
export function setConnectCallbackDeliveryForTests(deliver: Deliver | null) {
  deliverOverride = deliver;
}

/** Deliver a chat sign-in callback (honors the test delivery override). A chat that no longer waits is told in a message instead. */
export async function deliverChatConnectCallback(callbackUrl: string, params: Record<string, string>): Promise<CallbackDelivery> {
  const connected = params.outcome === "connected";
  const left = connected && await leftConnectOrigin(callbackUrl).catch(() => false);
  const delivery = left ? "ended" : await (deliverOverride ?? deliverConnectCallback)(callbackUrl, params);
  if (!connected) return delivery;
  if (delivery === "ended") return await tellConnectOrigin(callbackUrl, callbackUrl) ? "asked" : "ended";
  if (delivery === "delivered") await forgetConnectOrigin(callbackUrl).catch(() => console.warn("Could not drop a finished connect origin"));
  return delivery;
}

type LinkedApp = Exclude<ChatAppChannel, "slack">;
const waitingPrefix = (app: LinkedApp) => `${app}-connect-cb`;

/**
 * Keep which chat waits while its member links an app. `key` is what the app's message leads back to: the hash of a
 * one-time Telegram /start code, or the member who links WhatsApp or iMessage.
 */
export async function storeAppLinkCallback(app: LinkedApp, key: string, { callbackUrl, memberId }: { callbackUrl: string; memberId: string }, expiresAt: Date): Promise<void> {
  const prefix = waitingPrefix(app);
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${prefix} AND expires_at <= now()`);
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${prefix}, ${key}, ${JSON.stringify({ callbackUrl, memberId })}, ${expiresAt.toISOString()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
}

/** The app is linked: resume the chat that asked for it, once. The link stands even when no chat can be told. */
export async function resumeAppLink(app: LinkedApp, key: string): Promise<void> {
  try {
    const [row] = await db.execute<{ value: string }>(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix = ${waitingPrefix(app)} AND cache_key = ${key} AND expires_at > now()
      RETURNING value
    `, "objects");
    if (!row) return;
    const { callbackUrl, memberId } = JSON.parse(row.value) as { callbackUrl: string; memberId: string };
    await deliverChatConnectCallback(callbackUrl, { outcome: "connected", connection: memberId });
  } catch {
    console.warn("Could not tell a chat that an app was linked");
  }
}
