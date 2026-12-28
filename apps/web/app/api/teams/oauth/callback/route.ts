import { json } from "@/lib/api/org-context";
import { bindTeams } from "@/lib/api/teams-connection";
import { teamsInstallation } from "@/lib/api/teams-oauth";
import { readTeamsSettings } from "@/lib/teams-config";

export async function GET(request: Request) {
  const config = readTeamsSettings();
  if (!config) return json({ error: "teams_not_configured" }, 503);
  return teamsInstallation(config, bindTeams).complete(request);
}
