import { appBaseURL } from "./auth/origin";
import { evaluateBooleanFlag } from "./feature-flags";

export function teamsEnabled(orgId: string, env: NodeJS.ProcessEnv = process.env) {
  return evaluateBooleanFlag("teams-channel", false, { team: { id: orgId } }, env);
}

export function readTeamsSettings() {
  const appId = process.env.TEAMS_APP_ID?.trim();
  const appPassword = process.env.TEAMS_APP_PASSWORD?.trim();
  const url = URL.parse(appBaseURL() ?? "");
  if (!appId || !appPassword || !url || url.protocol !== "https:" || url.username || url.password) return null;
  return { appId, appPassword, appOrigin: url.origin };
}
