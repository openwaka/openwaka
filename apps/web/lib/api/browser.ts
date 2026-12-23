import { db } from "@waka/db";
import { z } from "zod";

import { captureProductEvent } from "../analytics/product-server";
import { resolveRequestUserId } from "../auth/session-user";
import { liveBrowserTicket, readLiveBrowser } from "../browser-live";
import { deliverChatConnectCallback } from "../chat-connect-callback";
import { isCloudBrowserEnabled } from "../feature-flags";

const NO_STORE = { "Cache-Control": "no-store" };
const actionSchema = z.object({ action: z.enum(["watch", "done", "skipped"]) }).strict();

/**
 * The browser page's calls. Only the person the browser works for gets an answer, a team admin does not. Everyone else
 * gets the same 404 as for a browser that is closed.
 */
export async function answerLiveBrowser(request: Request, sessionId: string): Promise<Response> {
  const input = actionSchema.safeParse(await request.json().catch(() => null));
  if (!input.success) return Response.json({ error: "invalid_input" }, { status: 400, headers: NO_STORE });
  const userId = await resolveRequestUserId(request);
  const live = userId ? await readLiveBrowser(sessionId) : null;
  if (!userId || !live || live.userId !== userId || !await isCloudBrowserEnabled(live.orgId) ||
      !await db.query.member.findFirst({ where: { organizationId: live.orgId, userId }, columns: { id: true } })) {
    return Response.json({ error: "not_found" }, { status: 404, headers: NO_STORE });
  }
  const { waiting } = live;
  if (input.data.action === "watch") {
    captureProductEvent("waka_browser_live_opened", { userId, orgId: live.orgId, key: JSON.stringify([sessionId, waiting?.callback]) }, { waiting: Boolean(waiting) });
    return Response.json({ address: live.address, ticket: liveBrowserTicket(live.key), reason: waiting?.reason ?? null, keep: Boolean(live.keep) }, { headers: NO_STORE });
  }
  const delivery = waiting ? await deliverChatConnectCallback(waiting.callback, { outcome: input.data.action }) : "ended";
  return Response.json({ waited: delivery === "delivered" }, { headers: NO_STORE });
}
