import { sessions } from "eve/server";
import { z } from "zod";

import { json } from "../../lib/api/org-context";
import { claimEmailApproval, releaseEmailApproval, requesterEmailApproval, settleEmailApproval } from "./email-approval";

const decision = z.object({ token: z.string().min(1), optionId: z.enum(["approve", "deny"]) }).strict();
const missing = () => json({ error: "not_found" }, 404);

// Session commands need the workflow host in the Eve service.
export async function answerEmailApproval(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json") return new Response(null, { status: 415 });
  const body = decision.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: "invalid_option" }, 400);
  const { token, optionId } = body.data;
  const access = await requesterEmailApproval(request, token);
  if (!access) return missing();
  const { record, auth } = access;
  if (record.status !== "pending") return json({ error: "already_handled" }, 409);
  if (!record.options.some(option => option.id === optionId)) return json({ error: "invalid_option" }, 400);
  if (record.batchSize && optionId === "approve") {
    Object.assign(auth.attributes, { batchInteraction: record.interactionId, batchSelection: "ALL" });
  }
  if (!await claimEmailApproval(token, record.interactionId)) return json({ error: "already_handled" }, 409);
  try {
    const receipt = await sessions.respond(record.sessionId, [{ interactionId: record.interactionId, optionId }], { auth });
    const outcome = optionId === "approve" ? "approved" : "denied";
    // A web click and an email reply can race. Only Eve knows which answer it applied.
    let responseId: string | undefined;
    for await (const event of receipt.stream({ signal: AbortSignal.timeout(15_000) })) {
      if (event.type === "response.submitted" && event.data.deliveryId === receipt.deliveryId &&
          event.data.interactionId === record.interactionId) responseId = event.data.responseId;
      if (event.type === "response.settled" && event.data.responseId === responseId) {
        if (event.data.outcome !== "applied") return json({ error: "response_refused" }, 409);
        await settleEmailApproval(record.interactionId, outcome);
        return json({ ok: true, outcome });
      }
    }
    return json({ error: "response_unconfirmed" }, 503);
  } catch {
    return json({ error: "response_unconfirmed" }, 503);
  } finally {
    await releaseEmailApproval(record.interactionId).catch(() => {});
  }
}
