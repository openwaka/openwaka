export const MICROS_PER_USD = BigInt(1_000_000);
export const MICROS_PER_CENT = BigInt(10_000);
export const AUTO_TOP_UP_LIMITS = { maxThresholdUsd: BigInt(1_000), maxPeriodMoney: BigInt(10_000) } as const;

export function billingEnabled(env = process.env): boolean {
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

export type CreditUsageAlert = { level: 70 | 90 | 100; remainingMicros: string };

/**
 * The one-time free credits of a team's first creator, unlocked in stages: `signup` on the team's first member turn
 * or Billing request, `slack` once the team connects a Slack workspace, `chat_app` once a member links WhatsApp or
 * Telegram, and `team` once a second member joins or the team starts a paid plan. Each stage is its own credit
 * grant, issued once.
 */
export type StarterStage = "signup" | "slack" | "chat_app" | "team";
export const STARTER_STAGES = ["signup", "slack", "chat_app", "team"] as const satisfies readonly StarterStage[];
export const STARTER_SOURCES = {
  signup: "starter",
  slack: "starter_slack",
  chat_app: "starter_chat_app",
  team: "starter_team",
} as const satisfies Record<StarterStage, string>;
export type StarterSource = (typeof STARTER_SOURCES)[StarterStage];

const STARTER_ENV = {
  signup: ["WAKA_STARTER_USD", "2.5"],
  slack: ["WAKA_STARTER_SLACK_USD", "10"],
  chat_app: ["WAKA_STARTER_CHAT_APP_USD", "2.5"],
  team: ["WAKA_STARTER_TEAM_USD", "10"],
} as const satisfies Record<StarterStage, readonly [string, string]>;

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
  const stage = (key: StarterStage) => usdMicros(env[STARTER_ENV[key][0]] ?? STARTER_ENV[key][1], STARTER_ENV[key][0]);
  return { signup: stage("signup"), slack: stage("slack"), chat_app: stage("chat_app"), team: stage("team") };
}
