import { sql } from "drizzle-orm";
import { bigint, boolean, check, foreignKey, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";

export const organization = pgTable("organization", {
  id: text().primaryKey(),
  name: text().notNull(),
  slug: text().notNull(),
  logo: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  metadata: text(),
  inviteToken: text(),
  // Fixed at creation, so billing can issue the grant after the creator leaves.
  starterCreditsEligible: boolean().default(true).notNull(),
  replyLanguage: text(),
  wakaName: text(),
  stripeCustomerId: text(),
  // Null on legacy settings: no recorded consent to charge a card.
  autoTopUpMode: text({ enum: ["card", "reminder"] }),
  autoTopUpAmountMicros: bigint({ mode: "bigint" }),
  autoTopUpThresholdMicros: bigint({ mode: "bigint" }),
  autoTopUpMonthlyLimitMicros: bigint({ mode: "bigint" }),
  timeZone: text(),
}, (table) => [
  uniqueIndex("organization_inviteToken_key").on(table.inviteToken),
  uniqueIndex("organization_slug_key").on(table.slug),
  uniqueIndex("organization_stripeCustomerId_key").on(table.stripeCustomerId),
  check("organization_auto_top_up_mode_check", sql`"autoTopUpMode" IN ('card', 'reminder')`),
  check("organization_auto_top_up_check", sql`((("autoTopUpAmountMicros" IS NULL) AND ("autoTopUpThresholdMicros" IS NULL) AND ("autoTopUpMonthlyLimitMicros" IS NULL)) OR (("autoTopUpAmountMicros" IS NOT NULL) AND ("autoTopUpThresholdMicros" IS NOT NULL) AND ("autoTopUpMonthlyLimitMicros" IS NOT NULL) AND ("autoTopUpAmountMicros" > 0) AND ("autoTopUpThresholdMicros" >= 0) AND ("autoTopUpMonthlyLimitMicros" > 0)))`),
]);

export const member = pgTable("member", {
  id: text().primaryKey(),
  organizationId: text().notNull(),
  userId: text().notNull(),
  role: text().default("member").notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "member_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.userId],
    foreignColumns: [user.id],
    name: "member_userId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("member_organizationId_idx").on(table.organizationId),
  uniqueIndex("member_organizationId_userId_key").on(table.organizationId, table.userId),
  index("member_userId_idx").on(table.userId),
]);

export const invitation = pgTable("invitation", {
  id: text().primaryKey(),
  organizationId: text().notNull(),
  email: text().notNull(),
  role: text(),
  status: text().default("pending").notNull(),
  expiresAt: timestamp({ precision: 3 }).notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  inviterId: text().notNull(),
}, (table) => [
  foreignKey({
    columns: [table.inviterId],
    foreignColumns: [user.id],
    name: "invitation_inviterId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "invitation_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("invitation_email_idx").on(table.email),
  index("invitation_organizationId_idx").on(table.organizationId),
]);
