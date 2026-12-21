import { generateText } from "ai";
import { LANGUAGE_NAMES, type Locale } from "../locale";
import { deploymentModels } from "../model-catalog";
import type { UsageBreakdown } from "./billing-usage";

// Keep all numbers in the deterministic report. Never send names, task titles, messages or billing amounts.
export async function usageInsight(usage: UsageBreakdown, locale: Locale) {
  if (!usage.totals.turnCount || !(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN)) return;
  const activity = {
    runs: usage.totals.turnCount,
    scheduledRuns: usage.byTask.reduce((total, row) => total + row.runCount, 0),
    channels: usage.byChannel.map(({ channel, turnCount }) => [
      ["web", "slack", "telegram", "whatsapp", "imessage", "scheduled"].includes(channel) ? channel : "other", turnCount,
    ]),
  };
  try {
    const { text } = await generateText({
      model: deploymentModels(process.env).fast,
      system: "Write one short plain sentence in " + LANGUAGE_NAMES[locale] +
        " highlighting the clearest pattern in the recorded runs and how to build on it. Use only supplied facts. No numbers, money, formatting or claims of proven savings.",
      prompt: JSON.stringify(activity), maxOutputTokens: 160, maxRetries: 0, abortSignal: AbortSignal.timeout(15_000),
    });
    if (text.length <= 400 && !/[\p{Sc}\p{N}<>[\]*_#\n]|\b(?:usd|dollars?|eur|brl)\b/iu.test(text)) return text.trim();
  } catch {
    // The usage snapshot is still useful when the model is unavailable.
  }
}
