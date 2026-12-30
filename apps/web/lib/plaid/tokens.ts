import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";

import type { PlaidConfig } from "./client";

const cache = tables.chatStateCache;
const at = ({ environment }: PlaidConfig, itemId: string) => and(eq(cache.keyPrefix, `openwaka:plaid-item:${environment}`), eq(cache.cacheKey, itemId));

type StoredItem = { accessToken: string; userId: string };

/**
 * The access token of a bank sign-in (a Plaid Item), encrypted like the other sealed values in this table. Rows have no
 * expiry and no team, so a token outlives a deleted account until Plaid confirms that the Item is removed.
 */
export async function saveItem(config: PlaidConfig, itemId: string, item: StoredItem) {
  const value = sealChannelSecret(JSON.stringify(item));
  await db.insert(cache).values({ keyPrefix: `openwaka:plaid-item:${config.environment}`, cacheKey: itemId, value, expiresAt: null })
    .onConflictDoUpdate({ target: [cache.keyPrefix, cache.cacheKey], set: { value } });
}

export async function readItem(config: PlaidConfig, itemId: string): Promise<StoredItem | null> {
  const [row] = await db.select({ value: cache.value }).from(cache).where(at(config, itemId));
  return row ? JSON.parse(openChannelSecret(row.value)) as StoredItem : null;
}

export async function forgetItem(config: PlaidConfig, itemId: string) {
  await db.delete(cache).where(at(config, itemId));
}
