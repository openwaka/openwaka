import { z } from "zod";

import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { routinesView } from "@/lib/api/proactive-routines";
import { requestLocale } from "@/lib/locale";
import { isRoutineKind, setRoutinePaused } from "@/lib/proactive-updates";

const patch = z.strictObject({ action: z.enum(["pause", "resume"]) });

export async function PATCH(request: Request, { params }: { params: Promise<{ orgId: string; kind: string }> }) {
  const { orgId, kind } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!isRoutineKind(kind)) return json({ error: "not_found" }, 404);
  const parsed = patch.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return json({ error: "invalid_request" }, 400);
  const { organizationId, userId } = ctx.actor;
  // Pausing a paused routine changes nothing and still answers with the current state.
  await setRoutinePaused({ organizationId, userId, kind, paused: parsed.data.action === "pause" });
  const view = await routinesView(ctx.actor, requestLocale(request.headers) ?? "en");
  return view ? json(view) : json({ error: "not_found" }, 404);
}
