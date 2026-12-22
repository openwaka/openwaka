import { z } from "zod";

import { captureProductEvent } from "@/lib/analytics/product-server";
import { workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { readPersonalContext, savePersonalContext } from "@/lib/api/personal-context";
import { PERSONAL_CONTEXT_LIMIT } from "@/lib/api/personal-context-types";

type Params = { params: Promise<{ orgId: string }> };
const input = z.object({
  instructions: z.string().max(PERSONAL_CONTEXT_LIMIT),
  revision: z.string().min(1).nullable(),
}).strict();

function privateJson(body: unknown) {
  const response = json(body);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return privateJson(await readPersonalContext(ctx.actor, workspaceBlobStore()));
}

export async function PUT(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const body = input.safeParse(await request.json().catch(() => null));
  if (!body.success) return json({ error: "invalid_input" }, 400);
  const result = await savePersonalContext(ctx.actor, workspaceBlobStore(), body.data);
  if (result === "full") return json({ error: "too_large" }, 413);
  if (result === "stale") return json({ error: "conflict" }, 409);
  captureProductEvent("waka_skill_state_changed", { orgId, userId: ctx.actor.userId }, { action: "save", source_kind: "personal" });
  return privateJson(result);
}
