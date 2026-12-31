import { randomUUID } from "node:crypto";
import cuid from "cuid";
import { pgTable, text, timestamp, integer, bigserial, boolean, bigint, jsonb, uniqueIndex, index, foreignKey, primaryKey, check } from "drizzle-orm/pg-core"
import { sql } from "drizzle-orm"
import { STARTER_SOURCES, STARTER_STAGES } from "./credits";
import type { DocDataError, DocDataSelection } from "./doc-data";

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

// A conversation can admit specific members independently of team-wide summary visibility.
// The chat key fixes the tenant for member lookups. Writers check membership in that team
// because Better Auth has no unique (id, organizationId) pair on member.
export const chatParticipant = pgTable("chat_participant", {
  chatId: text().notNull(),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  memberId: text().notNull().references(() => member.id, { onDelete: "cascade" }),
  addedByUserId: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.chatId, table.memberId] }),
  foreignKey({
    columns: [table.chatId, table.organizationId],
    foreignColumns: [chat.id, chat.organizationId],
    name: "chat_participant_chat_fkey",
  }).onDelete("cascade"),
  index("chat_participant_organizationId_memberId_idx").on(table.organizationId, table.memberId),
]);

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
  allowExternalChannels: boolean().default(false).notNull(),
  // The department the owner shares the account with: members whom an admin confirmed in it can read with it in their
  // private chats. Null for every other access. The account keeps its owner, so code that ignores this column treats
  // it as private, and the check stops such code from giving it to the whole team while a department is set.
  department: text(),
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
  // Target of connection_member_access's composite foreign key.
  uniqueIndex("connection_org_id_key").on(table.organizationId, table.id),
  check("connection_external_team_only_check", sql`(("ownerMemberId" IS NULL) OR (NOT "allowExternalChannels"))`),
  check("connection_department_owner_check", sql`(("department" IS NULL) OR ("ownerMemberId" IS NOT NULL))`),
]);

// Teammates the owner shares an account with. Access is derived: no owner is the whole team, an owner without rows here is
// private, an owner with rows is shared, and connection.department replaces the rows. organizationId repeats the account's team so the foreign key keeps them equal.
// Rows go with the account, the teammate or the team, and are deleted when the account becomes a team account.
export const connectionMemberAccess = pgTable("connection_member_access", {
  connectionId: text().notNull(),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  memberId: text().notNull().references(() => member.id, { onDelete: "cascade" }),
  grantedByUserId: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.connectionId, table.memberId] }),
  foreignKey({
    columns: [table.organizationId, table.connectionId],
    foreignColumns: [connection.organizationId, connection.id],
    name: "connection_member_access_connection_fkey",
  }).onDelete("cascade"),
  index("connection_member_access_organizationId_memberId_idx").on(table.organizationId, table.memberId),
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

// `ARRAY['a'::text, …]` over fixed names (code constants, never input), for checks and partial indexes.
const textArray = (values: readonly string[]) => sql.raw(`ARRAY[${values.map((value) => `'${value}'::text`).join(", ")}]`);
// Grant sources of the starter stages, from STARTER_STAGE_CONFIG in credits.ts. Adding a stage there changes the
// check and index below, so `pnpm db:generate` writes the migration.
const STARTER_GRANT_SOURCES = STARTER_STAGES.map((stage) => STARTER_SOURCES[stage]);
const STARTER_LATER_SOURCES = STARTER_GRANT_SOURCES.filter((source) => source !== STARTER_SOURCES.signup);

// Applications precede accounts. Account deletion removes them by claimed user or verified email;
// Daily retention removes pending/declined applications after 90 days and unused approvals 365 days after approval.
// A team deletion clears only its reference: claimedAt permanently records use of this application.
export const earlyAccessApplication = pgTable("early_access_application", {
  id: text().primaryKey().$defaultFn(cuid),
  email: text().notNull(),
  company: text().notNull(),
  role: text().notNull(),
  companySize: text().notNull(),
  companyKind: text().notNull(),
  chatApps: text().array().notNull(),
  tools: text().array().notNull(),
  firstTask: text().notNull(),
  // Only applications sent by a connected service have these: where reviewers can write to the applicant, and the site they gave.
  contactApp: text(),
  contactHandle: text(),
  website: text(),
  // Where the application was sent from, as an ISO 3166-1 alpha-2 code. Null when unknown. Never the IP address behind it.
  region: text(),
  // Where the company's customers are: ISO 3166-1 alpha-2 codes, or only "global". Empty when not answered.
  targetMarkets: text().array().default([]).notNull(),
  locale: text().notNull(),
  sourcePage: text().notNull(),
  createdAt: timestamp({ withTimezone: true }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  status: text({ enum: ["pending", "approved", "declined"] }).default("pending").notNull(),
  reviewedAt: timestamp({ withTimezone: true }),
  approvalEmailSentAt: timestamp({ withTimezone: true }),
  tokenHash: text(),
  claimedAt: timestamp({ withTimezone: true }),
  claimedUserId: text().references(() => user.id, { onUpdate: "cascade", onDelete: "set null" }),
  organizationId: text().references(() => organization.id, { onUpdate: "cascade", onDelete: "set null" }),
}, (table) => [
  uniqueIndex("early_access_application_email_key").on(table.email),
  uniqueIndex("early_access_application_tokenHash_key").on(table.tokenHash),
  uniqueIndex("early_access_application_organizationId_key").on(table.organizationId),
  index("early_access_application_status_createdAt_idx").on(table.status, table.createdAt),
  check("early_access_application_email_check", sql`${table.email} = lower(${table.email})`),
  check("early_access_application_status_check", sql`${table.status} IN ('pending', 'approved', 'declined')`),
]);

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
  uniqueIndex("credit_grant_one_early_access_per_org").on(table.organizationId).where(sql`(source = 'early_access'::text)`),
  // The later starter stages are each granted at most once per team.
  uniqueIndex("credit_grant_one_starter_stage_per_org").on(table.organizationId, table.source).where(sql`(source = ANY (${textArray(STARTER_LATER_SOURCES)}))`),
  index("credit_grant_organizationId_idx").on(table.organizationId),
  uniqueIndex("credit_grant_stripeInvoiceId_key").on(table.stripeInvoiceId),
  check("credit_grant_amount_check", sql`("amountMicros" > 0)`),
  check("credit_grant_remaining_check", sql`(("remainingMicros" >= 0) AND ("remainingMicros" <= "amountMicros"))`),
  check("credit_grant_source_check", sql`(source = ANY (${textArray([...STARTER_GRANT_SOURCES, "early_access", "manual", "subscription", "top_up", "auto_top_up"])}))`),
  check("credit_grant_subscription_check", sql`((source <> 'subscription'::text) OR (("stripeInvoiceId" IS NOT NULL) AND ("expiresAt" IS NOT NULL)))`),
  check("credit_grant_top_up_check", sql`((source <> ALL (ARRAY['top_up'::text, 'auto_top_up'::text])) OR (("stripeInvoiceId" IS NOT NULL) AND ("expiresAt" IS NULL OR "remainingMicros" = 0)))`),
]);

export const doc = pgTable("doc", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  createdByUserId: text(),
  title: text().notNull(),
  visibility: text({ enum: ["team", "specific", "public"] }).default("team").notNull(),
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
  uniqueIndex("doc_organizationId_id_idx").on(table.organizationId, table.id),
  check("doc_visibility_check", sql`visibility IN ('team', 'specific', 'public')`),
]);

// organizationId binds each grant to its Doc's team. Check member tenancy at grant and read time.
// Only specific Docs retain grants. Removing the Doc, team or member removes access.
export const docMemberAccess = pgTable("doc_member_access", {
  docId: text().notNull(),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  memberId: text().notNull().references(() => member.id, { onDelete: "cascade" }),
  grantedByUserId: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, (table) => [
  primaryKey({ columns: [table.docId, table.memberId] }),
  foreignKey({
    columns: [table.organizationId, table.docId],
    foreignColumns: [doc.organizationId, doc.id],
    name: "doc_member_access_doc_fkey",
  }).onDelete("cascade"),
  index("doc_member_access_organizationId_memberId_idx").on(table.organizationId, table.memberId),
]);

// The team key enforces Doc tenancy and scopes the domain quota. A missing parent disables
// routing immediately but reserves the hostname until the project confirms remote removal.
export const docDomain = pgTable("doc_domain", {
  hostname: text().primaryKey(),
  organizationId: text().references(() => organization.id, { onDelete: "set null" }),
  docId: text(),
  verifiedAt: timestamp({ precision: 3 }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, (table) => [
  foreignKey({
    columns: [table.organizationId, table.docId],
    foreignColumns: [doc.organizationId, doc.id],
    name: "doc_domain_doc_fkey",
  }).onDelete("set null"),
  index("doc_domain_organizationId_docId_idx").on(table.organizationId, table.docId),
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
  sourceFormat: text("source_format", { enum: ["markdown", "html", "app"] }).default("markdown").notNull(),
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
  check("doc_version_source_format_check", sql`source_format IN ('markdown', 'html', 'app')`),
  check("doc_version_number_check", sql`(number > 0)`),
  check("doc_version_size_check", sql`((size > 0) AND (size <= 20971520))`),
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

export const mcpServer = pgTable("mcp_server", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  name: text().notNull(),
  url: text().notNull(),
  headersCiphertext: text(),
  enabled: boolean().default(true).notNull(),
  allowExternalChannels: boolean().default(false).notNull(),
  // Null belongs to the team (managed by admins). Non-null is private to that member and cannot be used in external channels.
  ownerMemberId: text(),
  // Paired only for team services declared by a particular installation in the workspace plugin index.
  pluginInstallationId: text(),
  pluginServerName: text(),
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
  foreignKey({
    columns: [table.ownerMemberId],
    foreignColumns: [member.id],
    name: "mcp_server_ownerMemberId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("mcp_server_plugin_service_key").on(table.organizationId, table.pluginInstallationId, table.pluginServerName)
    .where(sql`"pluginInstallationId" IS NOT NULL`),
  check("mcp_server_plugin_binding_check", sql`("pluginInstallationId" IS NULL AND "pluginServerName" IS NULL) OR
    ("ownerMemberId" IS NULL AND "pluginInstallationId" IS NOT NULL AND "pluginServerName" IS NOT NULL
     AND btrim("pluginInstallationId") <> '' AND btrim("pluginServerName") <> '')`),
  uniqueIndex("mcp_server_team_name_key").on(table.organizationId, table.name).where(sql`("ownerMemberId" IS NULL)`),
  uniqueIndex("mcp_server_personal_name_key").on(table.organizationId, table.ownerMemberId, table.name).where(sql`("ownerMemberId" IS NOT NULL)`),
  check("mcp_server_one_auth_check", sql`(("headersCiphertext" IS NULL) OR ("oauthCiphertext" IS NULL))`),
  check("mcp_server_external_team_only_check", sql`(("ownerMemberId" IS NULL) OR (NOT "allowExternalChannels"))`),
]);

export const member = pgTable("member", {
  id: text().primaryKey(),
  organizationId: text().notNull(),
  userId: text().notNull(),
  role: text().default("member").notNull(),
  defaultModel: text(),
  /** Self-reported department for this membership, one of the web app's DEPARTMENTS or null when not set. Opens no account by itself, see confirmedDepartment; deleted with the membership. */
  department: text(),
  /** The department an admin confirmed for this member. While it equals `department`, they can read with accounts whose connection.department is the same. Null, or a department they left, opens nothing. */
  confirmedDepartment: text(),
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
  // Null means standard tone and no standing instructions.
  personality: text(),
  workspaceInstructions: text(),
  wakaName: text(),
  // Null inherits deployment settings. The two command fields also accept "default" to disable the override.
  defaultModel: text(),
  fastModel: text(),
  deepModel: text(),
  stripeCustomerId: text(),
  // Null on legacy settings: no recorded consent to charge a card.
  autoTopUpMode: text({ enum: ["card", "reminder"] }),
  autoTopUpAmountMicros: bigint({ mode: "bigint" }),
  autoTopUpThresholdMicros: bigint({ mode: "bigint" }),
  autoTopUpMonthlyLimitMicros: bigint({ mode: "bigint" }),
  timeZone: text(),
  // Lets Waka answer factual Slack questions aimed at an out-of-office teammate. Admins turn it on.
  coverOutOfOffice: boolean().default(false).notNull(),
  // Lets Waka use websites in the cloud browser. Admins turn it on, and it has an effect only where the operator's
  // WAKA_FLAG_CLOUD_BROWSER offers the browser to the team.
  cloudBrowserEnabled: boolean().default(false).notNull(),
  // Lets non-admin members add and use their own private MCP servers and custom REST APIs in direct chats.
  // Turning it off immediately pauses existing personal items without deleting them.
  allowMemberCustomTools: boolean().default(true).notNull(),
  // Latest message a person sent, on any channel. The two system routines share it, so it lives here instead of on
  // each of their rows. message.createdAt cannot replace it: Slack messages Waka only hears are never stored.
  lastHumanActivityAt: timestamp({ precision: 3 }),
}, (table) => [
  uniqueIndex("organization_inviteToken_key").on(table.inviteToken),
  uniqueIndex("organization_slug_key").on(table.slug),
  uniqueIndex("organization_stripeCustomerId_key").on(table.stripeCustomerId),
  check("organization_auto_top_up_mode_check", sql`"autoTopUpMode" IN ('card', 'reminder')`),
  check("organization_auto_top_up_check", sql`((("autoTopUpAmountMicros" IS NULL) AND ("autoTopUpThresholdMicros" IS NULL) AND ("autoTopUpMonthlyLimitMicros" IS NULL)) OR (("autoTopUpAmountMicros" IS NOT NULL) AND ("autoTopUpThresholdMicros" IS NOT NULL) AND ("autoTopUpMonthlyLimitMicros" IS NOT NULL) AND ("autoTopUpAmountMicros" > 0) AND ("autoTopUpThresholdMicros" >= 0) AND ("autoTopUpMonthlyLimitMicros" > 0)))`),
]);

export const reminder = pgTable("reminder", {
  // A non-null cap identifies a goal. It covers what goalSpends in goals.ts sums, in marked-up micro-USD.
  // DM goals are personal, channel goals are org-visible. Both run as the creator in conversation mode.
  capMicros: bigint({ mode: "bigint" }),
  // Model-authored steps and progress. The writer timestamps the latest 50 distinct
  // consecutive updates and the result. Never used for authorization or filtered in SQL.
  board: jsonb().$type<{
    // Only ordinary scheduled tasks use this key. A goal has its own pause rules.
    taskPausedFor?: "creator_left" | "delivery_failed";
    plan: { step: string; done: boolean }[];
    progress?: string;
    waitingFor?: string;
    // The first line of an approval card that is open in the thread.
    approval?: string;
    log: { at: string; text: string }[];
    result?: string;
  }>(),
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
   * also the only mode an ordinary team task can have.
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
  uniqueIndex("reminder_org_id_key").on(table.organizationId, table.id),
  uniqueIndex("reminder_unfinished_goal_key").on(table.chatId)
    .where(sql`${table.capMicros} IS NOT NULL AND ${table.status} IN ('active', 'paused')`),
  check("reminder_goal_check", sql`${table.capMicros} IS NULL OR
    (${table.capMicros} > 0 AND ${table.chatId} IS NOT NULL AND ${table.kind} = 'once' AND
      ${table.executionMode} = 'turn' AND ${table.contextMode} IS NOT DISTINCT FROM 'conversation')`),
  index("reminder_chatId_idx").on(table.chatId),
  uniqueIndex("reminder_memory_chat_key").on(table.chatId).where(sql`("executionMode" = 'memory'::text)`),
  index("reminder_organizationId_status_idx").on(table.organizationId, table.status),
  index("reminder_status_nextRunAt_idx").on(table.status, table.nextRunAt),
  check("reminder_execution_mode_check", sql`(("executionMode" = ANY (ARRAY['turn'::text, 'memory'::text])) AND (("executionMode" <> 'memory'::text) OR (("chatId" IS NOT NULL) AND (visibility = 'org'::text) AND ("createdByUserId" IS NULL))))`),
  check("reminder_schedule_check", sql`((weekdays IS NOT NULL) AND (((kind = 'once'::text) AND ("localStart" IS NOT NULL) AND ("minuteOfDay" IS NULL) AND (cardinality(weekdays) = 0) AND ("dayOfMonth" IS NULL) AND ("everyMinutes" IS NULL)) OR ((kind = 'weekly'::text) AND ("localStart" IS NULL) AND (("minuteOfDay" >= 0) AND ("minuteOfDay" <= 1439)) AND ((cardinality(weekdays) >= 1) AND (cardinality(weekdays) <= 7)) AND (weekdays <@ ARRAY[1, 2, 3, 4, 5, 6, 7]) AND ("dayOfMonth" IS NULL) AND ("everyMinutes" IS NULL)) OR ((kind = 'monthly'::text) AND ("localStart" IS NULL) AND (("minuteOfDay" >= 0) AND ("minuteOfDay" <= 1439)) AND (cardinality(weekdays) = 0) AND (("dayOfMonth" >= 1) AND ("dayOfMonth" <= 31)) AND ("everyMinutes" IS NULL)) OR ((kind = 'interval'::text) AND ("localStart" IS NOT NULL) AND ("minuteOfDay" IS NULL) AND (cardinality(weekdays) = 0) AND ("dayOfMonth" IS NULL) AND ("everyMinutes" >= 10))))`),
  check("reminder_status_check", sql`(status = ANY (ARRAY['active'::text, 'paused'::text, 'cancelled'::text, 'completed'::text]))`),
  check("reminder_visibility_check", sql`(visibility = ANY (ARRAY['org'::text, 'personal'::text]))`),
  check("reminder_context_mode_check", sql`(("contextMode" IS NULL) OR ("contextMode" = 'task'::text) OR (("contextMode" = 'conversation'::text) AND (visibility = 'personal'::text OR "capMicros" IS NOT NULL)))`),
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

/**
 * One connector action a person approved once for every run of one scheduled task. A run reads these rows for each call
 * that would ask, so a task may hold several rows for one action. organizationId repeats the task's team, so the foreign
 * keys keep the task, the account and the person who approved in the same team.
 * Rows go with the task, the account, the membership of the person who approved, or the team. They are also deleted when
 * the task is cancelled, or when an edit ends or replaces its approvals.
 */
export const reminderToolConsent = pgTable("reminder_tool_consent", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  reminderId: text().notNull(),
  connectionId: text().notNull(),
  /** The account's sign-in when it was approved. connection.connectedAccountId changes on a reconnect, and the approval then no longer counts. */
  connectedAccountId: text().notNull(),
  /** The connector catalog's own ID, never an alias. */
  actionId: text().notNull(),
  /** The inputs that every run must repeat exactly. Compared as a whole in code, never queried by field. */
  fixed: jsonb().$type<Record<string, unknown>>().notNull(),
  /** The names of the inputs a run fills in. */
  variable: text().array().notNull(),
  approvedByUserId: text().notNull(),
  approvedAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, (table) => [
  foreignKey({
    columns: [table.organizationId, table.reminderId],
    foreignColumns: [reminder.organizationId, reminder.id],
    name: "reminder_tool_consent_reminder_fkey",
  }).onDelete("cascade"),
  foreignKey({
    columns: [table.organizationId, table.connectionId],
    foreignColumns: [connection.organizationId, connection.id],
    name: "reminder_tool_consent_connection_fkey",
  }).onDelete("cascade"),
  // An approval is worth no more than the membership it was given with. It follows when mergeMember moves that to another user.
  foreignKey({
    columns: [table.organizationId, table.approvedByUserId],
    foreignColumns: [member.organizationId, member.userId],
    name: "reminder_tool_consent_member_fkey",
  }).onUpdate("cascade").onDelete("cascade"),
  index("reminder_tool_consent_reminderId_idx").on(table.reminderId),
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

// The phones that Waka can notify (docs/channels.md#native-client). Apple or Google gives the app on a phone one token. The
// row goes with the sign-in on that phone, so nobody gets the news of whoever used it before.
export const pushDevice = pgTable("push_device", {
  token: text().primaryKey(),
  platform: text().notNull(),
  sessionId: text().notNull().references(() => session.id, { onDelete: "cascade" }),
  // When the app last gave its token, which it does at every start. An older word that the app is gone no longer counts.
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, (table) => [
  // A sign-in belongs to one phone.
  uniqueIndex("push_device_sessionId_key").on(table.sessionId),
  check("push_device_platform_check", sql`${table.platform} IN ('ios', 'android')`),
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

// A fresh installation id isolates sessions from a previous binding of the same tenant.
export const teamsConnection = pgTable("teams_connection", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  teamsTenantId: text().notNull(),
  // Optional file consent belongs to this installation and the exact Graph application.
  graphFilesAppId: text(),
  // Applies only to first-time enrollment. Existing members retain their access.
  allowAutoJoin: boolean().default(true).notNull(),
  // Lets external rooms use the connections marked for external channels. Marking one for Slack does not open it here.
  allowExternalConnections: boolean().default(false).notNull(),
  createdById: text().references(() => user.id, { onDelete: "set null" }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
  // OAuth establishes ownership before a verified Bot Connector activity supplies these.
  botId: text(),
  serviceUrl: text(),
  updatedAt: timestamp({ precision: 3 }).defaultNow().notNull().$onUpdate(() => new Date()),
}, (table) => [
  uniqueIndex("teams_connection_organizationId_key").on(table.organizationId),
  uniqueIndex("teams_connection_teamsTenantId_key").on(table.teamsTenantId),
]);

// Who may use Waka in Teams. A block always wins. Any allow row limits use to the allowed people, so an empty
// allow list leaves access to team membership and allowAutoJoin. Neither applies to team admins. Unlike slack_auto_join_block, this neither
// records a removal nor affects other channels. Disconnect clears these rows.
export const teamsAccessEntry = pgTable("teams_access_entry", {
  connectionId: text("connection_id").notNull().references(() => teamsConnection.id, { onDelete: "cascade" }),
  // Matches the verified directory email or user principal name.
  email: text().notNull(),
  access: text().notNull(),
}, (table) => [
  primaryKey({ columns: [table.connectionId, table.email] }),
  check("teams_access_entry_email_lower", sql`${table.email} = lower(${table.email})`),
  check("teams_access_entry_access", sql`${table.access} IN ('allow', 'block')`),
]);

// Channels and group chats where Waka is installed, recorded from verified activities because Teams cannot list them.
// Names stay in Teams. Rows go when Waka leaves the Teams team or the connection is removed.
export const teamsRoom = pgTable("teams_room", {
  connectionId: text("connection_id").notNull().references(() => teamsConnection.id, { onDelete: "cascade" }),
  conversationId: text("conversation_id").notNull(),
  // The Bot Connector thread ID of the owning Teams team, used to list its channels. Null for a group chat.
  teamId: text("team_id"),
  defaultModel: text("default_model"),
}, (table) => [
  primaryKey({ columns: [table.connectionId, table.conversationId] }),
]);

export const slackConnection = pgTable("slack_connection", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  slackTeamId: text().notNull(),
  slackTeamName: text().notNull(),
  // Channel connector scope is independent of who may ask questions in Slack Connect.
  allowTeamAccountsInChannels: boolean("allow_team_accounts_in_channels").notNull().default(true),
  allowExternalChannels: boolean("allow_external_channels").notNull().default(true),
  // Let people outside the team ask Waka in every external Slack channel that has no setting of its own.
  defaultAllowExternalPrompt: boolean("default_allow_external_prompt").notNull().default(false),
  // Read new posts without an @mention in every internal channel. A channel policy can differ.
  replyWithoutMention: boolean("reply_without_mention").notNull().default(false),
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
  defaultModel: text("default_model"),
  // Null follows the connection's switch for all channels. True or false is an exception.
  replyWithoutMention: boolean("reply_without_mention"),
  // Null follows slack_connection.default_allow_external_prompt. True or false is a per-channel exception.
  allowExternalPromptOverride: boolean("allow_external_prompt_override"),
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

// Retains keyed HMAC-SHA256 digests of verified real identities (email / OAuth) and company email domains that have claimed the
// one-time starter credit grant, and of the workspaces and chat accounts that unlocked a stage of it, across user and
// organization deletion, without storing plaintext identifiers.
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

// A member's iMessage link (Linq or Photon). `handle` is the sender's phone number or Apple ID email. `threadId` is
// the provider's chat ID, which names a chat, not a sender: it keeps the member's chat for scheduled deliveries and
// for the history purge trigger. `line` is what the link was made through: the deployment's number in E.164, or the
// Photon project ID on Photon's shared pool, which has no number of its own.
export const imessageBinding = pgTable("imessage_binding", {
  memberId: text().primaryKey(),
  handle: text(),
  threadId: text(),
  codeHash: text(),
  codeExpiresAt: timestamp({ precision: 3 }),
  boundAt: timestamp({ precision: 3 }),
  line: text(),
}, (table) => [
  foreignKey({
    columns: [table.memberId],
    foreignColumns: [member.id],
    name: "imessage_binding_memberId_fkey"
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("imessage_binding_codeHash_key").on(table.codeHash),
  uniqueIndex("imessage_binding_handle_key").on(table.handle),
  check("imessage_binding_code_check", sql`(("codeHash" IS NULL) = ("codeExpiresAt" IS NULL))`),
  check("imessage_binding_linked_check", sql`(("handle" IS NULL) = ("boundAt" IS NULL)) AND (("handle" IS NULL) = ("threadId" IS NULL)) AND (("handle" IS NULL) = ("line" IS NULL))`),
  check("imessage_binding_state_check", sql`(("handle" IS NOT NULL) OR ("codeHash" IS NOT NULL))`),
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

// A source owns the one credential or member-scoped channel selection shared by its handlers.
export const eventSource = pgTable("event_source", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  kind: text({ enum: ["webhook", "slack_channel", "teams_channel", "app"] }).notNull(),
  name: text().notNull(),
  status: text({ enum: ["active", "paused"] }).default("active").notNull(),
  createdByUserId: text().references(() => user.id, { onDelete: "set null" }),
  ownerMemberId: text().references(() => member.id, { onDelete: "cascade" }),
  slackTeamId: text(),
  slackChannelId: text(),
  connectionId: text().references(() => connection.id, { onDelete: "set null" }),
  appTriggerId: text(),
  appTriggerConfig: jsonb().$type<Record<string, unknown>>(),
  appSubscriptionId: text(),
  slackEventTypes: jsonb().$type<string[]>(),
  // The Bot Connector conversation ID. A team has one Teams connection, and disconnecting it deletes these sources.
  teamsChannelId: text(),
  webhookAuthMode: text({ enum: ["hmac_sha256", "shared_token"] }),
  webhookSecretSealed: text(),
  setupTokenHash: text(),
  setupTokenExpiresAt: timestamp({ precision: 3 }),
  setupTokenConsumedAt: timestamp({ precision: 3 }),
  lastEventAt: timestamp({ precision: 3 }),
  lastError: text(),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
  updatedAt: timestamp({ precision: 3 }).defaultNow().notNull().$onUpdate(() => new Date()),
}, t => [
  check("event_source_kind", sql`${t.kind} IN ('webhook','slack_channel','teams_channel','app')`),
  check("event_source_status", sql`${t.status} IN ('active','paused')`),
  check("event_source_auth", sql`${t.webhookAuthMode} IN ('hmac_sha256','shared_token')`),
  uniqueIndex("event_source_subscription_key").on(t.appSubscriptionId),
  check("event_source_config", sql`(
    ${t.kind} = 'app' AND ${t.appTriggerId} IS NOT NULL AND ${t.appTriggerConfig} IS NOT NULL
    AND ${t.webhookAuthMode} IS NULL AND ${t.webhookSecretSealed} IS NULL AND ${t.setupTokenHash} IS NULL
    AND ${t.setupTokenExpiresAt} IS NULL AND ${t.setupTokenConsumedAt} IS NULL
    AND ${t.slackTeamId} IS NULL AND ${t.slackChannelId} IS NULL AND ${t.slackEventTypes} IS NULL AND ${t.teamsChannelId} IS NULL
  ) OR (
    ${t.connectionId} IS NULL AND ${t.appTriggerId} IS NULL AND ${t.appTriggerConfig} IS NULL AND ${t.appSubscriptionId} IS NULL
    AND ((
        ${t.kind} = 'slack_channel' AND ${t.ownerMemberId} IS NOT NULL AND ${t.slackTeamId} IS NOT NULL
        AND ${t.webhookAuthMode} IS NULL AND ${t.webhookSecretSealed} IS NULL AND ${t.setupTokenHash} IS NULL AND ${t.teamsChannelId} IS NULL
      ) OR (
        ${t.kind} = 'teams_channel' AND ${t.ownerMemberId} IS NOT NULL AND ${t.teamsChannelId} IS NOT NULL
        AND ${t.webhookAuthMode} IS NULL AND ${t.webhookSecretSealed} IS NULL AND ${t.setupTokenHash} IS NULL
        AND ${t.slackTeamId} IS NULL AND ${t.slackChannelId} IS NULL AND ${t.slackEventTypes} IS NULL
      ) OR (
        ${t.kind} = 'webhook' AND ${t.webhookAuthMode} IS NOT NULL AND ${t.webhookSecretSealed} IS NOT NULL
        AND ${t.slackTeamId} IS NULL AND ${t.slackChannelId} IS NULL AND ${t.slackEventTypes} IS NULL AND ${t.teamsChannelId} IS NULL
    ))
  )`),
  uniqueIndex("event_source_org_key").on(t.organizationId, t.id),
  uniqueIndex("event_source_setup_key").on(t.setupTokenHash),
  index("event_source_slack_idx").on(t.slackTeamId, t.slackChannelId).where(sql`${t.kind} = 'slack_channel' AND ${t.status} = 'active'`),
  index("event_source_owner_idx").on(t.ownerMemberId),
]);

export const eventHandler = pgTable("event_handler", {
  // A goal handler filters provider fields before admission and wakes its reminder instead of a new session.
  reminderId: text(),
  match: jsonb().$type<Record<string, (string | number | boolean)[]>>(),
  id: text().primaryKey().$defaultFn(cuid),
  // Composite foreign keys keep the source, handler and all runs in the same team.
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  sourceId: text().notNull(),
  title: text().notNull(),
  instruction: text().notNull(),
  // An agent handler starts a model turn. A script handler runs scriptSource in a sandbox without a model.
  handlerType: text({ enum: ["agent", "script"] }).default("agent").notNull(),
  scriptSource: text(),
  filterDescription: text(),
  targetChatId: text().references(() => chat.id, { onDelete: "set null" }),
  // Chat delivery requires the saved destination. A missing target never falls back to web.
  deliveryChannel: text({ enum: ["web", "slack_dm", "chat"] }).default("web").notNull(),
  visibility: text({ enum: ["org", "personal"] }).default("org").notNull(),
  status: text({ enum: ["active", "paused"] }).default("active").notNull(),
  createdByUserId: text().references(() => user.id, { onDelete: "set null" }),
  consecutiveFailures: integer().default(0).notNull(),
  lastRunAt: timestamp({ precision: 3 }),
  lastError: text(),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
  updatedAt: timestamp({ precision: 3 }).defaultNow().notNull().$onUpdate(() => new Date()),
}, t => [
  foreignKey({ name: "event_handler_reminder_fk", columns: [t.organizationId, t.reminderId],
    foreignColumns: [reminder.organizationId, reminder.id] }).onDelete("cascade"),
  check("event_handler_goal_check", sql`(${t.reminderId} IS NULL AND ${t.match} IS NULL) OR
    (${t.reminderId} IS NOT NULL AND ${t.match} IS NOT NULL AND ${t.handlerType} = 'agent')`),
  foreignKey({ name: "event_handler_source_fk", columns: [t.organizationId, t.sourceId],
    foreignColumns: [eventSource.organizationId, eventSource.id] }).onDelete("cascade"),
  check("event_handler_visibility", sql`${t.visibility} IN ('org','personal')`),
  check("event_handler_status", sql`${t.status} IN ('active','paused')`),
  check("event_handler_delivery_channel", sql`${t.deliveryChannel} IN ('web','slack_dm','chat')`),
  check("event_handler_type", sql`${t.handlerType} IN ('agent','script')`),
  check("event_handler_script_cfg", sql`(${t.handlerType} = 'agent' AND ${t.scriptSource} IS NULL)
    OR (${t.handlerType} = 'script' AND ${t.scriptSource} IS NOT NULL AND length(trim(${t.scriptSource})) > 0)`),
  uniqueIndex("event_handler_source_key").on(t.organizationId, t.sourceId, t.id),
]);

export const eventHandlerRun = pgTable("event_handler_run", {
  id: text().primaryKey().$defaultFn(cuid),
  // Scope the backlog index by team and reject runs referencing a sibling source.
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  handlerId: text().notNull(),
  sourceId: text().notNull().references(() => eventSource.id, { onDelete: "cascade" }),
  status: text({ enum: ["queued", "running", "completed", "failed", "skipped", "dry_run"] }).notNull(),
  isDryRun: boolean().default(false).notNull(),
  eventSummary: text(),
  outputSummary: text(),
  errorMessage: text(),
  turnMessageId: text(),
  startedAt: timestamp({ precision: 3 }),
  finishedAt: timestamp({ precision: 3 }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, t => [
  foreignKey({ name: "event_run_handler_fk", columns: [t.organizationId, t.sourceId, t.handlerId],
    foreignColumns: [eventHandler.organizationId, eventHandler.sourceId, eventHandler.id] }).onDelete("cascade"),
  check("event_run_status", sql`${t.status} IN ('queued','running','completed','failed','skipped','dry_run')`),
  index("event_run_backlog_idx").on(t.organizationId, t.createdAt).where(sql`${t.status} IN ('queued','running')`),
  index("event_run_handler_idx").on(t.handlerId, t.createdAt),
]);

/**
 * A team skill a member drafted in chat and sent to the admins. The files are frozen as `{orgId}/meta/skill-submissions/{id}.zip`
 * and deleted with the decision. The row stays, because cards already sent to admins read their state from it.
 */
export const skillSubmission = pgTable("skill_submission", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  // Copied from the frozen SKILL.md: a card keeps naming the skill after its files are deleted.
  name: text().notNull(),
  description: text().notNull(),
  // A member who leaves the team keeps the row, so admins can still publish the draft.
  createdByUserId: text().references(() => user.id, { onDelete: "set null" }),
  // Where the member asked. Waka tells them the decision privately on the same channel.
  channel: text({ enum: ["web", "whatsapp", "telegram", "imessage", "slack", "teams"] }).notNull(),
  // `replaced`: the same member sent a newer draft of this skill before anyone decided.
  status: text({ enum: ["pending", "published", "returned", "replaced"] }).default("pending").notNull(),
  returnReason: text(),
  decidedByUserId: text().references(() => user.id, { onDelete: "set null" }),
  decidedAt: timestamp({ precision: 3 }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, t => [
  check("skill_submission_channel", sql`${t.channel} IN ('web','whatsapp','telegram','imessage','slack','teams')`),
  check("skill_submission_status", sql`${t.status} IN ('pending','published','returned','replaced')`),
  check("skill_submission_decided", sql`(${t.status} IN ('published','returned')) = (${t.decidedAt} IS NOT NULL)`),
  check("skill_submission_reason", sql`(${t.status} = 'returned') = (${t.returnReason} IS NOT NULL)`),
  index("skill_submission_pending_idx").on(t.organizationId, t.createdAt).where(sql`${t.status} = 'pending'`),
]);

// One snapshot per team, shared by its admins. Regenerating replaces it in place; deleting the team removes it.
export const workspaceUsageReport = pgTable("workspace_usage_report", {
  organizationId: text().primaryKey().references(() => organization.id, { onDelete: "cascade" }),
  status: text({ enum: ["idle", "generating", "ready", "failed"] }).default("idle").notNull(),
  // The last successful report stays readable while a new one is generated or after it fails.
  reportMarkdown: text(),
  periodFrom: timestamp({ precision: 3 }),
  periodTo: timestamp({ precision: 3 }),
  generatedAt: timestamp({ precision: 3 }),
  // While generating, the start time that identifies the run.
  updatedAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
}, (t) => [
  check("usage_report_status", sql`${t.status} IN ('idle', 'generating', 'ready', 'failed')`),
]);

/**
 * One AIsa job whose final cost arrives after the turn that submitted it. The submitting team owns the row; the job's
 * hold counts against that team's available credits until the job settles or expires.
 */
export const aisaAsyncJob = pgTable("aisa_async_job", {
  // The upstream job id. Globally unique upstream, so it also deduplicates settlement.
  jobId: text().primaryKey(),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  // The submitting turn's charge anchor; the settled charge row joins it so usage stays with that member and chat.
  anchorMessageId: text().references(() => message.id, { onDelete: "set null" }),
  status: text({ enum: ["pending", "settled", "expired"] }).notNull(),
  // The upstream hold, or the quote when the upstream reports none. Raw cost, before the credit markup.
  heldMicros: bigint({ mode: "bigint" }).notNull(),
  // The final upstream cost, set exactly when the job settles.
  chargedMicros: bigint({ mode: "bigint" }),
  // The router-verified read call the background poll repeats. Cleared when the job closes.
  readCall: jsonb().$type<{ tool: string; arguments: Record<string, unknown> }>(),
  nextPollAt: timestamp({ withTimezone: true, precision: 3 }),
  createdAt: timestamp({ withTimezone: true, precision: 3 }).defaultNow().notNull(),
  closedAt: timestamp({ withTimezone: true, precision: 3 }),
}, t => [
  check("aisa_async_job_status_check", sql`${t.status} IN ('pending','settled','expired')`),
  check("aisa_async_job_held_check", sql`${t.heldMicros} >= 0`),
  check("aisa_async_job_charged_check", sql`(${t.status} = 'settled') = (${t.chargedMicros} IS NOT NULL) AND (${t.chargedMicros} IS NULL OR ${t.chargedMicros} >= 0)`),
  check("aisa_async_job_closed_check", sql`(${t.status} = 'pending') = (${t.closedAt} IS NULL)`),
  index("aisa_async_job_due_idx").on(t.nextPollAt).where(sql`${t.status} = 'pending'`),
  index("aisa_async_job_pending_org_idx").on(t.organizationId).where(sql`${t.status} = 'pending'`),
  index("aisa_async_job_pending_created_idx").on(t.createdAt).where(sql`${t.status} = 'pending'`),
  index("aisa_async_job_closed_idx").on(t.closedAt).where(sql`${t.status} <> 'pending'`),
  // Deleting a chat deletes its messages; each one looks this foreign key up.
  index("aisa_async_job_anchor_idx").on(t.anchorMessageId).where(sql`${t.anchorMessageId} IS NOT NULL`),
]);

// The schedule and pause state of a team's system routines, one row per kind. Reminders cannot hold them: a reminder
// has an owner, an editable instruction and a target chat. A routine without a row is off: an admin's first resume creates
// it. Deleting the team removes the rows.
export const proactiveRoutineState = pgTable("proactive_routine_state", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  kind: text({ enum: ["heartbeat", "workflow_discovery"] }).notNull(),
  status: text({ enum: ["active", "paused"] }).default("active").notNull(),
  // Set only while paused. A manual pause never ends by itself; a quiet pause can.
  pauseReason: text({ enum: ["manual", "quiet_small_workspace", "quiet_free_84d"] }),
  // The admin of a manual pause. Null for quiet pauses and after that account is deleted.
  pausedByUserId: text().references(() => user.id, { onDelete: "set null" }),
  // The latest pause, moved to the resume when an admin resumes: a quiet period that began before it cannot pause again.
  pausedAt: timestamp({ precision: 3 }),
  lastRunAt: timestamp({ precision: 3 }),
  lastDeliveredAt: timestamp({ precision: 3 }),
  // Null while paused or without Slack, and until the schedule plans the next run.
  nextEligibleAt: timestamp({ precision: 3 }),
  // Discovery runs that delivered a proposal. It selects the backoff before the next one.
  proposalCount: integer().default(0).notNull(),
  createdAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull(),
  updatedAt: timestamp({ precision: 3 }).default(sql`CURRENT_TIMESTAMP`).notNull().$onUpdate(() => new Date()),
}, (t) => [
  uniqueIndex("proactive_routine_state_org_kind_key").on(t.organizationId, t.kind),
  index("proactive_routine_state_due_idx").on(t.nextEligibleAt).where(sql`${t.status} = 'active'`),
  check("proactive_routine_state_kind_check", sql`${t.kind} IN ('heartbeat', 'workflow_discovery')`),
  check("proactive_routine_state_pause_check", sql`(${t.status} = 'active' AND ${t.pauseReason} IS NULL) OR (${t.status} = 'paused' AND ${t.pauseReason} IS NOT NULL AND ${t.pauseReason} IN ('manual', 'quiet_small_workspace', 'quiet_free_84d'))`),
  check("proactive_routine_state_proposal_check", sql`${t.proposalCount} >= 0`),
]);

export const customApi = pgTable("custom_api", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  // Null belongs to the team (managed by admins). Non-null is private to that member and cannot be used in external channels.
  ownerMemberId: text(),
  createdByUserId: text().references(() => user.id, { onDelete: "set null" }),
  name: text().notNull(),
  slug: text().notNull(),
  baseUrl: text().notNull(),
  allowedMethods: jsonb().$type<string[]>().notNull(),
  authType: text({ enum: ["bearer", "api_key_header", "basic", "api_key_query", "hmac"] }).notNull(),
  authMeta: jsonb().$type<Record<string, string>>().notNull(),
  credentialsSealed: text(),
  docsUrl: text(),
  enabled: boolean().default(true).notNull(),
  allowExternalChannels: boolean().default(false).notNull(),
  setupTokenHash: text(),
  setupTokenExpiresAt: timestamp({ precision: 3 }),
  setupTokenConsumedAt: timestamp({ precision: 3 }),
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
  updatedAt: timestamp({ precision: 3 }).defaultNow().notNull().$onUpdate(() => new Date()),
}, t => [
  foreignKey({
    columns: [t.ownerMemberId],
    foreignColumns: [member.id],
    name: "custom_api_ownerMemberId_fkey",
  }).onUpdate("cascade").onDelete("cascade"),
  uniqueIndex("custom_api_team_name_key").on(t.organizationId, sql`lower(${t.name})`).where(sql`("ownerMemberId" IS NULL)`),
  uniqueIndex("custom_api_personal_name_key").on(t.organizationId, t.ownerMemberId, sql`lower(${t.name})`).where(sql`("ownerMemberId" IS NOT NULL)`),
  uniqueIndex("custom_api_org_slug_key").on(t.organizationId, t.slug),
  uniqueIndex("custom_api_setup_token_key").on(t.setupTokenHash),
  check("custom_api_auth_check", sql`${t.authType} in ('bearer','api_key_header','basic','api_key_query','hmac')`),
  check("custom_api_methods_check", sql`jsonb_typeof(${t.allowedMethods}) = 'array' and jsonb_array_length(${t.allowedMethods}) between 1 and 5
    and ${t.allowedMethods} <@ '["GET","POST","PUT","PATCH","DELETE"]'::jsonb`),
  check("custom_api_external_team_only_check", sql`(("ownerMemberId" IS NULL) OR (NOT "allowExternalChannels"))`),
]);

/**
 * A website the cloud browser stays signed in to for one person in one team. They chose it on the browser's page.
 * The key to `member` removes it when they leave the team, or when their account or the team is deleted.
 * A daily job removes what was not used for 30 days.
 */
export const browserSignIn = pgTable("browser_sign_in", {
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  userId: text().notNull(),
  /** URL host, such as app.example.com. */
  site: text().notNull(),
  /** Cookies and localStorage of this site only, encrypted (apps/web/lib/browser-sign-in.ts). */
  stateSealed: text().notNull(),
  /** The only hosts the browser may reach while it is signed in. */
  allowedHosts: text().array().notNull(),
  /** When the person chose this. A browser with an older sign-in for the site does not write over it. */
  createdAt: timestamp({ precision: 3 }).defaultNow().notNull(),
  lastUsedAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, t => [
  foreignKey({
    columns: [t.organizationId, t.userId],
    foreignColumns: [member.organizationId, member.userId],
    name: "browser_sign_in_member_fkey",
  }).onDelete("cascade"),
  uniqueIndex("browser_sign_in_organizationId_userId_site_key").on(t.organizationId, t.userId, t.site),
]);

/**
 * What the Activity page keeps about one thing that waited for a member: how it ended, and whether they opened, dismissed
 * or removed it. Whatever still waits is read from its own place (the approval card, the goal's board, the run), so a row
 * exists only once there is something to keep. Only that member reads it, on the page and in no other place.
 * The key to `member` removes it when they leave the team, or when their account or the team is deleted. A daily job
 * removes what is older than 12 months.
 */
export const activityItem = pgTable("activity_item", {
  /** A run's row is found by `occurrenceId`. For the others this is a hash of what the request is, the same while it waits. */
  id: text().primaryKey().$defaultFn(cuid),
  organizationId: text().notNull(),
  userId: text().notNull(),
  kind: text({ enum: ["approval", "question", "run"] }).notNull(),
  /** What Waka asked: the first line of the approval card, or the goal's question. A run is named by its task. */
  title: text(),
  /** Null while it waits, and for a run that was only opened or removed: how a run ended is read from the run. */
  outcome: text({ enum: ["approved", "denied", "answered", "expired", "withdrawn", "dismissed"] }),
  /** When it got its outcome. */
  at: timestamp({ precision: 3 }),
  /** The app that showed the approval card. */
  channel: text({ enum: ["web", "slack", "teams", "telegram", "whatsapp", "imessage"] }),
  /** The channel the approval is about, without "#", when the app named it. */
  room: text(),
  /** Opens the approval card: a link, or a path in the console. */
  url: text(),
  /** The goal that asked. */
  reminderId: text(),
  occurrenceId: text().references(() => reminderOccurrence.id, { onDelete: "cascade" }),
  seenAt: timestamp({ precision: 3 }),
  removedAt: timestamp({ precision: 3 }),
}, t => [
  foreignKey({
    columns: [t.organizationId, t.userId],
    foreignColumns: [member.organizationId, member.userId],
    name: "activity_item_member_fkey",
  }).onUpdate("cascade").onDelete("cascade"),
  foreignKey({
    columns: [t.organizationId, t.reminderId],
    foreignColumns: [reminder.organizationId, reminder.id],
    name: "activity_item_reminder_fkey",
  }).onDelete("cascade"),
  index("activity_item_organizationId_userId_at_idx").on(t.organizationId, t.userId, t.at),
  uniqueIndex("activity_item_occurrenceId_key").on(t.occurrenceId),
  check("activity_item_kind_check", sql`CASE ${t.kind}
    WHEN 'approval' THEN ${t.title} IS NOT NULL AND ${t.channel} IS NOT NULL AND num_nonnulls(${t.reminderId}, ${t.occurrenceId}) = 0
    WHEN 'question' THEN ${t.title} IS NOT NULL AND ${t.reminderId} IS NOT NULL AND num_nonnulls(${t.channel}, ${t.room}, ${t.url}, ${t.occurrenceId}) = 0
    WHEN 'run' THEN ${t.occurrenceId} IS NOT NULL AND num_nonnulls(${t.title}, ${t.channel}, ${t.room}, ${t.url}, ${t.reminderId}) = 0
    ELSE false END`),
  check("activity_item_outcome_check", sql`${t.outcome} IS NULL OR ${t.outcome} = 'dismissed' OR CASE ${t.kind}
    WHEN 'approval' THEN ${t.outcome} IN ('approved', 'denied', 'expired', 'withdrawn')
    WHEN 'question' THEN ${t.outcome} IN ('answered', 'withdrawn')
    ELSE false END`),
  check("activity_item_channel_check", sql`${t.channel} IS NULL OR ${t.channel} IN ('web', 'slack', 'teams', 'telegram', 'whatsapp', 'imessage')`),
  check("activity_item_at_check", sql`(${t.outcome} IS NULL) = (${t.at} IS NULL)`),
  check("activity_item_kept_check", sql`num_nonnulls(${t.outcome}, ${t.seenAt}, ${t.removedAt}) > 0`),
]);

/**
 * One live data source of one Doc version: what its publisher approved, and the last rows it returned. Sources belong to a
 * version, so a restore brings its own back. Losing the Doc, the approving member or the account deletes the row and its data.
 * The organization is the Doc's. Every read checks that the member and the account still belong to it.
 */
export const docVersionSource = pgTable("doc_version_source", {
  versionId: text().notNull().references(() => docVersion.id, { onDelete: "cascade" }),
  /** What the page asks for, unique in the version. */
  name: text().notNull(),
  /** Approved it. `doc_version.createdByUserId` cannot answer this: it outlives the membership and is empty for team tasks. */
  memberId: text().notNull().references(() => member.id, { onDelete: "cascade" }),
  connectionId: text().references(() => connection.id, { onDelete: "cascade" }),
  customApiId: text().references(() => customApi.id, { onDelete: "cascade" }),
  mcpServerId: text().references(() => mcpServer.id, { onDelete: "cascade" }),
  /** Connector action ID, API path or MCP tool name. */
  operation: text().notNull(),
  input: jsonb().$type<Record<string, unknown>>().notNull(),
  selection: jsonb().$type<DocDataSelection>().notNull(),
  refreshMinutes: integer().notNull(),
  /** JSON after field selection. Text, because jsonb rejects valid strings such as "\u0000". Never shown after seven days. */
  data: text(),
  fetchedAt: timestamp({ precision: 3 }),
  /** Schedule, lease and backoff in one: a refresh claims it by moving it forward, and saves only while its value is unchanged. */
  nextAttemptAt: timestamp({ precision: 3 }).notNull(),
  /** A DocDataError category, never upstream text. */
  lastError: text().$type<DocDataError>(),
}, t => [
  primaryKey({ columns: [t.versionId, t.name] }),
  check("doc_version_source_account_check", sql`num_nonnulls(${t.connectionId}, ${t.customApiId}, ${t.mcpServerId}) = 1`),
  check("doc_version_source_refresh_check", sql`${t.refreshMinutes} >= 5`),
  check("doc_version_source_data_check", sql`octet_length(${t.data}) <= 262144`),
]);

// Per-tool overrides for every external service. A missing row inherits the default, which can depend on the input. The last
// editor can leave without removing the team's settings.
// IDs are opaque and unique within a team's service; use provider operation IDs without source prefixes. For source "connector"
// targetId is connection.id, for "custom_api" custom_api.id (actionId is the method) and for "mcp" mcp_server.id. No foreign key
// covers targetId, so whatever deletes one of those rows deletes its overrides in the same transaction (deleteToolPolicies).
export const serviceToolPolicy = pgTable("service_tool_policy", {
  organizationId: text().notNull().references(() => organization.id, { onDelete: "cascade" }),
  source: text({ enum: ["connector", "custom_api", "social", "ads", "aisa_data", "mcp"] }).notNull(),
  targetId: text().notNull(),
  actionId: text().notNull(),
  mode: text({ enum: ["off", "auto", "ask"] }).notNull(),
  updatedByUserId: text().references(() => user.id, { onDelete: "set null" }),
  updatedAt: timestamp({ precision: 3 }).defaultNow().notNull(),
}, t => [
  primaryKey({ columns: [t.organizationId, t.source, t.targetId, t.actionId] }),
  check("service_tool_policy_source_check", sql`${t.source} in ('connector','custom_api','social','ads','aisa_data','mcp')`),
  check("service_tool_policy_mode_check", sql`${t.mode} in ('off','auto','ask')`),
]);
