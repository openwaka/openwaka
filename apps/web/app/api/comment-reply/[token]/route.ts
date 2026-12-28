import { googleCommentDraft } from "@waka/db";
import { z } from "zod";

import { captureProductEvent } from "@/lib/analytics/product-server";
import { json } from "@/lib/api/org-context";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { postCommentAnswer } from "@/lib/google-comment-reply";

type Params = { params: Promise<{ token: string }> };
const decisionSchema = z.object({ decision: z.enum(["post", "discard"]) }).strict();

async function draft(request: Request, { params }: Params, take = false) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return json({ error: "unauthorized" }, 401);
  const found = await googleCommentDraft((await params).token, userId, take);
  // Someone else's link looks the same as an expired one.
  return found ?? json({ error: "expired" }, 410);
}

export async function GET(request: Request, context: Params) {
  const found = await draft(request, context);
  if (found instanceof Response) return found;
  return json({ fileName: found.job.fileName, link: found.job.link, text: found.text });
}

export async function POST(request: Request, context: Params) {
  const parsed = decisionSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_input" }, 400);
  const found = await draft(request, context, true);
  if (found instanceof Response) return found;
  const { userId, organizationId, job, text } = found;
  const decided = (decision: "posted" | "discarded", outcome: "ok" | "unavailable" | "unknown") =>
    captureProductEvent("waka_comment_draft_decided", { userId, orgId: organizationId }, { decision, outcome });
  if (parsed.data.decision === "discard") {
    decided("discarded", "ok");
    return json({ ok: true });
  }
  try {
    const posted = await postCommentAnswer(job, text);
    decided("posted", posted ? "ok" : "unavailable");
    return posted ? json({ ok: true }) : json({ error: "unavailable" }, 409);
  } catch {
    // Google may have saved it. Never write it a second time.
    decided("posted", "unknown");
    return json({ error: "unknown" }, 502);
  }
}
