import { randomBytes, randomUUID } from "node:crypto";
import { and, inArray, lte, sql } from "drizzle-orm";

import { db, type Database } from "./client";
import { chatStateCache } from "./schema";

export type NextStepChannel = "web" | "slack" | "teams";
type NextStepLocale = "en" | "zh" | "pt-BR" | "de";

type NextStepScheduleSpec =
  | { kind: "weekly"; weekdays: number[]; minuteOfDay: number; timeZone: string; explicitTime: boolean; showTimeZone: boolean }
  | { kind: "monthly"; dayOfMonth: number; minuteOfDay: number; timeZone: string; explicitTime: boolean; showTimeZone: boolean }
  | { kind: "interval"; everyMinutes: number; timeZone: string; explicitTime: boolean; showTimeZone: boolean };

export type NextStepAction =
  | { kind: "prompt"; label: string; message: string }
  | { kind: "schedule"; label: string; message: string; schedule: NextStepScheduleSpec; requiresSpendConfirm: boolean };

type NextStepScheduleFailureReason = "stopped" | "credits" | "error" | "not_saved";

export type NextStepScheduleState =
  | { status: "setting" }
  | { status: "waiting_confirmation" }
  | { status: "scheduled"; taskId: string; nextRunLabel: string; summaryLabel: string }
  | { status: "denied" }
  | { status: "failed"; reason: NextStepScheduleFailureReason };

/** Action-set rows in `chat_state_cache`: `cache_key = <orgId>:<memberId>:<token>`, 7-day TTL. */
const NEXT_STEP_ACTION_PREFIX = "openwaka:next-step-actions";
/** Per-conversation pointer row: `cache_key = <orgId>:<memberId>:<channel>:<conversationKey>`, 7-day TTL. */
const NEXT_STEP_ACTIVE_PREFIX = "openwaka:next-step-active";
const NEXT_STEP_ACTION_TTL_MS = 7 * 24 * 60 * 60_000;

export type NextStepMessageRef =
  | { channel: "slack"; teamId: string; channelId: string; ts: string; threadTs?: string }
  | { channel: "teams"; tenantId: string; serviceUrl: string; conversationId: string; activityId: string; conversationType: string };

type StoredNextStepAuth = {
  authenticator: string;
  principalId: string;
  principalType: string;
  attributes: Record<string, unknown>;
};

export type StoredNextStepActionSet = {
  token: string;
  orgId: string;
  memberId: string;
  userId: string;
  requesterName: string;
  locale: NextStepLocale;
  channel: NextStepChannel;
  conversationKey: string;
  replyId: string;
  sessionId: string;
  auth: StoredNextStepAuth;
  actions: NextStepAction[];
  status: "open" | "claimed" | "retired";
  claimId?: string;
  chosenIndex?: number;
  clickedClient?: "web" | "app";
  scheduleState?: NextStepScheduleState;
  createdTaskId?: string;
  messageRef?: NextStepMessageRef;
  shownTracked?: boolean;
  createdAt: string;
};

type ActivePointer = {
  token: string | null;
  replyId: string | null;
  offeredSchedule: boolean;
  messageRef?: NextStepMessageRef;
};

const actionCacheKey = (orgId: string, memberId: string, token: string) => `${orgId}:${memberId}:${token}`;
const activeCacheKey = (orgId: string, memberId: string, channel: NextStepChannel, conversationKey: string) =>
  `${orgId}:${memberId}:${channel}:${conversationKey}`;

export function generateNextStepToken(): string {
  return randomBytes(16).toString("hex");
}

/** Whether a schedule button was already offered in this conversation (prevents nagging). */
export async function hasOfferedNextStepSchedule(
  orgId: string, memberId: string, channel: NextStepChannel, conversationKey: string, database: Database = db,
): Promise<boolean> {
  const row = await database.query.chatStateCache.findFirst({
    where: { keyPrefix: NEXT_STEP_ACTIVE_PREFIX, cacheKey: activeCacheKey(orgId, memberId, channel, conversationKey), expiresAt: { gt: new Date() } },
    columns: { value: true },
  });
  if (!row) return false;
  try {
    return (JSON.parse(row.value) as ActivePointer).offeredSchedule === true;
  } catch {
    return false;
  }
}

/**
 * Save a new open action set for a reply, replacing any earlier open pointer in the same conversation while
 * remembering whether a schedule was ever offered in this conversation.
 */
export async function saveNextStepActionSet(
  record: Omit<StoredNextStepActionSet, "status" | "createdAt">,
  now = new Date(),
  database: Database = db,
): Promise<StoredNextStepActionSet> {
  const expiresAt = new Date(now.getTime() + NEXT_STEP_ACTION_TTL_MS);
  const full: StoredNextStepActionSet = { ...record, status: "open", createdAt: now.toISOString() };
  const hasSchedule = record.actions.some(a => a.kind === "schedule");
  const aKey = activeCacheKey(record.orgId, record.memberId, record.channel, record.conversationKey);

  const prevRow = await database.query.chatStateCache.findFirst({
    where: { keyPrefix: NEXT_STEP_ACTIVE_PREFIX, cacheKey: aKey, expiresAt: { gt: now } },
    columns: { value: true },
  });
  let prevOffered = false;
  let prevToken: string | null = null;
  if (prevRow) {
    try {
      const parsed = JSON.parse(prevRow.value) as ActivePointer;
      prevOffered = parsed.offeredSchedule === true;
      prevToken = parsed.token;
    } catch { /* ignore malformed pointer */ }
  }
  const keepOpen = record.channel === "slack" && record.auth.attributes.slackPrompt === "true";
  if (prevToken && prevToken !== record.token && !keepOpen) {
    await database.execute(sql`
      UPDATE chat_state_cache
      SET value = (value::jsonb || '{"status":"retired"}'::jsonb)::text, updated_at = now()
      WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
        AND cache_key = ${actionCacheKey(record.orgId, record.memberId, prevToken)}
        AND value::jsonb ->> 'status' = 'open'
    `);
  }

  await database.insert(chatStateCache).values({
    keyPrefix: NEXT_STEP_ACTION_PREFIX,
    cacheKey: actionCacheKey(record.orgId, record.memberId, record.token),
    value: JSON.stringify(full),
    expiresAt,
  }).onConflictDoUpdate({
    target: [chatStateCache.keyPrefix, chatStateCache.cacheKey],
    set: { value: JSON.stringify(full), expiresAt, updatedAt: now },
  });

  const pointer: ActivePointer = {
    token: record.token,
    replyId: record.replyId,
    offeredSchedule: prevOffered || hasSchedule,
    ...(record.messageRef ? { messageRef: record.messageRef } : {}),
  };
  await database.insert(chatStateCache).values({
    keyPrefix: NEXT_STEP_ACTIVE_PREFIX,
    cacheKey: aKey,
    value: JSON.stringify(pointer),
    expiresAt,
  }).onConflictDoUpdate({
    target: [chatStateCache.keyPrefix, chatStateCache.cacheKey],
    set: { value: JSON.stringify(pointer), expiresAt, updatedAt: now },
  });

  return full;
}

/** Attach the posted Slack or Teams message reference after posting the button message. */
export async function attachNextStepMessageRef(
  orgId: string, memberId: string, channel: NextStepChannel, conversationKey: string, token: string, messageRef: NextStepMessageRef,
  database: Database = db,
): Promise<void> {
  const patch = JSON.stringify({ messageRef });
  await database.execute(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || ${patch}::jsonb)::text, updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
  `);
  await database.execute(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || ${patch}::jsonb)::text, updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
      AND cache_key = ${activeCacheKey(orgId, memberId, channel, conversationKey)}
      AND value::jsonb ->> 'token' = ${token}
  `);
}

/**
 * Atomically mark an open action set as shown the first time it is actually rendered to the member.
 * Returns the updated record ONLY on the first call for this token; subsequent calls (e.g. reload or another tab) return `null`.
 */
export async function markNextStepActionsShown(
  orgId: string, memberId: string, channel: NextStepChannel, conversationKey: string, token: string, now = new Date(), database: Database = db,
): Promise<StoredNextStepActionSet | null> {
  const rows = await database.execute<{ value: string }>(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || '{"shownTracked":true}'::jsonb)::text, updated_at = ${now}
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
      AND expires_at > ${now}
      AND value::jsonb ->> 'status' = 'open'
      AND value::jsonb ->> 'channel' = ${channel}
      AND value::jsonb ->> 'conversationKey' = ${conversationKey}
      AND coalesce((value::jsonb ->> 'shownTracked')::boolean, false) = false
    RETURNING value
  `, "objects");
  if (!rows[0]) return null;
  try {
    return JSON.parse(rows[0].value) as StoredNextStepActionSet;
  } catch {
    return null;
  }
}

/** Read one stored action set by orgId + memberId + token (null when missing or expired). */
export async function readNextStepActionSet(
  orgId: string, memberId: string, token: string, now = new Date(), database: Database = db,
): Promise<StoredNextStepActionSet | null> {
  const row = await database.query.chatStateCache.findFirst({
    where: { keyPrefix: NEXT_STEP_ACTION_PREFIX, cacheKey: actionCacheKey(orgId, memberId, token), expiresAt: { gt: now } },
    columns: { value: true },
  });
  if (!row) return null;
  try {
    return JSON.parse(row.value) as StoredNextStepActionSet;
  } catch {
    return null;
  }
}

/** Read one stored action set by orgId + token (for Slack/Teams clicks where clicker may not be requester). */
export async function findNextStepActionSetByToken(
  orgId: string, token: string, now = new Date(), database: Database = db,
): Promise<StoredNextStepActionSet | null> {
  const rows = await database.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND starts_with(cache_key, ${orgId + ":"})
      AND right(cache_key, ${token.length + 1}) = ${":" + token}
      AND expires_at > ${now}
    LIMIT 1
  `, "objects");
  const row = rows[0];
  if (!row) return null;
  try {
    return JSON.parse(row.value) as StoredNextStepActionSet;
  } catch {
    return null;
  }
}

/** Read the active action set for a conversation (used by web chat on page load/refresh). */
export async function readActiveNextStepActionSet(
  orgId: string, memberId: string, channel: NextStepChannel, conversationKey: string, now = new Date(), database: Database = db,
): Promise<StoredNextStepActionSet | null> {
  const ptr = await database.query.chatStateCache.findFirst({
    where: { keyPrefix: NEXT_STEP_ACTIVE_PREFIX, cacheKey: activeCacheKey(orgId, memberId, channel, conversationKey), expiresAt: { gt: now } },
    columns: { value: true },
  });
  if (!ptr) return null;
  let token: string | null = null;
  try {
    token = (JSON.parse(ptr.value) as ActivePointer).token;
  } catch {
    return null;
  }
  if (!token) return null;
  return readNextStepActionSet(orgId, memberId, token, now, database);
}

type SlackPromptSet = Pick<StoredNextStepActionSet, "orgId" | "memberId" | "token">;

// Store claims in the original seven-day row. Old rows have no claims, and deleting or retiring
// the set also invalidates every click without a second cache entry or a separate expiry policy.
export async function claimSlackPrompt(
  set: SlackPromptSet, actor: string, index: number, database: Database = db,
): Promise<string | null> {
  if (!Number.isSafeInteger(index) || index < 0) return null;
  const claim = randomUUID();
  const key = actor + ":" + index;
  const patch = JSON.stringify({ [key]: claim });
  const rows = await database.execute(sql`
    UPDATE chat_state_cache
    SET value = jsonb_set(value::jsonb, '{slackClaims}',
          COALESCE(value::jsonb -> 'slackClaims', '{}'::jsonb) || ${patch}::jsonb)::text,
        updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(set.orgId, set.memberId, set.token)} AND expires_at > now()
      AND value::jsonb ->> 'channel' = 'slack' AND value::jsonb ->> 'status' = 'open'
      AND value::jsonb -> 'actions' -> ${index}::integer ->> 'kind' = 'prompt'
      AND value::jsonb -> 'slackClaims' ->> ${key}::text IS NULL
    RETURNING cache_key
  `, "objects");
  return rows.length ? claim : null;
}

export async function releaseSlackPrompt(
  set: SlackPromptSet, actor: string, index: number, claim: string, database: Database = db,
): Promise<boolean> {
  const key = actor + ":" + index;
  const rows = await database.execute(sql`
    UPDATE chat_state_cache
    SET value = jsonb_set(value::jsonb, '{slackClaims}', (value::jsonb -> 'slackClaims') - ${key}::text)::text,
        updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(set.orgId, set.memberId, set.token)}
      AND value::jsonb -> 'slackClaims' ->> ${key}::text = ${claim}
    RETURNING cache_key
  `, "objects");
  return rows.length > 0;
}

/** A typed message closes all of its author's open sets in this thread, not a colleague's. */
export async function retireSlackPromptSets(
  orgId: string, memberId: string, conversationKey: string, database: Database = db,
): Promise<StoredNextStepActionSet[]> {
  const pointer = activeCacheKey(orgId, memberId, "slack", conversationKey);
  const active = await database.query.chatStateCache.findFirst({
    where: { keyPrefix: NEXT_STEP_ACTIVE_PREFIX, cacheKey: pointer, expiresAt: { gt: new Date() } },
    columns: { cacheKey: true },
  });
  if (!active) return [];
  const rows = await database.execute<{ value: string }>(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || '{"status":"retired"}'::jsonb)::text, updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX} AND expires_at > now()
      AND starts_with(cache_key, ${orgId + ":" + memberId + ":"})
      AND value::jsonb ->> 'channel' = 'slack' AND value::jsonb ->> 'status' = 'open'
      AND value::jsonb ->> 'conversationKey' = ${conversationKey}
    RETURNING value
  `, "objects");
  return rows.map(row => JSON.parse(row.value) as StoredNextStepActionSet);
}

/**
 * Atomically claim an open action set for one specific button click.
 * Only the first concurrent click wins; retries, double-clicks, or another tab get `null`.
 */
export async function claimNextStepAction(
  orgId: string, memberId: string, token: string, actionIndex: number, now = new Date(), database: Database = db,
  clickedClient?: "web" | "app",
): Promise<{ record: StoredNextStepActionSet; action: NextStepAction; claimId: string } | null> {
  const claimId = randomUUID();
  const patch = JSON.stringify({
    status: "claimed",
    claimId,
    chosenIndex: actionIndex,
    ...(clickedClient ? { clickedClient } : {}),
  });
  const rows = await database.execute<{ value: string }>(sql`
    UPDATE chat_state_cache
    SET value = (
      value::jsonb ||
      ${patch}::jsonb
    )::text,
    updated_at = ${now}
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
      AND expires_at > ${now}
      AND value::jsonb ->> 'status' = 'open'
      AND ${actionIndex} >= 0
      AND ${actionIndex} < jsonb_array_length(value::jsonb -> 'actions')
    RETURNING value
  `, "objects");
  const row = rows[0];
  if (!row) return null;
  const parsed = JSON.parse(row.value) as StoredNextStepActionSet;
  const action = parsed.actions[actionIndex];
  if (!action) return null;
  if (action.kind === "schedule") {
    parsed.scheduleState = { status: "setting" };
    await database.execute(sql`
      UPDATE chat_state_cache
      SET value = (value::jsonb || ${JSON.stringify({ scheduleState: parsed.scheduleState })}::jsonb)::text, updated_at = ${now}
      WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
        AND cache_key = ${actionCacheKey(orgId, memberId, token)}
        AND value::jsonb ->> 'claimId' = ${claimId}
    `);
    // Member acted on the schedule button, so do not suppress future schedule buttons in this conversation.
    await database.execute(sql`
      UPDATE chat_state_cache
      SET value = jsonb_set(value::jsonb, '{offeredSchedule}', 'false'::jsonb)::text, updated_at = ${now}
      WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
        AND cache_key = ${activeCacheKey(orgId, memberId, parsed.channel, parsed.conversationKey)}
    `);
  }
  return { record: parsed, action, claimId };
}

/** Release a claimed action set back to `open` when dispatching to Eve failed before delivery. */
export async function releaseNextStepAction(
  orgId: string, memberId: string, token: string, claimId: string, database: Database = db,
): Promise<boolean> {
  const rows = await database.execute<{ value: string }>(sql`
    UPDATE chat_state_cache
    SET value = ((value::jsonb - 'claimId' - 'chosenIndex' - 'clickedClient' - 'scheduleState') || '{"status":"open"}'::jsonb)::text,
        updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
      AND value::jsonb ->> 'status' = 'claimed'
      AND value::jsonb ->> 'claimId' = ${claimId}
    RETURNING value
  `, "objects");
  if (!rows.length) return false;
  try {
    const parsed = JSON.parse(rows[0]!.value) as StoredNextStepActionSet;
    if (parsed.actions.some(a => a.kind === "schedule")) {
      await database.execute(sql`
        UPDATE chat_state_cache
        SET value = jsonb_set(value::jsonb, '{offeredSchedule}', 'true'::jsonb)::text, updated_at = now()
        WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
          AND cache_key = ${activeCacheKey(orgId, memberId, parsed.channel, parsed.conversationKey)}
      `);
    }
  } catch { /* ignore */ }
  return true;
}

/** Mark an action set as retired (e.g., session gone or expired). */
export async function retireNextStepActionByToken(
  orgId: string, memberId: string, token: string, database: Database = db,
): Promise<void> {
  await database.execute(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || '{"status":"retired"}'::jsonb)::text, updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
  `);
}

/**
 * Retire the active open action set for a conversation (called when the requester sends a new message).
 * Preserves `offeredSchedule` on the conversation pointer so Waka doesn't nag again.
 * Returns the retired action set (including `messageRef`) if an open set existed.
 */
export async function retireActiveNextStepActions(
  orgId: string, memberId: string, channel: NextStepChannel, conversationKey: string, now = new Date(), database: Database = db,
): Promise<StoredNextStepActionSet | null> {
  const aKey = activeCacheKey(orgId, memberId, channel, conversationKey);
  const ptr = await database.query.chatStateCache.findFirst({
    where: { keyPrefix: NEXT_STEP_ACTIVE_PREFIX, cacheKey: aKey, expiresAt: { gt: now } },
    columns: { value: true },
  });
  if (!ptr) return null;
  let parsed: ActivePointer;
  try {
    parsed = JSON.parse(ptr.value) as ActivePointer;
  } catch {
    return null;
  }
  if (!parsed.token) return null;
  const rows = await database.execute<{ value: string }>(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || '{"status":"retired"}'::jsonb)::text, updated_at = ${now}
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, parsed.token)}
      AND (
        value::jsonb ->> 'status' = 'open'
        OR (
          value::jsonb ->> 'channel' = 'web'
          AND value::jsonb ->> 'status' = 'claimed'
          AND value::jsonb -> 'scheduleState' ->> 'status' IN ('scheduled', 'denied', 'failed')
        )
      )
    RETURNING value
  `, "objects");
  if (!rows.length) return null;
  const nextPtr: ActivePointer = { token: null, replyId: null, offeredSchedule: parsed.offeredSchedule };
  await database.execute(sql`
    UPDATE chat_state_cache
    SET value = ${JSON.stringify(nextPtr)}, updated_at = ${now}
    WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX} AND cache_key = ${aKey} AND value::jsonb ->> 'token' = ${parsed.token}
  `);
  return JSON.parse(rows[0]!.value) as StoredNextStepActionSet;
}

/** Update the schedule status (and optionally `createdTaskId`) on a claimed action set. */
export async function updateNextStepScheduleState(
  orgId: string, memberId: string, token: string, scheduleState: NextStepScheduleState,
  options?: { createdTaskId?: string; onlyIfNotScheduled?: boolean; onlyIfNotSettled?: boolean },
  database: Database = db,
): Promise<StoredNextStepActionSet | null> {
  const patch = {
    scheduleState,
    ...(options?.createdTaskId ? { createdTaskId: options.createdTaskId } : {}),
  };
  const guard = options?.onlyIfNotSettled
    ? sql`AND coalesce(value::jsonb -> 'scheduleState' ->> 'status', '') NOT IN ('scheduled', 'denied')`
    : options?.onlyIfNotScheduled
      ? sql`AND coalesce(value::jsonb -> 'scheduleState' ->> 'status', '') <> 'scheduled'`
      : sql``;
  const rows = await database.execute<{ value: string }>(sql`
    UPDATE chat_state_cache
    SET value = (value::jsonb || ${JSON.stringify(patch)}::jsonb)::text, updated_at = now()
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
      ${guard}
    RETURNING value
  `, "objects");
  return rows[0] ? (JSON.parse(rows[0].value) as StoredNextStepActionSet) : null;
}

/** Lock and read an action set inside an existing DB transaction (used by `schedule_task` for idempotent dedup). */
export async function lockNextStepActionInTx(
  tx: Database, orgId: string, memberId: string, token: string,
): Promise<StoredNextStepActionSet | null> {
  const rows = await tx.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND cache_key = ${actionCacheKey(orgId, memberId, token)}
    FOR UPDATE
  `, "objects");
  if (!rows[0]) return null;
  try {
    return JSON.parse(rows[0].value) as StoredNextStepActionSet;
  } catch {
    return null;
  }
}

/** Daily expiry cleanup for both next-step action tables in `chat_state_cache`. */
export async function pruneExpiredNextStepActions(now = new Date(), database: Database = db): Promise<number> {
  const removed = await database.delete(chatStateCache).where(and(
    inArray(chatStateCache.keyPrefix, [NEXT_STEP_ACTION_PREFIX, NEXT_STEP_ACTIVE_PREFIX]),
    lte(chatStateCache.expiresAt, now),
  ));
  return removed.rowCount ?? 0;
}

/** Delete all next-step action rows belonging to a member (account/member deletion). */
export async function deleteNextStepActionsForMember(memberId: string, database: Database = db): Promise<void> {
  await database.execute(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix IN (${NEXT_STEP_ACTION_PREFIX}, ${NEXT_STEP_ACTIVE_PREFIX})
      AND split_part(cache_key, ':', 2) = ${memberId}
  `);
}

/** Delete all next-step action rows belonging to an organization (team deletion). */
export async function deleteNextStepActionsForOrg(orgId: string, database: Database = db): Promise<void> {
  await database.execute(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix IN (${NEXT_STEP_ACTION_PREFIX}, ${NEXT_STEP_ACTIVE_PREFIX})
      AND starts_with(cache_key, ${orgId + ":"})
  `);
}

/** Delete next-step action rows for one web job conversation, or for all job conversations of a member (leaving main chat). */
export async function deleteNextStepActionsForWebJobs(
  memberId: string, jobId?: string, database: Database = db,
): Promise<void> {
  if (jobId) {
    const thread = `web:${memberId}:${jobId}`;
    await database.execute(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
        AND split_part(cache_key, ':', 2) = ${memberId}
        AND split_part(cache_key, ':', 3) = 'web'
        AND right(cache_key, ${thread.length + 1}) = ${":" + thread}
    `);
    await database.execute(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
        AND split_part(cache_key, ':', 2) = ${memberId}
        AND CASE WHEN key_prefix = ${NEXT_STEP_ACTION_PREFIX} THEN value::jsonb ->> 'conversationKey' END = ${thread}
    `);
  } else {
    const prefix = `web:${memberId}:`;
    const main = `web:${memberId}:chat`;
    await database.execute(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
        AND split_part(cache_key, ':', 2) = ${memberId}
        AND split_part(cache_key, ':', 3) = 'web'
        AND right(cache_key, ${main.length + 1}) <> ${":" + main}
        AND cache_key LIKE ${"%:web:" + prefix + "%"}
    `);
    await database.execute(sql`
      DELETE FROM chat_state_cache
      WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
        AND split_part(cache_key, ':', 2) = ${memberId}
        AND CASE WHEN key_prefix = ${NEXT_STEP_ACTION_PREFIX} THEN value::jsonb ->> 'channel' END = 'web'
        AND CASE WHEN key_prefix = ${NEXT_STEP_ACTION_PREFIX} THEN value::jsonb ->> 'conversationKey' END <> ${main}
        AND CASE WHEN key_prefix = ${NEXT_STEP_ACTION_PREFIX} THEN starts_with(coalesce(value::jsonb ->> 'conversationKey', ''), ${prefix}) END
    `);
  }
}

/** Delete all Slack next-step action rows for a disconnected Slack workspace. */
export async function deleteNextStepActionsForSlackOrg(orgId: string, database: Database = db): Promise<void> {
  await database.execute(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
      AND starts_with(cache_key, ${orgId + ":"})
      AND split_part(cache_key, ':', 3) = 'slack'
  `);
  await database.execute(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND starts_with(cache_key, ${orgId + ":"})
      AND CASE WHEN key_prefix = ${NEXT_STEP_ACTION_PREFIX} THEN value::jsonb ->> 'channel' END = 'slack'
  `);
}

/** Delete all Teams next-step action rows for a disconnected Teams tenant. */
export async function deleteNextStepActionsForTeamsOrg(orgId: string, database: Database = db): Promise<void> {
  await database.execute(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${NEXT_STEP_ACTIVE_PREFIX}
      AND starts_with(cache_key, ${orgId + ":"})
      AND split_part(cache_key, ':', 3) = 'teams'
  `);
  await database.execute(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${NEXT_STEP_ACTION_PREFIX}
      AND starts_with(cache_key, ${orgId + ":"})
      AND CASE WHEN key_prefix = ${NEXT_STEP_ACTION_PREFIX} THEN value::jsonb ->> 'channel' END = 'teams'
  `);
}
