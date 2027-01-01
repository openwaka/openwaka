import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { docsPublicOrigin } from "@/lib/docs-origin";
import { readTeamsSettings, teamsEnabled, teamsPackageId } from "@/lib/teams-config";
import { buildTeamsAppPackage } from "@/lib/teams-manifest";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const config = readTeamsSettings();
  if (!config || !await teamsEnabled(orgId)) return json({ error: "teams_not_configured" }, 404);
  const bytes = buildTeamsAppPackage({
    appId: config.appId, packageId: teamsPackageId(), appOrigin: config.appOrigin, docsOrigin: docsPublicOrigin(),
  });
  return new Response(bytes, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": 'attachment; filename="setall-teams-app.zip"',
    "Cache-Control": "no-store",
  } });
}
