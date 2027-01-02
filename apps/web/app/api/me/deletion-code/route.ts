import { issueDeletionCode, resolveDeletionSession } from "@/lib/api/deletion";
import { deletionBody, noStoreJson } from "@/lib/api/deletion-http";

export async function POST(request: Request) {
  const session = await resolveDeletionSession(request);
  if (!session) return noStoreJson({ error: "unauthorized" }, 401);

  const body = await deletionBody(request);
  if (body instanceof Response) return body;

  const { scope, orgId } = body;
  if (scope !== "account" && scope !== "org") {
    return noStoreJson({ error: "invalid_input" }, 400);
  }
  if (scope === "org" && (typeof orgId !== "string" || orgId.trim().length < 8)) {
    return noStoreJson({ error: "invalid_org" }, 400);
  }

  const result = await issueDeletionCode({
    userId: session.userId,
    scope,
    orgId: typeof orgId === "string" ? orgId.trim() : undefined,
    headers: request.headers,
  });
  if (!result.ok) {
    return noStoreJson({ error: result.error, ...(result.code ? { code: result.code } : {}) }, result.status);
  }
  return noStoreJson({ ok: true, expiresInSeconds: result.expiresInSeconds }, 200);
}
