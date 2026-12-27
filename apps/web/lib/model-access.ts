import { billingEnabled, isPaidOrganization } from "@waka/db";

import { DEFAULT_WORKSPACE_MODEL_ID, MODEL_USE_DEFAULT } from "./model-catalog";
import { usesModelEndpoint } from "./model-endpoint";

export const PAID_MODEL_MESSAGE = "Free teams use Claude Sonnet 5.6. Top up credits or subscribe to unlock other models and !fast / !deep.";

export async function paidModelsLocked(orgId: string, env: Readonly<Record<string, string | undefined>> = process.env) {
  return billingEnabled(env) && !usesModelEndpoint(env) && !await isPaidOrganization(orgId);
}

export function requiresPaidModel(id: string | null | undefined) {
  return id != null && id !== MODEL_USE_DEFAULT && id !== DEFAULT_WORKSPACE_MODEL_ID;
}
