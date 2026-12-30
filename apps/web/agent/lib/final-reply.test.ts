import assert from "node:assert/strict";
import { setImmediate } from "node:timers/promises";
import { test } from "node:test";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { deliverFinalReply, fetchFinalReply, recordSlackReplyPart, RefusedDelivery, SlackRateLimited } from "./final-reply";

const telegram = "https://api.telegram.invalid/bottest/sendMessage";
const slack = "https://slack.invalid/api/chat.postMessage";
const whatsapp = "https://graph.invalid/v25.0/123/messages";
const post = (url: string, body = "reply") => fetchFinalReply(url, { method: "POST", body });

test("event replies never repeat a send after an ambiguous network or server failure", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async () => {
    if (!fetch.mock.callCount()) throw new TypeError("lost response");
    return new Response(null, { status: 503, headers: { "retry-after": "0" } });
  });
  await assert.rejects(deliverFinalReply("slack", () => post(slack), undefined, undefined, "rate-limit"), /lost response/);
  assert.equal((await deliverFinalReply("telegram", () => post(telegram), undefined, undefined, "rate-limit")).status, 503);
  assert.equal(fetch.mock.callCount(), 2);
});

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
  await assert.rejects(deliverFinalReply("slack", () => post(slack), undefined, undefined, "scheduled"), RefusedDelivery);
  assert.equal(fetch.mock.callCount(), 4, "a scheduled post also gets one retry");
});

test("a Slack 429 stays a refusal only if the deadline passes before retrying", async t => {
  for (const expireBeforeRetry of [true, false]) {
    const controller = new AbortController();
    const timeout = new DOMException("Timed out", "TimeoutError");
    const fetch = t.mock.method(globalThis, "fetch", async () => {
      if (!fetch.mock.callCount()) {
        if (expireBeforeRetry) controller.abort(timeout);
        return new Response(null, { status: 429, headers: { "retry-after": "0" } });
      }
      controller.abort(timeout);
      throw timeout;
    });
    const send = () => fetchFinalReply(slack, { method: "POST", signal: controller.signal });
    await assert.rejects(deliverFinalReply("slack", send, undefined, undefined, "rate-limit"),
      error => expireBeforeRetry ? error instanceof SlackRateLimited : error === timeout);
    assert.equal(fetch.mock.callCount(), expireBeforeRetry ? 1 : 2);
    fetch.mock.restore();
  }
});

test("a scheduled post retries a 429 once, and nothing that may have arrived", async t => {
  let answers: number[] = [];
  const fetch = t.mock.method(globalThis, "fetch", async () => new Response(null, { status: answers.shift(), headers: { "retry-after": "0" } }));
  t.mock.method(console, "warn", () => {});
  const send = (channel: "slack" | "telegram" | "whatsapp", url: string) => deliverFinalReply(channel, async () => {
    const response = await post(url);
    if (!response.ok) throw new Error("Refused");
    return response.status;
  }, undefined, undefined, "scheduled");
  for (const [channel, url] of [["slack", slack], ["telegram", telegram], ["whatsapp", whatsapp]] as const) {
    answers = [429, 200];
    assert.equal(await send(channel, url), 200);
    answers = [429, 429];
    await assert.rejects(send(channel, url), RefusedDelivery);
    answers = [429, 503];
    await assert.rejects(send(channel, url), error => !(error instanceof RefusedDelivery), "the second attempt may have arrived");
    answers = [503];
    await assert.rejects(send(channel, url), error => !(error instanceof RefusedDelivery));
  }
  assert.equal(fetch.mock.callCount(), 21);
});

test("Slack errors that can follow a partial success do not count as a refusal", async t => {
  t.mock.method(console, "warn", () => {});
  for (const [error, refused] of [["is_archived", true], ["internal_error", false], ["fatal_error", false]] as const) {
    t.mock.method(globalThis, "fetch", async () => Response.json({ ok: false, error }));
    await assert.rejects(deliverFinalReply("slack", async () => {
      const response = await post(slack);
      recordSlackReplyPart("chat.postMessage", await response.json());
      throw new Error(error);
    }, undefined, undefined, "scheduled"), thrown => thrown instanceof RefusedDelivery === refused, error);
  }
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

test("a failed second chunk settles once as a partial delivery and omits reply text", async t => {
  t.mock.method(globalThis, "fetch", async (_input: unknown, init?: RequestInit) =>
    new Response(null, { status: init?.body === "first" ? 200 : 403 }));
  const events = captureProductEvents(t);
  const actor = { userId: "member", orgId: "org", source: "agent" as const, key: "part" };
  await assert.rejects(deliverFinalReply("whatsapp", async () => {
    await post(whatsapp, "first");
    if (!(await post(whatsapp, "sensitive text")).ok) throw new Error("Forbidden");
  }, undefined, actor));
  const sent = await events.next();
  assert.equal(sent.event, "waka_reply_delivery_finished");
  assert.equal(sent.properties.outcome, "partial");
  assert.equal(sent.properties.part_count, 1);
  assert.equal(sent.properties.retry_count, 0);
  assert.doesNotMatch(JSON.stringify(sent), /sensitive text/);
  await events.none();
});
