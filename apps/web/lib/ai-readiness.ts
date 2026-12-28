import { sql } from "drizzle-orm";
import { db } from "@waka/db";
import { DEFAULT_WORKSPACE_MODEL_ID } from "./model-catalog";
import { usesModelEndpoint } from "./model-endpoint";

function configuredModel(): string {
  return process.env.WAKA_MODEL?.trim() || DEFAULT_WORKSPACE_MODEL_ID;
}

type Readiness = "payment_required" | "model_unavailable";

// A custom endpoint has no AI Gateway account, so a payment error there is not the Gateway's to fix and stays a generic failure.
export function aiReadinessError(error?: { code: string; message: string; hint?: string }, env: Readonly<Record<string, string | undefined>> = process.env): Readiness | null {
  if (!error) return null;
  const detail = [error.code, error.message, error.hint].join(" ");
  if (!usesModelEndpoint(env) && /customer_verification_required|gateway-billing-required|(?:valid )?credit card|payment method|requires a positive credit balance|gateway-credit-exhausted/i.test(detail)) return "payment_required";
  // Eve reports a custom endpoint's failure as MODEL_CALL_FAILED with the provider's message, so only that text names an unknown model.
  if (usesModelEndpoint(env) && /\bmodel\b.{0,120}\b(?:not found|does not exist)\b/i.test(error.message)) return "model_unavailable";
  if (/gateway-free-tier-model-restricted|model_not_found|model-not-found|free tier users do not have access to this model|switch to a model available on the free tier|the requested model is not available/i.test(detail)) return "model_unavailable";
  return null;
}

// This is the last observed provider setup error, scoped to the configured model. No prompt or upstream error is stored.
export async function readAiReadiness(): Promise<{ model: string; endpoint: boolean; error: Readiness | null }> {
  const model = configuredModel();
  const [row] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = 'openwaka:ai' AND cache_key = ${model}
  `, "objects");
  const endpoint = usesModelEndpoint(process.env);
  const error = row?.value === "model_unavailable" || (row?.value === "payment_required" && !endpoint) ? row.value : null;
  return { model, endpoint, error };
}

export async function recordAiReadiness(error: Readiness | null) {
  const model = configuredModel();
  if (error === null) {
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:ai' AND cache_key = ${model}`);
    return;
  }
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value)
    VALUES ('openwaka:ai', ${model}, ${error})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()
  `);
}
