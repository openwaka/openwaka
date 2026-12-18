import type { TeamsThread } from "@waka/db";

import type { TeamsConnection } from "../../lib/teams-connection";
import { callTeamsConnectorApi } from "./teams-connector";
import { isGuest, teamsMembersPath, validTeamsProfile, type TeamsProfile } from "./teams-member";

export async function readTeamsRoom(connection: TeamsConnection, ref: TeamsThread,
  sender: { guest: boolean; external: boolean }) {
  if (ref.conversationType === "personal") return sender.guest ? "guest" : sender.external ? "external" : "direct";
  const roster = await callTeamsConnectorApi(connection.serviceUrl, ref.conversationId,
    teamsMembersPath(ref.conversationId)).catch(() => null);
  if (!Array.isArray(roster) || !roster.length) return "unknown";
  const humans: TeamsProfile[] = roster.filter(person => person?.role !== "bot" && person?.id !== connection.botId);
  if (!humans.length || !humans.every(validTeamsProfile)) return "unknown";
  if (sender.guest || humans.some(isGuest)) return "guest";
  if (sender.external || humans.some(person => person.tenantId !== connection.teamsTenantId)) return "external";
  return ref.conversationType === "channel" ? "public" : "group";
}
