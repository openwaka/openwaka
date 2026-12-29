import { json, requireOrgMember } from "@/lib/api/org-context";
import { readSetupProgress } from "@/lib/api/setup-api";
import type { SetupState } from "@waka/protocol/api";

type Params = { params: Promise<{ orgId: string }> };

/** The signed-in member's setup progress in the team (lib/api/setup-api.ts). */
export async function GET(request: Request, { params }: Params) {
  const { orgId } = await params;
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  return json(await readSetupProgress(ctx.actor) satisfies SetupState);
}
