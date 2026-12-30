import { signOutDevice } from "@/lib/api/devices";
import { json } from "@/lib/api/org-context";
import { resolveSession } from "@/lib/auth/session-user";

type Params = { params: Promise<{ id: string }> };

/** Signs the caller out on one other device. */
export async function DELETE(request: Request, { params }: Params) {
  const session = await resolveSession(request);
  if (!session) return json({ error: "unauthorized" }, 401);
  if (!await signOutDevice(session, (await params).id, session.id)) return json({ error: "not_found" }, 404);
  return json({ ok: true });
}
