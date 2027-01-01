import { createHash } from "node:crypto";
import { and, eq, inArray, isNotNull, isNull, or, sql, type SQL } from "drizzle-orm";

import { CHARGE_ROW_ID_PREFIX, JOB_ID, UNATTRIBUTED_CHARGE_CHANNEL, ensureChat, ensureMainChat, parseWebThreadId, jobPrefix, privateChatPrefix, webThreadId } from "./chat";
import { pluginToolReviewPrefix } from "./plugin-services";
import { poolSlots } from "./pool-slots";
import { deleteConnections } from "./connector-tool-policy";
import { deleteToolPolicies } from "./service-tool-policy";
import { conversationFilePrefix } from "./fs/object-fs";
import {
  deleteNextStepActionsForMember,
  deleteNextStepActionsForOrg,
  deleteNextStepActionsForWebJobs,
} from "./next-step-actions";
import { purgeImessageChatState } from "./imessage-binding";
import { db as database, transaction, withAdvisoryLocks, type Database } from "./client";
import type { ObjectStore } from "./object-store";
import { queuePrivateStorageCleanup, type PrivateStorageCleanup } from "./private-storage-cleanup";
import { queueSessionEnds } from "./session-ends";
import * as tables from "./schema";
import { setTeamsAccountBlock } from "./teams-directory";
import { openChannelSecret } from "./channel-secret";
import { starterClaimHashes } from "./starter-claim";

import { isTeamPlaceholderEmail } from "./placeholder-email";

const DELETE_BATCH_SIZE = 1000;
const TASK_AUDIENCES = ["direct", "public", "private", "group", "external"] as const;
const MEMORY_APP_ROOT = "openwaka";
const MEMORY_NODE_ID = "__root__";

type EveMemorySlot = "organization" | "personal" | "channel" | "task";

/**
 * Acquire a sorted set of PostgreSQL advisory locks on a single connection so concurrent
 * multi-org deletions never deadlock or partially delete before detecting contention.
 * Returns `{ acquired: false }` if any lock is currently held, releasing all previously acquired locks.
 */
// Each deletion pins up to two pool connections (account deletion nests org locks) for its whole run, including
// external cleanup. Two at a time per process leaves the rest of the shared pool to everyone else.
const deletionSlots = poolSlots(2, 5_000);
// Each Site publication holds two pool connections during build (advisory lock tx + publishDoc tx).
// Two slots (4 connections) alongside deletionSlots (up to 4) keeps headroom under pg's default pool max of 10.
const siteLockSlots = poolSlots(2, 5_000);
/** Longer than any request runs. A run cut off before that frees its locks when its connection closes. */
const DELETION_LOCK_TIMEOUT_MS = 15 * 60_000;

export async function withDeletionLocks<T>(
  lockKeys: readonly string[],
  work: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const sorted = [...new Set(lockKeys.filter((k) => k.length > 0))].sort();
  if (sorted.length === 0) return { acquired: true, value: await work() };
  const held = await deletionSlots(() => withAdvisoryLocks(sorted, work, { timeout: DELETION_LOCK_TIMEOUT_MS, maxWait: 10_000 }));
  return held ? held.value : { acquired: false };
}

/**
 * Serialize destructive operations on a single organization or user across external cleanup steps
 * without doing the work itself in one database transaction.
 */
export async function withDeletionLock<T>(
  lockKey: string,
  work: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  return withDeletionLocks([lockKey], work);
}

/**
 * Serialize operations on one Site while holding a shared organization-deletion lock so different Sites
 * in the same team can deploy concurrently without racing team deletion.
 */
export async function withSiteLock<T>(
  organizationId: string,
  docId: string | null,
  work: () => Promise<T>,
): Promise<{ acquired: true; value: T } | { acquired: false }> {
  const exclusive = docId ? [`waka:site:${docId}`] : [];
  const shared = [`waka:delete-org:${organizationId}`];
  const held = await siteLockSlots(() =>
    withAdvisoryLocks(exclusive, work, { timeout: DELETION_LOCK_TIMEOUT_MS, maxWait: 10_000, sharedKeys: shared }),
  );
  return held ? held.value : { acquired: false };
}

/** Delete every object whose key starts with `prefix` in 1000-key batches. Returns the deleted key count. */
export async function deletePrefixObjects(objects: ObjectStore, prefix: string): Promise<number> {
  if (!prefix) throw new Error("Refusing to delete an empty object prefix");
  let deleted = 0;
  let batch: string[] = [];
  for await (const item of objects.list(prefix)) {
    batch.push(item.key);
    if (batch.length >= DELETE_BATCH_SIZE) {
      await objects.deleteMany(batch);
      deleted += batch.length;
      batch = [];
    }
  }
  if (batch.length > 0) {
    await objects.deleteMany(batch);
    deleted += batch.length;
  }
  return deleted;
}

/** Delete a known list of object keys in 1000-key batches. Silently ignores keys that do not exist. */
export async function deleteObjectKeys(objects: ObjectStore, keys: readonly string[]): Promise<number> {
  const unique = [...new Set(keys.filter((key) => key.length > 0))];
  for (let start = 0; start < unique.length; start += DELETE_BATCH_SIZE) {
    await objects.deleteMany(unique.slice(start, start + DELETE_BATCH_SIZE));
  }
  return unique.length;
}

function uint32Be(value: number): Buffer {
  const buf = Buffer.allocUnsafe(4);
  buf.writeUInt32BE(value);
  return buf;
}

function lengthPrefix(bytes: Buffer): Buffer {
  return Buffer.concat([uint32Be(bytes.byteLength), bytes]);
}

function encodeScalar(tag: string, value: string): Buffer {
  return Buffer.concat([Buffer.from(`${tag}-v1\0`), lengthPrefix(Buffer.from(value, "utf8"))]);
}

function encodeScope(scope: readonly string[]): Buffer {
  return Buffer.concat([
    Buffer.from("scope-tuple-v1\0"),
    uint32Be(scope.length),
    ...scope.map((part) => lengthPrefix(Buffer.from(part, "utf8"))),
  ]);
}

function sha256Base64Url(prefix: string, input: Buffer): string {
  return `${prefix}${createHash("sha256").update(input).digest("base64url")}`;
}

function resolveVercelProjectId(env: NodeJS.ProcessEnv): string | undefined {
  const direct = env.VERCEL_PROJECT_ID?.trim();
  if (direct) return direct;
  const oidc = env.VERCEL_OIDC_TOKEN?.trim();
  if (!oidc) return undefined;
  const payload = oidc.split(".")[1];
  if (!payload) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { project_id?: unknown };
    return typeof parsed.project_id === "string" ? parsed.project_id : undefined;
  } catch {
    return undefined;
  }
}

/** Match Eve's defaultNamespace({ appRoot: "openwaka", node: "__root__", slot }) serialization. */
function eveMemoryNamespace(slot: EveMemorySlot, env: NodeJS.ProcessEnv = process.env): string {
  const projectId = resolveVercelProjectId(env);
  if (projectId === undefined) {
    return JSON.stringify([
      "eve-memory-default-namespace-v1",
      "local",
      createHash("sha256").update(MEMORY_APP_ROOT).digest("base64url"),
      MEMORY_NODE_ID,
      slot,
    ]);
  }
  const targetEnv = env.VERCEL_TARGET_ENV?.trim() || env.VERCEL_ENV?.trim() || "production";
  const branch = targetEnv === "preview"
    ? env.VERCEL_GIT_COMMIT_REF?.trim() || env.VERCEL_DEPLOYMENT_ID?.trim() || env.VERCEL_URL?.trim() || "unknown-preview"
    : null;
  const workspaceMember = env.EVE_INTERNAL_AGENT_WORKSPACE_MEMBER === "1";
  const publicPrefix = workspaceMember ? normalizeRoutePrefix(env.EVE_PUBLIC_ROUTE_PREFIX) : undefined;
  return JSON.stringify([
    "eve-memory-default-namespace-v1",
    "vercel",
    projectId,
    targetEnv,
    branch,
    ...(publicPrefix === undefined ? [] : [publicPrefix]),
    MEMORY_NODE_ID,
    slot,
  ]);
}

function normalizeRoutePrefix(raw: string | undefined): string {
  const trimmed = (raw ?? "").trim();
  if (!trimmed || trimmed === "/") return "/";
  const withLead = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLead.endsWith("/") ? withLead.slice(0, -1) : withLead;
}

/** Match Eve's createMemoryScope({ namespace, scope, slot }).key computation. */
function eveMemoryScopeKey(slot: EveMemorySlot, scope: readonly string[], env: NodeJS.ProcessEnv = process.env, namespace?: string): string {
  const ns = namespace ?? eveMemoryNamespace(slot, env);
  const nsDigest = sha256Base64Url("memns1_", encodeScalar("namespace", ns));
  const scopeDigest = sha256Base64Url("memscope1_", encodeScope(scope));
  const composite = Buffer.concat([
    Buffer.from("eve-memory-composite-v1\0"),
    lengthPrefix(Buffer.from(nsDigest)),
    lengthPrefix(Buffer.from(scopeDigest)),
  ]);
  return sha256Base64Url("memscope1_", composite);
}

/** Match memory-store.ts partition prefix: `_eve-memory/v1/{base64url(JSON.stringify(partition))}/`. */
function eveMemoryPartitionPrefix(env: NodeJS.ProcessEnv = process.env): string {
  const environment = env.VERCEL_TARGET_ENV || env.VERCEL_ENV || "local";
  const branch = env.VERCEL_GIT_COMMIT_REF || env.VERCEL_DEPLOYMENT_ID || env.VERCEL_URL;
  const partition = environment === "preview" && branch ? [environment, branch] : [environment];
  return `_eve-memory/v1/${Buffer.from(JSON.stringify(partition)).toString("base64url")}/`;
}

/** Exact object-store path written by `apps/web/agent/lib/memory-store.ts` for one Eve memory slot and scope tuple. */
export function eveMemoryObjectKey(
  slot: EveMemorySlot,
  scope: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
  namespace?: string,
): string {
  const scopeKey = eveMemoryScopeKey(slot, scope, env, namespace);
  return `${eveMemoryPartitionPrefix(env)}${Buffer.from(scopeKey).toString("base64url")}.md`;
}

type MemoryKeyResolver = (slot: EveMemorySlot, scope: readonly string[]) => string;

function defaultResolver(env: NodeJS.ProcessEnv = process.env): MemoryKeyResolver {
  return (slot, scope) => eveMemoryObjectKey(slot, scope, env);
}

/** Extract the Slack channel ID (C/D/G...) from stored chat.channelId values like `C123:1700000000.000100` or `C123`. */
function slackChannelFromChat(channelId: string): string | null {
  const match = /^([DCG][A-Za-z0-9_-]+)(?::\d+\.\d+)?$/.exec(channelId.trim());
  return match?.[1] ?? null;
}

type WebhookTarget = { id: string; chatId: string; platform: string };

/**
 * Unlike scheduled tasks, implicit Web and Slack DM destinations have no saved chat ID. `memberIds` names the creator's
 * memberships when `filter` selects one creator, who may have left.
 */
export function webhookTargets(orgId: string, db: Database = database, filter?: SQL, memberIds?: readonly string[]) {
  const { eventHandler: h, eventSource: s, chat: c, member: m } = tables;
  return db.select({ id: h.id, chatId: c.id, platform: c.platform }).from(h)
    .innerJoin(s, eq(s.id, h.sourceId))
    .leftJoin(m, and(eq(m.organizationId, orgId), eq(m.userId, h.createdByUserId)))
    .innerJoin(c, and(eq(c.organizationId, orgId), or(eq(c.id, h.targetChatId),
      and(isNull(h.targetChatId), memberIds ? inArray(c.threadRootId, [...memberIds]) : eq(c.threadRootId, m.id), eq(c.chatType, "p2p"),
        or(and(eq(h.deliveryChannel, "web"), eq(c.platform, "web")),
          and(eq(h.deliveryChannel, "slack_dm"), eq(c.platform, "slack")))))))
    .where(and(eq(h.organizationId, orgId), eq(s.kind, "webhook"), eq(h.handlerType, "agent"), isNull(h.reminderId), filter));
}

export function webhookMemoryKeys(orgId: string, targets: readonly WebhookTarget[], resolveKey = defaultResolver()) {
  return targets.flatMap(({ id, platform, chatId }) => {
    const audiences = platform === "slack" || platform === "teams" ? TASK_AUDIENCES : ["direct"];
    return audiences.map(audience => resolveKey("task", [orgId, id, "org", platform, audience, chatId]));
  });
}

type MemoryOwners = {
  webhooks?: readonly WebhookTarget[];
  orgId: string;
  memberIds: readonly string[];
  slackTeamIds: readonly string[];
  slackChannelIds: readonly string[];
  reminders: readonly { id: string; chatId: string | null }[];
  chats: readonly { id: string; platform: string; channelId: string }[];
};

/** Collect every Eve memory object key owned by an organization (organization, personal, channel, and task slots). */
export function collectOrgMemoryKeys(input: MemoryOwners, resolveKey: MemoryKeyResolver = defaultResolver()): string[] {
  return [resolveKey("organization", [input.orgId]), ...collectScopedMemoryKeys(input, resolveKey)];
}

/** Collect the personal, channel and task memory keys of the given members, rooms and tasks, but not the team's own memory. */
export function collectScopedMemoryKeys(input: MemoryOwners, resolveKey: MemoryKeyResolver = defaultResolver()): string[] {
  const keys = new Set<string>();
  const { orgId } = input;
  for (const key of webhookMemoryKeys(orgId, input.webhooks ?? [], resolveKey)) keys.add(key);
  for (const memberId of input.memberIds) {
    keys.add(resolveKey("personal", [orgId, memberId]));
  }
  const slackChannels = new Set<string>(input.slackChannelIds);
  for (const chat of input.chats) {
    if (chat.platform === "teams") {
      let room: unknown;
      try { room = JSON.parse(chat.channelId); } catch { continue; }
      if (Array.isArray(room) && room.length === 2 && room.every(part => typeof part === "string" && part)) {
        keys.add(resolveKey("channel", [orgId, "teams", ...room]));
      }
    }
    if (chat.platform !== "slack") continue;
    const ch = slackChannelFromChat(chat.channelId);
    if (ch) slackChannels.add(ch);
  }
  for (const teamId of input.slackTeamIds) {
    for (const channelId of slackChannels) {
      keys.add(resolveKey("channel", [orgId, "slack", teamId, channelId]));
    }
  }
  const chatById = new Map(input.chats.map((c) => [c.id, c]));
  const whatsappChats = input.chats.filter((c) => c.platform === "whatsapp");
  for (const reminder of input.reminders) {
    const targets = reminder.chatId
      ? (chatById.has(reminder.chatId) ? [chatById.get(reminder.chatId)!] : [])
      : whatsappChats;
    for (const chat of targets) {
      const audiences = chat.platform === "slack" || chat.platform === "teams" ? TASK_AUDIENCES : (["direct"] as const);
      for (const visibility of ["personal", "org"] as const) {
        for (const audience of audiences) {
          keys.add(resolveKey("task", [orgId, reminder.id, visibility, chat.platform, audience, chat.id]));
        }
      }
    }
  }
  return [...keys];
}

/** Collect every Eve memory object key owned privately by one person inside a kept organization. */
export function collectMemberMemoryKeys(
  input: {
    orgId: string;
    memberIds: readonly string[];
    webhooks?: readonly WebhookTarget[];
    personalReminders: readonly { id: string; chatId: string | null }[];
    chats: readonly { id: string; platform: string }[];
  },
  resolveKey: MemoryKeyResolver = defaultResolver(),
): string[] {
  const keys = new Set(input.memberIds.map((memberId) => resolveKey("personal", [input.orgId, memberId])));
  for (const key of webhookMemoryKeys(input.orgId, input.webhooks ?? [], resolveKey)) keys.add(key);
  const chatById = new Map(input.chats.map((c) => [c.id, c]));
  const whatsappChats = input.chats.filter((c) => c.platform === "whatsapp");
  for (const reminder of input.personalReminders) {
    const targets = reminder.chatId
      ? (chatById.has(reminder.chatId) ? [chatById.get(reminder.chatId)!] : [])
      : whatsappChats;
    for (const chat of targets) {
      const audiences = chat.platform === "slack" || chat.platform === "teams" ? TASK_AUDIENCES : (["direct"] as const);
      for (const audience of audiences) {
        keys.add(resolveKey("task", [input.orgId, reminder.id, "personal", chat.platform, audience, chat.id]));
      }
    }
  }
  return [...keys];
}

/** `chat_state_cache` prefix of the pending purge of a disconnected Slack workspace, keyed by `organizationId:slackTeamId`. */
export const SLACK_PURGE_PREFIX = "openwaka:slack-purge";
/** `chat_state_cache` prefix of the credit usage alerts already sent, keyed by `organizationId:` and what the alert is about. */
export const USAGE_ALERT_PREFIX = "openwaka:usage-alert";
/** `chat_state_cache` prefix of Slack DM invitations, keyed by `organizationId:slackTeamId:slackUserId`. */
export const SLACK_INVITATION_PREFIX = "openwaka:slack-invitation";
/** `chat_state_cache` prefix of the question whether a recurring task is still needed, keyed by task ID. */
export const QUIET_TASK_PREFIX = "openwaka:quiet-task";
/** `chat_state_cache` prefix of the per-creator 7-day summary cadence state, keyed by `organizationId:userId`. */
export const TASK_SUMMARY_STATE_PREFIX = "openwaka:task-summary";
/** `chat_state_cache` prefix of users who turned off weekly scheduled-task summaries, keyed by `userId`. */
export const TASK_SUMMARY_OPT_OUT_PREFIX = "openwaka:task-summary-opt-out";
/** `chat_state_cache` prefix of confirmed delivered failure warnings for auto-pause tracking, keyed by task ID. */
export const TASK_SUMMARY_FAIL_PREFIX = "openwaka:task-summary-fail";
/** `chat_state_cache` prefix of 90-day "Keep" snoozes from periodic task summaries, keyed by task ID. */
export const TASK_SUMMARY_KEEP_PREFIX = "openwaka:task-summary-keep";
/** `chat_state_cache` prefix deduplicating admin notices when a team task is paused because its creator left, keyed by `reminderId:scheduleVersion`. */
export const TASK_SUMMARY_LEFT_NOTICE_PREFIX = "openwaka:task-summary-left-notice";
/** The steps a person approved when a goal started, by goal ID. See goals.ts. */
export const GOAL_PLAN_PREFIX = "openwaka:approved-goal-plan";
/** The charges of the work that began when a goal was approved, by goal ID. It stays after the goal ends. See goals.ts. */
export const GOAL_START_PREFIX = "openwaka:goal-start";
/** Which causes a task's creator was told about in Slack, as `<reminder>:<cause>` with the run the notice was about. */
export const RUN_NOTICE_PREFIX = "openwaka:run-notice";
/** `chat_state_cache` prefix of when a Doc was last opened, keyed by Doc ID. It never says by whom. */
export const DOC_OPENED_PREFIX = "openwaka:doc-opened";
/** `chat_state_cache` prefix of a member's requests to open a Doc, followed by their member ID and keyed by Doc ID. */
export const DOC_REQUEST_PREFIX = "openwaka:doc-request:";
/** `chat_state_cache` prefix of a user's sent Doc access requests, followed by their user ID and keyed by Doc ID. */
export const DOC_REQUEST_SENT_PREFIX = "openwaka:doc-request-sent:";
export type SlackPurgeJob = {
  organizationId: string;
  slackTeamId: string;
  scheduledAt: string;
  purgeAt: string;
  /** Rooms known only from state that disconnecting deletes. Their channel memory can still be found by them. */
  channelIds?: string[];
};

type OrgDeletionSnapshot = {
  id: string;
  name: string;
  stripeCustomerId: string | null;
  members: Array<{ id: string; userId: string; role: string; email: string }>;
  slackConnection: { id: string; slackTeamId: string; botTokenSealed: string } | null;
  /** The connected workspace and disconnected ones whose data is still waiting for its purge. */
  slackTeamIds: string[];
  slackCacheChannelIds: string[];
  chats: Array<{ id: string; platform: string; channelId: string; chatType: string; threadRootId: string }>;
  webhooks?: WebhookTarget[];
  reminders: Array<{ id: string; visibility: string; chatId: string | null }>;
  waUserIds: string[];
  slackPlaceholderUserIds: string[];
};

/** Pre-read everything needed to clean up an organization's external channels, storage, memory, and ghost users. */
export async function loadOrgDeletionSnapshot(
  orgId: string,
  db: Database = database,
): Promise<OrgDeletionSnapshot | null> {
  const org = await db.query.organization
    .findFirst({
      where: { id: orgId },
      columns: { id: true, name: true, stripeCustomerId: true },
    })
    .then((row) => row ?? null);
  if (!org) return null;

  const [members, slackConn, chats, reminders] = await Promise.all([
    db.query.member.findMany({
      where: { organizationId: orgId },
      columns: { id: true, userId: true, role: true },
      with: { user: { columns: { email: true } } },
    }),
    db.query.slackConnection
      .findFirst({
        where: { organizationId: orgId },
        columns: { id: true, slackTeamId: true, botTokenSealed: true },
      })
      .then((row) => row ?? null),
    db.query.chat.findMany({
      where: { organizationId: orgId },
      columns: { id: true, platform: true, channelId: true, chatType: true, threadRootId: true },
    }),
    db.query.reminder.findMany({
      where: { organizationId: orgId },
      columns: { id: true, visibility: true, chatId: true },
    }),
  ]);

  const memberIds = members.map((m) => m.id);
  const waBindings = memberIds.length > 0
    ? await db.query.whatsappBinding.findMany({
      where: { memberId: { in: memberIds }, waUserId: { isNotNull: true } },
      columns: { waUserId: true },
    })
    : [];

  const slackCacheChannelIds: string[] = [];
  if (slackConn) {
    const prefix = `${slackConn.id}:`;
    const cached = await db.execute<{ cache_key: string }>(sql`
      SELECT cache_key FROM chat_state_cache
      WHERE key_prefix = 'openwaka:slack-thread' AND cache_key LIKE ${`${prefix}%`}
    `, "objects");
    for (const row of cached) {
      const rest = row.cache_key.slice(prefix.length);
      const ch = slackChannelFromChat(rest);
      if (ch) slackCacheChannelIds.push(ch);
    }
  }
  const purges = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${SLACK_PURGE_PREFIX} AND starts_with(cache_key, ${orgId + ":"})
  `, "objects");
  const pending = purges.map((row) => JSON.parse(row.value) as SlackPurgeJob);
  slackCacheChannelIds.push(...pending.flatMap((job) => job.channelIds ?? []));

  const slackPlaceholderUserIds = members
    .filter((m) => isTeamPlaceholderEmail(m.user.email))
    .map((m) => m.userId);

  return {
    id: org.id,
    name: org.name,
    stripeCustomerId: org.stripeCustomerId,
    members: members.map((m) => ({ id: m.id, userId: m.userId, role: m.role, email: m.user.email })),
    slackConnection: slackConn,
    slackTeamIds: [...new Set([...(slackConn ? [slackConn.slackTeamId] : []), ...pending.map((job) => job.slackTeamId)])],
    slackCacheChannelIds: [...new Set(slackCacheChannelIds)],
    chats,
    reminders,
    webhooks: await webhookTargets(orgId, db),
    waUserIds: [...new Set(waBindings.map((b) => b.waUserId).filter((id): id is string => Boolean(id)))],
    slackPlaceholderUserIds: [...new Set(slackPlaceholderUserIds)],
  };
}

/** Cancel active and paused scheduled tasks immediately so no new occurrences fire while deletion runs. */
export async function cancelOrgReminders(orgId: string, db: Database = database): Promise<void> {
  await db
    .update(tables.reminder)
    .set({ status: "cancelled", nextRunAt: null })
    .where(and(eq(tables.reminder.organizationId, orgId), inArray(tables.reminder.status, ["active", "paused"])));
}

/** Where the web channel (apps/web/agent/channels/web.ts) keeps its threads outside `chat`, and the column that names one. */
export const WEB_STATE: { table: SQL; key: SQL; session?: SQL }[] = [
  { table: sql`chat_state_cache`, key: sql`cache_key`,
    session: sql`CASE WHEN cache_key ~ '^receipt:web:[^:]+:discuss-[^:]+:' THEN split_part(trim(both '"' from value), ':', 1)
      WHEN cache_key LIKE 'settled:%:web:%:discuss-%' THEN split_part(cache_key, ':', 2)
      WHEN cache_key LIKE 'goal-session:%' THEN trim(both '"' from value)
      WHEN cache_key LIKE 'active:web:%:discuss-%' THEN substring(value from '"sessionId":"([^"]+)"') END` },
  // The ID of Waka's own reply names the Eve session that wrote it (webReplyPrefix). The client chooses the IDs of the member's messages.
  { table: sql`chat_state_lists`, key: sql`list_key`,
    session: sql`CASE WHEN value LIKE '%"isMe":true%' THEN substring(value from '"id":"reply:[^":]*:([^":]+):') END` },
  { table: sql`chat_state_locks`, key: sql`thread_id` },
  { table: sql`chat_state_queues`, key: sql`thread_id` },
  { table: sql`chat_state_subscriptions`, key: sql`thread_id` },
];

/**
 * Which of a member's web conversations a key belongs to: `chat`, a goal's or a job's ID, or null for none of theirs. A key ends
 * with its thread, except `receipt:<thread>:<message>`. The client chooses message IDs, so match no thread anywhere else.
 */
export function webConversationOf(key: SQL, memberId: string) {
  const threads = webThreadId(memberId, ""), receipts = "receipt:" + threads;
  return sql`CASE WHEN starts_with(${key}, ${receipts}) THEN split_part(substr(${key}, ${receipts.length + 1}), ':', 1)
    WHEN right(':' || regexp_replace(${key}, '[^:]*$', ''), ${threads.length + 1}) = ${":" + threads} THEN substring(${key} from '[^:]*$') END`;
}

/** Clear a departing member's approvals and their preference only if it points to this team. */
export async function deleteEmailMemberState(db: Database, memberId: string) {
  await db.execute(sql`
    DELETE FROM chat_state_cache WHERE
      (key_prefix = 'openwaka:email-org' AND (cache_key, value) IN (
        SELECT "userId", "organizationId" FROM member WHERE id = ${memberId}
      )) OR (key_prefix = 'openwaka:email-approval' AND
        CASE WHEN key_prefix = 'openwaka:email-approval' THEN value::jsonb ->> 'memberId' END = ${memberId})
  `);
}

/**
 * Remove non-FK Chat SDK state rows (`chat_state_*`) for the given web members, their iMessage chats and WhatsApp users, and
 * have the sessions behind their private chats ended.
 */
async function deleteChatStateForMembers(
  db: Database,
  input: { memberIds: readonly string[]; waUserIds: readonly string[] },
): Promise<void> {
  const sessions: string[] = [], discussions: string[] = [];
  for (const memberId of input.memberIds) {
    await deleteEmailMemberState(db, memberId);
    // How a delivery settled is kept under the session and the delivery that its receipt names.
    await db.execute(sql`
      DELETE FROM chat_state_cache WHERE key_prefix = 'web' AND ((cache_key LIKE 'goal-offer:%' AND value = ${memberId}) OR cache_key IN (
        SELECT 'settled:' || trim(both '"' from value) FROM chat_state_cache WHERE key_prefix = 'web' AND starts_with(cache_key, ${"receipt:" + webThreadId(memberId, "")})
      ))
    `);
    // Every conversation, including drafts that never got a chat row.
    for (const { table, key, session = sql`NULL` } of WEB_STATE) {
      const gone = await db.execute<{ session: string | null; discussion: boolean }>(sql`
        DELETE FROM ${table} WHERE key_prefix = 'web' AND ${webConversationOf(key, memberId)} IS NOT NULL
        RETURNING ${session} AS session, starts_with(${webConversationOf(key, memberId)}, 'discuss-') AS discussion
      `, "objects");
      for (const row of gone) if (row.session) {
        sessions.push(row.session);
        if (row.discussion) discussions.push(row.session);
      }
    }
    // Their private chats in other chat apps.
    const chats = await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, privateChatPrefix(memberId)))
      .returning({ sealed: tables.chatStateCache.value });
    sessions.push(...chats.flatMap(({ sealed }) => {
      try {
        return (JSON.parse(openChannelSecret(sealed)) as { sessionId: string }).sessionId;
      } catch {
        return []; // Sealed with an earlier key.
      }
    }));
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${jobPrefix(memberId)}, ${DOC_REQUEST_PREFIX + memberId})`);
    await deleteNextStepActionsForMember(memberId, db);
  }
  await queueSessionEnds(db, sessions);
  await clearDiscussionSessionState(db, discussions);
  await purgeImessageChatState(db, input.memberIds);
  for (const waUserId of input.waUserIds) {
    await db.execute(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix LIKE 'whatsapp:%'
        AND (
          cache_key = key_prefix || ':' || ${waUserId}
          OR right(cache_key, length(':' || key_prefix || ':' || ${waUserId})) = ':' || key_prefix || ':' || ${waUserId}
        )
    `);
    await db.execute(sql`
      DELETE FROM chat_state_lists
      WHERE key_prefix LIKE 'whatsapp:%'
        AND list_key = 'msg-history:' || key_prefix || ':' || ${waUserId}
    `);
    await db.execute(sql`
      DELETE FROM chat_state_locks
      WHERE key_prefix LIKE 'whatsapp:%' AND thread_id = key_prefix || ':' || ${waUserId}
    `);
    await db.execute(sql`
      DELETE FROM chat_state_queues
      WHERE key_prefix LIKE 'whatsapp:%' AND thread_id = key_prefix || ':' || ${waUserId}
    `);
    await db.execute(sql`
      DELETE FROM chat_state_subscriptions
      WHERE key_prefix LIKE 'whatsapp:%' AND thread_id = key_prefix || ':' || ${waUserId}
    `);
  }
}

/**
 * Delete an organization's database rows atomically:
 * - clears `chat_state_*` for its members and WhatsApp links
 * - clears `session.activeOrganizationId` references
 * - deletes the `organization` row (cascading members, chats, messages, reminders, docs, connections -> `connector_revocation` trigger, mcp_servers, slack_connection, proactive_routine_state, subscriptions, credit_grants)
 * - deletes Slack and Teams placeholder users that have no remaining membership in any other organization
 */
export async function deleteOrganizationDatabaseRecords(
  orgId: string,
  input: {
    memberIds: readonly string[];
    waUserIds: readonly string[];
    slackPlaceholderUserIds: readonly string[];
    storageCleanup?: PrivateStorageCleanup;
  },
): Promise<{ deleted: boolean; storageCleanupIds: string[] }> {
  return transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`waka:delete-org-tx:${orgId}`}, 0))`);
    await lockDepartingMembers(tx, input.memberIds);
    await deleteChatStateForMembers(tx, { memberIds: input.memberIds, waUserIds: input.waUserIds });
    await tx.execute(sql`
      DELETE FROM chat_state_cache WHERE (key_prefix = 'openwaka:email-org' AND value = ${orgId})
        OR (key_prefix = 'openwaka:email-approval' AND
          CASE WHEN key_prefix = 'openwaka:email-approval' THEN value::jsonb ->> 'orgId' END = ${orgId})
    `);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'automation-template-install' AND starts_with(cache_key, ${orgId + ":"})`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'event-slack-access' AND cache_key LIKE ${`${orgId}:%`}`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'event-script-org' AND cache_key = ${orgId}`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_PURGE_PREFIX} AND starts_with(cache_key, ${orgId + ":"})`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${USAGE_ALERT_PREFIX}, ${SLACK_INVITATION_PREFIX}, ${TASK_SUMMARY_STATE_PREFIX}) AND starts_with(cache_key, ${orgId + ":"})`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${QUIET_TASK_PREFIX}, ${GOAL_PLAN_PREFIX}, ${GOAL_START_PREFIX}, ${TASK_SUMMARY_FAIL_PREFIX}, ${TASK_SUMMARY_KEEP_PREFIX}) AND cache_key IN (SELECT id FROM reminder WHERE "organizationId" = ${orgId})`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${RUN_NOTICE_PREFIX}, ${TASK_SUMMARY_LEFT_NOTICE_PREFIX}) AND split_part(cache_key, ':', 1) IN (SELECT id FROM reminder WHERE "organizationId" = ${orgId})`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${DOC_OPENED_PREFIX} AND cache_key IN (SELECT id FROM doc WHERE "organizationId" = ${orgId})`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (SELECT 'openwaka:skill-card:' || id FROM skill_submission WHERE "organizationId" = ${orgId})`);
    await tx.execute(sql`DELETE FROM chat_state_locks WHERE key_prefix = 'credit-turn-hold' AND thread_id = ${orgId}`);
    await tx
      .update(tables.session)
      // Not a use of these sessions, whose time tells their owners when they were last active.
      .set({ activeOrganizationId: null, updatedAt: sql`${tables.session.updatedAt}` })
      .where(eq(tables.session.activeOrganizationId, orgId));
    const removed = await tx
      .delete(tables.organization)
      .where(eq(tables.organization.id, orgId))
      .returning({ id: tables.organization.id });
    if (removed.length === 0) return { deleted: false, storageCleanupIds: [] };
    await tx.delete(tables.chatStateCache).where(inArray(tables.chatStateCache.keyPrefix, [
      pluginToolReviewPrefix(orgId),
      "openwaka:teams-notice:" + orgId, "openwaka:teams-history:" + orgId, "openwaka:teams-upload:" + orgId,
      "openwaka:teams-draft:" + orgId,
      "openwaka:slack-doc:" + orgId, "openwaka:slack-doc-task:" + orgId,
    ]));
    await tx.delete(tables.chatStateCache).where(and(
      eq(tables.chatStateCache.keyPrefix, "openwaka:setup-completed"),
      eq(tables.chatStateCache.cacheKey, orgId),
    ));
    await deleteNextStepActionsForOrg(orgId, tx);

    if (input.slackPlaceholderUserIds.length > 0) {
      await tx.execute(sql`
        DELETE FROM "user" u
        WHERE u.id IN (${sql.join(input.slackPlaceholderUserIds.map((id) => sql`${id}`), sql`, `)})
          AND (lower(u.email) LIKE '%@slack.invalid' OR lower(u.email) LIKE '%@teams.invalid')
          AND NOT EXISTS (SELECT 1 FROM "member" m WHERE m."userId" = u.id)
      `);
    }
    const storageCleanupIds = input.storageCleanup ? await queuePrivateStorageCleanup(tx, input.storageCleanup) : [];
    return { deleted: true, storageCleanupIds };
    // Each membership, also one that ended, takes a pass over the chat state of all teams.
  }, { timeout: 60_000 });
}

/** The content-free rows that anchor the charges of these chats. */
function chargeAnchors(tx: Database, organizationId: string, chats: ReturnType<typeof and>) {
  return and(
    eq(tables.message.organizationId, organizationId),
    inArray(tables.message.chatId, tx.select({ id: tables.chat.id }).from(tables.chat).where(chats)),
    eq(tables.message.role, "user"),
    sql`${tables.message.parts} = '[]'::jsonb`,
    sql`starts_with(${tables.message.id}, ${CHARGE_ROW_ID_PREFIX})`,
  );
}

/**
 * Move the content-free charge rows of chats about to be deleted to the team's unattributed charge chat,
 * so the team keeps each charge's amount and time after a member deletes their account or Slack data is purged.
 * Only anchors move explicitly; their charge rows follow through message_turnId_chatId_fkey ON UPDATE CASCADE.
 */
export async function keepChargeRows(tx: Database, organizationId: string, chats: ReturnType<typeof and>): Promise<void> {
  const anchors = chargeAnchors(tx, organizationId, chats);
  const [found] = await tx.select({ id: tables.message.id }).from(tables.message).where(anchors).limit(1);
  if (!found) return;
  const key = { organizationId, platform: "web", channelId: UNATTRIBUTED_CHARGE_CHANNEL, threadRootId: "" } as const;
  await tx.insert(tables.chat).values({ ...key, chatType: "p2p" }).onConflictDoNothing();
  const [target] = await tx.select({ id: tables.chat.id }).from(tables.chat).where(and(
    eq(tables.chat.organizationId, key.organizationId),
    eq(tables.chat.platform, key.platform),
    eq(tables.chat.channelId, key.channelId),
    eq(tables.chat.threadRootId, key.threadRootId),
  ));
  if (!target) throw new Error("Unattributed charge chat is missing");
  await tx.update(tables.message).set({ chatId: target.id, createdByUserId: null }).where(anchors);
}

/**
 * Delete what a member said and got in the conversation about one job, or in those about all of their jobs. Their goals and
 * their main chat stay, and that chat takes over the charges and any task that delivered here, because a chat's tasks are
 * deleted with it.
 */
export async function deleteJobConversations(tx: Database, organizationId: string, memberId: string, jobId?: string): Promise<void> {
  const { chat, reminder, message } = tables;
  const chosen = (key: SQL) => sql`${webConversationOf(key, memberId)} ${jobId === undefined ? sql`~ ${JOB_ID}` : sql`= ${jobId}`}`;
  const chats = and(
    eq(chat.organizationId, organizationId), eq(chat.platform, "web"), eq(chat.threadRootId, memberId), chosen(sql`${chat.channelId}`),
  );
  const ids = (await tx.select({ id: chat.id }).from(chat).where(chats)).map(({ id }) => id);
  if (ids.length) {
    const own = await ensureMainChat(organizationId, memberId, tx);
    await tx.update(reminder).set({ chatId: own.id }).where(and(eq(reminder.organizationId, organizationId), inArray(reminder.chatId, ids)));
    await tx.update(message).set({ chatId: own.id }).where(chargeAnchors(tx, organizationId, chats));
    await tx.delete(chat).where(chats);
  }
  for (const { table, key } of WEB_STATE) await tx.execute(sql`DELETE FROM ${table} WHERE key_prefix = 'web' AND ${chosen(key)}`);
  await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${jobPrefix(memberId)} AND ${jobId === undefined ? sql`true` : sql`cache_key = ${jobId}`}`);
  await deleteNextStepActionsForWebJobs(memberId, jobId, tx);
}

/** Take these before deleting any discussions or changing their reminders. Writers take the same locks in share mode. */
export async function lockDepartingMembers(tx: Database, ids: readonly string[]) {
  const { member } = tables;
  if (!ids.length) return;
  // The update/cancel permission check already locks the reminder before its member.
  await tx.execute(sql`SELECT r.id FROM reminder r JOIN member m
    ON m."organizationId" = r."organizationId" AND m."userId" = r."createdByUserId"
    WHERE m.id = ANY(${sql.param([...ids])}::text[]) ORDER BY r.id FOR NO KEY UPDATE OF r`);
  await tx.select({ id: member.id }).from(member).where(inArray(member.id, [...ids])).orderBy(member.id).for("update");
}

async function lockDiscussion(tx: Database, memberId: string, taskId: string) {
  const [live] = await tx.execute<{ org: string; owner: string }>(sql`
    WITH task AS MATERIALIZED (
      SELECT "organizationId", "createdByUserId" FROM reminder WHERE id = ${taskId} AND status <> 'cancelled' FOR SHARE
    )
    SELECT m."organizationId" AS org, m."userId" AS owner FROM task JOIN member m
      ON m."organizationId" = task."organizationId" AND m."userId" = task."createdByUserId"
    WHERE m.id = ${memberId} FOR SHARE OF m
  `, "objects");
  return live;
}

/**
 * Session keys need not contain a thread address. Once cancellation has removed the matching receipt,
 * no subsequent thread cleanup could find them. Hold the same locks through the write instead.
 * Other conversations use the caller's connection as before.
 */
export async function writeTaskSessionState(
  threadId: unknown, sessionId: string, write: (tx: Database) => Promise<unknown>, existing?: Database,
): Promise<boolean> {
  const web = parseWebThreadId(threadId);
  if (!web?.taskId) {
    await write(existing ?? database);
    return true;
  }
  const { memberId, taskId } = web;
  const save = async (tx: Database) => {
    if (!await lockDiscussion(tx, memberId, taskId)) {
      await queueSessionEnds(tx, [sessionId]);
      return false;
    }
    await write(tx);
    return true;
  };
  return existing ? save(existing) : transaction(save);
}

/**
 * Register before the first write. The SDK writes through its own pool, so check again after each write.
 * Reminder first, then member. A concurrent removal or cancellation either waits and cleans our write,
 * or commits first and we remove it here. Never hold a transaction across an upload or agent turn.
 */
export async function checkTaskDiscussion(threadId: string, register?: { orgId: string; userId: string }) {
  const web = parseWebThreadId(threadId);
  if (!web?.taskId) return true;
  const { memberId, taskId } = web;
  return transaction(async tx => {
    const live = await lockDiscussion(tx, memberId, taskId);
    if (register) {
      if (!live || live.org !== register.orgId || live.owner !== register.userId) return false;
      await ensureChat({ organizationId: live.org, platform: "web", channelId: threadId, threadRootId: memberId, chatType: "p2p" }, tx);
    } else if (!live) {
      await clearTaskState(tx, memberId, taskId);
    }
    return !!live;
  }, { timeout: 30_000 });
}

/** Private discussions do not own a delivery chat. Delete their web state and end even a waiting Eve session. */
export async function deleteTaskDiscussions(tx: Database, organizationId: string, memberId: string, taskId?: string) {
  const chosen = await clearTaskState(tx, memberId, taskId);
  const { chat } = tables;
  const chats = and(eq(chat.organizationId, organizationId), eq(chat.platform, "web"), eq(chat.threadRootId, memberId), chosen(sql`${chat.channelId}`));
  await keepChargeRows(tx, organizationId, chats);
  await tx.delete(chat).where(chats);
}

async function clearTaskState(tx: Database, memberId: string, taskId?: string) {
  const name = taskId ? "discuss-" + taskId : null;
  const chosen = (key: SQL) => name ? sql`${webConversationOf(key, memberId)} = ${name}`
    : sql`starts_with(${webConversationOf(key, memberId)}, 'discuss-')`;
  const receipts = await tx.execute<{ receipt: string }>(sql`
    SELECT trim(both '"' from value) AS receipt FROM chat_state_cache WHERE key_prefix = 'web'
      AND starts_with(cache_key, 'receipt:') AND ${chosen(sql`cache_key`)}
  `, "objects");
  const sessions = receipts.map(({ receipt }) => receipt.split(":")[0]!);
  if (receipts.length) await tx.delete(tables.chatStateCache).where(and(eq(tables.chatStateCache.keyPrefix, "web"),
    inArray(tables.chatStateCache.cacheKey, receipts.map(({ receipt }) => "settled:" + receipt))));
  for (const { table, key, session = sql`NULL` } of WEB_STATE) {
    const gone = await tx.execute<{ session: string | null }>(sql`
      DELETE FROM ${table} WHERE key_prefix = 'web' AND ${chosen(key)} RETURNING ${session} AS session
    `, "objects");
    sessions.push(...gone.flatMap(row => row.session ?? []));
  }
  await queueSessionEnds(tx, sessions);
  await clearDiscussionSessionState(tx, sessions);
  return chosen;
}

async function clearDiscussionSessionState(tx: Database, sessions: string[]) {
  if (sessions.length) {
    const ids = sql.param([...new Set(sessions)]);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN ('openwaka:stopped-request', 'openwaka:waiting-approval')
      AND split_part(cache_key, '/', 1) = ANY(${ids}::text[])`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'browser-live' AND cache_key = ANY(${ids}::text[])`);
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'connect-origin'
      AND CASE WHEN key_prefix = 'connect-origin' THEN value::jsonb ->> 'sessionId' END = ANY(${ids}::text[])`);
  }
}

/** A team that stays, with every membership one person has or had there. `left`: they are no longer in the team. */
type KeptTeam = { organizationId: string; memberIds: readonly string[]; waUserId: string | null; left?: boolean };

/**
 * Delete one person's private data inside an organization that will be kept:
 * - 1:1 `p2p` chats (`threadRootId` is one of their memberships, including those about jobs, or web thread) and their messages
 * - personal scheduled tasks (`visibility = 'personal'`) and their occurrences
 * - personal OOMOL connections (`ownerMemberId` is one of their memberships, triggering `connector_revocation`)
 * - web & WhatsApp `chat_state_*` entries
 */
async function deleteMemberOrgDatabaseRecords(tx: Database, input: KeptTeam & { userId: string }): Promise<string[]> {
  const memberIds = [...input.memberIds];
  // Before the goals go, by themselves or with their chat.
  await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${GOAL_PLAN_PREFIX}, ${GOAL_START_PREFIX})
    AND cache_key IN (SELECT id FROM reminder WHERE "organizationId" = ${input.organizationId} AND "createdByUserId" = ${input.userId})`);
  await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN (${TASK_SUMMARY_FAIL_PREFIX}, ${TASK_SUMMARY_KEEP_PREFIX})
    AND cache_key IN (SELECT id FROM reminder WHERE "organizationId" = ${input.organizationId} AND visibility = 'personal' AND "createdByUserId" = ${input.userId})`);
  await tx.delete(tables.chatStateCache).where(and(
    eq(tables.chatStateCache.keyPrefix, TASK_SUMMARY_STATE_PREFIX),
    eq(tables.chatStateCache.cacheKey, `${input.organizationId}:${input.userId}`),
  ));
  const privateChats = and(
    eq(tables.chat.organizationId, input.organizationId),
    eq(tables.chat.chatType, "p2p"),
    or(
      inArray(tables.chat.threadRootId, memberIds),
      and(eq(tables.chat.platform, "web"), inArray(tables.chat.channelId, memberIds.map((id) => webThreadId(id)))),
    ),
  );
  await keepChargeRows(tx, input.organizationId, privateChats);
  const removedChats = await tx.delete(tables.chat).where(privateChats)
    .returning({ id: tables.chat.id, platform: tables.chat.platform });
  // Team chats survive the creator. A refused result was never shared with that chat.
  await tx.execute(sql`
    UPDATE message AS reply SET parts = '[]'::jsonb FROM message AS trigger
    WHERE trigger."organizationId" = ${input.organizationId} AND trigger."createdByUserId" = ${input.userId}
      AND trigger.id = reply."turnId" AND reply.role = 'assistant'
      AND reply.parts @> '[{"type":"data-refused-result"}]'::jsonb
  `);
  await tx
    .delete(tables.reminder)
    .where(
      and(
        eq(tables.reminder.organizationId, input.organizationId),
        eq(tables.reminder.visibility, "personal"),
        eq(tables.reminder.createdByUserId, input.userId),
      ),
    );
  await deleteConnections(
    and(
      eq(tables.connection.organizationId, input.organizationId),
      inArray(tables.connection.ownerMemberId, memberIds),
    ),
    tx,
  );
  const removedMcp = memberIds.length ? await tx.delete(tables.mcpServer)
    .where(and(eq(tables.mcpServer.organizationId, input.organizationId), inArray(tables.mcpServer.ownerMemberId, memberIds)))
    .returning({ id: tables.mcpServer.id }) : [];
  if (removedMcp.length) {
    await deleteToolPolicies({ organizationId: input.organizationId, source: "mcp", targetIds: removedMcp.map((r) => r.id) }, tx);
  }
  const removedApis = memberIds.length ? await tx.delete(tables.customApi)
    .where(and(eq(tables.customApi.organizationId, input.organizationId), inArray(tables.customApi.ownerMemberId, memberIds)))
    .returning({ id: tables.customApi.id }) : [];
  if (removedApis.length) {
    await deleteToolPolicies({ organizationId: input.organizationId, source: "custom_api", targetIds: removedApis.map((r) => r.id) }, tx);
  }
  await deleteChatStateForMembers(tx, {
    memberIds,
    waUserIds: input.waUserId ? [input.waUserId] : [],
  });
  for (const memberId of memberIds) {
    await tx.execute(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix = 'event-slack-access' AND cache_key LIKE ${`${input.organizationId}:%:${memberId}:%`}
    `);
    // Questions this member asked teammates by Slack DM. PostgreSQL may test the value of any row first, and not all hold JSON.
    await tx.execute(sql`
      DELETE FROM chat_state_cache WHERE key_prefix = 'openwaka:slack-relay'
        AND CASE WHEN key_prefix = 'openwaka:slack-relay' THEN value::jsonb -> 'asker' ->> 'memberId' END = ${memberId}
    `);
  }
  return removedChats.filter(({ platform }) => platform === "web")
    .map(({ id }) => conversationFilePrefix(input.organizationId, id));
}

/**
 * Teams this account has left, by what still names it there: the list that keeps its address from being added back, which every
 * leave and removal writes to, its invitations, Docs and tasks. A team it was never in does no harm here: what gets deleted is
 * found by the account's own ID or by `pastMemberIds`.
 */
export async function formerTeamIds(userId: string, email: string, db: Database = database): Promise<string[]> {
  const address = email.trim().toLowerCase();
  // The list's only index starts with the team, so step from team to team instead of reading every row.
  const rows = await db.execute<{ id: string }>(sql`
    WITH RECURSIVE team AS (
      SELECT min(organization_id) AS id FROM slack_auto_join_block
      UNION ALL SELECT (SELECT min(organization_id) FROM slack_auto_join_block WHERE organization_id > team.id) FROM team WHERE id IS NOT NULL
    )
    (SELECT left_team.id FROM team CROSS JOIN LATERAL (
        SELECT organization_id AS id FROM slack_auto_join_block WHERE organization_id = team.id AND email = ${address} LIMIT 1
      ) left_team
      UNION SELECT "organizationId" FROM invitation WHERE email = ${address}
      UNION SELECT "organizationId" FROM doc WHERE "createdByUserId" = ${userId}
      UNION SELECT d."organizationId" FROM doc_version v JOIN doc d ON d.id = v."docId" WHERE v."createdByUserId" = ${userId}
      UNION SELECT "organizationId" FROM reminder WHERE "createdByUserId" = ${userId})
    EXCEPT SELECT "organizationId" FROM member WHERE "userId" = ${userId}
  `, "objects");
  return rows.map(({ id }) => id);
}

/**
 * The memberships this person had in a team before. Leaving deletes the membership, but its private chats stay and name it.
 * Only the member of a private chat writes in it or has tasks report to it, so those authors say whose membership it was.
 * One with any other author, or with none left, is not returned.
 */
async function pastMemberIds(organizationId: string, userId: string, db: Database): Promise<string[]> {
  // With LIMIT, PostgreSQL looks into one chat at a time by index. It would hash the whole table for EXISTS.
  const by = (test: SQL) => sql`((SELECT true FROM message a WHERE a."chatId" = c.id AND a."createdByUserId" ${test} LIMIT 1)
    OR (SELECT true FROM reminder a WHERE a."chatId" = c.id AND a."createdByUserId" ${test} LIMIT 1))`;
  const rows = await db.execute<{ id: string }>(sql`
    SELECT id FROM (
      SELECT c."threadRootId" AS id, CASE WHEN ${by(sql`<> ${userId}`)} THEN 'other' WHEN ${by(sql`= ${userId}`)} THEN 'own' END AS author
      FROM chat c WHERE c."organizationId" = ${organizationId} AND c."chatType" = 'p2p' AND c."threadRootId" <> ''
        AND (SELECT true FROM member m WHERE m.id = c."threadRootId" LIMIT 1) IS NULL
    ) past GROUP BY id HAVING bool_or(author = 'own') AND NOT bool_or(author = 'other')
  `, "objects");
  return rows.map(({ id }) => id);
}

/**
 * Delete a user's personal data in kept teams, non-FK temporary auth records (`verification`, `whatsapp_login`),
 * and finally the `user` row itself (cascading `session`, `account`, `member`, `invitation`, channel bindings, and
 * anonymizing shared team messages/docs/reminders via `ON DELETE SET NULL`).
 */
export async function deleteUserDatabaseRecords(input: {
  userId: string;
  email: string;
  keptMemberships: readonly KeptTeam[];
  waUserIds: readonly string[];
  /** More sessions of this person's own private chats, which no row deleted here names. */
  sessionIds?: readonly string[];
  storageCleanup?: PrivateStorageCleanup;
}): Promise<{ deleted: boolean; storageCleanupIds: string[] }> {
  const emailLower = input.email.trim().toLowerCase();
  const userCodePrefix = `openwaka-delete-code:${input.userId}:`;
  const passwordAttemptKey = `openwaka-delete-password-attempts:${input.userId}`;
  const emailIdentifiers = [
    emailLower,
    `sign-in-otp-${emailLower}`,
    `email-verification-otp-${emailLower}`,
    `change-email-otp-${emailLower}`,
    `forget-password-otp-${emailLower}`,
  ];
  return transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`waka:delete-user-tx:${input.userId}`}, 0))`);
    await tx.execute(sql`
      DELETE FROM chat_state_cache WHERE (key_prefix = 'openwaka:email-org' AND cache_key = ${input.userId})
        OR (key_prefix = 'openwaka:email-approval' AND
          CASE WHEN key_prefix = 'openwaka:email-approval' THEN value::jsonb ->> 'userId' END = ${input.userId})
    `);
    const conversationPrefixes: string[] = [];
    // Nobody holds the deletion lock of a team this account has left, so keep it from being deleted meanwhile.
    const staying = new Set((await tx.select({ id: tables.organization.id }).from(tables.organization)
      .where(inArray(tables.organization.id, input.keptMemberships.map((team) => team.organizationId)))
      .orderBy(tables.organization.id).for("key share")).map(({ id }) => id));
    await lockDepartingMembers(tx, input.keptMemberships.flatMap(team => team.memberIds));
    for (const team of input.keptMemberships.filter(({ organizationId }) => staying.has(organizationId))) {
      if (!team.left) await setTeamsAccountBlock(tx, team.organizationId, input.userId, true);
      const prefixes = await deleteMemberOrgDatabaseRecords(tx, { ...team, userId: input.userId });
      conversationPrefixes.push(...prefixes);
    }
    // Leaving a team already did the rest.
    const keptOrgIds = input.keptMemberships.filter((team) => !team.left).map((team) => team.organizationId);
    if (keptOrgIds.length > 0) {
      const block = tables.slackAutoJoinBlock;
      await tx.insert(block).values(keptOrgIds.map(organizationId => ({ organizationId, email: emailLower })))
        .onConflictDoUpdate({ target: [block.organizationId, block.email], set: { revokedAt: sql`now()` } });
      await tx
        .update(tables.organization)
        .set({ inviteToken: null })
        .where(and(inArray(tables.organization.id, keptOrgIds), isNotNull(tables.organization.inviteToken)));
      await tx
        .update(tables.invitation)
        .set({ status: "canceled" })
        .where(and(
          inArray(tables.invitation.organizationId, keptOrgIds),
          eq(tables.invitation.status, "pending"),
          sql`lower(${tables.invitation.email}) = ${emailLower}`,
        ));
    }
    await tx.execute(sql`
      DELETE FROM "verification"
      WHERE lower(identifier) IN (${sql.join(emailIdentifiers.map((id) => sql`${id}`), sql`, `)})
         OR left(identifier, ${userCodePrefix.length}) = ${userCodePrefix}
         OR identifier = ${passwordAttemptKey}
    `);
    // Include personal installations from teams this account has already left.
    await tx.execute(sql`
      DELETE FROM chat_state_cache WHERE key_prefix = 'automation-template-install'
        AND split_part(cache_key, ':', 2) = 'personal' AND split_part(cache_key, ':', 3) = ${input.userId}
    `);
    await tx.delete(tables.chatStateCache).where(and(
      inArray(tables.chatStateCache.keyPrefix, ["openwaka:google-click", "openwaka:meta-click", TASK_SUMMARY_OPT_OUT_PREFIX]), eq(tables.chatStateCache.cacheKey, input.userId),
    ));
    await tx.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${TASK_SUMMARY_STATE_PREFIX} AND split_part(cache_key, ':', 2) = ${input.userId}`);
    await tx.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, DOC_REQUEST_SENT_PREFIX + input.userId));
    if (input.waUserIds.length > 0) {
      await tx.delete(tables.whatsappLogin).where(inArray(tables.whatsappLogin.waUserId, [...input.waUserIds]));
    }
    // Persist keyed identity digests before cascading user/account rows so historical and newly linked
    // accounts cannot reclaim starter credits after self-deletion.
    const existingUser = await tx.query.user
      .findFirst({
        where: { id: input.userId },
        columns: { email: true, emailVerified: true, starterCreditsGrantedAt: true },
      })
      .then((row) => row ?? null);
    await tx.delete(tables.earlyAccessApplication).where(or(
      eq(tables.earlyAccessApplication.claimedUserId, input.userId),
      existingUser?.emailVerified
        ? eq(tables.earlyAccessApplication.email, existingUser.email.toLowerCase()) : undefined,
    ));
    if (existingUser?.starterCreditsGrantedAt) {
      const linkedAccounts = await tx.query.account.findMany({
        where: { userId: input.userId },
        columns: { providerId: true, accountId: true },
      });
      const { primaryHashes } = starterClaimHashes({
        email: existingUser.email,
        emailVerified: existingUser.emailVerified,
        accounts: linkedAccounts,
      });
      if (primaryHashes.length > 0) {
        await tx
          .insert(tables.starterCreditClaim)
          .values(primaryHashes.map((identityHash) => ({ identityHash })))
          .onConflictDoNothing();
      }
    }
    const removed = await tx
      .delete(tables.user)
      .where(eq(tables.user.id, input.userId))
      .returning({ id: tables.user.id });
    const deleted = removed.length > 0;
    await queueSessionEnds(tx, input.sessionIds ?? []);
    const storageCleanupIds = deleted && input.storageCleanup ? await queuePrivateStorageCleanup(tx, {
      prefixes: [...(input.storageCleanup.prefixes ?? []), ...conversationPrefixes],
      memoryKeys: input.storageCleanup.memoryKeys,
    }) : [];
    return { deleted, storageCleanupIds };
  }, { timeout: 15_000 });
}

type KeptMemberCleanupSnapshot = KeptTeam & {
  webhooks?: WebhookTarget[];
  personalReminders: Array<{ id: string; chatId: string | null }>;
  chats: Array<{ id: string; platform: string }>;
};

/**
 * Pre-read one person's memberships, private reminders, chats, and WhatsApp link before deleting their personal data in a kept
 * org. `memberId` is null in a team they have left.
 */
export async function loadKeptMemberCleanupSnapshot(
  organizationId: string,
  memberId: string | null,
  userId: string,
  db: Database = database,
): Promise<KeptMemberCleanupSnapshot> {
  const [waBinding, personalReminders, chats, past] = await Promise.all([
    memberId === null ? null : db.query.whatsappBinding
      .findFirst({ where: { memberId }, columns: { waUserId: true } })
      .then((row) => row ?? null),
    db.query.reminder.findMany({
      where: { organizationId, visibility: "personal", createdByUserId: userId },
      columns: { id: true, chatId: true },
    }),
    db.query.chat.findMany({
      where: { organizationId },
      columns: { id: true, platform: true },
    }),
    pastMemberIds(organizationId, userId, db),
  ]);
  const memberIds = memberId === null ? past : [memberId, ...past];
  return {
    organizationId,
    memberIds,
    left: memberId === null,
    waUserId: waBinding?.waUserId ?? null,
    personalReminders,
    webhooks: await webhookTargets(organizationId, db, eq(tables.eventHandler.createdByUserId, userId), memberIds),
    chats,
  };
}
