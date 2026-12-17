import { sql } from "drizzle-orm";
import { boolean, foreignKey, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";

export const user = pgTable("user", {
  id: text().primaryKey(),
  name: text().notNull(),
  email: text().notNull(),
  emailVerified: boolean().default(false).notNull(),
  image: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
  timeZone: text(),
  locale: text(),
  // First team creation reserves the grant even if that team is later deleted.
  starterCreditsGrantedAt: timestamp({ withTimezone: true }),
  stripeCustomerId: text(),
}, (table) => [
  uniqueIndex("user_email_key").on(table.email),
  uniqueIndex("user_stripeCustomerId_key").on(table.stripeCustomerId),
]);

export const account = pgTable("account", {
  id: text().primaryKey(),
  accountId: text().notNull(),
  providerId: text().notNull(),
  userId: text().notNull(),
  accessToken: text(),
  refreshToken: text(),
  idToken: text(),
  accessTokenExpiresAt: timestamp({ precision: 3 }),
  refreshTokenExpiresAt: timestamp({ precision: 3 }),
  scope: text(),
  password: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
}, (table) => [
  foreignKey({
    columns: [table.userId],
    foreignColumns: [user.id],
    name: "account_userId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("account_providerId_accountId_key").on(table.providerId, table.accountId),
  index("account_userId_idx").on(table.userId),
]);

export const session = pgTable("session", {
  id: text().primaryKey(),
  expiresAt: timestamp({ precision: 3 }).notNull(),
  token: text().notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
  ipAddress: text(),
  userAgent: text(),
  userId: text().notNull(),
  activeOrganizationId: text(),
}, (table) => [
  foreignKey({
    columns: [table.userId],
    foreignColumns: [user.id],
    name: "session_userId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("session_token_key").on(table.token),
  index("session_userId_idx").on(table.userId),
]);

export const verification = pgTable("verification", {
  id: text().primaryKey(),
  identifier: text().notNull(),
  value: text().notNull(),
  expiresAt: timestamp({ precision: 3 }).notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
}, (table) => [
  index("verification_identifier_idx").on(table.identifier),
]);
