import { db, tables } from "@waka/db";
import { and, eq, gt, inArray, lte } from "drizzle-orm";
import { googleAdsEnabled } from "./config";
import { GOOGLE_CLICK_SECONDS, readClick } from "./google-click";

const clicks = "openwaka:google-click";
const payments = "openwaka:posthog-payment";
const cache = tables.chatStateCache;

async function removeExpired() {
  await db.delete(cache).where(and(inArray(cache.keyPrefix, [clicks, payments]), lte(cache.expiresAt, new Date())));
}

/** The payment webhook has no browser session. Bind the opt-in to this new account until the original click expires. */
export async function signupAttribution(userId: string, raw: string | null | undefined, createdAt: Date) {
  if (!googleAdsEnabled() || !raw) return;
  const click = readClick(raw, createdAt);
  if (!click) return;
  try {
    await removeExpired();
    await db.insert(cache).values({
      keyPrefix: clicks, cacheKey: userId, value: raw,
      expiresAt: new Date(Date.parse(click.click_time) + GOOGLE_CLICK_SECONDS * 1000),
    }).onConflictDoNothing();
  } catch {
    // Signup and its conversion still work if a later purchase cannot be attributed.
    console.warn("Could not save Google Ads attribution");
  }
  return click;
}

export async function paymentAttribution(userId: string, paidAt: Date) {
  if (!googleAdsEnabled()) return;
  try {
    const [row] = await db.select({ value: cache.value }).from(cache).where(and(
      eq(cache.keyPrefix, clicks), eq(cache.cacheKey, userId), gt(cache.expiresAt, new Date()),
    ));
    return readClick(row?.value, paidAt);
  } catch {
    console.warn("Could not read Google Ads attribution");
  }
}

/** Concurrent Stripe retries must not reach a live destination twice, even before PostHog deduplicates storage. */
export async function claimPaymentEvent(uuid: string) {
  await removeExpired();
  const inserted = await db.insert(cache).values({
    keyPrefix: payments, cacheKey: uuid, value: "1", expiresAt: new Date(Date.now() + GOOGLE_CLICK_SECONDS * 1000),
  }).onConflictDoNothing().returning({ key: cache.cacheKey });
  return inserted.length === 1;
}
