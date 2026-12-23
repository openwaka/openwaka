import { z } from "zod";

import { appBaseURL } from "./auth/origin";
import { evaluateBooleanFlag, isSlackExternalPermissionsEnabled } from "./feature-flags";

export function teamsEnabled(orgId: string, env: NodeJS.ProcessEnv = process.env) {
  return evaluateBooleanFlag("teams-channel", false, { team: { id: orgId } }, env);
}

/** Whether a team that does not exist yet could connect Teams: the app is configured and not limited to a list of pilot teams. */
export async function teamsOpenToNewTeams() {
  return !!readTeamsSettings() && await evaluateBooleanFlag("teams-channel", false);
}

export function teamsChatUrl(appId: string) {
  return "https://teams.microsoft.com/l/chat/0/0?users=" + encodeURIComponent("28:" + appId);
}

/** Set once Waka is listed in the Teams Store: setup then opens the listing instead of offering the ZIP package. */
export function teamsStoreUrl(env: NodeJS.ProcessEnv = process.env) {
  const id = z.uuid().safeParse(env.TEAMS_STORE_APP_ID?.trim().toLowerCase()).data;
  return id ? "https://teams.microsoft.com/l/app/" + id : null;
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

export function readTeamsAuthority(env: NodeJS.ProcessEnv = process.env) {
  const value = env.TEAMS_TENANT_ID?.trim().toLowerCase();
  const tenantId = value ? z.uuid().safeParse(value).data : undefined;
  if (value && !tenantId) return null;
  return { tenantId, connectorTenant: tenantId ?? "botframework.com" };
}

export function readTeamsSettings() {
  const appId = process.env.TEAMS_APP_ID?.trim();
  const appPassword = process.env.TEAMS_APP_PASSWORD?.trim();
  const appOrigin = teamsAppOrigin();
  const authority = readTeamsAuthority();
  if (!appId || !appPassword || !appOrigin || !authority) return null;
  return { appId, appPassword, appOrigin, ...authority };
}

/** Whether this team can connect Microsoft Teams: the deployment has a Teams app and the pilot is on for the team. */
export async function teamsOffered(orgId: string) {
  return readTeamsSettings() !== null && await teamsEnabled(orgId);
}

/** Whether connections can be marked for external channels: the team can use Waka in external Slack or Teams rooms. */
export async function externalChannelsOffered(orgId: string) {
  return await isSlackExternalPermissionsEnabled({ team: { id: orgId } }) || (await teamsOffered(orgId) && await teamsExternalEnabled(orgId));
}

export function teamsExternalEnabled(orgId: string, env: NodeJS.ProcessEnv = process.env) {
  return evaluateBooleanFlag("teams-external-permissions", false, { team: { id: orgId } }, env);
}
