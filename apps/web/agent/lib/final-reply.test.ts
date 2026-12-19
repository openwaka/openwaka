import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";

import { deliverFinalReply, fetchFinalReply } from "./final-reply";

const telegram = "https://api.telegram.invalid/bottest/sendMessage";
const slack = "https://slack.invalid/api/chat.postMessage";
const whatsapp = "https://graph.invalid/v25.0/123/messages";
const post = (url: string, body = "reply") => fetchFinalReply(url, { method: "POST", body });

test("WhatsApp rechecks authorization before retrying a rejected post", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503, headers: { "retry-after": "0" } }));
  const authorize = async () => { if (fetch.mock.callCount()) throw new Error("Link revoked"); };
  await deliverFinalReply("whatsapp", () => post(whatsapp), { userId: undefined, authorize, post: authorize });
  assert.equal(fetch.mock.callCount(), 1);
});

test("Slack surfaces an exhausted 429 without handing another retry to Eve", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 429, headers: { "retry-after": "0" } }));
  await assert.rejects(deliverFinalReply("slack", () => fetchFinalReply(slack, { method: "POST" })), /rate limited/);
  assert.equal(fetch.mock.callCount(), 2);
});

test("retries only the failed chunk, after Retry-After capped at three seconds", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fetch = t.mock.method(globalThis, "fetch", () => {
    const call = fetch.mock.callCount();
    return Promise.resolve(call === 1 ? new Response(null, { status: 429, headers: { "retry-after": "60" } })
      : new Response(null, { status: 200 }));
  });
  const result = deliverFinalReply("whatsapp", async () => {
    await post(whatsapp, "first chunk");
    return post(whatsapp, "second chunk");
  });
  await setImmediate();
  t.mock.timers.tick(2_999);
  await setImmediate();
  assert.equal(fetch.mock.callCount(), 2);
  t.mock.timers.tick(1);
  assert.equal((await result).status, 200);
  assert.deepEqual(fetch.mock.calls.map(({ arguments: [, init] }) => init?.body),
    ["first chunk", "second chunk", "second chunk"]);
});

test("uses Telegram's retry_after field when there is no header", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const fetch = t.mock.method(globalThis, "fetch", () => Promise.resolve(fetch.mock.callCount() === 0
    ? Response.json({ ok: false, parameters: { retry_after: 2 } }, { status: 429 })
    : new Response(null, { status: 200 })));
  const result = deliverFinalReply("telegram", () => post(telegram));
  await setImmediate();
  t.mock.timers.tick(1_999);
  await setImmediate();
  assert.equal(fetch.mock.callCount(), 1);
  t.mock.timers.tick(1);
  assert.equal((await result).status, 200);
  assert.equal(fetch.mock.callCount(), 2);
});

test("logs exhausted network failures and attempts the notice only once", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const warn = t.mock.method(console, "warn", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async () => { throw new TypeError("fetch failed"); });
  const notice = t.mock.fn((text: string) => post(slack, text));
  const result = deliverFinalReply("slack", () => post(slack), { userId: undefined, post: notice });
  await setImmediate();
  t.mock.timers.tick(500);
  await result;
  assert.equal(fetch.mock.callCount(), 3);
  assert.deepEqual(notice.mock.calls.map(({ arguments: args }) => args), [
    ["Sorry, my reply couldn't be delivered. Please ask again."],
  ]);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [
    ["Final reply delivery failed", { channel: "slack", failure: "network" }],
    ["Final reply failure notice could not be delivered", { channel: "slack" }],
  ]);
});

test("logs permanent errors without retrying or sending a notice", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 403 }));
  const notice = t.mock.fn(async () => {});
  await deliverFinalReply("telegram", async () => {
    const response = await post(telegram);
    if (!response.ok) throw new Error("Forbidden");
  }, { userId: undefined, post: notice });
  assert.equal(fetch.mock.callCount(), 1);
  assert.equal(notice.mock.callCount(), 0);
  assert.deepEqual(warn.mock.calls[0].arguments, [
    "Final reply delivery failed", { channel: "telegram", failure: 403 },
  ]);
});
