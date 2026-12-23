import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";

after(() => db.$client.end());

// Load the deployment-scoped schema in its own test process, as an unlisted app.
test("unlisted Slack tool advertises and enforces 15 and shares the automatic history budget", async t => {
  process.env.WAKA_MULTI_TEAM = "1";
  process.env.SLACK_MARKETPLACE_APPROVED = "";
  const { loadTopLevelSlackChannelContext, readCurrentSlackChannelHistory, slackHistoryInput } = await import("./slack-channel-history");
  const { slackWebhookContext } = await import("./slack-webhook");
  const { slackWorkspace } = await import("./slack-room-fixture");
  const { default: historyTool } = await import("../tools/slack_channel_history");
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
  const { makeContext, orgId } = await slackWorkspace(t);
  const { session: { auth: { current } }, channel } = makeContext("CTEST");
  const source = { botToken: "test-token", slackTeamId: channel.metadata.teamId, channelId: "CTEST", triggerTs: "1700000000.1" };
  const tools = await dynamicEvaluate(historyTool)({ session: { auth: { current } } });
  assert.match(tools.read_slack_channel_history.description, /default 15, maximum 15/);
  assert.ok(slackHistoryInput.safeParse({ limit: 15 }).success);
  assert.ok(!slackHistoryInput.safeParse({ limit: 16 }).success);

  const calls: unknown[] = [];
  const { botToken, slackTeamId } = source;
  const connection = { botToken, slackTeamId, organizationId: orgId } as NonNullable<ReturnType<typeof slackWebhookContext.getStore>>["connection"];
  const result = await slackWebhookContext.run({ connection }, () => readCurrentSlackChannelHistory(current, {}, source.triggerTs,
    async ({ body }) => { calls.push(body); return { ok: true, messages: [] }; }));
  assert.equal(result.count, 0);
  assert.deepEqual(calls, [{ channel: source.channelId, limit: 15 }]);
  const context = await loadTopLevelSlackChannelContext({ ...source, request: async () => assert.fail("duplicate history read") });
  assert.match(context ?? "", /channel-context-unavailable reason="rate_limited"/);

  // The tool waits for the next free minute. Reads made together queue, and one that would wait longer is told how long.
  const freeIn = (ms: number) => db.execute(sql`UPDATE chat_state_cache SET expires_at = now() + ${ms}::int * interval '1 millisecond' WHERE key_prefix = 'openwaka:slack-history' AND cache_key = ${slackTeamId}`);
  const tool = (request: NonNullable<Parameters<typeof readCurrentSlackChannelHistory>[3]>, signal?: AbortSignal) =>
    slackWebhookContext.run({ connection }, () => readCurrentSlackChannelHistory(current, {}, source.triggerTs, request, signal));
  let reads = 0;
  const empty = async () => { reads++; return { ok: true, messages: [] }; };
  await freeIn(5_500);
  const started = performance.now();
  const both = await Promise.all([tool(empty), tool(empty)]);
  assert.ok(performance.now() - started >= 5_400);
  assert.equal(reads, 1);
  assert.equal(both.filter(item => item.count === 0).length, 1);
  const refused = both.find(item => item.error)!;
  assert.equal(refused.error, "ratelimited");
  assert.ok(refused.retryAfterSeconds! > 60 && refused.retryAfterSeconds! <= 66, String(refused.retryAfterSeconds));
  assert.match(refused.message!, /Do not retry before then/);

  // Two reads made together while the minute is free both get a turn, also when the second one's transaction started
  // just before the first one's and its wait comes out slightly over a minute. A third does not.
  const { MAX_RETRY_WAIT_MS } = await import("./slack-channel-history");
  const { reserveSlackHistoryRead } = await import("./slack-thread-cache");
  await freeIn(60_050);
  const second = await reserveSlackHistoryRead(slackTeamId, MAX_RETRY_WAIT_MS);
  assert.ok(second.reserved && second.waitMs > 59_000 && second.waitMs <= MAX_RETRY_WAIT_MS, JSON.stringify(second));
  assert.equal((await reserveSlackHistoryRead(slackTeamId, MAX_RETRY_WAIT_MS)).reserved, false);

  // Stopping the turn ends the wait without a read.
  await freeIn(5_000);
  assert.ok((await tool(empty, AbortSignal.timeout(100))).error);
  assert.equal(reads, 1);

  // Slack's own limit: wait as long as it asks, then retry once.
  const answers = [["1", { ok: false }], ["0", { ok: true, messages: [] }], ["1", { ok: false }], ["30", { ok: false }], ["120", { ok: false }]] as const;
  let answer = 0;
  const others = globalThis.fetch;
  const slack = t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    if (!String(input).endsWith("/conversations.history")) return others(input, init);
    const [wait, body] = answers[answer++];
    return Response.json(body, body.ok ? {} : { status: 429, headers: { "retry-after": wait } });
  });
  const viaSlack: typeof empty = (async ({ api }: { api: { fetch: typeof fetch } }) =>
    (await api.fetch("https://slack.com/api/conversations.history", { method: "POST" })).json()) as never;
  await freeIn(0);
  assert.equal((await tool(viaSlack)).count, 0);
  assert.equal(answer, 2);
  await freeIn(0);
  assert.equal((await tool(viaSlack)).retryAfterSeconds, 30);
  assert.equal(answer, 4, "one retry");
  await freeIn(0);
  assert.equal((await tool(viaSlack)).retryAfterSeconds, 120);
  assert.equal(answer, 5, "no retry when Slack asks for more than a minute");
  slack.mock.restore();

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
});
