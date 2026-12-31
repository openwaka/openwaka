import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db } from "@waka/db";

after(() => db.$client.end());

// Load the deployment-scoped schema in its own test process, as an unlisted app.
process.env.WAKA_MULTI_TEAM = "1";
process.env.SLACK_MARKETPLACE_APPROVED = "";

test("unlisted Slack tool advertises and enforces 15 and shares the automatic history budget", async t => {
  const { loadTopLevelSlackChannelContext, readCurrentSlackChannelHistory, slackHistoryInput } = await import("./slack-channel-history");
  const { slackWebhookContext } = await import("./slack-webhook");
  const { slackWorkspace } = await import("./slack-room-fixture");
  const { default: historyTool } = await import("../tools/slack_channel_history");
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
  const { makeContext, orgId } = await slackWorkspace(t);
  const ctx = makeContext("CTEST");
  const { session: { auth: { current } }, channel } = ctx;
  const source = { botToken: "test-token", slackTeamId: channel.metadata.teamId, channelId: "CTEST", triggerTs: "1700000000.1" };
  const tools = await dynamicEvaluate(historyTool)({ session: { auth: { current } } });
  assert.match(tools.read_slack_channel_history.description, /default 15, maximum 15/);
  assert.ok(slackHistoryInput.safeParse({ limit: 15 }).success);
  assert.ok(!slackHistoryInput.safeParse({ limit: 16 }).success);

  // A single message neither spends the channel read nor waits for its cooldown.
  const previous = globalThis.fetch;
  const reactionsTs = "1699999999.000001";
  const lookups: unknown[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const op = String(input).split("/").at(-1);
    if (op === "auth.test") return Response.json({ ok: true }, { headers: { "x-oauth-scopes": "reactions:read" } });
    if (op === "reactions.get") {
      lookups.push(Object.fromEntries(new URLSearchParams(String(init?.body))));
      return Response.json({ ok: true, type: "message", channel: source.channelId, message: { ts: reactionsTs, text: "Plan" } });
    }
    return previous(input, init);
  });
  const lookup = () => tools.read_slack_channel_history.execute({ reactionsTs }, ctx);
  assert.match((await lookup()).context, /Plan \[reactions: none\]/);
  const calls: unknown[] = [];
  const { botToken, slackTeamId } = source;
  const connection = { botToken, slackTeamId, organizationId: orgId } as NonNullable<ReturnType<typeof slackWebhookContext.getStore>>["connection"];
  const result = await slackWebhookContext.run({ connection }, () => readCurrentSlackChannelHistory(current, {}, source.triggerTs,
    async ({ body }) => { calls.push(body); return { ok: true, messages: [] }; }));
  assert.equal(result.count, 0);
  assert.deepEqual(calls, [{ channel: source.channelId, limit: 15 }]);
  const context = await loadTopLevelSlackChannelContext({ ...source, request: async () => assert.fail("duplicate history read") });
  assert.match(context ?? "", /channel-context-unavailable reason="rate_limited"/);
  assert.match((await lookup()).context, /Plan \[reactions: none\]/);
  assert.deepEqual(lookups, Array(2).fill({ channel: source.channelId, timestamp: reactionsTs, full: "true" }));

  // One page a minute: a long DM thread is not paged here, and the result says how to go on.
  const { readSlackChannelHistory } = await import("./slack-channel-history");
  const dm = makeContext("DUNLISTED");
  const pages: unknown[] = [];
  const page = await readSlackChannelHistory(dm.session.auth.current, { threadTs: "100.1", afterTs: "101.1" }, undefined, async ({ operation, body }) => {
    if (operation !== "conversations.replies") return { ok: false };
    pages.push(body);
    return { ok: true, messages: [{ ts: "102.1", text: "Later draft" }], response_metadata: { next_cursor: "more" } };
  });
  assert.deepEqual(pages, [{ channel: "DUNLISTED", ts: "100.1", limit: 15, oldest: "101.1", inclusive: false }]);
  assert.deepEqual([page.newestTs, page.newerMessagesUnread], ["102.1", true]);

  // The Messages tab welcome shares that budget too: it waits for a later open instead of reading or posting.
  const { greetAppHomeMessages } = await import("./slack-follow");
  const row = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } });
  assert.ok(row);
  const operations: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request) => {
    operations.push(new URL(input instanceof Request ? input.url : input).pathname);
    return Response.json({ ok: true, user: { id: "UOPENED", team_id: slackTeamId, is_restricted: false } });
  });
  await greetAppHomeMessages({ ...row, slackTeamId, botToken }, "DOPENED", "UOPENED");
  assert.deepEqual(operations, ["/api/users.info"]);
  assert.equal(await db.query.chatStateCache.findFirst({ where: { cacheKey: `${row.id}:UOPENED` } }), undefined);

  // Back-to-back top-level messages during the 1/min cooldown still see recently observed events (e.g. shared Canvas)
  // without issuing a duplicate conversations.history call, and already-hydrated channels serve from cache directly.
  const { recordSlackInboundEvent, hydrateSlackChannelCache, clearSlackChannelCache } = await import("./slack-thread-cache");
  const robinChan = "CROBINUNLISTED";
  const hydratedChan = "CHYDRATEDUNLISTED";
  t.after(async () => {
    await clearSlackChannelCache(row.id, robinChan);
    await clearSlackChannelCache(row.id, hydratedChan);
  });
  const nowSec = Math.floor(Date.now() / 1000);
  const liveTriggerTs = `${nowSec}.000001`;
  const robinCanvasTs = `${nowSec - 42}.000001`;
  await recordSlackInboundEvent(row, {
    type: "event_callback",
    event: {
      type: "message",
      subtype: "canvas_sharing_message",
      channel: robinChan,
      channel_type: "channel",
      ts: robinCanvasTs,
      user: "UROBIN",
      text: "Shared this canvas: F_ROBIN",
      files: [{ id: "F_ROBIN", mimetype: "application/vnd.slack-docs" }],
    },
  });
  await recordSlackInboundEvent(row, {
    type: "event_callback",
    event: {
      type: "message",
      channel: robinChan,
      channel_type: "channel",
      ts: `${nowSec - 40}.000001`,
      thread_ts: robinCanvasTs,
      user: row.botUserId,
      text: "Setall replied in thread 1",
    },
  });
  const robinContext = await loadTopLevelSlackChannelContext({
    ...source, channelId: robinChan, triggerTs: liveTriggerTs, connectionId: row.id, orgId,
    request: async ({ operation }) => operation === "users.info"
      ? { ok: true, user: { id: "UROBIN", profile: { display_name: "Robin" } } }
      : assert.fail("cooldown must not call conversations.history"),
  });
  assert.match(robinContext ?? "", /Shared this canvas: F_ROBIN \[files: canvas \(id=F_ROBIN, application\/vnd\.slack-docs\)\]/);
  assert.match(robinContext ?? "", new RegExp(`\\[thread: 1 replies, thread_ts=${robinCanvasTs.replace(".", "\\.")}\\]`));
  assert.match(robinContext ?? "", /Slack rate limited full channel history/);

  await hydrateSlackChannelCache(row.id, hydratedChan, [
    { ts: `${nowSec - 60}.000001`, user: "UROBIN", text: "Today note 1" },
    { ts: `${nowSec - 50}.000001`, user: "UROBIN", text: "Today note 2" },
  ], true);
  const hydratedContext = await loadTopLevelSlackChannelContext({
    ...source, channelId: hydratedChan, triggerTs: liveTriggerTs, connectionId: row.id, orgId,
    request: async ({ operation }) => operation === "users.info"
      ? { ok: true, user: { id: "UROBIN", profile: { display_name: "Robin" } } }
      : assert.fail("hydrated channel must serve from cache without conversations.history"),
  });
  assert.match(hydratedContext ?? "", /Today note 1[\s\S]*Today note 2/);
  assert.doesNotMatch(hydratedContext ?? "", /Slack rate limited full channel history/);

  // Explicit read_slack_channel_history hitting cooldown on a 24h-hydrated channel must still report hasMore: true
  // and explain that only the last 24 hours are shown (never masquerading as complete multi-day history).
  const hydratedCtx = makeContext(hydratedChan);
  const toolFallback = await slackWebhookContext.run({ connection }, () =>
    readCurrentSlackChannelHistory(hydratedCtx.session.auth.current, {}, liveTriggerTs, async ({ operation }) => operation === "users.info"
      ? { ok: true, user: { id: "UROBIN", profile: { display_name: "Robin" } } }
      : assert.fail("cooldown must not call conversations.history")),
  );
  assert.equal(toolFallback.count, 2);
  assert.equal(toolFallback.hasMore, true);
  assert.match(toolFallback.note ?? "", /only cached messages from the last 24 hours are shown/);
  assert.match(toolFallback.context ?? "", /only cached messages from the last 24 hours are shown/);

  // Cold channel with no cached messages during cooldown still reports rate_limited honestly.
  const coldContext = await loadTopLevelSlackChannelContext({
    ...source, channelId: "CCOLDUNLISTED", triggerTs: liveTriggerTs, connectionId: row.id, orgId,
    request: async () => assert.fail("cooldown must not call conversations.history"),
  });
  assert.match(coldContext ?? "", /channel-context-unavailable reason="rate_limited"/);
});

for (const cache of ["cold", "empty", "mention only"]) {
  test(`a quiet internal channel spends its one read on the previous post (cache: ${cache})`, async t => {
    const { loadTopLevelSlackChannelContext, readCurrentSlackChannelHistory, readHistory } = await import("./slack-channel-history");
    const { hydrateSlackChannelCache, readSlackChannelCache, restartSlackSaving } = await import("./slack-thread-cache");
    const { slackWorkspace } = await import("./slack-room-fixture");
    const { makeContext, orgId } = await slackWorkspace(t);
    const row = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } });
    assert.ok(row);
    const channelId = "CQUIET";
    const now = Math.floor(Date.now() / 1000);
    const triggerTs = `${now}.000001`;
    const previous = { ts: `${now - 27 * 3600}.000001`, text: "Previous post" };
    const source = { connectionId: row.id, slackTeamId: row.slackTeamId, botToken: "test-token", channelId, triggerTs, internal: true };
    if (cache !== "cold") {
      await hydrateSlackChannelCache(row.id, channelId, cache === "empty" ? [] : [{ ts: triggerTs, text: "mention" }], true);
    }
    const reads: unknown[] = [];
    const context = await loadTopLevelSlackChannelContext({ ...source, request: async ({ operation, body }) => {
      if (operation === "auth.test") return { ok: true, team_id: row.slackTeamId, url: "https://example.slack.com/" };
      assert.equal(operation, "conversations.history");
      reads.push(body);
      return { ok: true, messages: [previous] };
    } });
    const tool = await readCurrentSlackChannelHistory(makeContext(channelId).session.auth.current, {}, triggerTs,
      async () => assert.fail("the automatic read already spent this minute's allowance"));
    assert.ok("error" in tool);
    assert.equal(tool.error, "ratelimited");
    assert.match(context ?? "", /\d{4}-\d\d-\d\d .*Z ts=.*Previous post/);
    assert.ok(context?.includes("https://example.slack.com/archives/CQUIET/p" + previous.ts.replace(".", "")));
    assert.deepEqual(reads, [{ channel: channelId, latest: triggerTs, inclusive: false, limit: 15 }]);
    assert.match(tool.message ?? "", /retry.*60 seconds/i);
    const saved = await readSlackChannelCache(row.id, channelId);
    assert.deepEqual(saved?.messages.map(m => m.ts), cache === "mention only" ? [triggerTs] : []);
    if (cache === "empty") {
      await restartSlackSaving(row.id, channelId, Date.now() - 25 * 3_600_000);
      const routine = await readHistory(source, { limit: 15, budget: 8000, savedFirst: true });
      assert.ok(!("error" in routine));
      assert.match(routine.context, /Nobody wrote in this channel or its threads in the last 24 hours/);
    }
  });
}
