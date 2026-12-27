import { db, tables } from "@waka/db";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { captureProductEvent } from "../analytics/product-server";
import { paidModelsLocked, requiresPaidModel } from "../model-access";
import { DEFAULT_WORKSPACE_MODEL_ID, deploymentModels, isAllowedModelId, MODEL_USE_DEFAULT, resolveStoredModelId, selectableModels, type ModelSettings } from "../model-catalog";
import { usesModelEndpoint } from "../model-endpoint";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const modelId = z.string().nullable().optional();
const patch = z.strictObject({
  personalDefaultModel: modelId,
  workspaceDefaultModel: modelId,
  fastModel: modelId,
  deepModel: modelId,
});

/** The model choices one member sees. Null when they left the team. */
export async function readModelSettings({ organizationId, userId, role }: OrgActor) {
  const isAdmin = isOrgAdminRole(role);
  const org = await db.query.organization.findFirst({
    where: { id: organizationId },
    columns: { defaultModel: true, fastModel: true, deepModel: true },
    with: {
      members: { where: { userId }, columns: { defaultModel: true } },
      slackConnection: { columns: { slackTeamId: true } },
      // Never disclose private channel IDs to members.
      slackChannelPolicies: { where: { defaultModel: { isNotNull: true } }, columns: { slackChannelId: true, defaultModel: true, slackTeamId: true } },
    },
  });
  if (!org?.members[0]) return null;
  const multiModelEnabled = !usesModelEndpoint(process.env);
  const locked = await paidModelsLocked(organizationId);
  const deployment = locked ? {
    workspace: DEFAULT_WORKSPACE_MODEL_ID, fast: DEFAULT_WORKSPACE_MODEL_ID, deep: DEFAULT_WORKSPACE_MODEL_ID,
  } : deploymentModels(process.env);
  const allowed = (value: string | null) => locked ? null : resolveStoredModelId(value, process.env);
  const command = (value: string | null) => value === MODEL_USE_DEFAULT ? value : allowed(value);
  const personalDefaultModel = allowed(org.members[0].defaultModel);
  const workspaceDefaultModel = allowed(org.defaultModel);
  const fallback = personalDefaultModel ?? workspaceDefaultModel ?? deployment.workspace;
  const fastModel = command(org.fastModel);
  const deepModel = command(org.deepModel);
  return {
    multiModelEnabled, paidModelsLocked: locked, catalog: selectableModels(process.env, locked), deployment,
    personalDefaultModel, workspaceDefaultModel, fastModel, deepModel,
    effectiveFastModel: !multiModelEnabled || fastModel === MODEL_USE_DEFAULT ? fallback : fastModel ?? deployment.fast,
    effectiveDeepModel: !multiModelEnabled || deepModel === MODEL_USE_DEFAULT ? fallback : deepModel ?? deployment.deep,
    isAdmin, slackConnected: !!org.slackConnection,
    channelModels: isAdmin ? Object.fromEntries(org.slackChannelPolicies
      .flatMap(row => {
        if (row.slackTeamId !== org.slackConnection?.slackTeamId) return [];
        const resolved = allowed(row.defaultModel);
        return resolved ? [[row.slackChannelId, resolved]] : [];
      })) : {},
  } satisfies ModelSettings;
}

/** Save a member's own default model, and for admins the team's models. Shared by the settings page and chat. */
export async function saveModelSettings(actor: OrgActor, body: unknown) {
  const { organizationId: orgId, userId, role, source } = actor;
  if (!isOrgAdminRole(role) && body && ["workspaceDefaultModel", "fastModel", "deepModel"].some(key => Object.hasOwn(body, key))) {
    return { ok: false as const, status: 403, error: "forbidden_role" as const };
  }
  if (usesModelEndpoint(process.env)) return { ok: false as const, status: 409, error: "single_model_endpoint" as const };
  const parsed = patch.safeParse(body);
  if (!parsed.success || !Object.keys(parsed.data).length) {
    return { ok: false as const, status: 400, error: "invalid_request" as const };
  }
  if (Object.values(parsed.data).some(requiresPaidModel) && await paidModelsLocked(orgId)) {
    return { ok: false as const, status: 403, error: "paid_plan_required" as const };
  }
  for (const [key, id] of Object.entries(parsed.data)) {
    if (id == null || isAllowedModelId(id, process.env)) continue;
    if (id === MODEL_USE_DEFAULT && (key === "fastModel" || key === "deepModel")) continue;
    return { ok: false as const, status: 400, error: "invalid_request" as const };
  }
  const { personalDefaultModel, workspaceDefaultModel, fastModel, deepModel } = parsed.data;
  await db.transaction(async tx => {
    if (personalDefaultModel !== undefined) {
      await tx.update(tables.member).set({ defaultModel: personalDefaultModel })
        .where(and(eq(tables.member.organizationId, orgId), eq(tables.member.userId, userId)));
    }
    if (workspaceDefaultModel !== undefined || fastModel !== undefined || deepModel !== undefined) {
      await tx.update(tables.organization).set({ defaultModel: workspaceDefaultModel, fastModel, deepModel })
        .where(eq(tables.organization.id, orgId));
    }
  });
  for (const setting of Object.keys(parsed.data)) {
    captureProductEvent("waka_preference_changed", { orgId, userId, source }, {
      scope: setting === "personalDefaultModel" ? "member" : "team", setting_class: setting,
    });
  }
  return { ok: true as const };
}
