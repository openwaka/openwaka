import { sql } from "drizzle-orm";
import { bigserial, index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

export const chatStateCache = pgTable("chat_state_cache", {
  keyPrefix: text("key_prefix").notNull(),
  cacheKey: text("cache_key").notNull(),
  value: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).default(sql`now()`).notNull(),
}, (table) => [
  primaryKey({ columns: [table.keyPrefix, table.cacheKey], name: "chat_state_cache_pkey"}),
  index("chat_state_cache_expires_idx").on(table.expiresAt),
]);

export const chatStateLists = pgTable("chat_state_lists", {
  keyPrefix: text("key_prefix").notNull(),
  listKey: text("list_key").notNull(),
  seq: bigserial({ mode: "bigint" }).notNull(),
  value: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }),
}, (table) => [
  primaryKey({ columns: [table.keyPrefix, table.listKey, table.seq], name: "chat_state_lists_pkey"}),
  index("chat_state_lists_expires_idx").on(table.expiresAt),
]);

export const chatStateLocks = pgTable("chat_state_locks", {
  keyPrefix: text("key_prefix").notNull(),
  threadId: text("thread_id").notNull(),
  token: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).default(sql`now()`).notNull(),
}, (table) => [
  primaryKey({ columns: [table.keyPrefix, table.threadId], name: "chat_state_locks_pkey"}),
  index("chat_state_locks_expires_idx").on(table.expiresAt),
]);

export const chatStateQueues = pgTable("chat_state_queues", {
  keyPrefix: text("key_prefix").notNull(),
  threadId: text("thread_id").notNull(),
  seq: bigserial({ mode: "bigint" }).notNull(),
  value: text().notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
}, (table) => [
  primaryKey({ columns: [table.keyPrefix, table.threadId, table.seq], name: "chat_state_queues_pkey"}),
  index("chat_state_queues_expires_idx").on(table.expiresAt),
]);

export const chatStateSubscriptions = pgTable("chat_state_subscriptions", {
  keyPrefix: text("key_prefix").notNull(),
  threadId: text("thread_id").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).default(sql`now()`).notNull(),
}, (table) => [
  primaryKey({ columns: [table.keyPrefix, table.threadId], name: "chat_state_subscriptions_pkey"}),
]);
