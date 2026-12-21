import { json, requireOrgAdmin } from "@/lib/api/org-context";
import { docsPublicOrigin } from "@/lib/docs-origin";
import { readTeamsSettings, teamsEnabled } from "@/lib/teams-config";
import { buildTeamsAppPackage } from "@/lib/teams-manifest";

export async function GET(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const config = readTeamsSettings();
  if (!config || !await teamsEnabled(orgId)) return json({ error: "teams_not_configured" }, 404);
  const variant = new URL(request.url).searchParams.get("variant") ?? "scoped";
  if (variant !== "scoped" && variant !== "compat") return json({ error: "invalid_package_variant" }, 400);
  const filename = variant === "compat" ? "waka-teams-app-compat.zip" : "waka-teams-app.zip";
  const bytes = buildTeamsAppPackage({
    appId: config.appId, appOrigin: config.appOrigin, docsOrigin: docsPublicOrigin(), variant,
  });
  return new Response(bytes, { headers: {
    "Content-Type": "application/zip",
    "Content-Disposition": `attachment; filename="${filename}"`,
    "Cache-Control": "no-store",
  } });
}
