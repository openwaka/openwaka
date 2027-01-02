import { selectedIndices } from "@waka/protocol/batch-selection";
import { db, writeTaskSessionState, type Database, type ConnectionAccount } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";
import type { Locale } from "./locale";

/** A step that a scheduled run asks its creator about: the task the card was made from, and what "Always for this task" would approve. `review`: everything it sends, when the card shows only the beginning. */
export type AskedStep = { digest: string; locale: Locale; always?: { fixed: Record<string, unknown>; variable: string[] }; review?: string };
export type ActionPin = { grant: string; connectionId: string; actionId: string; rawId: string; canAlwaysApprove: boolean; asked?: AskedStep };

/** Changes reviewed through `agent/lib/reviewed-change.ts`, with the tool that asks for each. */
export const REVIEWED_CHANGES = {
  goal: "goal-target",
  organization__save_memory: "goal-memory-target",
  organization__remove_memory: "goal-memory-target",
  reply_to_slack_goal_message: "goal-slack-reply-target",
  create_event_trigger: "app-trigger-target",
  manage_event_trigger: "event-destination-target",
  connector_manage_account: "connector-account-target",
  integration_manage: "service-permissions-target",
  browser_open: "browser-step-target",
  browser_click: "browser-step-target",
  browser_fill: "browser-step-target",
  browser_select: "browser-step-target",
  browser_press: "browser-step-target",
  manage_doc: "doc-change-target",
  publish_doc: "doc-data-target",
  publish_site: "site-publish-target",
  site_preview: "site-preview-target",
  site_data: "site-data-target",
  site_domain: "site-domain-target",
  run_scheduled_task: "task-run-target",
  schedule_task: "task-actions-target",
  update_scheduled_task: "task-actions-target",
  workspace_settings: "workspace-settings-target",
  update_slack_channel_settings: "slack-channel-settings-target",
  update_workspace_instructions: "workspace-instructions-target",
  ads_execute: "ads-execute-target",
  ads_disconnect: "ads-disconnect-target",
  social_execute: "social-execute-target",
  social_disconnect: "social-disconnect-target",
  asaas_execute: "asaas-execute-target",
} as const;
export type ReviewedChange = typeof REVIEWED_CHANGES[keyof typeof REVIEWED_CHANGES];

const CONNECTOR_PINS = ["connector-permissions-target", "connector-disconnect-target", "connector-batch-target", "connector-action-target"] as const;
type ConnectorPin = ReviewedChange | typeof CONNECTOR_PINS[number];

/** A reconnect can replace the grant without changing the local row or its display name. */
export function connectorGrant({ id, connectedAccountId, providerConfigId, subjectId, label, scope }: Pick<ConnectionAccount, "id" | "connectedAccountId" | "providerConfigId" | "subjectId" | "label" | "scope">) {
  return JSON.stringify({ id, connectedAccountId, providerConfigId, subjectId, label, scope });
}

function targetKey(orgId: string, userId: string, callId: string): string {
  return createHash("sha256").update(JSON.stringify([orgId, userId, callId])).digest("hex");
}

/** Eve may repeat a request on approval. Reuse the page the requester actually saw. */
export async function pinnedAppTrigger(orgId: string, userId: string, callId: string) {
  const row = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: "app-trigger-target", cacheKey: targetKey(orgId, userId, callId) }, columns: { value: true },
  });
  return row?.value.replace(/^approved:/, "");
}

/** A resumed plugin review still refers to the revision shown on the first card. */
export async function pinnedWorkspaceChange(orgId: string, userId: string, callId: string) {
  const row = await db.query.chatStateCache.findFirst({
    where: { keyPrefix: "workspace-settings-target", cacheKey: targetKey(orgId, userId, callId) }, columns: { value: true },
  });
  return row?.value.replace(/^approved:/, "");
}

/** Pin the exact target of a connector approval (write-once per callId). */
export async function rememberConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string, target: string,
  session?: { id: string; auth: { current?: { attributes: Record<string, unknown> } | null } }): Promise<void> {
  // Pins live as long as their native interactions. The call-settled hook clears withdrawals.
  const write = (tx: Database) => tx.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value)
    VALUES (${prefix}, ${targetKey(orgId, userId, callId)}, ${target})
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
  `);
  if (!session) await write(db);
  else if (!await writeTaskSessionState(session.auth.current?.attributes.webThreadId, session.id, write)) {
    throw new Error("The discussion is no longer available.");
  }
}

/** A digest of everything pinned for one open request, to tell whether a repeated request still means the same. */
export async function pinnedDigest(orgId: string, userId: string, sessionId: string, callId: string) {
  const prefixes = [...new Set([...Object.values(REVIEWED_CHANGES), ...CONNECTOR_PINS])];
  const pins = await db.execute<{ prefix: string; value: string }>(sql`
    SELECT key_prefix AS prefix, value FROM chat_state_cache
    WHERE key_prefix IN (${sql.join(prefixes.map(prefix => sql`${prefix}`), sql`, `)})
      AND cache_key = ${targetKey(orgId, userId, JSON.stringify([sessionId, callId]))}
      AND (expires_at IS NULL OR expires_at > now())
    ORDER BY key_prefix
  `, "objects");
  return createHash("sha256").update(JSON.stringify(pins.map(({ prefix, value }) => [prefix, value]))).digest("hex");
}

const ROOM_SIGN_IN = "connector-room-sign-in";
const ROOM_SIGN_IN_DAYS = 30;

/** The person connected this account from a room's sign-in link, whose page said that everyone there sees the results. */
export async function rememberRoomSignIn(orgId: string, userId: string, sessionId: string, grant: string): Promise<void> {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${ROOM_SIGN_IN} AND expires_at <= now()`);
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${ROOM_SIGN_IN}, ${targetKey(orgId, userId, JSON.stringify([sessionId, grant]))}, 'signed-in', now() + make_interval(days => ${ROOM_SIGN_IN_DAYS}))
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET expires_at = excluded.expires_at
  `);
}

/** Whether reads with this account are already agreed to in this thread. When that cannot be told, the approval card asks. */
export async function signedInFromRoom(orgId: string, userId: string, sessionId: string, grant: string): Promise<boolean> {
  try {
    const rows = await db.execute(sql`
      SELECT 1 FROM chat_state_cache
      WHERE key_prefix = ${ROOM_SIGN_IN} AND cache_key = ${targetKey(orgId, userId, JSON.stringify([sessionId, grant]))} AND expires_at > now()
    `, "objects");
    return rows.length > 0;
  } catch {
    return false;
  }
}

/** Read only the validated selection count at settlement. Execution still owns the one-time claim. */
export async function approvedBatchCount(orgId: string, userId: string, sessionId: string, callId: string, rows: number) {
  const key = targetKey(orgId, userId, JSON.stringify([sessionId, callId]));
  const [pin] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = 'connector-batch-target' AND cache_key = ${key}
      AND (expires_at IS NULL OR expires_at > now())
  `, "objects");
  const [status, fingerprint, selection, extra] = pin?.value.split(":") ?? [];
  if (status !== "approved" || !fingerprint || extra !== undefined) return undefined;
  return selectedIndices(selection, rows)?.length || undefined;
}

/** Atomically claim the target pinned before the approval opened. */
export async function consumeConnectorTarget(prefix: ConnectorPin, orgId: string, userId: string, callId: string): Promise<string | null> {
  const rows = await db.execute<{ value: string | null }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${prefix} AND cache_key = ${targetKey(orgId, userId, callId)}
    RETURNING CASE WHEN expires_at IS NULL OR expires_at > now() THEN value END AS value
  `, "objects");
  return rows[0]?.value ?? null;
}

/**
 * A long review goes out as messages before its card. Until each has a receipt, the pin says how far that got and nobody can
 * approve it: not started, being sent since a time, or given up.
 */
const HELD = "^(details|sending:[0-9]+|failed):";
export const heldForDetails = (target: string) => "details:" + target;
/** No function runs longer, so whoever started before that is gone. */
const SENDING_MS = 15 * 60_000;

type Call = [orgId: string, userId: string, sessionId: string, callId: string];
const detailsPin = ([orgId, userId, sessionId, callId]: Call) => sql`key_prefix IN ('connector-action-target', 'connector-batch-target')
  AND cache_key = ${targetKey(orgId, userId, JSON.stringify([sessionId, callId]))}`;

/**
 * "send" once, for whoever then sends the messages, "shown" after all of them arrived, "answered" after the approval, and
 * "failed" when they never will. Undefined while someone else is sending them, and once the request is declined.
 */
export async function claimDetails(...call: Call) {
  return db.transaction(async tx => {
    const [pin] = await tx.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache WHERE ${detailsPin(call)} FOR UPDATE`, "objects");
    if (!pin) return;
    if (pin.value.startsWith("approved:")) return "answered";
    const [held, state] = new RegExp(HELD).exec(pin.value) ?? [];
    if (!held || !state) return "shown";
    if (state.startsWith("sending:") && Number(state.slice("sending:".length)) > Date.now() - SENDING_MS) return;
    const claim = state === "details" ? "send" : "failed";
    await tx.execute(sql`UPDATE chat_state_cache SET value = ${(claim === "send" ? `sending:${Date.now()}:` : "failed:") + pin.value.slice(held.length)}
      WHERE ${detailsPin(call)}`);
    return claim;
  });
}

/** The person has the whole review in the chat, so the call can be approved. */
export async function confirmDetails(...call: Call) {
  const rows = await db.execute(sql`
    UPDATE chat_state_cache SET value = regexp_replace(value, ${HELD}, '')
    WHERE ${detailsPin(call)} AND value ~ ${HELD} AND value NOT LIKE 'failed:%'
    RETURNING 1
  `, "objects");
  return rows.length === 1;
}

/** The person never got all of it, so the call can no longer be approved. */
export async function failDetails(...call: Call) {
  await db.execute(sql`
    UPDATE chat_state_cache SET value = 'failed:' || regexp_replace(value, ${HELD}, '')
    WHERE ${detailsPin(call)} AND value NOT LIKE 'approved:%'
  `);
}

/** The request is declined, so nothing is left to send or to approve. */
export async function dropDetails(...call: Call) {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE ${detailsPin(call)} AND value NOT LIKE 'approved:%'`);
}

/** Eve can recheck request policy on resume. Only a real response marks the pinned target as executable. */
export async function approveConnectorTarget(
  prefix: ConnectorPin, orgId: string, userId: string, callId: string,
  options?: { selection: string } | { alwaysApprove: true; tx: Database },
): Promise<boolean> {
  const always = options && "alwaysApprove" in options;
  const suffix = options && "selection" in options ? ":" + options.selection : "";
  const rows = await (always ? options.tx : db).execute<{ value: string }>(sql`
    UPDATE chat_state_cache SET value = ${always ? "approved:always:" : "approved:"} || value || ${suffix}
    WHERE key_prefix = ${prefix} AND cache_key = ${targetKey(orgId, userId, callId)}
      AND (expires_at IS NULL OR expires_at > now()) AND value NOT LIKE 'approved:%' AND value !~ ${HELD}
    RETURNING value
  `, "objects");
  return rows.length === 1;
}

export async function pendingActionPin(tx: Database, orgId: string, userId: string, callId: string) {
  const [pin] = await tx.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = 'connector-action-target' AND cache_key = ${targetKey(orgId, userId, callId)}
      AND (expires_at IS NULL OR expires_at > now()) AND value NOT LIKE 'approved:%' AND value !~ ${HELD}
    FOR UPDATE
  `, "objects");
  return pin ? JSON.parse(pin.value) as ActionPin : null;
}

export async function approvedAlways(orgId: string, userId: string, sessionId: string, callId: string) {
  const [row] = await db.execute(sql`
    SELECT 1 FROM chat_state_cache
    WHERE key_prefix = 'connector-action-target'
      AND cache_key = ${targetKey(orgId, userId, JSON.stringify([sessionId, callId]))}
      AND value LIKE 'approved:always:%' AND (expires_at IS NULL OR expires_at > now())
  `, "objects");
  return Boolean(row);
}
