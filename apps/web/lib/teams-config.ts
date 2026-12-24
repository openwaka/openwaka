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

/**
 * Opens one message of a person's private chat with Waka. Bots know that chat by an "a:" id, which Teams links do not
 * accept. Teams itself names it after the person's Entra id and the bot's app id.
 */
export function teamsPrivateMessageUrl(aadObjectId: string, botId: string, messageId: string) {
  const chat = "19:" + aadObjectId + "_" + botId.replace(/^28:/, "") + "@unq.gbl.spaces";
  return "https://teams.microsoft.com/l/message/" + encodeURIComponent(chat) + "/" + encodeURIComponent(messageId) +
    "?context=" + encodeURIComponent(JSON.stringify({ contextType: "chat" }));
}

/** Set once Waka is listed in the Teams Store: setup then opens the listing instead of offering the ZIP package. */
export function teamsStoreUrl(env: NodeJS.ProcessEnv = process.env) {
  const id = z.uuid().safeParse(env.TEAMS_STORE_APP_ID?.trim().toLowerCase()).data;
  return id ? "https://teams.microsoft.com/l/app/" + id : null;
}

/** The ID of the app package in Teams catalogs. Null when it is the bot's application ID, as by default. */
export function teamsPackageId(env: NodeJS.ProcessEnv = process.env) {
  return z.uuid().safeParse(env.TEAMS_PACKAGE_ID?.trim().toLowerCase()).data ?? null;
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

/**
 * `connectorTenant` is where the bot itself is registered and gets its tokens. `allowedTenants` are the organizations
 * whose people may connect or sign in, or undefined for any: `TEAMS_ALLOWED_TENANTS`, else only the bot's own one.
 */
export function readTeamsAuthority(env: NodeJS.ProcessEnv = process.env) {
  const value = env.TEAMS_TENANT_ID?.trim().toLowerCase();
  const tenantId = value ? z.uuid().safeParse(value).data : undefined;
  if (value && !tenantId) return null;
  const allowed = env.TEAMS_ALLOWED_TENANTS?.trim().toLowerCase();
  let allowedTenants = tenantId ? [tenantId] : undefined;
  if (allowed === "*") {
    allowedTenants = undefined;
  } else if (allowed) {
    const list = z.array(z.uuid()).safeParse(allowed.split(",").map(id => id.trim()).filter(Boolean)).data;
    if (!list?.length) return null;
    allowedTenants = [...new Set(list)];
  }
  return { connectorTenant: tenantId ?? "botframework.com", allowedTenants };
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
