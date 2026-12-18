import { validTeamsServiceUrl } from "@waka/db";
import { teamsChannel, type TeamsChannelState, type TeamsHandle, type TeamsMessageBody } from "eve/channels/teams";

import { readTeamsSettings } from "../../lib/teams-config";
import { fetchFinalReply } from "./final-reply";

export const teamsCredentials = {
  appId: () => readTeamsSettings()!.appId,
  appPassword: () => readTeamsSettings()!.appPassword,
  tenantId: () => readTeamsSettings()!.tenantId,
};

// Eve 1.18 exposes its Connector API through TeamsHandle.request, including for proactive sends.
// Rebuild the same native handle outside an inbound event (directory reads, tools and schedules).
function connector(serviceUrl: string, conversationId: string, replyToActivityId?: string, channel = outbound) {
  if (!validTeamsServiceUrl(serviceUrl)) throw new Error("teams_service_unavailable");
  const { adapter } = channel as typeof channel & { adapter: {
    state: TeamsChannelState;
    createAdapterContext(input: { state: TeamsChannelState }): { teams: TeamsHandle };
  } };
  return adapter.createAdapterContext({ state: { ...adapter.state, serviceUrl, conversationId,
    replyToActivityId: replyToActivityId ?? null } }).teams;
}
const outbound = teamsChannel({ credentials: teamsCredentials, api: { fetch: fetchFinalReply } });

export async function callTeamsConnectorApi(serviceUrl: string, conversationId: string, path: string,
  body?: Parameters<TeamsHandle["request"]>[1], method: "POST" | "PUT" | "GET" = body ? "POST" : "GET") {
  // GET must omit the body. Eve's public signature requires it even for GET.
  const response = await connector(serviceUrl, conversationId).request(path, body!, { method });
  if (!response.ok) throw new Error("teams_connector_failed");
  return response.body;
}

export async function openTeamsDm(serviceUrl: string, tenantId: string, botId: string, userId: string) {
  const result = await callTeamsConnectorApi(serviceUrl, userId, "/v3/conversations", {
    tenantId, bot: { id: botId }, members: [{ id: userId }], isGroup: false, channelData: { tenant: { id: tenantId } },
  });
  if (!result || typeof result !== "object" || !("id" in result) || typeof result.id !== "string" || !result.id) {
    throw new Error("teams_dm_unavailable");
  }
  return result.id;
}

export function postTeams(serviceUrl: string, conversationId: string, message: string | TeamsMessageBody, replyToId?: string) {
  return connector(serviceUrl, conversationId, replyToId).sendActivity(message);
}

// Exercise Eve's resolveTeamsAccessToken without sending a probe activity or exposing a token.
export async function probeTeamsToken(env: NodeJS.ProcessEnv, fetchFn: typeof fetch) {
  const settings = readTeamsSettings(env);
  if (!settings) throw new Error("teams_not_configured");
  const channel = teamsChannel({ credentials: settings, api: { fetch: (url, init) =>
    new URL(String(url)).hostname === "login.microsoftonline.com"
      ? fetchFn(url, { ...init, signal: AbortSignal.timeout(10_000) }) : Promise.resolve(new Response(null, { status: 204 })),
  } });
  await connector("https://smba.trafficmanager.net/", "probe", undefined, channel).request("/probe", {});
  return { ok: true };
}
