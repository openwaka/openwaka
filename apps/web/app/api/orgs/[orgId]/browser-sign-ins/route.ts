import type { Sent, SignedInSites } from "@waka/protocol/api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { cloudBrowserSwitch } from "@/lib/api/team-settings";
import { listBrowserSignIns } from "@/lib/browser-sign-in";

type Params = { params: Promise<{ orgId: string }> };

/** The websites the caller stays signed in to, for their own profile, also while the cloud browser is off. What signs them in never leaves the server. */
export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const browser = await cloudBrowserSwitch(ctx.actor.organizationId);
  const signIns = await listBrowserSignIns(ctx.actor);
  const response = json({ offered: browser !== null, available: browser === true, signIns } satisfies Sent<SignedInSites>);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
