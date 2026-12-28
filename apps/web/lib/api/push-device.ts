import { and, eq, ne } from "drizzle-orm";
import { db, tables, transaction } from "@waka/db";
import type { PushDevice } from "@waka/protocol/api";
import { z } from "zod";

import { getAuth } from "../auth/auth";
import { ensureActiveOrganization } from "../auth/session-user";
import { isNativeClientEnabled } from "../feature-flags";
import { resolveMeContext } from "./me-context";
import { json } from "./org-context";

const { pushDevice } = tables;

/** Apple writes a token in hexadecimal digits and may make it longer. */
const device = z.strictObject({ platform: z.literal("ios"), token: z.string().regex(/^[0-9a-f]{64,512}$/) }) satisfies z.ZodType<PushDevice>;

/**
 * Remembers the phone that this sign-in is on. The app calls this at every start, because its token can change. The phone then
 * belongs to whoever signed in on it last, and to one sign-in only.
 */
export async function registerPushDevice(request: Request): Promise<Response> {
  const me = await resolveMeContext(request);
  if (!("userId" in me.body)) return json(me.body, me.status);
  const { userId, orgId } = me.body;
  const signedIn = await (await getAuth()).api.getSession({ headers: request.headers });
  if (!signedIn) return json({ error: "unauthorized" }, 401);
  if (!orgId) return json({ error: "no_team" }, 403);
  if (!await isNativeClientEnabled(orgId)) return json({ error: "not_found" }, 404);
  const body = device.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: "invalid_device" }, 400);
  // The app shows the member's first team when the session names none. The phone gets the news of the team that it shows.
  await ensureActiveOrganization(request, userId, orgId);
  const { platform, token } = body.data, sessionId = signedIn.session.id;
  await transaction(async (tx) => {
    await tx.delete(pushDevice).where(and(eq(pushDevice.sessionId, sessionId), ne(pushDevice.token, token)));
    await tx.insert(pushDevice).values({ token, platform, sessionId })
      .onConflictDoUpdate({ target: pushDevice.token, set: { platform, sessionId, createdAt: new Date() } });
  });
  return new Response(null, { status: 204 });
}
