export const MICROS_PER_USD = BigInt(1_000_000);
export const MICROS_PER_CENT = BigInt(10_000);
export const AUTO_TOP_UP_LIMITS = { maxThresholdUsd: BigInt(1_000), maxPeriodMoney: BigInt(10_000) } as const;

export function billingEnabled(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env.WAKA_BILLING === "1";
}

export function positiveDecimal(value: string, name: string): string {
  const decimal = value.trim();
  if (!/^(?:\d+(?:\.\d*)?|\.\d+)$/.test(decimal) || !/[1-9]/.test(decimal)) {
    throw new Error(name + " must be a positive decimal number");
  }
  return decimal;
}

export function readCreditUsd(env: Record<string, string | undefined> = process.env): string {
  return positiveDecimal(env.WAKA_CREDIT_USD ?? "0.0025", "WAKA_CREDIT_USD");
}

export function readCreditMarkup(env: Record<string, string | undefined> = process.env): string {
  const value = positiveDecimal(env.WAKA_CREDIT_MARKUP ?? "1", "WAKA_CREDIT_MARKUP");
  const { numerator, denominator } = decimalRatio(value);
  if (numerator < denominator) throw new Error("WAKA_CREDIT_MARKUP must be at least 1");
  return value;
}

export function decimalRatio(decimal: string) {
  const [whole, fraction = ""] = decimal.split(".");
  return { numerator: BigInt(whole + fraction), denominator: BigInt(10) ** BigInt(fraction.length) };
}

export function roundRatio(numerator: bigint, denominator: bigint) {
  return (numerator + denominator / BigInt(2)) / denominator;
}

/** Round marked-up segment costs to whole micro-USD. */
export function markedUpMicros(cost: number, markup = readCreditMarkup()): bigint {
  const { numerator, denominator } = decimalRatio(markup);
  return roundRatio(BigInt(cost) * numerator, denominator);
}

/** `remainingMicros` is the whole balance. At 70% and 90%, `baselineMicros` is what it was after credits were last added. */
export type CreditUsageAlert = { remainingMicros: string } & (
  | { level: 100 }
  | { level: 70 | 90; baselineMicros: string }
);

/**
 * The one-time free credits of a team's first creator, unlocked in stages: `signup` on the team's first member turn,
 * Billing request or setup progress read, `slack` once the team connects a Slack workspace, `chat_app` once a member links WhatsApp,
 * Telegram or iMessage, and `team` once a second member joins or the team starts a paid plan. Each stage is its own credit
 * grant with its own source, issued once; its amount comes from its environment variable, and `0` turns it off.
 *
 * This table is the one list of stages, in order. A new stage also needs its unlock condition in
 * `STARTER_CONDITIONS` (credit-grants.ts), a Billing link and label (apps/web billing-view.tsx and billing-copy.ts)
 * and a pricing-page step (`Pricing.plans.free.steps` in apps/web/messages), and `pnpm db:generate` for the grant
 * source check and index that schema.ts builds from this table.
 */
export const STARTER_STAGE_CONFIG = {
  signup: { source: "starter", env: "WAKA_STARTER_USD", defaultUsd: "2.5" },
  slack: { source: "starter_slack", env: "WAKA_STARTER_SLACK_USD", defaultUsd: "10" },
  chat_app: { source: "starter_chat_app", env: "WAKA_STARTER_CHAT_APP_USD", defaultUsd: "2.5" },
  team: { source: "starter_team", env: "WAKA_STARTER_TEAM_USD", defaultUsd: "10" },
} as const satisfies Record<string, { source: string; env: string; defaultUsd: string }>;
export type StarterStage = keyof typeof STARTER_STAGE_CONFIG;
export type StarterSource = (typeof STARTER_STAGE_CONFIG)[StarterStage]["source"];
export const STARTER_STAGES = Object.keys(STARTER_STAGE_CONFIG) as StarterStage[];
export const STARTER_SOURCES = Object.fromEntries(
  STARTER_STAGES.map((stage) => [stage, STARTER_STAGE_CONFIG[stage].source]),
) as { [S in StarterStage]: (typeof STARTER_STAGE_CONFIG)[S]["source"] };

/** A non-negative US dollar amount with at most six fractional digits, in micro-USD. */
function usdMicros(value: string, name: string): bigint {
  const decimal = value.trim();
  if (!/^(?:\d+(?:\.\d{0,6})?|\.\d{1,6})$/.test(decimal)) {
    throw new Error(name + " must be a non-negative decimal number of US dollars with at most six fractional digits");
  }
  const [whole = "", fraction = ""] = decimal.split(".");
  return BigInt(whole || "0") * MICROS_PER_USD + BigInt(fraction.padEnd(6, "0"));
}

/** Each starter stage's amount in micro-USD; `0` turns a stage off. */
export function readStarterStages(env: Record<string, string | undefined> = process.env): Record<StarterStage, bigint> {
  return Object.fromEntries(STARTER_STAGES.map((stage) => {
    const { env: name, defaultUsd } = STARTER_STAGE_CONFIG[stage];
    return [stage, usdMicros(env[name] ?? defaultUsd, name)];
  })) as Record<StarterStage, bigint>;
}

/**
 * Optional site-wide rolling 1-hour starter-credit issuance cap in micro-USD.
 * Unset or `0` disables the circuit breaker.
 */
export function readStarterHourlyCapMicros(env: Record<string, string | undefined> = process.env): bigint | null {
  const raw = env.WAKA_STARTER_HOURLY_CAP_USD?.trim();
  if (!raw) return null;
  const micros = usdMicros(raw, "WAKA_STARTER_HOURLY_CAP_USD");
  return micros > BigInt(0) ? micros : null;
}
