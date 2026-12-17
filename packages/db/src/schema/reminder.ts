import cuid from "cuid";
import { sql } from "drizzle-orm";
import { bigint, check, foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { chat, message } from "./chat";
import { organization } from "./organization";

export const reminder = pgTable("reminder", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  createdByUserId: text(),
  title: text().notNull(),
  status: text().default("active").notNull(),
  nextRunAt: timestamp({ precision: 3 }),
  scheduleVersion: integer().default(0).notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).notNull().$onUpdate(() => new Date()),
  chatId: text(),
  dayOfMonth: integer(),
  everyMinutes: integer(),
  instruction: text().notNull(),
  kind: text().notNull(),
  localStart: timestamp({ precision: 0 }),
  minuteOfDay: integer(),
  timeZone: text().notNull(),
  weekdays: integer().array().default(sql`ARRAY[]::integer[]`),
  visibility: text().notNull(),
  executionMode: text().default("turn").notNull(),
  /**
   * How a run of this task gets its context. conversation: the run continues the destination chat's Eve session.
   * task: each run starts a fresh Eve session with this task's own memory and its recent run outcomes. NULL is a task
   * created before the choice existed: personal tasks continue the conversation and team tasks run as task, which is
   * also the only mode a team task can have.
   */
  contextMode: text(),
  /**
   * Optional human-authorized per-run AIsa data spend cap in micro-USD (>= 0). NULL keeps the default
   * automatic limits ($0.05/call, $0.20/turn). 0 blocks paid or uncapped AIsa calls on this task.
   */
  aisaBudgetMicros: bigint({ mode: "number" }),
}, (table) => [
  foreignKey({
    columns: [table.chatId, table.organizationId],
    foreignColumns: [chat.id, chat.organizationId],
    name: "reminder_chatId_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.createdByUserId],
    foreignColumns: [user.id],
    name: "reminder_createdByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "reminder_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("reminder_chatId_idx").on(table.chatId),
  uniqueIndex("reminder_memory_chat_key").on(table.chatId).where(sql`("executionMode" = 'memory'::text)`),
  index("reminder_organizationId_status_idx").on(table.organizationId, table.status),
  index("reminder_status_nextRunAt_idx").on(table.status, table.nextRunAt),
  check("reminder_execution_mode_check", sql`(("executionMode" = ANY (ARRAY['turn'::text, 'memory'::text])) AND (("executionMode" <> 'memory'::text) OR (("chatId" IS NOT NULL) AND (visibility = 'org'::text) AND ("createdByUserId" IS NULL))))`),
  check("reminder_schedule_check", sql`((weekdays IS NOT NULL) AND (((kind = 'once'::text) AND ("localStart" IS NOT NULL) AND ("minuteOfDay" IS NULL) AND (cardinality(weekdays) = 0) AND ("dayOfMonth" IS NULL) AND ("everyMinutes" IS NULL)) OR ((kind = 'weekly'::text) AND ("localStart" IS NULL) AND (("minuteOfDay" >= 0) AND ("minuteOfDay" <= 1439)) AND ((cardinality(weekdays) >= 1) AND (cardinality(weekdays) <= 7)) AND (weekdays <@ ARRAY[1, 2, 3, 4, 5, 6, 7]) AND ("dayOfMonth" IS NULL) AND ("everyMinutes" IS NULL)) OR ((kind = 'monthly'::text) AND ("localStart" IS NULL) AND (("minuteOfDay" >= 0) AND ("minuteOfDay" <= 1439)) AND (cardinality(weekdays) = 0) AND (("dayOfMonth" >= 1) AND ("dayOfMonth" <= 31)) AND ("everyMinutes" IS NULL)) OR ((kind = 'interval'::text) AND ("localStart" IS NOT NULL) AND ("minuteOfDay" IS NULL) AND (cardinality(weekdays) = 0) AND ("dayOfMonth" IS NULL) AND ("everyMinutes" >= 10))))`),
  check("reminder_status_check", sql`(status = ANY (ARRAY['active'::text, 'paused'::text, 'cancelled'::text, 'completed'::text]))`),
  check("reminder_visibility_check", sql`(visibility = ANY (ARRAY['org'::text, 'personal'::text]))`),
  check("reminder_context_mode_check", sql`(("contextMode" IS NULL) OR ("contextMode" = 'task'::text) OR (("contextMode" = 'conversation'::text) AND (visibility = 'personal'::text)))`),
  check("reminder_aisa_budget_check", sql`(("aisaBudgetMicros" IS NULL) OR (("executionMode" = 'turn'::text) AND ("aisaBudgetMicros" >= 0)))`),
]);

export const reminderOccurrence = pgTable("reminder_occurrence", {
  id: text().primaryKey().$defaultFn(cuid),
  reminderId: text().notNull(),
  scheduledAt: timestamp({ precision: 3 }).notNull(),
  status: text().default("pending").notNull(),
  messageId: text(),
  error: text(),
  claimGeneration: integer().default(0).notNull(),
  executedAt: timestamp({ precision: 3 }),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  trigger: text().default("schedule").notNull(),
  triggeredByUserId: text(),
}, (table) => [
  foreignKey({
    columns: [table.messageId],
    foreignColumns: [message.id],
    name: "reminder_occurrence_messageId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.reminderId],
    foreignColumns: [reminder.id],
    name: "reminder_occurrence_reminderId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [table.triggeredByUserId],
    foreignColumns: [user.id],
    name: "reminder_occurrence_triggeredByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  uniqueIndex("reminder_occurrence_messageId_key").on(table.messageId),
  uniqueIndex("reminder_occurrence_reminderId_scheduledAt_key").on(table.reminderId, table.scheduledAt),
  index("reminder_occurrence_status_scheduledAt_idx").on(table.status, table.scheduledAt),
  check("reminder_occurrence_trigger_check", sql`((trigger = ANY (ARRAY['schedule'::text, 'manual'::text])) AND ((trigger = 'manual'::text) OR ("triggeredByUserId" IS NULL)))`),
]);
