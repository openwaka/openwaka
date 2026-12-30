import { and, eq, gt, ne } from "drizzle-orm";
import { db, tables } from "@waka/db";

import { captureProductEvent } from "../analytics/product-server";
import { deviceKind, type DeviceKind } from "../device-name";

const { session } = tables;

/** One sign-in of a person. Its token is never read here, because it would sign in whoever sees it. */
export type SignedInDevice = DeviceKind & {
  id: string;
  signedInAt: string;
  /** The last time the session was written, which is at most once a day: it was used then, or up to a day later. */
  activeAt: string;
  current: boolean;
};

/** Without a team, because a device belongs to the account. */
type Actor = { userId: string; source?: "agent"; key?: string };

/** The person's own sign-ins that have not run out, the one in use first. `currentId` is null where none is in use, as in Slack. */
export async function listDevices(userId: string, currentId: string | null): Promise<SignedInDevice[]> {
  const rows = await db.query.session.findMany({
    where: { userId, expiresAt: { gt: new Date() } },
    columns: { id: true, userAgent: true, createdAt: true, updatedAt: true },
    orderBy: { updatedAt: "desc", id: "asc" },
  });
  return rows.map(({ id, userAgent, createdAt, updatedAt }) => ({
    id, ...deviceKind(userAgent), signedInAt: createdAt.toISOString(), activeAt: updatedAt.toISOString(), current: id === currentId,
  })).sort((a, b) => Number(b.current) - Number(a.current));
}

/**
 * Ends one other sign-in, and with it the notifications of its phone (push_device goes with the session). False for the one
 * in use, one that has ended, someone else's and one that never was, which the caller must not tell apart.
 */
export async function signOutDevice(actor: Actor, id: string, currentId: string | null): Promise<boolean> {
  if (id === currentId) return false;
  const ended = await db.delete(session)
    .where(and(eq(session.id, id), eq(session.userId, actor.userId), gt(session.expiresAt, new Date())))
    .returning({ id: session.id });
  if (!ended.length) return false;
  captureProductEvent("waka_device_signed_out", actor, { scope: "one", count: 1 });
  return true;
}

/** Ends every sign-in but the one in use, and returns how many. */
export async function signOutOtherDevices(actor: Actor, currentId: string | null): Promise<number> {
  const now = new Date();
  // One that has run out goes too. Its phone would still get notifications.
  const ended = await db.delete(session)
    .where(and(eq(session.userId, actor.userId), currentId === null ? undefined : ne(session.id, currentId)))
    .returning({ expiresAt: session.expiresAt });
  const count = ended.filter(({ expiresAt }) => expiresAt > now).length;
  if (count) captureProductEvent("waka_device_signed_out", actor, { scope: "others", count });
  return count;
}
