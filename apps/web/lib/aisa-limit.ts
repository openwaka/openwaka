const DEFAULT_TURN_LIMIT_MICROS = 300_000;

/**
 * Automatic AIsa spend per chat turn or scheduled run in micro-USD (WAKA_AISA_TURN_USD_LIMIT, in US dollars). It applies
 * while no conversation or task budget is approved. 0 stops every paid lookup; unset or invalid values use $0.30.
 */
export function aisaTurnLimitMicros(env: Readonly<Record<string, string | undefined>> = process.env): number {
  const input = env.WAKA_AISA_TURN_USD_LIMIT?.trim() ?? "";
  const micros = Math.round(Number(input) * 1_000_000);
  return /^\d+(?:\.\d+)?$/.test(input) && Number.isSafeInteger(micros) ? micros : DEFAULT_TURN_LIMIT_MICROS;
}
