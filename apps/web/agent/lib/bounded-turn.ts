import { billingEnabled, db } from "@waka/db";
import { generateText, hasToolCall, isStepCount, type ToolSet } from "ai";
import { randomUUID } from "node:crypto";

import { paidModelsLocked } from "../../lib/model-access";
import { DEFAULT_WORKSPACE_MODEL_ID, deploymentModels, modelDisplayName, resolveStoredModelId } from "../../lib/model-catalog";
import { modelSelection } from "./model-selection";
import { record, type MemberAuth } from "./tool-support";
import { acquireOrRenewLowBalanceLease, costMicros, recordTurnCharge, releaseLowBalanceLease } from "./turn-credits";

export type BoundedTurn = {
  organizationId: string;
  instructions: string;
  prompt: string;
  /** The complete list of what the model can do. Nothing else is mounted. */
  tools: ToolSet;
  /** Tools that end the turn when called. */
  finalTools: string[];
  maxSteps: number;
  /** The turn stops after the step that reaches this. */
  maxCostUsd: number;
  timeoutMs: number;
  /** Called once credits are available, before the first model call. */
  onStart?: () => Promise<void>;
  /** Called after each model call with what it cost. Also when the turn fails later. */
  onStep?: (costUsd: number) => void;
};
export type BoundedTurnResult = "completed" | "exhausted" | "busy";

/** A turn no member asked for. It is billed to the team, like a team task without a recipient. */
function teamAuth(organizationId: string, turnId: string): MemberAuth {
  return { current: {
    principalType: "service", principalId: organizationId, authenticator: "waka-slack",
    attributes: { orgId: organizationId, scheduledOccurrenceId: turnId },
  } };
}

/**
 * One model turn that acts for the team on content nobody addressed to Waka. An Eve session mounts every tool in
 * `agent/tools`, the team's connected accounts and a sandbox; here the tools passed in are all there is, so a message
 * the turn reads cannot talk it into anything else. Text the model writes is never delivered: only its tools post.
 */
export async function runBoundedTurn(input: BoundedTurn): Promise<BoundedTurnResult> {
  const { organizationId, tools, maxSteps, maxCostUsd } = input;
  const turnId = randomUUID();
  const lease = { orgId: organizationId, sessionId: "proactive", turnId };
  const credits = async () => {
    if (!billingEnabled()) return null;
    const { status } = await acquireOrRenewLowBalanceLease(lease);
    return status === "exhausted" || status === "busy" ? status : null;
  };
  const org = await db.query.organization.findFirst({ where: { id: organizationId }, columns: { defaultModel: true } });
  const modelId = await paidModelsLocked(organizationId) ? DEFAULT_WORKSPACE_MODEL_ID
    : resolveStoredModelId(org?.defaultModel, process.env) ?? deploymentModels(process.env).workspace;
  const selection = modelSelection(process.env, {
    modelId, displayName: modelDisplayName(modelId), command: null, commandApplied: false, locale: "en", internal: true,
  });
  const auth = teamAuth(organizationId, turnId);
  let spentUsd = 0;
  let stopped: Awaited<ReturnType<typeof credits>> = null;
  try {
    const blocked = await credits();
    if (blocked) return blocked;
    await input.onStart?.();
    await generateText({
      model: typeof selection === "string" ? selection : selection.model,
      instructions: input.instructions, prompt: input.prompt, tools,
      // Each step sends everything the turn has read so far. Without this, the team pays full price for it every time.
      providerOptions: { gateway: { caching: "auto", sessionId: turnId } },
      maxOutputTokens: 4_000, maxRetries: 1, abortSignal: AbortSignal.timeout(input.timeoutMs),
      stopWhen: [isStepCount(maxSteps), hasToolCall(...input.finalTools), () => stopped !== null || spentUsd >= maxCostUsd],
      async onStepEnd({ stepNumber, usage, providerMetadata }) {
        const costUsd = Number(record(providerMetadata?.gateway)?.cost ?? 0);
        input.onStep?.(Number.isFinite(costUsd) ? costUsd : 0);
        if (!Number.isFinite(costUsd)) return;
        spentUsd += costUsd;
        await recordTurnCharge({
          auth, sessionId: lease.sessionId, turnId, chargeId: "model:" + stepNumber, costMicrosUsd: costMicros(costUsd, 1_000_000),
          model: {
            id: modelId, inputTokens: usage.inputTokens ?? 0, outputTokens: usage.outputTokens ?? 0,
            cachedInputTokens: usage.inputTokenDetails?.cacheReadTokens ?? 0,
          },
        });
        stopped = await credits();
      },
    });
    return "completed";
  } finally {
    if (billingEnabled()) await releaseLowBalanceLease(lease);
  }
}
