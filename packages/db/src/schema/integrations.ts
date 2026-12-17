import { randomUUID } from "node:crypto";
import cuid from "cuid";
import { sql } from "drizzle-orm";
import { boolean, check, foreignKey, index, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { member, organization } from "./organization";

export const connection = pgTable("connection", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  provider: text().notNull(),
  accountLabel: text(),
  status: text().default("pending").notNull(),
  connectedByUserId: text(),
  connectedAccountId: text(),
  connectionRequestId: text(),
  remoteProjectId: text(),
  providerConfigId: text(),
  startAttemptId: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
  ownerMemberId: text(),
  remoteUserId: text().notNull(),
}, (table) => [
  foreignKey({
    columns: [table.connectedByUserId],
    foreignColumns: [user.id],
    name: "connection_connectedByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "connection_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.ownerMemberId],
    foreignColumns: [member.id],
    name: "connection_ownerMemberId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("connection_organizationId_provider_accountLabel_key").on(table.organizationId, table.provider, table.accountLabel),
]);

export const connectorRevocation = pgTable("connector_revocation", {
  id: text().primaryKey().$defaultFn(randomUUID),
  remoteProjectId: text().notNull(),
  providerConfigId: text().notNull(),
  userId: text().notNull(),
  connectedAccountId: text(),
  connectionRequestId: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  nextAttemptAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
  index("connector_revocation_remoteProjectId_nextAttemptAt_idx").on(table.remoteProjectId, table.nextAttemptAt),
]);

export const mcpServer = pgTable("mcp_server", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  name: text().notNull(),
  url: text().notNull(),
  headersCiphertext: text(),
  enabled: boolean().default(true).notNull(),
  createdByUserId: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
  oauthCiphertext: text(),
}, (table) => [
  foreignKey({
    columns: [table.createdByUserId],
    foreignColumns: [user.id],
    name: "mcp_server_createdByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "mcp_server_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("mcp_server_organizationId_name_key").on(table.organizationId, table.name),
  check("mcp_server_one_auth_check", sql`(("headersCiphertext" IS NULL) OR ("oauthCiphertext" IS NULL))`),
]);
