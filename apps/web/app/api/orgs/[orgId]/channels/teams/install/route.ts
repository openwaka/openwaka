import { json } from "@/lib/api/org-context";
import { bindTeams } from "@/lib/api/teams-connection";
import { teamsInstallation } from "@/lib/api/teams-oauth";
import { readTeamsSettings, teamsEnabled } from "@/lib/teams-config";

export async function POST(request: Request, { params }: { params: Promise<{ orgId: string }> }) {
  const { orgId } = await params;
  const config = readTeamsSettings();
  if (!config || !await teamsEnabled(orgId)) return json({ error: "teams_not_configured" }, 404);
  if (request.headers.get("origin") !== config.appOrigin) return json({ error: "forbidden" }, 403);
  return teamsInstallation(config, bindTeams).start(request, orgId);
}
