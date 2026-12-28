import { defineChannel, POST } from "eve/channels";
import { z } from "zod";

import { decideSkill } from "../lib/skill-review";
import { webMemberOf } from "../lib/web-member";

const decision = z.discriminatedUnion("action", [
  z.object({ id: z.string().min(1).max(64), action: z.literal("publish"), revision: z.string().max(64) }),
  z.object({ id: z.string().min(1).max(64), action: z.literal("return"), reason: z.string() }),
]);
const STATUS = { not_found: 404, forbidden: 403, already_decided: 409, skill_changed: 409, skill_exists: 409, reason_invalid: 400, publish_failed: 500 } as const;

/**
 * The web pages' Publish and Return. It runs here and not in a Next route because the answer goes to the member's chat, which
 * only the agent can write to. The role is checked with the decision.
 */
export default defineChannel({
  routes: [POST("/eve/v1/skill-review", async (request: Request, { waitUntil }) => {
    const member = await webMemberOf(request);
    if (!member) return Response.json({ error: "unauthorized" }, { status: 401 });
    if (!request.headers.get("content-type")?.startsWith("application/json")) return Response.json({ error: "invalid_input" }, { status: 415 });
    const input = decision.safeParse(await request.json().catch(() => null)).data;
    if (!input) return Response.json({ error: "invalid_input" }, { status: 400 });
    const { id, ...choice } = input;
    const result = await decideSkill({ organizationId: member.orgId, userId: member.userId }, id, choice, "web", waitUntil);
    return result.ok ? Response.json({ submission: result.submission }) : Response.json({ error: result.error, submission: result.submission }, { status: STATUS[result.error] });
  })],
});
