import { randomUUID } from "node:crypto";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import type { ChannelEventContext } from "eve/channels";
import { callSlackApi, type SlackChannelState, type SlackEventContext } from "eve/channels/slack";
import { calls, showsActivity, type CallRequestedData } from "eve/events";

import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience, teamAudience } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { verificationApi } from "./slack-channel-meta";
import { SLACK_ACTIVE_PREFIX, SLACK_PROGRESS_PREFIX } from "./slack-thread-cache";
import { progressLabels, toolProgressKey } from "./tool-progress";
import { readTurnLimits } from "./turn-limits";
import { record, type MemberAuth } from "./tool-support";

type Step = keyof typeof progressLabels;
type Progress = { key: string; turnId: string; due: number; next: number; limited?: boolean; step?: Step };
type State = SlackChannelState & { wakaProgress?: Progress };
type Context = ChannelEventContext<SlackEventContext>;
type Pending = { timer?: NodeJS.Timeout; writing?: Promise<void>; step: Step; stopped?: boolean };
const pending = new Map<string, Pending>();
const UPDATE_MS = 3_000;

export function startSlackProgress(ctx: Context, turnId: string, key: string | undefined, started: number) {
  const state = ctx.channel.state as State;
  const auth = ctx.session.auth.current;
  const attrs = auth?.attributes;
  if (!key || !ctx.channel.slack.threadTs || ctx.session.schedule || auth?.principalType !== "user" ||
      !attrs || attrs.slackFollow === "true" || attrs.eventRunId || attrs.scheduledSegmentId || attrs.scheduledOccurrenceId) return;
  // The first visible call arms the timer after postOpening. Measure the delay from turn start.
  state.wakaProgress = { key, turnId, due: started + 10_000, next: 0 };
}

// Keep only the fixed label key in Eve's serialized channel state. A quiet tool may emit no events for minutes.
export function refreshSlackProgress(ctx: Context, turnId: string, requested?: CallRequestedData) {
  const progress = (ctx.channel.state as State).wakaProgress;
  if (!progress || progress.turnId !== turnId) return;
  if (requested) {
    if ("callId" in requested.owner || !showsActivity(requested.capability)) return;
    progress.step = toolProgressKey(requested.capability, requested.input);
  } else {
    if (!progress.step) return;
    const active = calls(ctx.view, { turnId }).findLast(item =>
      !item.parentCallId && showsActivity(item) && (item.state === "running" || item.state === "requested"));
    progress.step = active ? toolProgressKey(active, active.input) : "thinking";
  }
  const { key, step } = progress;
  const previous = pending.get(key);
  if (progress.limited) return;
  if (previous) {
    previous.step = step;
    return;
  }
  const task: Pending = { step };
  pending.set(key, task);
  const auth = { current: ctx.session.auth.current };
  const write = () => {
    const sent = task.step;
    task.writing = writeProgress(progress, auth, task).catch(() => console.warn("Slack progress unavailable")).finally(() => {
      if (task.stopped) return;
      if (sent !== task.step && !progress.limited) task.timer = setTimeout(write, UPDATE_MS).unref();
      else pending.delete(key);
    });
    return task.writing;
  };
  const delay = Math.max(progress.due, progress.next) - Date.now();
  if (delay > 0) task.timer = setTimeout(write, delay).unref();
  else ctx.waitUntil(write());
}

// Bypass final-reply retry, history and delivery accounting. Eve's default card writer retries ambiguous
// posts and starts another card for a later batch of tasks. Returning null there cannot delete a card.
function request(botToken: string, operation: string, body: Record<string, unknown>) {
  return callSlackApi({ botToken, operation, body, api: verificationApi(AbortSignal.timeout(2_000)) });
}

async function writeProgress(progress: Progress, auth: MemberAuth, task: Pending) {
  const { key } = progress;
  const attrs = auth.current?.attributes;
  if (typeof attrs?.userId !== "string" || typeof attrs.slackTeamId !== "string") return;
  const [installation, channel, threadTs] = key.split(":");
  const connection = await slackConnectionForTeam(attrs.slackTeamId, true);
  if (connection?.id !== installation || task.stopped) return;
  const room = await chatAudience(auth);
  if (task.stopped) return;
  if (!teamAudience(room.audience) || !room.teamAllowed) {
    await cleanSlackProgress(key);
    return;
  }
  const locale = await memberLocale(attrs.userId);
  if (task.stopped) return;
  const text = progressLabels[task.step][locale];
  progress.next = Date.now() + UPDATE_MS;
  const id = "waka_progress_" + randomUUID();
  // A crash can lose the response after Slack accepted the post. Reserve the block ID first so
  // recovery can find that exact message. An unknown post is never sent again.
  const [row] = await db.execute<{ value: string }>(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at, updated_at)
    SELECT ${SLACK_PROGRESS_PREFIX}, cache_key, ${JSON.stringify({ id })}, now() + interval '24 hours', ${new Date()}
    FROM chat_state_cache WHERE key_prefix = ${SLACK_ACTIVE_PREFIX} AND cache_key = ${key} AND expires_at > now()
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET updated_at = excluded.updated_at
    WHERE chat_state_cache.value::jsonb ? 'ts' AND chat_state_cache.updated_at <= excluded.updated_at - ${UPDATE_MS} * interval '1 millisecond'
    RETURNING value
  `, "objects");
  if (!row || task.stopped) return;
  const card = JSON.parse(row.value) as { id: string; ts?: string; text?: string };
  if (card.text === text) return;
  const blocks = [{ type: "task_card", block_id: card.id, task_id: card.id, title: text, status: "in_progress" }];
  const result = await request(connection.botToken, card.ts ? "chat.update" : "chat.postMessage", {
    channel, text, blocks, ...(card.ts ? { ts: card.ts } : { thread_ts: threadTs, reply_broadcast: false, unfurl_links: false, unfurl_media: false }),
  });
  if (result.error === "ratelimited") progress.limited = true;
  const ts = card.ts ?? result.ts;
  if (!result.ok || typeof ts !== "string" || !ts) {
    if (!card.ts && ["invalid_blocks", "channel_not_found", "missing_scope", "ratelimited"].includes(String(result.error))) {
      await db.execute(sql`UPDATE chat_state_cache SET value = '{}' WHERE key_prefix = ${SLACK_PROGRESS_PREFIX}
        AND cache_key = ${key} AND value = ${row.value}`);
    }
    return;
  }
  await db.execute(sql`UPDATE chat_state_cache SET value = ${JSON.stringify({ id: card.id, ts, text })}
    WHERE key_prefix = ${SLACK_PROGRESS_PREFIX} AND cache_key = ${key} AND value::jsonb->>'id' = ${card.id}`);
}

export async function stopSlackProgress(state: State, turnId?: string) {
  const progress = state.wakaProgress;
  if (!progress || (turnId && progress.turnId !== turnId)) return;
  delete state.wakaProgress;
  const task = pending.get(progress.key);
  if (task) {
    pending.delete(progress.key);
    task.stopped = true;
    clearTimeout(task.timer);
    await task.writing;
  }
  if (Date.now() >= progress.due || task?.writing) {
    await cleanSlackProgress(progress.key).catch(() => console.warn("Slack progress cleanup deferred"));
  } else if (!task && progress.step) {
    // A different instance armed the timer. Its late write must see a cleared card even while Stop stays active.
    await db.execute(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES (${SLACK_PROGRESS_PREFIX}, ${progress.key}, '{}', now() + interval '24 hours')
      ON CONFLICT (key_prefix, cache_key) DO NOTHING
    `).catch(() => console.warn("Could not suppress late Slack progress"));
  }
}

// The signed echo can arrive even when the process that posted the message lost Slack's response.
// Keep temporary cards out of conversation history and the seven-day follow window.
export function progressEcho(app: { id: string; botUserId: string }, raw: unknown) {
  const event = record(raw);
  if (event?.type !== "message" || typeof event.channel !== "string") return;
  const message = record(event.message) ?? record(event.previous_message) ?? event;
  const block = Array.isArray(message.blocks) ? record(message.blocks[0]) : null;
  if (message.user !== app.botUserId || block?.type !== "task_card" ||
      typeof block.block_id !== "string" || !block.block_id.startsWith("waka_progress_")) return;
  if (message !== event || typeof message.ts !== "string" || typeof message.thread_ts !== "string") return Promise.resolve();
  const prefix = app.id + ":" + event.channel + ":" + message.thread_ts + ":";
  return db.execute(sql`UPDATE chat_state_cache SET value = (value::jsonb || ${JSON.stringify({ ts: message.ts })}::jsonb)::text
    WHERE key_prefix = ${SLACK_PROGRESS_PREFIX} AND starts_with(cache_key, ${prefix})
      AND value::jsonb->>'id' = ${block.block_id} AND NOT value::jsonb ? 'ts'`);
}

// The reminder tick also sweeps interrupted turns and failed deletes. A cleared entry prevents a replay
// from posting again before the ordinary Slack cache prune. Never delete by text or thread position.
export async function cleanSlackProgress(key?: string) {
  const rows = await db.execute<{ cache_key: string; value: string; team: string; oldest: string }>(sql`
    SELECT p.cache_key, p.value, c."slackTeamId" AS team,
      extract(epoch from p.updated_at - interval '1 minute')::text AS oldest FROM chat_state_cache p
    JOIN slack_connection c ON c.id = split_part(p.cache_key, ':', 1)
    WHERE p.key_prefix = ${SLACK_PROGRESS_PREFIX} AND p.value <> '{}'
      AND ${key ? sql`p.cache_key = ${key}` : sql`p.updated_at < now() - interval '1 minute' AND (
        NOT EXISTS (SELECT 1 FROM chat_state_cache a WHERE a.key_prefix = ${SLACK_ACTIVE_PREFIX} AND a.cache_key = p.cache_key)
        OR p.updated_at < now() - ${(readTurnLimits().minutes || 25) + 5} * interval '1 minute')`}
    ORDER BY p.updated_at LIMIT 10
  `, "objects");
  for (const row of rows) {
    const [installation, channel, thread] = row.cache_key.split(":");
    const connection = await slackConnectionForTeam(row.team);
    if (connection?.id !== installation) continue;
    const card = JSON.parse(row.value) as { id: string; ts?: string };
    if (!card.ts) {
      const page = await request(connection.botToken, "conversations.replies", { channel, ts: thread, oldest: row.oldest, limit: 100 });
      if (!page.ok || !Array.isArray(page.messages)) continue;
      const message = page.messages.map(record).find(item => item?.user === connection.botUserId &&
        Array.isArray(item.blocks) && item.blocks.some(block => record(block)?.block_id === card.id));
      if (typeof message?.ts === "string") card.ts = message.ts;
      else if (key || page.has_more) continue; // Allow time for a late echo after a lost response.
    }
    if (card.ts) {
      const result = await request(connection.botToken, "chat.delete", { channel, ts: card.ts });
      if (!result.ok && result.error !== "message_not_found") continue;
    }
    await db.execute(sql`UPDATE chat_state_cache SET value = '{}' WHERE key_prefix = ${SLACK_PROGRESS_PREFIX}
      AND cache_key = ${row.cache_key} AND value = ${row.value}`);
  }
}
