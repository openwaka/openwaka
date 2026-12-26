import { z } from "zod";

import { ACTIVITY_SOURCES } from "@/lib/activity";
import { ACTIVITY_CURSOR, getActivityHistory } from "@/lib/api/activity-api";
import { json, requireOrgMember } from "@/lib/api/org-context";

export const dynamic = "force-dynamic";

const query = z.object({ source: z.enum(ACTIVITY_SOURCES).optional(), before: z.string().regex(ACTIVITY_CURSOR).optional() });

/** The signed-in member's handled items, 30 at a time and newest first. `before` is the `next` of the page before. */
export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const input = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!input.success) return json({ error: "invalid_input" }, 400);
  return json(await getActivityHistory(ctx.actor, input.data));
}
