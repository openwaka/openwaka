import { defineChannel, GET, POST } from "eve/channels";
import { z } from "zod";

import { connectedAccountState, disconnectAccount } from "../lib/team-account-connect";
import { webMemberOf } from "../lib/web-member";

const target = z.object({ kind: z.enum(["ads", "social"]), id: z.string().regex(/^(?:adc|acc)_[0-9A-Za-z]{1,100}$/) });
const STATUS = { disconnected: 200, connected: 200, gone: 200, admin_required: 403, failed: 502, unknown: 502 } as const;
const answer = (status: keyof typeof STATUS) => Response.json({ status }, { status: STATUS[status], headers: { "cache-control": "private, no-store" } });

/** The card in web chat that tells an admin about a connected ad or social account. The role is checked with every request. */
export default defineChannel({
  routes: [
    GET("/eve/v1/connected-account", async (request: Request) => {
      const member = await webMemberOf(request);
      if (!member) return Response.json({ error: "unauthorized" }, { status: 401 });
      const input = target.safeParse(Object.fromEntries(new URL(request.url).searchParams)).data;
      if (!input) return Response.json({ error: "invalid_input" }, { status: 400 });
      return answer(await connectedAccountState({ organizationId: member.orgId, userId: member.userId }, input.kind, input.id));
    }),
    POST("/eve/v1/connected-account", async (request: Request) => {
      const member = await webMemberOf(request);
      if (!member) return Response.json({ error: "unauthorized" }, { status: 401 });
      // A form on another site cannot send JSON.
      if (!request.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "invalid_input" }, { status: 415 });
      const input = target.safeParse(await request.json().catch(() => null)).data;
      if (!input) return Response.json({ error: "invalid_input" }, { status: 400 });
      return answer(await disconnectAccount({ organizationId: member.orgId, userId: member.userId }, input.kind, input.id, "web"));
    }),
  ],
});
