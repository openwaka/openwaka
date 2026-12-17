import cuid from "cuid";
import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { member, organization } from "./organization";

export const slackConnection = pgTable("slack_connection", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  slackTeamId: text().notNull(),
  slackTeamName: text().notNull(),
  allowExternalChannels: boolean("allow_external_channels").notNull().default(true),
  appId: text().notNull(),
  botUserId: text().notNull(),
  botTokenSealed: text().notNull(),
  createdById: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
}, (table) => [
  foreignKey({
    columns: [table.createdById],
    foreignColumns: [user.id],
    name: "slack_connection_createdById_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "slack_connection_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("slack_connection_organizationId_key").on(table.organizationId),
  uniqueIndex("slack_connection_slackTeamId_key").on(table.slackTeamId),
]);

// Scope policy lookups to both the tenant and its current Slack workspace. Disconnect clears these rows.
export const slackChannelPolicy = pgTable("slack_channel_policy", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text("organization_id").notNull().references(() => organization.id, { onUpdate: "cascade", onDelete: "cascade" }),
  slackTeamId: text("slack_team_id").notNull(),
  slackChannelId: text("slack_channel_id").notNull(),
  allowExternalPrompt: boolean("allow_external_prompt").notNull().default(false),
  threadReplyMode: text("thread_reply_mode").notNull().default("preview"),
  newPostsMode: text("new_posts_mode").notNull().default("preview"),
  updatedByUserId: text("updated_by_user_id").references(() => user.id, { onUpdate: "cascade", onDelete: "set null" }),
  updatedAt: timestamp("updated_at", { precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
}, (table) => [
  uniqueIndex("slack_channel_policy_org_channel_key").on(table.organizationId, table.slackChannelId),
  check("slack_channel_policy_reply_mode", sql`${table.threadReplyMode} IN ('preview', 'auto')`),
  check("slack_channel_policy_posts_mode", sql`${table.newPostsMode} IN ('preview', 'auto')`),
  check("slack_channel_policy_external_auto", sql`NOT ${table.allowExternalPrompt} OR ${table.threadReplyMode} = 'auto'`),
]);

// A removal outlives the member and user rows until explicit readmission or organization deletion.
export const slackAutoJoinBlock = pgTable("slack_auto_join_block", {
  organizationId: text("organization_id").notNull().references(() => organization.id, { onDelete: "cascade" }),
  email: text().notNull(),
  revokedAt: timestamp("revoked_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ columns: [table.organizationId, table.email] }),
  check("slack_auto_join_block_email_lower", sql`${table.email} = lower(${table.email})`),
]);

export const telegramBinding = pgTable("telegram_binding", {
  memberId: text().primaryKey(),
  telegramUserId: text(),
  codeHash: text(),
  codeExpiresAt: timestamp({ precision: 3 }),
  boundAt: timestamp({ precision: 3 }),
}, (table) => [
  foreignKey({
    columns: [table.memberId],
    foreignColumns: [member.id],
    name: "telegram_binding_memberId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("telegram_binding_codeHash_key").on(table.codeHash),
  uniqueIndex("telegram_binding_telegramUserId_key").on(table.telegramUserId),
  check("telegram_binding_code_check", sql`(("codeHash" IS NULL) = ("codeExpiresAt" IS NULL))`),
  check("telegram_binding_linked_check", sql`(("telegramUserId" IS NULL) = ("boundAt" IS NULL))`),
  check("telegram_binding_state_check", sql`(("telegramUserId" IS NOT NULL) OR ("codeHash" IS NOT NULL))`),
]);

export const whatsappBinding = pgTable("whatsapp_binding", {
  memberId: text().primaryKey(),
  waUserId: text(),
  codeHash: text(),
  codeExpiresAt: timestamp({ precision: 3 }),
  boundAt: timestamp({ precision: 3 }),
  teamNumber: text(),
}, (table) => [
  foreignKey({
    columns: [table.memberId],
    foreignColumns: [member.id],
    name: "whatsapp_binding_memberId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("whatsapp_binding_codeHash_key").on(table.codeHash),
  uniqueIndex("whatsapp_binding_waUserId_key").on(table.waUserId),
  check("whatsapp_binding_code_check", sql`(("codeHash" IS NULL) = ("codeExpiresAt" IS NULL))`),
  check("whatsapp_binding_linked_check", sql`(("waUserId" IS NULL) = ("boundAt" IS NULL))`),
  check("whatsapp_binding_state_check", sql`(("waUserId" IS NOT NULL) OR ("codeHash" IS NOT NULL))`),
]);

export const whatsappLogin = pgTable("whatsapp_login", {
  tokenHash: text().primaryKey(),
  codeHash: text().notNull(),
  expiresAt: timestamp({ precision: 3 }).notNull(),
  waUserId: text(),
  profileName: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
  uniqueIndex("whatsapp_login_codeHash_key").on(table.codeHash),
  index("whatsapp_login_expiresAt_idx").on(table.expiresAt),
]);
