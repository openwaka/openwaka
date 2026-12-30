import { listDevices, signOutOtherDevices } from "@/lib/api/devices";
import { json } from "@/lib/api/org-context";
import { resolveSession } from "@/lib/auth/session-user";

/** Where the caller is signed in, without anything that signs in. */
export async function GET(request: Request) {
  const session = await resolveSession(request);
  if (!session) return json({ error: "unauthorized" }, 401);
  const response = json({ devices: await listDevices(session.userId, session.id) });
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}

/** Signs the caller out everywhere else. */
export async function DELETE(request: Request) {
  const session = await resolveSession(request);
  if (!session) return json({ error: "unauthorized" }, 401);
  return json({ signedOut: await signOutOtherDevices(session, session.id) });
}
