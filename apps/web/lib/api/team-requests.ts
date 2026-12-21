import { db, decideTeamRequest, TeamRequestError, withdrawTeamRequest } from "@waka/db";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import { recordRequestDecision, reportTeamRequest } from "../team-request-notices";
import { json, requireOrgMember } from "./org-context";

const decision = z.discriminatedUnion("decision", [
  z.object({ decision: z.literal("decline") }).strict(),
  z.object({
    decision: z.literal("accept"), editedPrompt: z.string().max(12000).optional(),
    sharedConnectionId: z.string().min(1).optional(), runChannel: z.enum(["web", "slack_dm"]).optional(),
  }).strict(),
]);

export async function changeRequest(request: Request, orgId: string, id: string, action: "respond" | "withdraw") {
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const member = await db.query.member.findFirst({
    where: { organizationId: orgId, userId: ctx.actor.userId }, columns: { id: true },
  });
  if (!member) return json({ error: "not_found" }, 404);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return json({ error: "invalid_body" }, 400);
  const actor = { ...ctx.actor, memberId: member.id };
  try {
    if (action === "withdraw") {
      const result = await withdrawTeamRequest(actor, id);
      captureProductEvent("waka_team_request_changed", { orgId, userId: actor.userId, key: id + ":withdrawn" }, { action: "withdrawn" });
      return json(result);
    }
    const input = decision.safeParse(await request.json().catch(() => null));
    if (!input.success) return json({ error: "invalid_body" }, 400);
    const result = await decideTeamRequest(actor, id, input.data);
    recordRequestDecision(result);
    const { status, id: recipientId } = result.recipient;
    if (status === "completed") await reportTeamRequest(result);
    return json({ status, ...(status === "accepted" && { recipientId }) });
  } catch (error) {
    if (error instanceof TeamRequestError) return json({ error: error.message }, error.status);
    throw error;
  }
}
