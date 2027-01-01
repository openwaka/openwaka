import { db, requireRow, sealChannelSecret, tables, transaction } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { setEventSink } from "../../lib/event-log";
import { invalidateSlackConnections, removeRevokedSlackConnection, slackConnectionForTeam } from "../../lib/slack-connection";
import {
  claimSlackHistoryRead,
  clearSlackChannelCache,
  clearSlackThreadCache,
  compactSlackMessage,
  hydrateSlackChannelCache,
  hydrateSlackThreadCache,
  pruneExpiredSlackThreadCache,
  readSlackChannelCache,
  readSlackThreadCache,
  readWakaSlackPost,
  recordSlackInboundEvent,
  recordSlackOutboundMessage,
  recordWakaSlackPost,
  sliceCachedThreadReplies,
} from "./slack-thread-cache";
import { fetchSlack } from "./slack-webhook";

const orgId = randomUUID();
const otherOrgId = randomUUID();
const teamId = "T" + randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
const otherTeamId = "T" + randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
const botToken = `xoxb-cache-${randomUUID()}`;
const otherBotToken = `xoxb-other-${randomUUID()}`;
const appId = "ACACHE";
const botUserId = "UBOTCACHE";

async function connect(organizationId: string, slackTeamId: string, token: string) {
  const connection = await db.insert(tables.slackConnection).values({
    organizationId,
    slackTeamId,
    slackTeamName: slackTeamId,
    appId,
    botUserId,
    botTokenSealed: sealChannelSecret(token),
  }).returning().then(([row]) => requireRow(row));
  invalidateSlackConnections();
  await slackConnectionForTeam(slackTeamId);
  return connection;
}

before(async () => {
  process.env.CHANNEL_SECRET_KEY = "slack-thread-cache-test-key";
  await db.insert(tables.organization).values([
    { id: orgId, name: orgId, slug: orgId },
    { id: otherOrgId, name: otherOrgId, slug: otherOrgId },
  ]);
});

after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, otherOrgId));
  await db.$client.end();
});

test("unlisted reads share a workspace minute across concurrent callers", async () => {
  assert.equal((await Promise.all([claimSlackHistoryRead(teamId), claimSlackHistoryRead(teamId)])).filter(Boolean).length, 1);
  assert.equal(await claimSlackHistoryRead(otherTeamId), true);
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() WHERE key_prefix = 'openwaka:slack-history' AND cache_key = ${teamId}`);
  assert.equal(await claimSlackHistoryRead(teamId), true);
});

test("serves complete thread history from Postgres event cache with zero conversations.replies calls and respects edit/delete tombstones", async (t) => {
  const connection = await connect(orgId, teamId, botToken);
  t.after(async () => {
    await clearSlackThreadCache(connection.id);
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    invalidateSlackConnections();
  });

  const channel = "C_FAST";
  const rootTs = "1796000001.000100";

  const inbound = (event: object) => recordSlackInboundEvent(connection, {
    type: "event_callback", event: { type: "message", channel, ts: rootTs, user: "UOTHER", text: "private", ...event },
  });
  await inbound({});
  await inbound({ text: "<@UOTHER> hello" });
  await inbound({ ts: "1796000001.000101", thread_ts: rootTs });
  await inbound({ subtype: "message_deleted", deleted_ts: rootTs });
  assert.equal(await readSlackThreadCache(connection.id, channel, rootTs), null);
  await inbound({ channel: "DTEST" });
  assert.equal((await readSlackThreadCache(connection.id, "DTEST", rootTs))?.messages.length, 1);
  await inbound({ channel: "CROOT", text: `<@${botUserId}> help` });
  await inbound({ channel: "CROOT", ts: "1796000001.000101", thread_ts: rootTs });
  assert.equal((await readSlackThreadCache(connection.id, "CROOT", rootTs))?.messages.length, 2);
  await inbound({
    channel: "CCANVAS",
    subtype: "canvas_sharing_message",
    text: `<@${botUserId}> Shared this canvas: FC1`,
    files: [{ id: "FC1", mimetype: "application/vnd.slack-docs", url_private: "https://files.slack.com/canvas" }],
  });
  const canvasThread = await readSlackThreadCache(connection.id, "CCANVAS", rootTs);
  assert.equal(canvasThread?.messages.length, 1);
  assert.equal(canvasThread?.messages[0]?.subtype, "canvas_sharing_message");
  assert.equal(canvasThread?.messages[0]?.files?.[0]?.id, "FC1");

  // Duplicate app_mention + message.channels for the same root ts (with files on message.channels).
  await Promise.all([
    recordSlackInboundEvent(connection, {
      type: "event_callback",
      event: { type: "app_mention", channel, ts: rootTs, user: "U_ALICE", text: `<@${botUserId}> Check Q4 numbers` },
    }),
    recordSlackInboundEvent(connection, {
      type: "event_callback",
      event: {
        type: "message",
        subtype: "file_share",
        channel,
        ts: rootTs,
        user: "U_ALICE",
        text: `<@${botUserId}> Check Q4 numbers`,
        files: [{ id: "F1", name: "q4.csv", mimetype: "text/csv", filetype: "csv", url_private_download: "private", url_private: "https://files.slack.com/q4.csv" }],
      },
    }),
  ]);

  // Outbound Waka reply recorded via fetchSlack(chat.postMessage); chat.update without thread_ts must not create a fake root.
  const upstream = t.mock.fn(async (input: Parameters<typeof fetch>[0]) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === "/api/chat.postMessage") {
      return new Response(JSON.stringify({
        ok: true,
        channel,
        ts: "1796000001.000200",
        message: { ts: "1796000001.000200", thread_ts: rootTs, user: botUserId, app_id: appId, text: "Q4 revenue is $420k." },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (url.pathname === "/api/chat.update") {
      return new Response(JSON.stringify({
        ok: true,
        channel,
        ts: "1796000001.000250",
        message: { ts: "1796000001.000250", text: "Updated card without thread_ts" },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    throw new Error(`unexpected upstream call: ${url.pathname}`);
  });
  t.mock.method(globalThis, "fetch", upstream);

  const postRes = await fetchSlack("https://slack.com/api/chat.postMessage", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel, thread_ts: rootTs, text: "Q4 revenue is $420k." }).toString(),
  });
  assert.equal(postRes.status, 200);
  await fetchSlack("https://slack.com/api/chat.update", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel, ts: "1796000001.000250", text: "Updated card without thread_ts" }).toString(),
  });
  assert.equal(await readSlackThreadCache(connection.id, channel, "1796000001.000250"), null);
  assert.equal(upstream.mock.callCount(), 2);

  // Unmentioned teammate message -> newer edit replaces blocks/text -> retried earlier edits and stale creates cannot overwrite it.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, ts: "1796000001.000300", thread_ts: rootTs, user: "U_BOB", text: "Old budget note", blocks: [{ type: "section" }] },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: {
      type: "message",
      subtype: "message_changed",
      channel,
      event_ts: "1796000001.000320",
      message: { ts: "1796000001.000300", thread_ts: rootTs, user: "U_BOB", text: "Updated budget note", edited: { user: "U_BOB", ts: "1796000001.000320" } },
    },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: {
      type: "message",
      subtype: "message_changed",
      channel,
      event_ts: "1796000001.000310",
      message: { ts: "1796000001.000300", thread_ts: rootTs, user: "U_BOB", text: "Retried older edit", edited: { user: "U_BOB", ts: "1796000001.000310" } },
    },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: {
      type: "message",
      subtype: "message_changed",
      channel,
      event_ts: "1796000001.000315",
      message: { ts: "1796000001.000300", thread_ts: rootTs, user: "U_BOB", text: "Retried edit with event_ts only" },
    },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, ts: "1796000001.000300", thread_ts: rootTs, user: "U_BOB", text: "Old budget note" },
  });

  // Deleted message cannot be resurrected by a late duplicate event or hydration.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, ts: "1796000001.000350", thread_ts: rootTs, user: "U_BOB", text: "Mistake" },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: {
      type: "message",
      subtype: "message_deleted",
      channel,
      deleted_ts: "1796000001.000350",
      previous_message: { ts: "1796000001.000350", thread_ts: rootTs },
    },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, ts: "1796000001.000350", thread_ts: rootTs, user: "U_BOB", text: "Mistake" },
  });

  // Multiple rapid conversations.replies calls hit Postgres cache -> ZERO upstream Slack calls.
  for (let i = 0; i < 3; i++) {
    const res = await fetchSlack("https://slack.com/api/conversations.replies", {
      method: "POST",
      headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ channel, ts: rootTs, limit: "50" }).toString(),
    });
    assert.equal(res.status, 200);
    const body = await res.json() as { ok: boolean; messages: Array<{ ts: string; text?: string; files?: unknown[]; blocks?: unknown[] }> };
    assert.equal(body.ok, true);
    assert.deepEqual(body.messages.map((m) => [m.ts, m.text]), [
      [rootTs, `<@${botUserId}> Check Q4 numbers`],
      ["1796000001.000200", "Q4 revenue is $420k."],
      ["1796000001.000300", "Updated budget note"],
    ]);
    assert.deepEqual(body.messages[0]?.files, [{ id: "F1", name: "q4.csv", mimetype: "text/csv", url_private: "https://files.slack.com/q4.csv" }]);
    assert.equal(body.messages[2]?.blocks, undefined, "message_changed clears old blocks");
  }
  assert.equal(upstream.mock.callCount(), 2, "conversations.replies never hit Slack API");
});

test("hydrates complete threads once, keeps truncated has_more threads unhydrated, falls back on 429, and isolates/clears per connection", async (t) => {
  const connection = await connect(orgId, teamId, botToken);
  const otherConnection = await connect(otherOrgId, otherTeamId, otherBotToken);
  await slackConnectionForTeam(teamId);
  t.after(async () => {
    await clearSlackThreadCache(connection.id);
    await clearSlackThreadCache(otherConnection.id);
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, otherConnection.id));
    invalidateSlackConnections();
  });

  const env = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  const reads: unknown[][] = [];
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
  setEventSink({ emit: ({ attributes: a }) => { if (a.event === "slack.history_read") reads.push([a.kind, a.source, a.ok, a.reason]); }, flush: async () => {} });
  t.after(() => {
    setEventSink(undefined);
    if (env === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = env;
  });
  const channel = "C_PREEXISTING";
  const oldRoot = "1796000002.000100";
  const truncatedRoot = "1796000002.500100";
  const rateLimitedRoot = "1796000003.000100";
  let repliesCalls = 0;

  t.mock.method(globalThis, "fetch", async (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    repliesCalls++;
    const params = new URLSearchParams(String(init?.body ?? ""));
    if (params.get("ts") === oldRoot) {
      // Answer late enough for the second caller to find this request in flight, not its saved result.
      await new Promise(resolve => setTimeout(resolve, 250));
      return new Response(JSON.stringify({
        ok: true,
        messages: [
          { ts: oldRoot, user: "U_ALICE", text: "Started before Setall joined" },
          { ts: "1796000002.000200", thread_ts: oldRoot, user: "U_BOB", text: "Context message" },
        ],
        has_more: false,
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (params.get("ts") === truncatedRoot) {
      return new Response(JSON.stringify({
        ok: true,
        messages: [{ ts: truncatedRoot, user: "U_ALICE", text: "Page 1 of 2" }],
        has_more: true,
        response_metadata: { next_cursor: "cursor-2" },
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ ok: false, error: "ratelimited" }), {
      status: 429,
      headers: { "content-type": "application/json", "retry-after": "0" },
    });
  });

  // 1. Pre-existing complete thread hydrates once and coalesces concurrent misses.
  const [first, firstConcurrent] = await Promise.all([
    fetchSlack("https://slack.com/api/conversations.replies", {
      method: "POST",
      headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ channel, ts: oldRoot, limit: "50" }).toString(),
    }).then((r) => r.json() as Promise<{ ok: boolean; messages: Array<{ text: string }> }>),
    fetchSlack("https://slack.com/api/conversations.replies", {
      method: "POST",
      headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ channel, ts: oldRoot, limit: "50" }).toString(),
    }).then((r) => r.json() as Promise<{ ok: boolean; messages: Array<{ text: string }> }>),
  ]);
  assert.equal(first.ok, true);
  assert.equal(firstConcurrent.messages.length, 2);
  assert.equal(repliesCalls, 1, "concurrent misses coalesced into one Slack call");

  const second = await fetchSlack("https://slack.com/api/conversations.replies", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel, ts: oldRoot, limit: "50" }).toString(),
  }).then((r) => r.json()) as { ok: boolean; messages: Array<{ text: string }> };
  assert.equal(second.ok, true);
  assert.equal(second.messages.length, 2);
  assert.equal(repliesCalls, 1, "second call served from hydrated cache");

  // 2. Truncated Slack page (has_more: true) must NOT mark thread fully hydrated.
  const trunc = await fetchSlack("https://slack.com/api/conversations.replies", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel, ts: truncatedRoot, limit: "15" }).toString(),
  }).then((r) => r.json()) as { ok: boolean; has_more: boolean };
  assert.equal(trunc.has_more, true);
  assert.equal((await readSlackThreadCache(connection.id, channel, truncatedRoot))?.hydrated, false);

  // 3. Partial unhydrated thread falls back to cached reply on 429 instead of dropping context.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "app_mention", channel, ts: "1796000003.000200", thread_ts: rateLimitedRoot, user: "U_BOB", text: "Fallback note" },
  });
  const fallback = await fetchSlack("https://slack.com/api/conversations.replies", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel, ts: rateLimitedRoot, limit: "50" }).toString(),
  }).then((r) => r.json()) as { ok: boolean; messages: Array<{ text: string }> };
  assert.equal(fallback.ok, true);
  assert.deepEqual(fallback.messages.map((m) => m.text), ["Fallback note"]);

  // 4. Completely empty uncached thread passes 429 through cleanly.
  const empty429 = await fetchSlack("https://slack.com/api/conversations.replies", {
    method: "POST",
    headers: { authorization: `Bearer ${botToken}`, "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ channel, ts: "1796000009.000100", limit: "50" }).toString(),
  });
  assert.equal(empty429.status, 429);
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(reads.splice(0, 2).sort(), [["thread", "shared", true, undefined], ["thread", "slack", true, undefined]]);
  // A rate-limited read still counts as one when saved messages answer it.
  assert.deepEqual(reads, [
    ["thread", "cache", true, undefined], ["thread", "slack", true, undefined],
    ["thread", "slack", true, "ratelimited"], ["thread", "slack", false, "ratelimited"],
  ]);

  // 5. Revoking connection clears only that connection's cache and preserves otherConnection.
  await recordSlackInboundEvent(otherConnection, {
    type: "event_callback",
    event: { type: "app_mention", channel: "C_OTHER", ts: "1796000004.000100", user: "U_OTHER", text: "Keep me" },
  });
  await removeRevokedSlackConnection({ ...connection, botToken });
  assert.equal(await readSlackThreadCache(connection.id, channel, oldRoot), null);
  assert.equal(await readSlackThreadCache(connection.id, channel, rateLimitedRoot), null);
  assert.equal((await readSlackThreadCache(otherConnection.id, "C_OTHER", "1796000004.000100"))?.messages[0]?.text, "Keep me");

  // A history read or delivery already in flight when the app was removed cannot restore the old cache.
  await hydrateSlackThreadCache(connection.id, channel, oldRoot, [{ ts: oldRoot, text: "late" }], true);
  await recordWakaSlackPost(connection.id, channel, oldRoot, (Date.now() / 1000).toFixed(6));
  assert.equal(await readSlackThreadCache(connection.id, channel, oldRoot), null);
  assert.equal(await readWakaSlackPost(connection.id, channel, oldRoot), null);

  // 6. Expired entries are reclaimed by pruneExpiredSlackThreadCache without touching live entries.
  // Run the expiration update and prune in one transaction so concurrent test files running daily pruning
  // cannot see or reclaim the uncommitted expired row before pruneExpiredSlackThreadCache(tx) runs.
  const expiredRoot = "1796000005.000100";
  const expiredKey = `${otherConnection.id}:C_EXP:${expiredRoot}`;
  await hydrateSlackThreadCache(otherConnection.id, "C_EXP", expiredRoot, [{ ts: expiredRoot, text: "old" }], true);
  await transaction(async (tx) => {
    await tx.execute(sql`
      UPDATE chat_state_cache SET expires_at = now() - interval '1 minute'
      WHERE key_prefix = 'openwaka:slack-thread' AND cache_key = ${expiredKey}
    `);
    assert.ok((await pruneExpiredSlackThreadCache(tx)) >= 1);
    const [remaining] = await tx.execute<{ cache_key: string }>(sql`
      SELECT cache_key FROM chat_state_cache
      WHERE key_prefix = 'openwaka:slack-thread' AND cache_key = ${expiredKey}
    `, "objects");
    assert.equal(remaining, undefined);
  });
  assert.equal(await readSlackThreadCache(otherConnection.id, "C_EXP", expiredRoot), null);
  assert.equal((await readSlackThreadCache(otherConnection.id, "C_OTHER", "1796000004.000100"))?.messages[0]?.text, "Keep me");
});

test("compactSlackMessage preserves external-file markers and sliceCachedThreadReplies filters bounds", () => {
  const external = compactSlackMessage({
    ts: "1796000000.000100",
    files: [{ id: "F_EXT", mode: "external", is_external: true, url_private: "https://example.test/doc" }],
  });
  assert.equal(external?.files?.[0]?.mode, "external");
  assert.equal(external?.files?.[0]?.is_external, true);

  const messages = [
    { ts: "1796000000.000100", text: "1" },
    { ts: "1796000000.000200", text: "2" },
    { ts: "1796000000.000300", text: "3" },
    { ts: "1796000000.000400", text: "4" },
  ];
  assert.deepEqual(sliceCachedThreadReplies(messages, { latest: "1796000000.000300", inclusive: true, limit: 2 }).map((m) => m.text), ["2", "3"]);
  assert.deepEqual(sliceCachedThreadReplies(messages, { latest: "1796000000.000300", inclusive: false }).map((m) => m.text), ["1", "2"]);
  assert.deepEqual(sliceCachedThreadReplies(messages, { oldest: "1796000000.000200", inclusive: false }).map((m) => m.text), ["3", "4"]);
});

test("encrypted Slack channel cache stores recent top-level messages, tracks replies/edits/deletes/tombstones, caps at 20, and clears on rejoin or revoke", async (t) => {
  const connection = await connect(orgId, teamId, botToken);
  const otherConnection = await connect(otherOrgId, otherTeamId, otherBotToken);
  t.after(async () => {
    await clearSlackThreadCache(connection.id);
    await clearSlackThreadCache(otherConnection.id);
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, connection.id));
    await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, otherConnection.id));
    invalidateSlackConnections();
  });

  const channel = "C_CHAN_CACHE";
  const baseSec = Math.floor(Date.now() / 1000) - 300;
  const tsAt = (offsetSec: number, frac = "000100") => `${baseSec + offsetSec}.${frac}`;
  const canvasTs = tsAt(0);
  const replyTs = tsAt(5, "000200");
  const wakaReplyTs = tsAt(6, "000200");
  const plainTs = tsAt(10);
  const deletedTs = tsAt(15);
  const tombstoneTs = tsAt(20);

  // 1. Unmentioned shared Canvas enters encrypted channel cache (not plaintext in Postgres) while skipping DMs.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: {
      type: "message",
      subtype: "canvas_sharing_message",
      channel,
      channel_type: "channel",
      ts: canvasTs,
      user: "UROBIN",
      text: "Shared this canvas: FCANVAS_SECRET",
      files: [{ id: "FCANVAS_SECRET", mimetype: "application/vnd.slack-docs" }],
    },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel: "D_SKIP", channel_type: "im", ts: canvasTs, user: "UROBIN", text: "DM only" },
  });
  assert.equal(await readSlackChannelCache(connection.id, "D_SKIP"), null);
  const [rawRow] = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = 'openwaka:slack-channel' AND cache_key = ${`${connection.id}:${channel}`}
  `, "objects");
  assert.ok(rawRow?.value && !rawRow.value.includes("FCANVAS_SECRET"), "channel cache is encrypted at rest");

  // 2. Inbound and outbound replies increment tracked replies on the cached root; deleting a reply decrements it.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, channel_type: "channel", ts: replyTs, thread_ts: canvasTs, user: "UJORDAN", text: "Looking" },
  });
  await recordSlackOutboundMessage(connection.id, { botUserId, appId }, "chat.postMessage",
    { channel, thread_ts: canvasTs, text: "Setall replied" },
    { ok: true, channel, ts: wakaReplyTs, message: { ts: wakaReplyTs, thread_ts: canvasTs, text: "Setall replied" } });
  let cached = await readSlackChannelCache(connection.id, channel);
  assert.deepEqual(cached?.messages.find((m) => m.ts === canvasTs)?.replyTs, [replyTs, wakaReplyTs]);
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", subtype: "message_deleted", channel, channel_type: "channel", deleted_ts: replyTs, previous_message: { ts: replyTs, thread_ts: canvasTs } },
  });
  cached = await readSlackChannelCache(connection.id, channel);
  assert.deepEqual(cached?.messages.find((m) => m.ts === canvasTs)?.replyTs, [wakaReplyTs]);

  // 3. Edits update cached message, ignore older edits, never insert uncached messages, and tombstones remove roots.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, channel_type: "channel", ts: plainTs, user: "U1", text: "Draft v1", blocks: [{ type: "section" }] },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", subtype: "message_changed", channel, channel_type: "channel", event_ts: tsAt(12), message: { ts: plainTs, user: "U1", text: "Draft v2", edited: { ts: tsAt(12) } } },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", subtype: "message_changed", channel, channel_type: "channel", event_ts: tsAt(11), message: { ts: plainTs, user: "U1", text: "Stale edit", edited: { ts: tsAt(11) } } },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", subtype: "message_changed", channel, channel_type: "channel", event_ts: tsAt(13), message: { ts: tsAt(90), user: "U1", text: "Never cached" } },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, channel_type: "channel", ts: deletedTs, user: "U1", text: "Remove me" },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", subtype: "message_deleted", channel, channel_type: "channel", deleted_ts: deletedTs },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel, channel_type: "channel", ts: tombstoneTs, user: "U1", text: "Has replies" },
  });
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", subtype: "message_changed", channel, channel_type: "channel", event_ts: tsAt(21), message: { ts: tombstoneTs, subtype: "tombstone", text: "This message was deleted." } },
  });
  // Late hydration cannot resurrect deleted or tombstoned messages and merges reply_count.
  await hydrateSlackChannelCache(connection.id, channel, [
    { ts: canvasTs, subtype: "canvas_sharing_message", user: "UROBIN", reply_count: 4, text: "Shared this canvas: FCANVAS_SECRET" },
    { ts: deletedTs, user: "U1", text: "Resurrected?" },
    { ts: tombstoneTs, user: "U1", text: "Resurrected tombstone?" },
    { ts: tsAt(-10), subtype: "channel_join", user: "U1", text: "joined" },
  ], true);
  cached = await readSlackChannelCache(connection.id, channel);
  assert.equal(cached?.hydrated, true);
  assert.deepEqual(cached?.messages.map((m) => [m.ts, m.text, m.replies]), [
    [canvasTs, "Shared this canvas: FCANVAS_SECRET", 4],
    [plainTs, "Draft v2", undefined],
  ]);
  assert.equal(cached?.messages.find((m) => m.ts === plainTs)?.blocks, undefined);

  // 4. Cap at 20 newest messages and enforce strict 24h retention from each message's own ts (replies/edits never extend past 24h).
  const many = Array.from({ length: 25 }, (_, i) => ({ ts: tsAt(30 + i), user: "U1", text: `msg-${i}` }));
  const fiveDaysAgo = `${baseSec - 5 * 86_400}.000100`;
  await hydrateSlackChannelCache(connection.id, channel, [{ ts: fiveDaysAgo, user: "U1", text: "too-old" }, ...many], true);
  cached = await readSlackChannelCache(connection.id, channel);
  assert.equal(cached?.messages.length, 20);
  assert.equal(cached?.messages[0]?.text, "msg-5");
  assert.equal(cached?.messages.at(-1)?.text, "msg-24");

  const expiryChan = "C_STRICT_24H";
  const nowMs = Date.now();
  const rootPostedMs = nowMs - 23 * 3_600_000;
  const oldRootTs = `${Math.floor(rootPostedMs / 1000)}.000100`;
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel: expiryChan, channel_type: "channel", ts: oldRootTs, user: "U1", text: "23h old root" },
  });
  // A fresh reply on a 23h-old root is kept for 24h of its own. It must not keep the root any longer.
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel: expiryChan, channel_type: "channel", ts: `${Math.floor(nowMs / 1000)}.000200`, thread_ts: oldRootTs, user: "U2", text: "Late reply" },
  });
  const [expRow] = await db.execute<{ expires_at: string }>(sql`
    SELECT expires_at::text FROM chat_state_cache WHERE key_prefix = 'openwaka:slack-channel' AND cache_key = ${`${connection.id}:${expiryChan}`}
  `, "objects");
  assert.ok(expRow && new Date(expRow.expires_at).getTime() <= nowMs + 24 * 3_600_000 + 2_000, "the row ends 24h after its newest message");
  // Reading 2 hours later (25h after post) returns only the reply, and a 5-day-old root getting a reply today is never kept.
  const later = await readSlackChannelCache(connection.id, expiryChan, nowMs + 2 * 3_600_000);
  assert.deepEqual([later?.messages, later?.threadReplies?.map(message => message.text)], [[], ["Late reply"]]);
  await hydrateSlackChannelCache(connection.id, "C_FIVE_DAY", [{ ts: fiveDaysAgo, user: "U1", text: "5d old" }], false);
  await recordSlackInboundEvent(connection, {
    type: "event_callback",
    event: { type: "message", channel: "C_FIVE_DAY", channel_type: "channel", ts: `${Math.floor(nowMs / 1000)}.000300`, thread_ts: fiveDaysAgo, user: "U2", text: "Reply today" },
  });
  const fiveDays = await readSlackChannelCache(connection.id, "C_FIVE_DAY");
  assert.deepEqual([fiveDays?.messages, fiveDays?.threadReplies?.map(message => message.text)], [[], ["Reply today"]]);

  await clearSlackChannelCache(connection.id, channel);
  assert.equal(await readSlackChannelCache(connection.id, channel), null);

  // 5. Revoking connection clears its channel cache while preserving otherConnection; late hydration cannot recreate it.
  await hydrateSlackChannelCache(connection.id, channel, [{ ts: canvasTs, text: "keep-until-revoke" }], true);
  await hydrateSlackChannelCache(otherConnection.id, "C_OTHER", [{ ts: canvasTs, text: "other-team" }], true);
  await removeRevokedSlackConnection({ ...connection, botToken });
  assert.equal(await readSlackChannelCache(connection.id, channel), null);
  await hydrateSlackChannelCache(connection.id, channel, [{ ts: canvasTs, text: "late-hydration" }], true);
  assert.equal(await readSlackChannelCache(connection.id, channel), null);
  assert.equal((await readSlackChannelCache(otherConnection.id, "C_OTHER"))?.messages[0]?.text, "other-team");
});
