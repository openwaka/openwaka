import { db, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { and, eq, lt } from "drizzle-orm";

const table = tables.browserSignIn;
const UNUSED_MS = 30 * 24 * 60 * 60_000;

/** The person in one team. Nobody else's sign-ins can be read, used or removed, also not by an admin. */
export type SignInOwner = { organizationId: string; userId: string };

const mine = ({ organizationId, userId }: SignInOwner) => and(eq(table.organizationId, organizationId), eq(table.userId, userId));

/** Keeps the browser signed in to one site. `state` is a secret: the site's cookies and localStorage. */
export async function saveBrowserSignIn(owner: SignInOwner, site: string, state: object, allowedHosts: string[], since: string): Promise<void> {
  const values = { stateSealed: sealChannelSecret(JSON.stringify(state)), allowedHosts, createdAt: new Date(since), lastUsedAt: new Date() };
  await db.insert(table).values({ ...owner, site, ...values })
    .onConflictDoUpdate({ target: [table.organizationId, table.userId, table.site], set: values });
}

/** Stores the newest state of a saved sign-in. One that the person removed or replaced in the meantime stays as it is. */
export async function refreshBrowserSignIn(owner: SignInOwner, site: string, state: object, since: string): Promise<void> {
  await db.update(table).set({ stateSealed: sealChannelSecret(JSON.stringify(state)) })
    .where(and(mine(owner), eq(table.site, site), eq(table.createdAt, new Date(since))));
}

/** Reads a saved sign-in to use it now, or null. */
export async function openBrowserSignIn(owner: SignInOwner, site: string): Promise<{ state: object; allowedHosts: string[]; since: string } | null> {
  const [row] = await db.update(table).set({ lastUsedAt: new Date() }).where(and(mine(owner), eq(table.site, site)))
    .returning({ stateSealed: table.stateSealed, allowedHosts: table.allowedHosts, createdAt: table.createdAt });
  return row ? { state: JSON.parse(openChannelSecret(row.stateSealed)) as object, allowedHosts: row.allowedHosts, since: row.createdAt.toISOString() } : null;
}

export async function hasBrowserSignIn({ organizationId, userId }: SignInOwner, site: string): Promise<boolean> {
  return Boolean(await db.query.browserSignIn.findFirst({ where: { organizationId, userId, site }, columns: { id: true } }));
}

export function listBrowserSignIns({ organizationId, userId }: SignInOwner) {
  return db.query.browserSignIn.findMany({
    where: { organizationId, userId }, columns: { id: true, site: true, lastUsedAt: true }, orderBy: { lastUsedAt: "desc" },
  });
}

export async function removeBrowserSignIn(owner: SignInOwner, id: string): Promise<boolean> {
  return (await db.delete(table).where(and(mine(owner), eq(table.id, id))).returning({ id: table.id })).length > 0;
}

/** Removes what was not used for 30 days. */
export async function pruneBrowserSignIns(now = Date.now()): Promise<number> {
  return (await db.delete(table).where(lt(table.lastUsedAt, new Date(now - UNUSED_MS))).returning({ id: table.id })).length;
}
