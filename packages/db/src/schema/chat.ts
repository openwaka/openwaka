import cuid from "cuid";
import { sql } from "drizzle-orm";
import { bigserial, check, foreignKey, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { organization } from "./organization";

export const chat = pgTable("chat", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  platform: text().notNull(),
  channelId: text().notNull(),
  chatType: text().notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  threadRootId: text().default("").notNull(),
}, (table) => [
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "chat_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("chat_id_organizationId_key").on(table.id, table.organizationId),
  uniqueIndex("chat_organizationId_platform_channelId_threadRootId_key").on(table.organizationId, table.platform, table.channelId, table.threadRootId),
]);

export const message = pgTable("message", {
  id: text().primaryKey(),
  organizationId: text().notNull(),
  chatId: text().notNull(),
  seq: bigserial({ mode: "bigint" }).notNull(),
  role: text().notNull(),
  parts: jsonb().notNull(),
  status: text(),
  error: text(),
  turnId: text().notNull(),
  createdByUserId: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  finishedAt: timestamp({ precision: 3 }),
  model: text(),
  inputTokens: integer(),
  cachedInputTokens: integer(),
  outputTokens: integer(),
  costMicrosUsd: integer(),
}, (table) => [
  foreignKey({
    columns: [table.chatId, table.organizationId],
    foreignColumns: [chat.id, chat.organizationId],
    name: "message_chatId_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.createdByUserId],
    foreignColumns: [user.id],
    name: "message_createdByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "message_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.turnId, table.chatId],
    foreignColumns: [table.id, table.chatId],
    name: "message_turnId_chatId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("message_chatId_seq_idx").on(table.chatId, table.seq),
  uniqueIndex("message_id_chatId_key").on(table.id, table.chatId),
  uniqueIndex("message_one_running_segment_per_chat").on(table.chatId).where(sql`(status = 'running'::text)`),
  index("message_organizationId_createdAt_idx").on(table.organizationId, table.createdAt),
  index("message_turnId_seq_idx").on(table.turnId, table.seq),
  check("message_cost_check", sql`(("costMicrosUsd" IS NULL) OR ((role = 'assistant'::text) AND ("costMicrosUsd" >= 0)))`),
  check("message_finished_check", sql`(("finishedAt" IS NULL) OR ((role = 'assistant'::text) AND (status = ANY (ARRAY['done'::text, 'failed'::text]))))`),
  check("message_role_check", sql`(role = ANY (ARRAY['user'::text, 'assistant'::text]))`),
  check("message_shape_check", sql`(((role = 'user'::text) AND (status IS NULL) AND (error IS NULL)) OR ((role = 'assistant'::text) AND (status IS NOT NULL) AND (id <> "turnId")))`),
  check("message_status_check", sql`((status IS NULL) OR (status = ANY (ARRAY['running'::text, 'done'::text, 'failed'::text, 'unknown'::text])))`),
  check("message_usage_check", sql`(((model IS NULL) AND ("inputTokens" IS NULL) AND ("cachedInputTokens" IS NULL) AND ("outputTokens" IS NULL)) OR ((role = 'assistant'::text) AND (model IS NOT NULL) AND ("inputTokens" >= 0) AND ("cachedInputTokens" >= 0) AND ("outputTokens" >= 0)))`),
]);
