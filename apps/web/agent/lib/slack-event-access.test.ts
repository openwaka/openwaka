import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db } from "@waka/db";
import { sql } from "drizzle-orm";
import { readableSlackSource, SLACK_EVENT_ACCESS_CACHE_PREFIX, slackEventMessage } from "./slack-event-access";
import { slackWorkspace } from "./slack-room-fixture";

after(() => db.$client.end());

test("only original channel messages by people reach listeners", () => {
  const event = { type: "message", user: "USER", channel: "CSALES", text: "Hello", ts: "123.45" };
  assert.equal(slackEventMessage(event, "UBOT")?.text, event.text);
  for (const change of [{ bot_id: "B" }, { app_id: "A" }, { subtype: "bot_message" }, { user: "UBOT" },
    { user: "USLACKBOT" }, { subtype: "message_changed" }, { channel: "DDM" }, { type: "app_mention" }]) {
    assert.equal(slackEventMessage({ ...event, ...change }, "UBOT"), null);
  }
});

test("Slack access is checked against the owner and current internal audience", async t => {
  const { orgId, memberId, room } = await slackWorkspace(t);
  const read = (id = memberId, channel = "CPUBLIC") => readableSlackSource(orgId, id, channel);
  assert.equal((await read())?.slackChannelId, "CPUBLIC");
  assert.equal(await read("someone-else"), null);
  assert.equal(await read(memberId, "CPRIVATE"), null);
  room.members.push("USENDER");
  assert.equal((await read(memberId, "CPRIVATE"))?.slackChannelId, "CPRIVATE");
  room.external = true;
  assert.equal(await read(), null);
  room.external = false;
  room.guest = true;
  assert.equal(await read(), null);
  room.guest = false;
  room.unavailable = true;
  assert.equal(await read(), null);
});

test("cached Slack listener access reuses both allow and deny results until expiry", async t => {
  const { orgId, memberId, room } = await slackWorkspace(t);
  t.after(() => db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND cache_key LIKE ${`${orgId}:%`}`));
  const realFetch = globalThis.fetch;
  let slackCalls = 0;
  globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("slack.com/api/")) slackCalls += 1;
    return realFetch(input, init);
  }) as typeof fetch;
  t.after(() => { globalThis.fetch = realFetch; });

  // Positive result is cached: second call makes zero Slack API requests.
  assert.equal((await readableSlackSource(orgId, memberId, "CPUBLIC", undefined, { useCache: true }))?.slackChannelId, "CPUBLIC");
  const afterAllow = slackCalls;
  assert.ok(afterAllow > 0);
  room.external = true;
  assert.equal((await readableSlackSource(orgId, memberId, "CPUBLIC", undefined, { useCache: true }))?.slackChannelId, "CPUBLIC");
  assert.equal(slackCalls, afterAllow);

  // Expiring the cache forces a live re-check, and the resulting deny is also cached.
  await db.execute(sql`
    UPDATE chat_state_cache SET expires_at = now() - interval '1 second'
    WHERE key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND cache_key LIKE ${`${orgId}:%`}
  `);
  assert.equal(await readableSlackSource(orgId, memberId, "CPUBLIC", undefined, { useCache: true }), null);
  const afterDeny = slackCalls;
  assert.ok(afterDeny > afterAllow);
  room.external = false;
  assert.equal(await readableSlackSource(orgId, memberId, "CPUBLIC", undefined, { useCache: true }), null);
  assert.equal(slackCalls, afterDeny);
});

test("a lookup that Slack did not answer is made again within a minute", async t => {
  const { orgId, memberId, room } = await slackWorkspace(t);
  const mine = sql`key_prefix = ${SLACK_EVENT_ACCESS_CACHE_PREFIX} AND cache_key LIKE ${`${orgId}:%`}`;
  t.after(() => db.execute(sql`DELETE FROM chat_state_cache WHERE ${mine}`));
  const read = () => readableSlackSource(orgId, memberId, "CPUBLIC", undefined, { useCache: true });
  const minuteLater = () => db.execute(sql`UPDATE chat_state_cache SET expires_at = expires_at - interval '1 minute' WHERE ${mine}`);

  for (const operation of ["users.lookupByEmail", "conversations.info"]) {
    const answer = globalThis.fetch;
    const limited = t.mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) =>
      String(input instanceof Request ? input.url : input).endsWith(operation)
        ? Promise.resolve(Response.json({ ok: false, error: "ratelimited" }, { status: 429, headers: { "retry-after": "30" } })) : answer(input, init));
    assert.equal(await read(), null, operation);
    limited.mock.restore();
    assert.equal(await read(), null, "a busy channel does not ask Slack at every message");
    await minuteLater();
    assert.equal((await read())?.slackChannelId, "CPUBLIC", operation);
    await db.execute(sql`DELETE FROM chat_state_cache WHERE ${mine}`);
  }

  // A real "no" holds for its five minutes.
  room.external = true;
  assert.equal(await read(), null);
  room.external = false;
  await minuteLater();
  assert.equal(await read(), null);
});
