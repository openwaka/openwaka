import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { appBaseURL } from "@/lib/auth/origin";
import { docsPublicOrigin } from "@/lib/docs-origin";
import { readTeamsSettings } from "@/lib/teams-config";
import { buildTeamsAppPackage } from "@/lib/teams-manifest";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const config = readTeamsSettings();
  if (!config) return json({ error: "teams_not_configured" }, 503);
  const bytes = buildTeamsAppPackage({
    appId: config.appId, botName: config.botName,
    appOrigin: appBaseURL() ?? new URL(request.url).origin, docsOrigin: docsPublicOrigin(),
  });
  return new Response(bytes, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": 'attachment; filename="waka-teams-app.zip"',
    "Cache-Control": "no-store",
  } });
}
