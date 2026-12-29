import { db } from "@waka/db";
import { sessions } from "eve/server";
import { z } from "zod";

import { claimEmailApproval, readEmailApproval, releaseEmailApproval, settleEmailApproval } from "@/agent/lib/email-approval";
import { currentEmailLink, emailAuth } from "@/agent/lib/email-auth";
import { json } from "@/lib/api/org-context";
import { getAuth } from "@/lib/auth/auth";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };
const missing = () => json({ error: "not_found" }, 404);

async function requester(request: Request, { params }: Params) {
  const session = await (await getAuth()).api.getSession({ headers: request.headers });
  if (!session) return null;
  const record = await readEmailApproval((await params).token);
  if (!record || record.userId !== session.user.id) return null;
  const member = await db.query.member.findFirst({
    where: { id: record.memberId, organizationId: record.orgId, userId: record.userId }, columns: { id: true },
  });
  return member ? record : null;
}

export async function GET(request: Request, params: Params) {
  const record = await requester(request, params);
  if (!record) return missing();
  const { status, outcome = null, prompt, options, batchSize = null, locale, orgId, interactionId } = record;
  return json({ status, outcome, prompt, options, batchSize, locale, orgId, interactionId });
}

export async function POST(request: Request, params: Params) {
  const { token } = await params.params;
  const record = await requester(request, params);
  if (!record?.emailSender) return missing();
  const auth = emailAuth({ ...record, email: record.emailSender }, { emailThreadId: record.emailThreadId ?? "" });
  if (!await currentEmailLink(auth)) return missing();
  if (record.status !== "pending") return json({ error: "already_handled" }, 409);
  const body = z.object({ optionId: z.enum(["approve", "deny"]) }).strict().safeParse(await request.json().catch(() => null));
  if (!body.success || !record.options.some(option => option.id === body.data.optionId)) return json({ error: "invalid_option" }, 400);
  const { optionId } = body.data;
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
  } finally {
    await releaseEmailApproval(record.interactionId).catch(() => {});
  }
}
