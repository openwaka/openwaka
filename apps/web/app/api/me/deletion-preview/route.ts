import type { AccountDeletion } from "@waka/protocol/api";
import { getAccountDeletionPreview, getOrgDeletionPreview, resolveDeletionSession } from "@/lib/api/deletion";
import { noStoreJson } from "@/lib/api/deletion-http";

export async function GET(request: Request) {
  const session = await resolveDeletionSession(request);
  if (!session) return noStoreJson({ error: "unauthorized" }, 401);

  const orgId = new URL(request.url).searchParams.get("orgId")?.trim() || null;
  if (orgId) {
    if (orgId.length < 8) return noStoreJson({ error: "invalid_org" }, 400);
    const result = await getOrgDeletionPreview(session, orgId);
    if (!result.ok) return noStoreJson({ error: result.error, ...(result.code ? { code: result.code } : {}) }, result.status);
    return noStoreJson(result.preview, 200);
  }

  const result = await getAccountDeletionPreview(session);
  if (!result.ok) return noStoreJson({ error: result.error, ...(result.code ? { code: result.code } : {}) }, result.status);
  return noStoreJson(result.preview satisfies AccountDeletion, 200);
}
