import { randomUUID } from "node:crypto";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import type { ChannelEventContext } from "eve/channels";
import { callSlackApi, type SlackChannelState, type SlackEventContext } from "eve/channels/slack";
import { calls, openInteractions, showsActivity, type CallRequestedData } from "eve/events";

import { slackConnectionForTeam } from "../../lib/slack-connection";
import { chatAudience, teamAudience } from "./chat-audience";
import { memberLocale } from "./connector-sign-in";
import { verificationApi } from "./slack-channel-meta";
import { SLACK_ACTIVE_PREFIX, SLACK_PROGRESS_PREFIX, slackTsMs } from "./slack-thread-cache";
import { progressLabels, toolProgressKey } from "./tool-progress";
import { readTurnLimits } from "./turn-limits";
import { record, type MemberAuth } from "./tool-support";

type Step = keyof typeof progressLabels;
type Progress = {
  key: string; turnId: string; due: number; next: number; limited?: boolean; step?: Step;
  segment?: number; paused?: boolean;
};
type State = SlackChannelState & { wakaProgress?: Progress };
type Context = ChannelEventContext<SlackEventContext>;
type Pending = { timer?: NodeJS.Timeout; writing?: Promise<void>; step: Step; stopped?: boolean };
const pending = new Map<string, Pending>();
const UPDATE_MS = 3_000;
const DELAY_MS = 10_000;
const timerKey = (progress: Progress) => JSON.stringify([progress.key, progress.segment]);

export function startSlackProgress(ctx: Context, turnId: string, key: string | undefined, started: number) {
  const state = ctx.channel.state as State;
  const auth = ctx.session.auth.current;
  const attrs = auth?.attributes;
  if (!key || !ctx.channel.slack.threadTs || ctx.session.schedule || auth?.principalType !== "user" ||
      !attrs || attrs.eventRunId || attrs.scheduledSegmentId || attrs.scheduledOccurrenceId) return;
  if (attrs.slackFollow === "true") {
    // An unmentioned channel post starts its own thread. Only replies count time spent waiting in the queue.
    const ts = attrs.slackSearchTs;
    if (typeof ts !== "string" || ts === ctx.channel.slack.threadTs) return;
    started = slackTsMs(typeof attrs.slackEditedTs === "string" ? attrs.slackEditedTs : ts);
    if (!started) return;
  }
  // The first visible call arms the timer, even if the delay has already elapsed.
  state.wakaProgress = { key, turnId, due: started + DELAY_MS, next: 0 };
}

// Eve continues the same turn without another turn.started or a new request for the approved call.
export function resumeSlackProgress(ctx: Context, turnId: string) {
  const state = ctx.channel.state as State;
  const prior = state.wakaProgress;
  if (!prior?.paused || prior.turnId !== turnId || openInteractions(ctx.view).length) return;
  state.wakaProgress = {
    key: prior.key, turnId, segment: (prior.segment ?? 0) + 1, limited: prior.limited,
    due: Date.now() + DELAY_MS, next: 0,
  };
  refreshSlackProgress(ctx, turnId);
}

// Keep only the fixed label key in Eve's serialized channel state. A quiet tool may emit no events for minutes.
export function refreshSlackProgress(ctx: Context, turnId: string, requested?: CallRequestedData) {
  const progress = (ctx.channel.state as State).wakaProgress;
  if (!progress || progress.paused || progress.turnId !== turnId) return;
  if (requested) {
    if ("callId" in requested.owner || !showsActivity(requested.capability)) return;
    progress.step = toolProgressKey(requested.capability, requested.input);
  } else {
    const active = calls(ctx.view, { turnId }).findLast(item =>
      !item.parentCallId && showsActivity(item) && (item.state === "running" || item.state === "requested"));
    if (!active && !progress.step) return;
    progress.step = active ? toolProgressKey(active, active.input) : "thinking";
  }
  const key = timerKey(progress);
  const { step } = progress;
  const previous = pending.get(key);
  if (progress.limited) return;
  if (previous) {
    previous.step = step;
    return;
  }
  const task: Pending = { step };
  pending.set(key, task);
  const auth = { current: ctx.session.auth.current };
  // Eve freezes channel state after dispatch. Reserve the update window now and let the timer own its copy.
  const snapshot = { ...progress };
  const now = Date.now();
  const due = Math.max(now, progress.due, progress.next);
  progress.next = due + UPDATE_MS;
  const write = () => {
    const sent = task.step;
    task.writing = writeProgress(snapshot, auth, task).catch(() => console.warn("Slack progress unavailable")).finally(() => {
      if (task.stopped) return;
      if (snapshot.limited) {
        // Suppress further writes until settlement, with a fallback for abandoned turns.
        task.timer = setTimeout(() => pending.delete(key), (readTurnLimits().minutes || 25) * 60_000).unref();
      } else {
        // The database guard counts from the actual write, which can land later than planned.
        task.timer = setTimeout(() => {
          if (sent !== task.step) void write();
          else pending.delete(key);
        }, UPDATE_MS).unref();
      }
    });
    return task.writing;
  };
  if (due > now) task.timer = setTimeout(write, due - now).unref();
  else ctx.waitUntil(write());
}

// Bypass final-reply retry, history and delivery accounting. Eve's default card writer retries ambiguous
// posts and starts another card for a later batch of tasks. Returning null there cannot delete a card.
function request(botToken: string, operation: string, body: Record<string, unknown>) {
  return callSlackApi({ botToken, operation, body, api: verificationApi(AbortSignal.timeout(2_000)) });
}

// The initial segment has no number, including cards and cleared entries from older processes.
const storedSegment = sql`coalesce((chat_state_cache.value::jsonb->>'segment')::int, 0)`;

async function writeProgress(progress: Progress, auth: MemberAuth, task: Pending) {
  const { key, segment } = progress;
  const attrs = auth.current?.attributes;
  if (typeof attrs?.userId !== "string" || typeof attrs.slackTeamId !== "string") return;
  const [installation, channel, threadTs] = key.split(":");
  const connection = await slackConnectionForTeam(attrs.slackTeamId, true);
  if (connection?.id !== installation || task.stopped) return;
  const room = await chatAudience(auth);
  if (task.stopped) return;
  const internalChannel = !room.canvas && (room.audience === "public" || room.audience === "private");
  if (!room.teamAllowed || (attrs.slackFollow === "true" ? !internalChannel : !teamAudience(room.audience))) {
    await cleanSlackProgress(progress);
    return;
  }
  const locale = await memberLocale(attrs.userId);
  if (task.stopped) return;
  const text = progressLabels[task.step][locale];
  // Retry a failed pause deletion before replacing the old card. Never overwrite a live or uncertain post.
  if (segment && !progress.next) await cleanSlackProgress({ key, segment: segment - 1 });
  if (task.stopped) return;
  progress.next = Date.now() + UPDATE_MS;
  const id = "waka_progress_" + randomUUID();
  // A crash can lose the response after Slack accepted the post. Reserve the block ID first so
  // recovery can find that exact message. An unknown post is never sent again.
  const [row] = await db.execute<{ value: string }>(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at, updated_at)
    SELECT ${SLACK_PROGRESS_PREFIX}, cache_key, ${JSON.stringify({ id, segment })}, now() + interval '24 hours', ${new Date()}
    FROM chat_state_cache WHERE key_prefix = ${SLACK_ACTIVE_PREFIX} AND cache_key = ${key} AND expires_at > now()
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET updated_at = excluded.updated_at,
      value = CASE WHEN chat_state_cache.value::jsonb ? 'id' THEN chat_state_cache.value ELSE excluded.value END
    WHERE (${storedSegment} < ${segment ?? 0} AND NOT chat_state_cache.value::jsonb ? 'id')
       OR (${storedSegment} = ${segment ?? 0} AND chat_state_cache.value::jsonb ? 'ts'
           AND chat_state_cache.updated_at <= excluded.updated_at - ${UPDATE_MS} * interval '1 millisecond')
    RETURNING value
  `, "objects");
  if (!row) return;
  const card = JSON.parse(row.value) as { id: string; ts?: string; text?: string };
  const clearReservation = () => db.execute(sql`UPDATE chat_state_cache SET value = ${JSON.stringify({ segment })}
    WHERE key_prefix = ${SLACK_PROGRESS_PREFIX} AND cache_key = ${key} AND value = ${row.value}`);
  if (task.stopped) {
    // A pause during the INSERT can cancel a first post before it reaches Slack.
    if (!card.ts) await clearReservation();
    return;
  }
  if (card.text === text) return;
  const blocks = [{ type: "task_card", block_id: card.id, task_id: card.id, title: text, status: "in_progress" }];
  const result = await request(connection.botToken, card.ts ? "chat.update" : "chat.postMessage", {
    channel, text, blocks, ...(card.ts ? { ts: card.ts } : { thread_ts: threadTs, reply_broadcast: false, unfurl_links: false, unfurl_media: false }),
  });
  if (result.error === "ratelimited") progress.limited = true;
  const ts = card.ts ?? result.ts;
  if (!result.ok || typeof ts !== "string" || !ts) {
    if (!card.ts && ["invalid_blocks", "channel_not_found", "missing_scope", "ratelimited"].includes(String(result.error))) {
      await clearReservation();
    }
    return;
  }
  await db.execute(sql`UPDATE chat_state_cache SET value = ${JSON.stringify({ id: card.id, ts, text, segment })}
    WHERE key_prefix = ${SLACK_PROGRESS_PREFIX} AND cache_key = ${key} AND value::jsonb->>'id' = ${card.id}`);
}

export async function stopSlackProgress(state: State, turnId?: string, mode?: "pause") {
  const progress = state.wakaProgress;
  if (!progress || (turnId && progress.turnId !== turnId)) return;
  if (mode === "pause") state.wakaProgress = { ...progress, paused: true };
  else delete state.wakaProgress;
  if (progress.paused) return;
  const key = timerKey(progress);
  const task = pending.get(key);
  if (task) {
    pending.delete(key);
    task.stopped = true;
    clearTimeout(task.timer);
    await task.writing;
  }
  if (progress.step && (mode === "pause" || (!task && Date.now() < progress.due))) {
    // More than one instance can have a timer. A pause leaves Stop active, so fence off this segment.
    await db.execute(sql`
      INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
      VALUES (${SLACK_PROGRESS_PREFIX}, ${progress.key}, ${JSON.stringify({ segment: progress.segment })}, now() + interval '24 hours')
      ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = excluded.value
      WHERE ${storedSegment} < ${progress.segment ?? 0} AND NOT chat_state_cache.value::jsonb ? 'id'
    `).catch(() => console.warn("Could not suppress late Slack progress"));
  }
  if (Date.now() >= progress.due || task?.writing) {
    await cleanSlackProgress(progress).catch(() => console.warn("Slack progress cleanup deferred"));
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
export async function cleanSlackProgress(progress?: Pick<Progress, "key" | "segment">) {
  const rows = await db.execute<{ cache_key: string; value: string; team: string; oldest: string }>(sql`
    SELECT p.cache_key, p.value, c."slackTeamId" AS team,
      extract(epoch from p.updated_at - interval '1 minute')::text AS oldest FROM chat_state_cache p
    JOIN slack_connection c ON c.id = split_part(p.cache_key, ':', 1)
    WHERE p.key_prefix = ${SLACK_PROGRESS_PREFIX} AND p.value::jsonb ? 'id'
      AND ${progress ? sql`p.cache_key = ${progress.key}` : sql`p.updated_at < now() - interval '1 minute' AND (
        NOT EXISTS (SELECT 1 FROM chat_state_cache a WHERE a.key_prefix = ${SLACK_ACTIVE_PREFIX} AND a.cache_key = p.cache_key)
        OR p.updated_at < now() - ${(readTurnLimits().minutes || 25) + 5} * interval '1 minute')`}
    ORDER BY p.updated_at LIMIT 10
  `, "objects");
  for (const row of rows) {
    const [installation, channel, thread] = row.cache_key.split(":");
    const connection = await slackConnectionForTeam(row.team);
    if (connection?.id !== installation) continue;
    const card = JSON.parse(row.value) as { id: string; ts?: string; segment?: number };
    if (progress && (card.segment ?? 0) > (progress.segment ?? 0)) continue;
    if (!card.ts) {
      const page = await request(connection.botToken, "conversations.replies", { channel, ts: thread, oldest: row.oldest, limit: 100 });
      if (!page.ok || !Array.isArray(page.messages)) continue;
      const message = page.messages.map(record).find(item => item?.user === connection.botUserId &&
        Array.isArray(item.blocks) && item.blocks.some(block => record(block)?.block_id === card.id));
      if (typeof message?.ts === "string") card.ts = message.ts;
      else if (progress || page.has_more) continue; // Allow time for a late echo after a lost response.
    }
    if (card.ts) {
      const result = await request(connection.botToken, "chat.delete", { channel, ts: card.ts });
      if (!result.ok && result.error !== "message_not_found") continue;
    }
    await db.execute(sql`UPDATE chat_state_cache SET value = ${JSON.stringify({ segment: card.segment })} WHERE key_prefix = ${SLACK_PROGRESS_PREFIX}
      AND cache_key = ${row.cache_key} AND value = ${row.value}`);
  }
}
