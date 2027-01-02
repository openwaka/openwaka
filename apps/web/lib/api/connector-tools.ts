import { OomolTeamClient, oomolTeamConfigFromEnv } from "@waka/connector-client";
import {
  tables, listConnectionToolPolicies, type Database, type ToolPolicyMode, type ToolPolicyUpdate,
} from "@waka/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { connectorReadsOnly, connectorToolName, defaultConnectorToolPolicy } from "../../agent/lib/connector-approval";
import { connectorActionId } from "../../agent/lib/connector-batch";
import { withPlaidCatalog } from "../plaid/connector";
import { managesTeamAccount } from "./org-role";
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

// Without its type an action would look like a read, and its default like Auto. So a list without types is an error.
const catalogActions = z.array(z.object({
  id: connectorActionId, service: z.string(), name: z.string().nullish(),
  description: z.string().nullish(), operationType: z.enum(["read", "write", "destructive"]),
}));

export async function connectorToolCatalog(service: string, signal: AbortSignal, env: NodeJS.ProcessEnv = process.env) {
  const config = oomolTeamConfigFromEnv(env);
  if (!config) throw new Error("Connector catalog is unavailable.");
  const actions = catalogActions.parse(await withPlaidCatalog(new OomolTeamClient(config)).listActions(service, { signal }));
  return new Map(actions.filter(action => action.service === service).map(({ id, ...action }) => [id, { actionId: id, ...action }]));
}

/** Defaults are those of a request in a person's chat. `readsOnly`: for someone who may only read with this account, every change is off. */
export async function accountTools(connectionId: string, catalog: Awaited<ReturnType<typeof connectorToolCatalog>>, readsOnly = false) {
  const overrides = await listConnectionToolPolicies(connectionId);
  return Array.from(new Set([...catalog.keys(), ...overrides.keys()]), (actionId): ConnectorTool => {
    const action = catalog.get(actionId);
    const defaultMode = defaultConnectorToolPolicy(action ?? {}, actionId);
    const overrideMode = readsOnly && !connectorReadsOnly(action ?? {}, actionId) ? "off" : overrides.get(actionId) ?? null;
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
