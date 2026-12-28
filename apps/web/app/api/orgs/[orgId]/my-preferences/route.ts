import { db } from "@waka/db";

import { hasMemoryStorage, workspaceBlobStore } from "@/lib/api/blob-runtime";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { readPersonalContext } from "@/lib/api/personal-context";
import { readPersonalMemory } from "@/lib/api/personal-memory";

function privateJson(body: unknown, status = 200) {
  const response = json(body, status);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return privateJson({ error: ctx.error }, ctx.status);
  if (!hasMemoryStorage()) return privateJson({ disabled: true });
  const { organizationId, userId } = ctx.actor;
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true } });
  if (!member) return privateJson({ error: "not_found" }, 404);

  try {
    const blobs = workspaceBlobStore();
    const [memory, profile] = await Promise.allSettled([
      readPersonalMemory(blobs.objects(), organizationId, member.id, request.signal),
      readPersonalContext(ctx.actor, blobs, false),
    ]);
    return privateJson({
      entries: memory.status === "fulfilled" ? memory.value : null,
      notes: profile.status === "fulfilled" ? profile.value.instructions : null,
    });
  } catch {
    return privateJson({ error: "storage_unavailable" }, 503);
  }
}
