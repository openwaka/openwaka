import { billingEnabled, db, grantManualCredits, transaction, type Database } from "@waka/db";
import { sql } from "drizzle-orm";
import { creditsToMicros } from "../billing-model";
import { wholeCredits } from "../credits";
import { findCurrentSubscription, getStripePlans } from "./stripe";
import { lockTeamBilling } from "./top-ups";

// Reserved platform grant IDs distinguish time-limited trials from ordinary
// manual grants. They never create a Stripe subscription or invoice.
export const TRIAL_PREFIX = "trial-v1-";

type Trial = { id: string; amountMicros: bigint; remainingMicros: bigint; expiresAt: Date };

export async function findTeamTrial(organizationId: string, database: Database = db): Promise<Trial | null> {
  // A team that used its allowance still has a trial until the original deadline.
  const [row] = await database.execute<Trial>(sql`
    SELECT id, "amountMicros", "remainingMicros", "expiresAt" FROM credit_grant
    WHERE "organizationId" = ${organizationId} AND source = 'manual'
      AND id LIKE ${TRIAL_PREFIX + "%"} AND "expiresAt" > now()
    ORDER BY "expiresAt" DESC LIMIT 1
  `, "objects");
  return row ?? null;
}

async function entryCredits(creditUsd: string) {
  if (!billingEnabled()) return null;
  // Use the included allowance, not the price paid or any promotion.
  const [plan] = await getStripePlans("usd").catch(() => []);
  if (!plan) return null;
  const value = BigInt(plan.valueMicros);
  const credits = wholeCredits(value, creditUsd);
  return credits > 0 && credits <= 1_000_000 && BigInt(creditsToMicros(credits, creditUsd)) === value ? credits : null;
}

export async function trialSummary(organizationId: string, creditUsd: string, paid: boolean) {
  const trial = await findTeamTrial(organizationId);
  return {
    offerCredits: paid || trial ? null : await entryCredits(creditUsd),
    current: trial ? {
      id: trial.id, credits: wholeCredits(trial.amountMicros, creditUsd),
      remainingCredits: wholeCredits(trial.remainingMicros, creditUsd), expiresAt: trial.expiresAt.toISOString(),
    } : null,
  };
}

export async function issueTeamTrial(
  organizationId: string, id: string, amountMicros: bigint, credits: number, expiresAt: Date | null, creditUsd: string,
) {
  if (!expiresAt || expiresAt.getTime() > Date.now() + 30 * 86_400_000 + 60_000) {
    return { error: "invalid_request" } as const;
  }
  const offer = await entryCredits(creditUsd);
  return transaction(async tx => {
    await lockTeamBilling(tx, organizationId);
    const existing = await tx.query.creditGrant.findFirst({ where: { id } });
    if (existing) {
      if (existing.organizationId === organizationId && existing.source === "manual" &&
          existing.amountMicros === amountMicros && existing.expiresAt?.getTime() === expiresAt.getTime()) {
        return { grant: existing, created: false } as const;
      }
      return { error: "grant_conflict" } as const;
    }
    if (await findCurrentSubscription(organizationId, tx)) return { error: "trial_paid" } as const;
    if (await findTeamTrial(organizationId, tx)) return { error: "trial_active" } as const;
    if (credits !== offer) return { error: "trial_offer_changed" } as const;
    if (expiresAt.getTime() <= Date.now()) return { error: "invalid_request" } as const;
    const grant = await grantManualCredits(organizationId, amountMicros, expiresAt, id, tx);
    return { grant, created: true } as const;
  });
}
