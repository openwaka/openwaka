import cuid from "cuid";
import { sql } from "drizzle-orm";
import { check, foreignKey, index, integer, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { user } from "./auth";
import { organization } from "./organization";

export const doc = pgTable("doc", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  createdByUserId: text(),
  title: text().notNull(),
  visibility: text().default("team").notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (table) => [
  foreignKey({
    columns: [table.createdByUserId],
    foreignColumns: [user.id],
    name: "doc_createdByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.organizationId],
    foreignColumns: [organization.id],
    name: "doc_organizationId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("doc_createdByUserId_idx").on(table.createdByUserId),
  index("doc_organizationId_createdAt_id_idx").on(table.organizationId, table.createdAt, table.id),
  check("doc_visibility_check", sql`(visibility = ANY (ARRAY['team'::text, 'public'::text]))`),
]);

export const docVersion = pgTable("doc_version", {
  id: text().primaryKey().$defaultFn(cuid),
  docId: text().notNull(),
  number: integer().notNull(),
  size: integer().notNull(),
  sha256: text().notNull(),
  createdByUserId: text(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  sourceSha256: text().notNull(),
}, (table) => [
  foreignKey({
    columns: [table.createdByUserId],
    foreignColumns: [user.id],
    name: "doc_version_createdByUserId_fkey"
  }).onUpdate("cascade").onDelete("set null"),
  foreignKey({
    columns: [table.docId],
    foreignColumns: [doc.id],
    name: "doc_version_docId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  index("doc_version_createdByUserId_idx").on(table.createdByUserId),
  uniqueIndex("doc_version_docId_number_key").on(table.docId, table.number),
  check("doc_version_number_check", sql`(number > 0)`),
  check("doc_version_size_check", sql`((size > 0) AND (size <= 20971520))`),
]);
