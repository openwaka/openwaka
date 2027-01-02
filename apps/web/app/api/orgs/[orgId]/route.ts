import { deleteOrganizationForAdmin, resolveDeletionSession } from "@/lib/api/deletion";
import { deletionBody, noStoreJson } from "@/lib/api/deletion-http";

type Params = { params: Promise<{ orgId: string }> };

export async function DELETE(request: Request, { params }: Params) {
  const { orgId } = await params;
  if (!orgId || orgId.length < 8) {
    return noStoreJson({ error: "invalid_org" }, 400);
  }

  const session = await resolveDeletionSession(request);
  if (!session) return noStoreJson({ error: "unauthorized" }, 401);

  const body = await deletionBody(request);
  if (body instanceof Response) return body;

  const { confirmName, code, password } = body;
  if (typeof confirmName !== "string" || !confirmName.trim()) {
    return noStoreJson({ error: "confirm_name_mismatch" }, 400);
  }
  if (code !== undefined && typeof code !== "string") return noStoreJson({ error: "invalid_input" }, 400);
  if (password !== undefined && typeof password !== "string") return noStoreJson({ error: "invalid_input" }, 400);

  const result = await deleteOrganizationForAdmin({
    session,
    orgId,
    confirmName,
    code,
    password,
  });

  if (!result.ok) {
    return noStoreJson(
      {
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
        ...(result.reason ? { reason: result.reason } : {}),
      },
      result.status,
    );
  }

  return noStoreJson(
    { ok: true, deletedOrgId: result.deletedOrgId, deletedOrgName: result.deletedOrgName },
    200,
  );
}
