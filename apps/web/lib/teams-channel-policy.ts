import { db } from "@waka/db";
import { z } from "zod";

const postMode = z.enum(["preview", "auto"]);
const schema = z.object({ allowExternalPrompt: z.boolean(), replyMode: postMode, scheduledMode: postMode });
export type TeamsChannelPolicyValue = z.infer<typeof schema>;
export const DEFAULT_TEAMS_CHANNEL_POLICY: TeamsChannelPolicyValue = {
  allowExternalPrompt: false, replyMode: "preview", scheduledMode: "preview",
};

export function normalizeTeamsChannelPolicy(input: unknown): TeamsChannelPolicyValue {
  const value = schema.parse(input);
  return value.allowExternalPrompt ? { ...value, replyMode: "auto" } : value;
}

export async function resolveTeamsChannelPolicy(organizationId: string, teamsTenantId: string, teamsConversationId: string) {
  const defaults = { enabled: false, workspaceAllowExternal: false, ...DEFAULT_TEAMS_CHANNEL_POLICY };
  try {
    const where = { organizationId, teamsTenantId };
    const connection = await db.query.teamsConnection.findFirst({ where, columns: { allowExternalChannels: true } });
    if (!connection?.allowExternalChannels) return defaults;
    const row = await db.query.teamsChannelPolicy.findFirst({ where: { ...where, teamsConversationId } });
    return { enabled: !!row, workspaceAllowExternal: true, ...(row ? normalizeTeamsChannelPolicy(row) : DEFAULT_TEAMS_CHANNEL_POLICY) };
  } catch {
    return defaults;
  }
}
