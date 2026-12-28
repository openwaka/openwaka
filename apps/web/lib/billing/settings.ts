import { readCreditMarkup, readCreditUsd, readStarterHourlyCapMicros, readStarterStages } from "@waka/db/credits";

export function oneTimeTopUpsEnabled(env = process.env): boolean {
  return env.WAKA_ONE_TIME_TOP_UPS === "1";
}

export function validateBillingSettings(env: Record<string, string | undefined> = process.env) {
  readCreditUsd(env);
  readCreditMarkup(env);
  readStarterStages(env);
  readStarterHourlyCapMicros(env);
}
