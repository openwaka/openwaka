import { openChannelSecret, whatsappKeyPrefix, whatsappThreadId } from "@waka/db";
import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { setEventSink, type EventSink } from "../../lib/event-log";
import { recordWindowClosedStatuses } from "./scheduled-delivery";
import { brazilAlternateWaId, createBrazilFallback } from "./whatsapp-brazil-fallback";
import { wrapWhatsappFetch } from "./whatsapp-delivery-diagnostics";

process.env.CHANNEL_SECRET_KEY = "brazil-fallback-tests-only";
const legacy = "558587654321";
const mobile = "5585987654321";
const phoneNumberId = "10000099";
const routeFor = (to: string) => `br-route:${whatsappThreadId(phoneNumberId, to)}`;
const url = `https://graph.facebook.com/v23.0/${phoneNumberId}/messages`;
const content = { type: "text", text: { body: "Private test message" }, messaging_product: "whatsapp" };
const pendingTtl = 10 * 60 * 1_000;
const day = 24 * 60 * 60 * 1_000;

test("toggles the ninth digit for mobile numbers with and without a leading plus", () => {
  for (const [short, long] of [[legacy, mobile], ["551187654321", "5511987654321"], ["551199999999", "5511999999999"]]) {
    for (const prefix of ["", "+"]) {
      assert.equal(brazilAlternateWaId(prefix + short), long);
      assert.equal(brazilAlternateWaId(prefix + long), short);
    }
  }
  for (const invalid of [
    "", "abc", "BR.ENT.abc", "14155550134", "8613812345689", "4915123456789",
    "550187654321", "551087654321", "5585887654321", "55118765432", "++" + legacy, "55 85 87654321",
    ...["2", "3", "4", "5"].flatMap(digit => [`5585${digit}7654321`, `55859${digit}7654321`]),
  ]) assert.equal(brazilAlternateWaId(invalid), null, invalid);
});

function failed(id: string, code: number | string = 131026) {
  return { id, status: "failed", recipient_id: legacy, errors: [{ code, title: "Message undeliverable" }] };
}

function fixture(t: TestContext) {
  const values = new Map<string, unknown>();
  const ttls = new Map<string, number | undefined>();
  const state = {
    async get<T>(key: string) { return (values.get(key) as T | undefined) ?? null; },
    async set(key: string, value: unknown, ttl?: number) {
      assert.doesNotMatch(JSON.stringify(value), /Bearer|accessToken|Authorization|old-token|new-token|private-header/i);
      values.set(key, value);
      ttls.set(key, ttl);
    },
    async setIfNotExists(key: string, value: unknown, ttl?: number) {
      if (values.has(key)) return false;
      await this.set(key, value, ttl);
      return true;
    },
    async delete(key: string) { values.delete(key); },
  };
  const logs: unknown[][] = [];
  const events: Parameters<EventSink["emit"]>[0][] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => logs.push(args));
  t.mock.method(console, "info", (...args: unknown[]) => logs.push(args));
  t.mock.property(process, "env", {
    ...process.env, WHATSAPP_API_URL: new URL(url).origin, OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.test", VERCEL: "",
  });
  setEventSink({ emit: event => events.push(event), flush: async () => {} });
  t.after(() => setEventSink(undefined));

  const settings = { phoneNumberId, accessToken: "new-token" };
  const brazil = createBrazilFallback(state, settings);
  const delivery = { phoneNumberId, state, sendTemplate: async () => ({ id: "unused" }) };
  const status = (items: unknown[], number = phoneNumberId) => recordWindowClosedStatuses({
    entry: [{ changes: [{ value: { metadata: { phone_number_id: number }, statuses: items } }] }],
  }, delivery, brazil);
  const sends: Record<string, unknown>[] = [];
  const wrapped = wrapWhatsappFetch(async (_, init) => {
    const body = JSON.parse(String(init?.body));
    sends.push(body);
    return Response.json({ contacts: [{ wa_id: mobile }], messages: [{ id: `wamid.${sends.length}` }] });
  }, brazil);
  const send = (to = legacy) => wrapped(url + "?access_token=old-token", {
    method: "POST", body: JSON.stringify({ ...content, to }),
    headers: { Authorization: "Bearer old-token", "X-Test": "private-header" },
  });
  const replay = t.mock.method(globalThis, "fetch", async () => Response.json({ messages: [{ id: "wamid.retry" }] }));
  return { state, values, ttls, send, sends, status, replay, events, logs, brazil };
}

test("concurrent and repeated 131026 statuses replay once, then delivery teaches the next outbound route", async t => {
  const { state, values, ttls, send, sends, status, replay, events, logs } = fixture(t);
  const response = await send();
  assert.equal((await response.json()).messages[0].id, "wamid.1");
  assert.deepEqual(sends, [{ ...content, to: legacy }]);
  assert.ok(!JSON.stringify([...values]).includes(content.text.body));
  assert.deepEqual(JSON.parse(openChannelSecret(String(values.get("br-fallback:wamid.1")))), {
    url, bodyJson: sends[0], originalTo: legacy, actualTo: legacy, fallbackTo: mobile, usedSavedRoute: false,
  });
  assert.equal(ttls.get("br-fallback:wamid.1"), pendingTtl);
  const ref = { id: "segment", waUserId: legacy };
  await state.set("scheduled-message:wamid.1", ref, 7 * day);
  const failure = failed("wamid.1");
  await status([failure], "other-number");
  assert.equal(replay.mock.callCount(), 0);
  await Promise.all([status([failure]), status([failure])]);
  await status([failure]);
  assert.equal(replay.mock.callCount(), 1);
  const [target, init] = replay.mock.calls[0].arguments;
  assert.equal(target, url);
  assert.equal(init?.method, "POST");
  assert.deepEqual(init?.headers, { Authorization: "Bearer new-token", "Content-Type": "application/json", Accept: "application/json" });
  assert.deepEqual(JSON.parse(String(init?.body)), { ...content, to: mobile });
  assert.equal(values.get("br-retried:wamid.1"), true);
  assert.equal(ttls.get("br-retried:wamid.1"), pendingTtl);
  assert.ok(!values.has("br-fallback:wamid.1") && !values.has("br-fallback:wamid.retry"));
  assert.deepEqual(values.get("br-pending-route:wamid.retry"), { originalTo: legacy, routedTo: mobile, usedSavedRoute: false });
  assert.equal(ttls.get("br-pending-route:wamid.retry"), pendingTtl);
  assert.deepEqual(values.get("scheduled-message:wamid.retry"), ref);
  assert.equal(ttls.get("scheduled-message:wamid.retry"), 7 * day);
  assert.equal(values.get("br-scheduled-retry:wamid.1"), "wamid.retry");
  assert.equal(ttls.get("br-scheduled-retry:wamid.1"), 7 * day);
  const route = routeFor(legacy);
  assert.ok(route.startsWith("br-") && route.endsWith(`:${whatsappKeyPrefix(phoneNumberId)}:${legacy}`));
  assert.ok(!values.has(route));
  await status([{ id: "wamid.retry", status: "delivered" }]);
  assert.equal(values.get(route), mobile);
  assert.equal(ttls.get(route), 30 * day);
  assert.ok(!values.has("br-pending-route:wamid.retry"));
  await send();
  assert.deepEqual(sends[1], { ...content, to: mobile });
  assert.deepEqual(JSON.parse(openChannelSecret(String(values.get("br-fallback:wamid.2")))), {
    url, bodyJson: sends[1], originalTo: legacy, actualTo: mobile, fallbackTo: legacy, usedSavedRoute: true,
  });
  await status([{ id: "wamid.2", status: "sent" }]);
  assert.ok(!values.has("br-fallback:wamid.2"));
  assert.equal(values.get(route), mobile);
  assert.equal(events.length, 3);
  assert.ok(events.every(event => event.attributes.reason === "meta_131026"));
  assert.equal(logs.filter(([label]) => label === "WhatsApp recipient wa_id mismatch").length, 1);
  assert.match(JSON.stringify(logs), /fallback accepted/);
  for (const secret of [legacy, mobile, "87654321", content.text.body, "old-token", "new-token"]) {
    assert.ok(!JSON.stringify({ logs, events }).includes(secret));
  }
});

// Remove with the branch it covers, one release after messages are saved sealed.
test("a message the previous version saved unsealed is still replayed", async t => {
  const { state, values, status, replay } = fixture(t);
  await state.set("br-fallback:wamid.old", {
    url, bodyJson: { ...content, to: legacy }, originalTo: legacy, actualTo: legacy, fallbackTo: mobile, usedSavedRoute: false,
  }, pendingTtl);
  await status([failed("wamid.old")]);
  assert.equal(replay.mock.callCount(), 1);
  assert.deepEqual(JSON.parse(String(replay.mock.calls[0].arguments[1]?.body)), { ...content, to: mobile });
  assert.ok(!values.has("br-fallback:wamid.old"));
});

test("a saved message that cannot be opened is neither claimed nor deleted", async t => {
  const { state, values, status, replay } = fixture(t);
  await state.set("br-fallback:wamid.bad", "not sealed by this deployment", pendingTtl);
  await status([failed("wamid.bad")]);
  assert.equal(replay.mock.callCount(), 0);
  assert.ok(values.has("br-fallback:wamid.bad") && !values.has("br-retried:wamid.bad"));
});

test("a stale route is removed before replaying the original number and stays cleared on success", async t => {
  const { state, values, send, sends, status, replay } = fixture(t);
  const route = routeFor(legacy);
  await state.set(route, mobile);
  await send();
  let claimed = false;
  replay.mock.mockImplementation(async () => {
    claimed = !values.has(route) && !values.has("br-fallback:wamid.1") && values.has("br-retried:wamid.1");
    return Response.json({ messages: [{ id: "wamid.retry" }] });
  });
  await status([failed("wamid.1")]);
  assert.ok(claimed);
  assert.equal(sends[0].to, mobile);
  assert.equal(JSON.parse(String(replay.mock.calls[0].arguments[1]?.body)).to, legacy);
  await state.set(route, mobile);
  await status([{ id: "wamid.retry", status: "read" }, failed("wamid.1")]);
  assert.ok(!values.has(route));
  await send();
  assert.equal(sends[1].to, legacy);
  assert.equal(replay.mock.callCount(), 1);
});

test("a failed retry never retries again or teaches a route, even with delayed success", async t => {
  const { values, send, status, replay } = fixture(t);
  await send(mobile);
  await status([{ ...failed("wamid.1"), errors: [{ code: 1 }, { code: "131026" }] }]);
  assert.equal(JSON.parse(String(replay.mock.calls[0].arguments[1]?.body)).to, legacy);
  await status([failed("wamid.retry"), failed("wamid.retry"), { id: "wamid.retry", status: "sent" }]);
  assert.equal(replay.mock.callCount(), 1);
  assert.ok(!values.has(routeFor(mobile)));
});

test("other errors, non-mobile recipients, expired records and successful sends do not replay", async t => {
  const { state, values, send, sends, status, replay } = fixture(t);
  await state.set(routeFor(legacy), "14155550134");
  for (const code of [131049, 131047, 131042]) {
    await send();
    const id = `wamid.${sends.length}`;
    await status([failed(id, code), failed(id)]);
    assert.ok(!values.has(`br-fallback:${id}`));
  }
  assert.equal(sends[0].to, legacy);
  assert.equal(values.get("scheduled-window-closed:wamid.2"), true);
  for (const recipient of ["14155550134", "558523456789", "BR.ENT.abc"]) {
    await send(recipient);
    const id = `wamid.${sends.length}`;
    assert.ok(!values.has(`br-fallback:${id}`));
    await status([failed(id)]);
  }
  await send();
  await status([{ id: "wamid.7", status: "read" }, failed("wamid.7"), failed("expired")]);
  assert.equal(replay.mock.callCount(), 0);
});

test("only successful POSTs to this business number with a recipient and message ID are tracked", async t => {
  const { values, brazil } = fixture(t);
  const body = JSON.stringify({ ...content, to: legacy });
  const post = { method: "POST", body };
  const wrapped = wrapWhatsappFetch(async () => Response.json({ messages: [{ id: "wamid.test" }] }), brazil);
  await wrapped(url, { ...post, method: "PUT" });
  await wrapped(url.replace(phoneNumberId, "other"), post);
  await wrapped(url.replace("messages", "media"), post);
  await wrapped(url, { ...post, body: "{" });
  await wrapped(url, { ...post, body: JSON.stringify({ status: "read" }) });
  await wrapped(url, { ...post, body: JSON.stringify({ to: Number(legacy) }) });
  await wrapped(url, { ...post, body: JSON.stringify({ to: legacy, access_token: "old-token" }) });
  for (const response of [Response.json({}), Response.json({ messages: [{ id: "bad" }] }, { status: 400 })]) {
    await wrapWhatsappFetch(async () => response, brazil)(url, post);
  }
  assert.equal(values.size, 0);
  await wrapped(new Request(url, post));
  assert.ok(values.has("br-fallback:wamid.test"));
});

test("a change of Graph origin cannot forward current credentials to the old endpoint", async t => {
  const { send, status, replay } = fixture(t);
  await send();
  process.env.WHATSAPP_API_URL = "https://new.example.test";
  await status([failed("wamid.1")]);
  assert.equal(replay.mock.callCount(), 0);
});

test("HTTP rejection, missing ID and network errors do not escape or release the claim", async t => {
  const { send, sends, status, replay, logs, events, values } = fixture(t);
  const privateError = `${legacy} ${content.text.body} new-token`;
  for (const response of [new Response(privateError, { status: 503 }), Response.json({}), null]) {
    replay.mock.mockImplementation(async () => {
      if (!response) throw new Error(privateError);
      return response;
    });
    await send();
    const id = `wamid.${sends.length}`;
    await status([failed(id), failed(id)]);
    assert.equal(values.get(`br-retried:${id}`), true);
  }
  assert.equal(replay.mock.callCount(), 3);
  assert.equal(logs.filter(([label]) => /fallback (rejected|failed)/.test(String(label))).length, 3);
  for (const secret of [legacy, mobile, content.text.body, "new-token"]) {
    assert.ok(!JSON.stringify({ logs, events }).includes(secret));
  }
});

test("a fast 131026 webhook records br-scheduled-retry even before scheduled-message exists", async t => {
  const { values, ttls, send, status } = fixture(t);
  await send();
  await status([failed("wamid.1")]);
  assert.equal(values.get("br-scheduled-retry:wamid.1"), "wamid.retry");
  assert.equal(ttls.get("br-scheduled-retry:wamid.1"), 7 * day);
  assert.ok(!values.has("scheduled-message:wamid.retry"));
});
