import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { after, test } from "node:test";
import { db } from "@waka/db";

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
});
