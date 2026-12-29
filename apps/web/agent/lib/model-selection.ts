import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import { db } from "@waka/db";
import type { LanguageModel } from "ai";
import { defineState } from "eve/context";
import type { DynamicContext } from "eve/tools";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { isLocale, type Locale } from "../../lib/locale";
import { paidModelsLocked } from "../../lib/model-access";
import { DEFAULT_WORKSPACE_MODEL_ID, deploymentModels, modelDisplayName, MODEL_USE_DEFAULT, resolveStoredModelId } from "../../lib/model-catalog";
import { hasModelCommand, parseModelCommand, type ModelCommand } from "../../lib/model-command";
import { modelEndpoint, statedContextWindow, usesModelEndpoint } from "../../lib/model-endpoint";
import { chatAudience, teamAudience } from "./chat-audience";
import { memberScope } from "./tool-support";

type Env = Readonly<Record<string, string | undefined>>;

const HOUR_CACHE = { promptCache: { anthropic: { ttl: "1h" } } } as const;

/** An AI Gateway model ID, or the model of WAKA_MODEL_BASE_URL, with its context window when WAKA_MODEL_CONTEXT_TOKENS states one. */
export type ModelSelection = string | { model: string | LanguageModel; modelContextWindowTokens?: number; modelOptions?: typeof HOUR_CACHE };

export { parseModelCommand, statedContextWindow };

export type TurnModel = {
  modelId: string;
  command: ModelCommand | null;
  commandApplied: boolean;
  displayName: string;
  locale: Locale;
  internal: boolean;
};

export const turnModel = defineState<(TurnModel & { turnId: string }) | null>("waka.turnModel", () => null);
type ModelContext = Pick<DynamicContext, "messages" | "session" | "turn" | "memo">;

const signedCommand = (name: unknown): ModelCommand | null => name === "fast" || name === "deep" ? name : null;

async function latestCommand(ctx: ModelContext) {
  const auth = ctx.session.auth.current;
  const attrs = auth?.attributes;
  if (auth?.authenticator === "waka-teams") {
    // Eve keeps the opening delivery parts separate from injected channel context and conversation history.
    const text = ctx.turn?.input.flatMap(part => part.kind === "text" ? [part.text] : []).join("\n");
    return parseModelCommand(text ?? "");
  }
  // Slack wraps prior replies and channel history in the same user message. Only the signed trigger counts.
  if (auth?.authenticator === "waka-slack" && attrs?.slackMessageTs) {
    return signedCommand(attrs.slackModelCommand);
  }
  const latest = (await ctx.messages()).findLast(message => message.role === "user");
  const content = latest?.content;
  const text = typeof content === "string" ? content : content?.map(part => part.type === "text" ? part.text : "").join("\n");
  if (auth?.authenticator === "waka-slack" && text?.includes("<slack_message")) return null;
  // The composer's choice, signed by the web channel. What the person typed wins, also when two commands cancel each other.
  if (auth?.authenticator === "waka-web" && !hasModelCommand(text ?? "")) return signedCommand(attrs?.webModelCommand);
  return parseModelCommand(text ?? "");
}

/** Memoize JSON only. A provider instance must be constructed in the process making the call. */
export function resolveTurnModel(ctx: ModelContext, env: Env): Promise<TurnModel> {
  return ctx.memo(["model-selection", ctx.turn?.id ?? null], async (): Promise<TurnModel> => {
    const deployment = deploymentModels(env);
    const auth = ctx.session.auth.current;
    const scope = memberScope(ctx.session.auth);
    if (!auth || !scope || usesModelEndpoint(env)) {
      return { modelId: deployment.workspace, displayName: modelDisplayName(deployment.workspace),
        command: null, commandApplied: false, locale: "en", internal: false };
    }
    const { scheduledOccurrenceId, scheduledModelCommand, slackTeamId, threadId, slackThreadId } = auth.attributes;
    const slack = auth.authenticator === "waka-slack";
    const target = scheduledOccurrenceId ? threadId : slackThreadId;
    const channelId = slack && typeof target === "string" ? /^([CG][A-Z0-9]+)(?::|$)/.exec(target)?.[1] : undefined;
    const { teamsConversationType, teamsConversationId } = auth.attributes;
    const teamsChannel = auth.authenticator === "waka-teams" && teamsConversationType === "channel" && typeof teamsConversationId === "string"
      ? teamsConversationId.split(";messageid=")[0] : undefined;
    // A run takes its level from the saved instruction, as signed at dispatch, and never from message text.
    const command = scheduledOccurrenceId ? signedCommand(scheduledModelCommand) : await latestCommand(ctx);
    const internal = slack
      ? !scheduledOccurrenceId && auth.principalType === "user" && teamAudience((await chatAudience(ctx.session.auth, ctx.turn)).audience)
      : auth.authenticator !== "waka-teams" || auth.attributes.teamsExternalFingerprint === undefined;
    const org = await db.query.organization.findFirst({
      where: { id: scope.orgId },
      columns: { defaultModel: true, fastModel: true, deepModel: true, replyLanguage: true },
      with: {
        members: {
          where: { id: !scheduledOccurrenceId && internal && scope.memberId ? scope.memberId : "", userId: scope.userId ?? "" },
          columns: { defaultModel: true },
          with: { user: { columns: { locale: true } } },
        },
        slackChannelPolicies: {
          where: { slackTeamId: typeof slackTeamId === "string" ? slackTeamId : "", slackChannelId: channelId ?? "" },
          columns: { defaultModel: true },
        },
        teamsConnection: {
          columns: { id: true },
          with: { rooms: { where: { conversationId: teamsChannel ?? "" }, columns: { defaultModel: true } } },
        },
      },
    });
    const member = org?.members[0];
    const locale = isLocale(org?.replyLanguage) ? org.replyLanguage : isLocale(member?.user.locale) ? member.user.locale : "en";
    const locked = await paidModelsLocked(scope.orgId, env);
    const allowed = (id?: string | null) => resolveStoredModelId(id, env) ?? undefined;
    const fallback = allowed((slack ? org?.slackChannelPolicies : org?.teamsConnection?.rooms)?.[0]?.defaultModel) ?? allowed(member?.defaultModel)
      ?? allowed(org?.defaultModel) ?? deployment.workspace;
    const override = command === "fast" ? org?.fastModel : org?.deepModel;
    const apply = !locked && command && override !== MODEL_USE_DEFAULT && (command === "fast" || scheduledOccurrenceId || (internal && member));
    const modelId = locked ? DEFAULT_WORKSPACE_MODEL_ID : apply ? allowed(override) ?? deployment[command] : fallback;
    if (command && !scheduledOccurrenceId) captureProductEvent("waka_model_command", {
      orgId: scope.orgId, userId: scope.userId, source: "agent", key: ctx.session.id + ":" + ctx.turn?.id,
    }, { command, stage: apply ? "applied" : "ignored" });
    return { modelId, command, commandApplied: Boolean(apply), displayName: modelDisplayName(modelId), locale, internal };
  });
}

/**
 * The agent's model. Eve reads a model's context window from the AI Gateway catalog recorded by `eve build`, and
 * fails every turn for a model that catalog does not list: one published after the build, or any model when the
 * build could not reach the gateway. A stated window makes the selection independent of the catalog. With
 * WAKA_MODEL_BASE_URL the model is served by that OpenAI-compatible endpoint instead of the AI Gateway.
 *
 * Scheduled runs mostly start 5 to 60 minutes apart. With hourCache one reads the instructions and tools the last one
 * wrote. Eve accepts the setting for Claude only.
 */
export function modelSelection(env: Env, decision?: TurnModel, hourCache = false): ModelSelection {
  const endpoint = modelEndpoint(env);
  if (endpoint) {
    const provider = createOpenAICompatible({ name: "waka-model", baseURL: endpoint.baseURL, apiKey: endpoint.apiKey, includeUsage: true });
    return { model: provider(endpoint.model), modelContextWindowTokens: endpoint.contextWindowTokens };
  }
  const deployment = deploymentModels(env);
  const model = decision?.modelId ?? deployment.workspace;
  const tokens = model === deployment.workspace ? statedContextWindow(env)
    : model === deployment.fast ? statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: env.WAKA_MODEL_FAST_CONTEXT_TOKENS })
    : model === deployment.deep ? statedContextWindow({ WAKA_MODEL_CONTEXT_TOKENS: env.WAKA_MODEL_DEEP_CONTEXT_TOKENS })
    : undefined;
  const hour = hourCache && model.startsWith("anthropic/");
  if (tokens === undefined && !hour) return model;
  return { model, ...(tokens !== undefined && { modelContextWindowTokens: tokens }), ...(hour && { modelOptions: HOUR_CACHE }) };
}
