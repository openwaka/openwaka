import { requesterEmailApproval } from "@/agent/lib/email-approval";
import { json } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

type Params = { params: Promise<{ token: string }> };

export async function GET(request: Request, { params }: Params) {
  const access = await requesterEmailApproval(request, (await params).token);
  if (!access) return json({ error: "not_found" }, 404);
  const { status, outcome = null, prompt, options, batchSize = null, locale, orgId, interactionId } = access.record;
  return json({ status, outcome, prompt, options, batchSize, locale, orgId, interactionId });
}
