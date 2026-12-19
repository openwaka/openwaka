import { z } from "zod";

import { appBaseURL } from "./auth/origin";
import { evaluateBooleanFlag } from "./feature-flags";

export function teamsEnabled(orgId: string, env: NodeJS.ProcessEnv = process.env) {
  return evaluateBooleanFlag("teams-channel", false, { team: { id: orgId } }, env);
}

export function teamsAppOrigin() {
  const url = URL.parse(appBaseURL() ?? "");
  return url?.protocol === "https:" && !url.username && !url.password ? url.origin : null;
}

export function readTeamsGraphSettings() {
  const appId = z.uuid().safeParse(process.env.TEAMS_GRAPH_APP_ID?.trim().toLowerCase()).data;
  const certificate = process.env.TEAMS_GRAPH_CERTIFICATE?.trim().replaceAll("\\n", "\n");
  const privateKey = process.env.TEAMS_GRAPH_PRIVATE_KEY?.trim().replaceAll("\\n", "\n");
  if (!appId || appId === process.env.TEAMS_APP_ID?.trim().toLowerCase() || !certificate || !privateKey) return null;
  return { appId, certificate, privateKey };
}

export function readTeamsSettings() {
  const appId = process.env.TEAMS_APP_ID?.trim();
  const appPassword = process.env.TEAMS_APP_PASSWORD?.trim();
  const appOrigin = teamsAppOrigin();
  if (!appId || !appPassword || !appOrigin) return null;
  return { appId, appPassword, appOrigin };
}

export function teamsExternalEnabled(orgId: string, env: NodeJS.ProcessEnv = process.env) {
  return evaluateBooleanFlag("teams-external-permissions", false, { team: { id: orgId } }, env);
}
