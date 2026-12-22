import { generateText } from "ai";
import { LANGUAGE_NAMES, type Locale } from "../locale";
import { deploymentModels } from "../model-catalog";
import { CHANNEL_NAMES } from "../usage-report";
import type { UsageBreakdown } from "./billing-usage";

/** Accept only a complete, untruncated plain sentence with no numbers, money or markup. */
export function acceptUsageInsight(text: string, finishReason: string): string | undefined {
  if (finishReason !== "stop") return undefined;
  const line = text.trim();
  if (!line || line.length > 400) return undefined;
  if (!/[.!?。！？]$/.test(line)) return undefined;
  if (/[\p{Sc}\p{N}<>[\]*_#`|\n]|\b(?:usd|dollars?|eur|euros?|brl|reais)\b|美元|欧元|雷亚尔/iu.test(line)) return undefined;
  return line;
}

/**
 * One plain sentence about the clearest usage pattern, or undefined when no model answers usably. The model sees run
 * counts by channel only: no names, task titles, messages or amounts. Figures belong to the report itself.
 */
export async function usageInsight(usage: UsageBreakdown, locale: Locale) {
  if (!usage.totals.turnCount) return;
  const activity = {
    runs: usage.totals.turnCount,
    scheduledRuns: usage.byTask.reduce((total, task) => total + task.runCount, 0),
    channels: usage.byChannel.map(({ channel, turnCount }) => ({
      channel: channel === "scheduled" || Object.hasOwn(CHANNEL_NAMES, channel) ? channel : "other", runs: turnCount,
    })),
  };
  try {
    const { text, finishReason } = await generateText({
      model: deploymentModels(process.env).fast,
      system: `Write one short plain sentence in ${LANGUAGE_NAMES[locale]} about the clearest pattern in a team's assistant usage and how to build on it. `
        + "Use only the supplied facts. No numbers, money, formatting or claims of proven savings.",
      // Reasoning-capable fast models spend part of the output budget on thinking; keep enough room so the sentence never truncates.
      prompt: JSON.stringify(activity), maxOutputTokens: 1024, maxRetries: 0, abortSignal: AbortSignal.timeout(15_000),
    });
    return acceptUsageInsight(text, finishReason);
  } catch {
    // No model credentials, or the model is unavailable: the report is complete without this sentence.
  }
}
