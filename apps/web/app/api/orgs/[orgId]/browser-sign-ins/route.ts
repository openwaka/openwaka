import type { Sent, SignedInSites } from "@waka/protocol/api";
import { json, requireOrgMember } from "@/lib/api/org-context";
import { listBrowserSignIns } from "@/lib/browser-sign-in";
import { isCloudBrowserEnabled } from "@/lib/feature-flags";

type Params = { params: Promise<{ orgId: string }> };

/** The websites the caller stays signed in to, for their own profile. What signs them in never leaves the server. */
export async function GET(request: Request, { params }: Params) {
  const ctx = await requireOrgMember(request, (await params).orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const available = await isCloudBrowserEnabled(ctx.actor.organizationId);
  const response = json({ available, signIns: available ? await listBrowserSignIns(ctx.actor) : [] } satisfies Sent<SignedInSites>);
  response.headers.set("Cache-Control", "private, no-store");
  return response;
}
