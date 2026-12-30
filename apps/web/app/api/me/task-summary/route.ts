import { json } from "@/lib/api/org-context";
import { resolveRequestUserId } from "@/lib/auth/session-user";
import { isTaskSummaryEnabled } from "@/lib/feature-flags";
import { isSummaryOptedOut, setSummaryOptOut } from "@/lib/task-summaries";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return json({ error: "unauthorized" }, 401);
  if (!await isTaskSummaryEnabled()) return json({ available: false }, 200);
  const optedOut = await isSummaryOptedOut(userId);
  return json({ enabled: !optedOut }, 200);
}

export async function PATCH(request: Request) {
  const userId = await resolveRequestUserId(request);
  if (!userId) return json({ error: "unauthorized" }, 401);

  if (!await isTaskSummaryEnabled()) return json({ error: "not_available" }, 404);
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return json({ error: "invalid_json" }, 400);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return json({ error: "invalid_input" }, 400);
  }
  const { enabled } = body as Record<string, unknown>;
  if (typeof enabled !== "boolean") {
    return json({ error: "invalid_input" }, 400);
  }

  await setSummaryOptOut(userId, !enabled);
  return json({ enabled }, 200);
}
