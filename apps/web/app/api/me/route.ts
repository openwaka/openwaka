import { deleteAccountForUser, MAX_ACKNOWLEDGE_ORGS, resolveDeletionSession } from "@/lib/api/deletion";
import { deletionBody, noStoreJson } from "@/lib/api/deletion-http";
import { getAuth } from "@/lib/auth/auth";

export async function DELETE(request: Request) {
  const session = await resolveDeletionSession(request);
  if (!session) return noStoreJson({ error: "unauthorized" }, 401);

  const body = await deletionBody(request);
  if (body instanceof Response) return body;

  const { code, password, confirmText, acknowledgeOrgsToDelete } = body;
  if (
    acknowledgeOrgsToDelete !== undefined
    && (
      !Array.isArray(acknowledgeOrgsToDelete)
      || acknowledgeOrgsToDelete.length > MAX_ACKNOWLEDGE_ORGS
      || !acknowledgeOrgsToDelete.every((id) => typeof id === "string")
    )
  ) {
    return noStoreJson({ error: "invalid_input" }, 400);
  }
  if (code !== undefined && typeof code !== "string") return noStoreJson({ error: "invalid_input" }, 400);
  if (password !== undefined && typeof password !== "string") return noStoreJson({ error: "invalid_input" }, 400);
  if (confirmText !== undefined && typeof confirmText !== "string") return noStoreJson({ error: "invalid_input" }, 400);

  let clearCookies: string[] = [];
  const result = await deleteAccountForUser({
    session,
    acknowledgeOrgsToDelete: (acknowledgeOrgsToDelete as string[] | undefined) ?? [],
    code,
    password,
    confirmText,
    beforeFinalDelete: async () => {
      try {
        const auth = await getAuth();
        const signOutRes = await auth.api.signOut({ headers: request.headers, asResponse: true });
        clearCookies = signOutRes.headers.getSetCookie();
      } catch {
        // Session rows are deleted in the database immediately after.
      }
    },
  });

  if (!result.ok) {
    return noStoreJson(
      {
        error: result.error,
        ...(result.code ? { code: result.code } : {}),
        ...(result.blockedOrgs ? { blockedOrgs: result.blockedOrgs } : {}),
        ...(result.billingBlockedOrgs ? { billingBlockedOrgs: result.billingBlockedOrgs } : {}),
        ...(result.orgsToDelete ? { orgsToDelete: result.orgsToDelete } : {}),
      },
      result.status,
    );
  }

  return noStoreJson(
    { ok: true, deletedUserId: result.deletedUserId, deletedOrgIds: result.deletedOrgIds },
    200,
    clearCookies,
  );
}
