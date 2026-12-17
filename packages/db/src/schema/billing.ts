import cuid from "cuid";
import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { organization } from "./organization";

export const creditGrant = pgTable("credit_grant", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  source: text().notNull(),
  amountMicros: bigint({ mode: "bigint" }).notNull(),
  remainingMicros: bigint({ mode: "bigint" }).notNull(),
  expiresAt: timestamp({ withTimezone: true }),
  createdAt: timestamp({ withTimezone: true }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  stripeInvoiceId: text(),
  // True only while an unpaid renewal invoice holds a bounded grace grant awaiting invoice.paid top-up.
  unpaidGrace: boolean("unpaid_grace").default(false).notNull(),
}, (table) => [
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "credit_grant_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("credit_grant_one_starter_per_org").on(table.organizationId).where(sql`(source = 'starter'::text)`),
  index("credit_grant_organizationId_idx").on(table.organizationId),
  uniqueIndex("credit_grant_stripeInvoiceId_key").on(table.stripeInvoiceId),
  check("credit_grant_amount_check", sql`("amountMicros" > 0)`),
  check("credit_grant_remaining_check", sql`(("remainingMicros" >= 0) AND ("remainingMicros" <= "amountMicros"))`),
  check("credit_grant_source_check", sql`(source = ANY (ARRAY['starter'::text, 'manual'::text, 'subscription'::text, 'top_up'::text, 'auto_top_up'::text]))`),
  check("credit_grant_subscription_check", sql`((source <> 'subscription'::text) OR (("stripeInvoiceId" IS NOT NULL) AND ("expiresAt" IS NOT NULL)))`),
  check("credit_grant_top_up_check", sql`((source <> ALL (ARRAY['top_up'::text, 'auto_top_up'::text])) OR (("stripeInvoiceId" IS NOT NULL) AND ("expiresAt" IS NULL OR "remainingMicros" = 0)))`),
]);

// Retains keyed HMAC-SHA256 digests of verified real identities (email / OAuth) that have claimed the
// one-time starter credit grant across user and organization deletion, without storing plaintext identifiers.
export const starterCreditClaim = pgTable("starter_credit_claim", {
  identityHash: text("identity_hash").primaryKey(),
});

export const subscription = pgTable("subscription", {
  id: text().primaryKey(),
  plan: text().notNull(),
  referenceId: text().notNull(),
  stripeCustomerId: text(),
  stripeSubscriptionId: text(),
  status: text().default("incomplete").notNull(),
  periodStart: timestamp({ precision: 3 }),
  periodEnd: timestamp({ precision: 3 }),
  trialStart: timestamp({ precision: 3 }),
  trialEnd: timestamp({ precision: 3 }),
  cancelAtPeriodEnd: boolean().default(false),
  cancelAt: timestamp({ precision: 3 }),
  canceledAt: timestamp({ precision: 3 }),
  endedAt: timestamp({ precision: 3 }),
  seats: integer(),
  billingInterval: text(),
  stripeScheduleId: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
}, (table) => [
  foreignKey({
    columns: [table.referenceId],
    foreignColumns: [organization.id],
    name: "subscription_referenceId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("subscription_referenceId_idx").on(table.referenceId),
  index("subscription_stripeSubscriptionId_idx").on(table.stripeSubscriptionId),
]);
