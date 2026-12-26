import { OomolTeamClient, oomolTeamConfigFromEnv } from "@waka/connector-client";
import {
  tables, listConnectionToolPolicies, type Database, type ToolPolicyMode, type ToolPolicyUpdate,
} from "@waka/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { connectorToolName, teamConnectorToolPolicy } from "../../agent/lib/connector-approval";
import { connectorActionId } from "../../agent/lib/connector-batch";
import { managesTeamAccount } from "./org-role";
import type { ApprovalMode } from "../approval-mode";
import type { OrgActor } from "./org-context";

export type ConnectorTool = {
  actionId: string; name: string; description: string; available: boolean;
  defaultMode: "ask" | "auto"; overrideMode: ToolPolicyMode | null; effectiveMode: ToolPolicyMode;
};

// Lock both sides of the authorization decision only during a save, after any network reads. This lock still blocks role,
// owner and membership changes, but not foreign keys to the member: two teammates can share accounts with each other at once.
export async function lockManagedAccount(tx: Database, actor: OrgActor, id: string) {
  const { connection, member } = tables;
  const [row] = await tx.select({ account: connection, member: { id: member.id, role: member.role } })
    .from(connection).innerJoin(member, eq(connection.organizationId, member.organizationId))
    .where(and(eq(connection.id, id), eq(member.organizationId, actor.organizationId), eq(member.userId, actor.userId)))
    .for("no key update");
  if (!row) return null;
  const { account, member: current } = row;
  const manages = account.ownerMemberId === null
    ? managesTeamAccount({ userId: actor.userId, role: current.role }, account) : account.ownerMemberId === current.id;
  return manages ? account : null;
}

const catalogResult = z.object({ actions: z.array(z.object({
  actionId: connectorActionId, service: z.string(), displayName: z.string().nullish(), name: z.string().nullish(),
  description: z.string().nullish(), operationType: z.string().optional(),
})) });

export async function connectorToolCatalog(service: string, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env) {
  const config = oomolTeamConfigFromEnv(env);
  if (!config) throw new Error("Connector catalog is unavailable.");
  const result = await new OomolTeamClient(config).mcp("tools/call", {
    name: "connector_list_actions", arguments: { service },
  }, { signal });
  const data = z.object({ structuredContent: z.unknown().optional() }).parse(result);
  const { actions } = catalogResult.parse(data.structuredContent ?? result);
  return new Map(actions.filter(action => action.service === service).map(action => [action.actionId, action]));
}

/** Defaults are those of a request in a person's chat. */
export async function accountTools(connectionId: string, catalog: Awaited<ReturnType<typeof connectorToolCatalog>>, approvalMode: ApprovalMode) {
  const overrides = await listConnectionToolPolicies(connectionId);
  return Array.from(new Set([...catalog.keys(), ...overrides.keys()]), (actionId): ConnectorTool => {
    const action = catalog.get(actionId);
    const defaultMode = teamConnectorToolPolicy(approvalMode, true, action ?? {}, actionId);
    const overrideMode = overrides.get(actionId) ?? null;
    return {
      actionId, name: connectorToolName(action, actionId),
      description: action?.description ?? "", available: Boolean(action), defaultMode, overrideMode,
      effectiveMode: overrideMode ?? defaultMode,
    };
  });
}

export function policyMetric(updates: ToolPolicyUpdate[]) {
  const modes = new Set(updates.map(update => update.mode));
  return modes.size > 1 ? "mixed" : updates[0]?.mode ?? "reset";
}
