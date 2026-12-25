import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";

import { deliverConnectCallback, type CallbackDelivery } from "./connect-link";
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

const TELEGRAM_CB_PREFIX = "telegram-connect-cb";

function telegramCodeKey(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

/** Record the pending chat sign-in callback associated with a one-time Telegram /start code. */
export async function storeTelegramConnectCallback(code: string, callbackUrl: string, memberId: string, expiresAt: Date): Promise<void> {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${TELEGRAM_CB_PREFIX} AND expires_at <= now()`);
  const value = JSON.stringify({ callbackUrl, memberId });
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${TELEGRAM_CB_PREFIX}, ${telegramCodeKey(code)}, ${value}, ${expiresAt.toISOString()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
}

/** Atomically consume the pending chat callback associated with a one-time Telegram /start code. */
export async function consumeTelegramConnectCallback(codeHash: string): Promise<{ callbackUrl: string; memberId: string } | null> {
  const rows = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${TELEGRAM_CB_PREFIX} AND cache_key = ${codeHash} AND expires_at > now()
    RETURNING value
  `, "objects");
  const raw = rows[0]?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { callbackUrl?: unknown; memberId?: unknown };
    if (typeof parsed.callbackUrl === "string" && typeof parsed.memberId === "string") {
      return { callbackUrl: parsed.callbackUrl, memberId: parsed.memberId };
    }
  } catch {
    // Ignore malformed cache entries.
  }
  return null;
}

const WHATSAPP_CB_PREFIX = "whatsapp-connect-cb";

/** Record the pending chat sign-in callback for a member opening the WhatsApp link dialog from chat. */
export async function storeWhatsappConnectCallback(memberId: string, callbackUrl: string, expiresAt: Date): Promise<void> {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${WHATSAPP_CB_PREFIX} AND expires_at <= now()`);
  const value = JSON.stringify({ callbackUrl, memberId });
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${WHATSAPP_CB_PREFIX}, ${memberId}, ${value}, ${expiresAt.toISOString()})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
}

/** Atomically consume the pending chat callback when a member's WhatsApp binding completes. */
export async function consumeWhatsappConnectCallback(memberId: string): Promise<{ callbackUrl: string; memberId: string } | null> {
  const rows = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${WHATSAPP_CB_PREFIX} AND cache_key = ${memberId} AND expires_at > now()
    RETURNING value
  `, "objects");
  const raw = rows[0]?.value;
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as { callbackUrl?: unknown; memberId?: unknown };
    if (typeof parsed.callbackUrl === "string" && typeof parsed.memberId === "string") {
      return { callbackUrl: parsed.callbackUrl, memberId: parsed.memberId };
    }
  } catch {
    // Ignore malformed cache entries.
  }
  return null;
}
