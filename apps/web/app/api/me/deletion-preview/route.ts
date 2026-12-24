import type { AccountDeletion } from "@waka/protocol/api";
import { getAccountDeletionPreview, getOrgDeletionPreview, resolveDeletionSession } from "@/lib/api/deletion";

function noStoreJson(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "cache-control": "no-store",
    },
  });
}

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
