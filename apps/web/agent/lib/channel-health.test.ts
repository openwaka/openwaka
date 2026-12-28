import assert from "node:assert/strict";
import { test } from "node:test";

import {
  AggregationTemporality, InMemoryMetricExporter, MeterProvider, PeriodicExportingMetricReader,
} from "@opentelemetry/sdk-metrics";

import { awaitingProcessor, eventAttributes, setEventSink, type EventAttributes } from "../../lib/event-log";
import { flushMetrics, freshGauges, recordHttpFailed, setMetricsSink } from "../../lib/event-metrics";
import { checkChannelHealth, WHATSAPP_GRAPH_VERSION } from "./channel-health";

const WA_TOKEN = "EAAwhatsappsecrettoken123";
const TG_TOKEN = "123456789:AAtelegramsecrettokenvalue_abcdef";
const SLACK_TOKEN = "xoxb-slack-secret-token";
const NOW = Date.UTC(2026, 11, 8, 12);

const whatsappEnv = {
  WHATSAPP_PHONE_NUMBER_ID: "1098765432", WHATSAPP_DISPLAY_NUMBER: "+15550001111", WHATSAPP_ACCESS_TOKEN: WA_TOKEN,
  WHATSAPP_APP_SECRET: "app-secret", WHATSAPP_VERIFY_TOKEN: "verify-token",
};
const telegramEnv = { TELEGRAM_BOT_TOKEN: TG_TOKEN, BETTER_AUTH_URL: "https://waka.test", BETTER_AUTH_SECRET: "s" };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
type Route = (url: string, init?: RequestInit) => Response | Promise<Response>;

async function run(env: Record<string, string>, route: Route, slack: { id: string; organizationId: string; token?: string }[] = []) {
  const events: { attributes: EventAttributes; failed: boolean }[] = [];
  const calls: string[] = [];
  await checkChannelHealth({
    env: env as NodeJS.ProcessEnv,
    now: () => NOW,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      return route(url, init);
    }) as typeof fetch,
    teamsOrganizations: async () => ["disabled", "pilot", "also-enabled"],
    slackConnections: async () => slack.map(({ token = SLACK_TOKEN, ...c }) => ({ ...c, botToken: () => token })),
    log: (attributes, failed) => events.push({ attributes, failed }),
  });
  return { events, calls };
}

const telegramOk: Route = (url) => url.endsWith("/getMe")
  ? json({ ok: true, result: { id: 1, username: "waka_bot" } })
  : json({ ok: true, result: { url: "https://waka.test/eve/v1/telegram", pending_update_count: 0 } });

function assertNoSecrets(events: { attributes: EventAttributes }[]) {
  const text = JSON.stringify(events.map((e) => eventAttributes("channel.health", e.attributes)));
  for (const secret of [WA_TOKEN, TG_TOKEN, SLACK_TOKEN, "AAtelegramsecrettokenvalue", "+15550001111", "1098765432"]) {
    assert.ok(!text.includes(secret), `event leaks ${secret}`);
  }
}

test("unconfigured channels make no request and log nothing", async () => {
  const { events, calls } = await run({}, () => assert.fail("no request expected"));
  assert.deepEqual(events, []);
  assert.deepEqual(calls, []);
});

test("a connected WhatsApp number with GREEN quality is ok", async () => {
  const { events, calls } = await run(whatsappEnv, (_url, init) => {
    assert.equal(new Headers(init?.headers).get("authorization"), `Bearer ${WA_TOKEN}`);
    return json({ status: "CONNECTED", quality_rating: "GREEN", name_status: "APPROVED", id: "1098765432" });
  });
  assert.equal(calls.length, 1);
  assert.ok(calls[0].startsWith(`https://graph.facebook.com/${WHATSAPP_GRAPH_VERSION}/1098765432?fields=status,quality_rating`));
  assert.deepEqual(events, [{ attributes: { platform: "whatsapp", ok: true, status: "CONNECTED", quality: "GREEN" }, failed: false }]);
  assert.deepEqual(eventAttributes("channel.health", events[0].attributes), {
    event: "channel.health", platform: "whatsapp", ok: true, status: "CONNECTED", quality: "GREEN",
  });
  assertNoSecrets(events);
});

test("WhatsApp 401 and Graph error 190 are token_invalid", async () => {
  for (const response of [
    () => json({ error: { message: `bad token ${WA_TOKEN}`, code: 190 } }, 401),
    () => json({ error: { message: "Session has expired", type: "OAuthException", code: 190 } }, 400),
  ]) {
    const { events } = await run(whatsappEnv, response);
    assert.deepEqual(events, [{ attributes: { platform: "whatsapp", ok: false, reason: "token_invalid" }, failed: true }]);
    assertNoSecrets(events);
  }
});

test("a FLAGGED number, a RED quality rating and other HTTP errors fail", async () => {
  let { events } = await run(whatsappEnv, () => json({ status: "FLAGGED", quality_rating: "YELLOW" }));
  assert.deepEqual(events[0].attributes, { platform: "whatsapp", ok: false, reason: "number_status_FLAGGED", status: "FLAGGED", quality: "YELLOW" });
  ({ events } = await run(whatsappEnv, () => json({ status: "CONNECTED", quality_rating: "RED" })));
  assert.deepEqual(events[0].attributes, { platform: "whatsapp", ok: false, reason: "quality_RED", status: "CONNECTED", quality: "RED" });
  ({ events } = await run(whatsappEnv, () => json({ error: { code: 1 } }, 500)));
  assert.deepEqual(events[0].attributes, { platform: "whatsapp", ok: false, reason: "http_500" });
});

test("a timeout or network error is logged as exception without throwing", async () => {
  const { events } = await run({ ...whatsappEnv, ...telegramEnv }, (url) => {
    if (url.startsWith("https://slack.com")) throw new TypeError("fetch failed", { cause: Object.assign(new Error(TG_TOKEN), { code: "ECONNRESET" }) });
    throw new DOMException(`The operation timed out: https://api.telegram.org/bot${TG_TOKEN}/getMe`, "TimeoutError");
  }, [{ id: "slack_conn_1", organizationId: "org_1" }]);
  assert.deepEqual(events.map((e) => [e.attributes.platform, e.attributes.ok, e.attributes.reason, e.attributes.detail]).sort(), [
    ["slack", false, "exception", "ECONNRESET"], ["telegram", false, "exception", "TimeoutError"], ["whatsapp", false, "exception", "TimeoutError"],
  ]);
  assertNoSecrets(events);
});

test("Telegram: healthy webhook, invalid token, missing or foreign webhook, recent error, backlog", async () => {
  let { events } = await run(telegramEnv, telegramOk);
  assert.deepEqual(events, [{ attributes: { platform: "telegram", ok: true }, failed: false }]);

  ({ events } = await run(telegramEnv, () => json({ ok: false, error_code: 401, description: "Unauthorized" }, 401)));
  assert.equal(events[0].attributes.reason, "token_invalid");

  for (const url of ["", "https://elsewhere.test/hook"]) {
    ({ events } = await run(telegramEnv, (u) => u.endsWith("/getMe") ? telegramOk(u) : json({ ok: true, result: { url } })));
    assert.equal(events[0].attributes.reason, "webhook_missing");
  }

  ({ events } = await run(telegramEnv, (u) => u.endsWith("/getMe") ? telegramOk(u) : json({ ok: true, result: {
    url: "https://waka.test/eve/v1/telegram", last_error_date: NOW / 1000 - 60,
    last_error_message: `Wrong response from the webhook: 503 Service Unavailable ${TG_TOKEN}`,
  } })));
  assert.equal(events[0].attributes.reason, "webhook_error");
  assert.match(String(events[0].attributes.detail), /^Wrong response from the webhook: 503/);
  assertNoSecrets(events);

  // An error older than five minutes no longer fails the check.
  ({ events } = await run(telegramEnv, (u) => u.endsWith("/getMe") ? telegramOk(u) : json({ ok: true, result: {
    url: "https://waka.test/eve/v1/telegram", last_error_date: NOW / 1000 - 600, last_error_message: "old",
  } })));
  assert.equal(events[0].attributes.ok, true);

  ({ events } = await run(telegramEnv, (u) => u.endsWith("/getMe") ? telegramOk(u) : json({ ok: true, result: {
    url: "https://waka.test/eve/v1/telegram", pending_update_count: 21,
  } })));
  assert.equal(events[0].attributes.reason, "webhook_backlog");
});

test("Slack checks each team's connection and tags it with internal ids only", async () => {
  const { events } = await run({}, (url, init) => {
    assert.equal(url, "https://slack.com/api/auth.test");
    const token = new Headers(init?.headers).get("authorization");
    return json(token === `Bearer ${SLACK_TOKEN}` ? { ok: true, team_id: "T1" } : { ok: false, error: "invalid_auth" });
  }, [
    { id: "conn_a", organizationId: "org_a" },
    { id: "conn_b", organizationId: "org_b", token: "xoxb-revoked" },
  ]);
  assert.deepEqual(events.map((e) => e.attributes).sort((a, b) => String(a.channel_id).localeCompare(String(b.channel_id))), [
    { platform: "slack", org_id: "org_a", channel_id: "conn_a", ok: true },
    { platform: "slack", org_id: "org_b", channel_id: "conn_b", ok: false, reason: "token_invalid" },
  ]);
  assertNoSecrets(events);
});

test("each check sets openwaka.channel.up, counts openwaka.channel.health_checks and flushes", async (t) => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: freshGauges(exporter), exportIntervalMillis: 3_600_000 })],
  });
  let flushes = 0;
  setMetricsSink({ meter: provider.getMeter("test"), flush: async () => { flushes++; await provider.forceFlush(); } });
  const saved = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
  t.after(async () => {
    setMetricsSink(undefined);
    if (saved === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = saved;
    await provider.shutdown();
  });

  const route: Route = (url, init) => {
    if (url.startsWith("https://graph.facebook.com/")) return json({ status: "FLAGGED", quality_rating: "GREEN" });
    if (url.startsWith("https://slack.com/")) return json({ ok: true });
    return telegramOk(url, init);
  };
  await run({ ...whatsappEnv, ...telegramEnv }, route, [{ id: "conn_a", organizationId: "org_a" }]);
  assert.equal(flushes, 1);
  await run({ ...whatsappEnv, ...telegramEnv }, route, [{ id: "conn_a", organizationId: "org_a" }]);
  assert.equal(flushes, 2);

  const exported = exporter.getMetrics().at(-1)!.scopeMetrics.flatMap((scope) => scope.metrics);
  const points = (name: string) => Object.fromEntries(exported.find((m) => m.descriptor.name === name)!.dataPoints
    .map((point) => [JSON.stringify(point.attributes), point.value]));
  assert.deepEqual(points("openwaka.channel.up"), {
    [JSON.stringify({ platform: "whatsapp" })]: 0,
    [JSON.stringify({ platform: "telegram" })]: 1,
    [JSON.stringify({ platform: "slack", channel_id: "conn_a" })]: 1,
  });
  // Cumulative: two runs, two checks per channel.
  assert.deepEqual(points("openwaka.channel.health_checks"), {
    [JSON.stringify({ platform: "whatsapp", ok: false, reason: "number_status_FLAGGED" })]: 2,
    [JSON.stringify({ platform: "telegram", ok: true })]: 2,
    [JSON.stringify({ platform: "slack", ok: true })]: 2,
  });
  // A later collection without a new check repeats the counters but not a stale gauge.
  await provider.forceFlush();
  const names = exporter.getMetrics().at(-1)!.scopeMetrics.flatMap((scope) => scope.metrics)
    .filter((metric) => metric.dataPoints.length > 0).map((metric) => metric.descriptor.name);
  assert.deepEqual(names, ["openwaka.channel.health_checks"]);
  const text = JSON.stringify(exported);
  for (const secret of [WA_TOKEN, TG_TOKEN, SLACK_TOKEN, "+15550001111", "1098765432"]) {
    assert.ok(!text.includes(secret), `metrics leak ${secret}`);
  }
});

test("openwaka.http.failed counts by route type and method only", async (t) => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({ readers: [new PeriodicExportingMetricReader({ exporter, exportIntervalMillis: 3_600_000 })] });
  setMetricsSink({ meter: provider.getMeter("test"), flush: () => provider.forceFlush() });
  const saved = process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
  t.after(async () => {
    setMetricsSink(undefined);
    if (saved === undefined) delete process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
    else process.env.OTEL_EXPORTER_OTLP_ENDPOINT = saved;
    await provider.shutdown();
  });
  await recordHttpFailed({ route_type: "route", method: "POST" });
  await recordHttpFailed({ route_type: "route", method: "POST" });
  await recordHttpFailed({ route_type: "render", method: "GET" });
  await flushMetrics();
  const metric = exporter.getMetrics().at(-1)!.scopeMetrics[0].metrics.find((m) => m.descriptor.name === "openwaka.http.failed")!;
  assert.deepEqual(metric.dataPoints.map((point) => [point.attributes, point.value]), [
    [{ route_type: "route", method: "POST" }, 2],
    [{ route_type: "render", method: "GET" }, 1],
  ]);
});

test("iMessage is healthy when the key works and the configured line belongs to the account", async () => {
  const env = { LINQ_API_KEY: "linq-secret-key-value", LINQ_WEBHOOK_SECRET: `whsec_${Buffer.from("test").toString("base64")}`, LINQ_PHONE_NUMBER: "+1 (415) 555-0100" };
  const lines = (numbers: string[]) => json({ phone_numbers: numbers.map((phone_number) => ({ id: "line", phone_number })) });
  const healthy = await run(env, () => lines(["+14155550199", "+14155550100"]));
  assert.deepEqual(healthy.calls, ["https://api.linqapp.com/api/partner/v3/phone_numbers"]);
  assert.deepEqual(healthy.events, [{ attributes: { platform: "imessage", ok: true }, failed: false }]);
  let events;

  ({ events } = await run(env, () => lines(["+14155550199"])));
  assert.deepEqual(events, [{ attributes: { platform: "imessage", ok: false, reason: "line_missing" }, failed: true }]);
  ({ events } = await run(env, () => json({ error: "linq-secret-key-value" }, 401)));
  assert.deepEqual(events, [{ attributes: { platform: "imessage", ok: false, reason: "token_invalid" }, failed: true }]);
  assert.doesNotMatch(JSON.stringify(events), /linq-secret-key-value/);
});

test("Teams checks the shared credential once for active pilots without logging token material", async () => {
  const env = { TEAMS_APP_ID: "fixture-id", TEAMS_APP_PASSWORD: "private-app-password", WAKA_FLAG_TEAMS_CHANNEL: "pilot,also-enabled" };
  const result = await run(env, (url, init) => {
    assert.equal(url, "https://login.microsoftonline.com/botframework.com/oauth2/v2.0/token");
    assert.equal(init?.method, "POST");
    assert.equal(init.redirect, "error");
    const params = init.body as URLSearchParams;
    assert.equal(params.get("scope"), "https://api.botframework.com/.default");
    assert.equal(params.get("grant_type"), "client_credentials");
    assert.equal(params.get("client_id"), env.TEAMS_APP_ID);
    assert.equal(params.get("client_secret"), env.TEAMS_APP_PASSWORD);
    return json({ access_token: "private-access-token" });
  });
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.events, [{ attributes: { platform: "teams", ok: true }, failed: false }]);
  const tenant = "d31af3d0-ad5b-41d3-9c52-46ae930fba93";
  const scoped = await run({ ...env, TEAMS_TENANT_ID: tenant.toUpperCase() }, () => json({ access_token: "fixture" }));
  assert.deepEqual(scoped.calls, [`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`]);
  const shared = await run({ ...env, TEAMS_TENANT_ID: tenant, TEAMS_ALLOWED_TENANTS: "8f3c1a52-5a0e-4d53-9d0b-0f6d0a5f3c11" }, () => json({ access_token: "fixture" }));
  assert.deepEqual(shared.calls, scoped.calls, "the bot gets its token from its own organization, whoever may connect");
  const invalid = await run({ ...env, TEAMS_TENANT_ID: "invalid" }, () => json({}));
  assert.equal(invalid.calls.length, 0);
  assert.equal(invalid.events[0].attributes.reason, "incomplete_config");
  const disabled = await run({ ...env, WAKA_FLAG_TEAMS_CHANNEL: "0" }, () => json({}));
  assert.deepEqual(disabled, { events: [], calls: [] });
  const missing = await run({ ...env, TEAMS_APP_PASSWORD: "" }, () => json({}));
  assert.equal(missing.calls.length, 0);
  assert.equal(missing.events[0].attributes.reason, "incomplete_config");
  for (const [status, reason] of [[400, "token_invalid"], [401, "token_invalid"], [503, "http_503"], [200, "unexpected_response"]] as const) {
    const { events } = await run(env, () => json({ error: "invalid_client", error_description: "private diagnostic" }, status));
    assert.deepEqual(events, [{ attributes: { platform: "teams", ok: false, reason }, failed: true }]);
  }
  const failed = await run(env, () => { throw new Error(env.TEAMS_APP_PASSWORD); });
  assert.deepEqual(failed.events, [{ attributes: { platform: "teams", ok: false, reason: "exception", detail: "Error" }, failed: true }]);
});

test("checking 120 Slack connections caps Slack concurrency and batches OTLP log exports", async (t) => {
  const batches: number[] = [];
  let maxLogInFlight = 0;
  let logInFlight = 0;
  const processor = awaitingProcessor({
    export(records: unknown[], callback: (result: { code: number }) => void) {
      logInFlight++;
      maxLogInFlight = Math.max(maxLogInFlight, logInFlight);
      batches.push(records.length);
      setTimeout(() => { logInFlight--; callback({ code: 0 }); }, 20);
    },
    shutdown: async () => {},
  } as never);
  t.mock.property(process, "env", {
    ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.test", OTEL_METRICS_EXPORTER: "none", VERCEL: "1",
  });
  const pending: Promise<void>[] = [];
  const key = Symbol.for("@vercel/request-context");
  const globals = globalThis as Record<symbol, unknown>;
  const previous = globals[key];
  globals[key] = { get: () => ({ waitUntil: (work: Promise<void>) => pending.push(work) }) };
  setEventSink({ emit: (record) => processor.onEmit(record as never), flush: () => processor.forceFlush() });
  t.after(() => {
    setEventSink(undefined);
    if (previous === undefined) delete globals[key];
    else globals[key] = previous;
  });

  let slackInFlight = 0;
  let maxSlackInFlight = 0;
  const slack = Array.from({ length: 120 }, (_, i) => ({
    id: `conn_${i}`, organizationId: `org_${i}`, botToken: () => SLACK_TOKEN,
  }));
  await checkChannelHealth({
    env: { ...whatsappEnv, ...telegramEnv } as Record<string, string> as NodeJS.ProcessEnv,
    now: () => NOW,
    slackConcurrency: 10,
    slackConnections: async () => slack,
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://slack.com/")) {
        slackInFlight++;
        maxSlackInFlight = Math.max(maxSlackInFlight, slackInFlight);
        await new Promise((resolve) => setTimeout(resolve, 2));
        slackInFlight--;
        return json({ ok: true });
      }
      if (url.startsWith("https://graph.facebook.com/")) return json({ status: "CONNECTED", quality_rating: "GREEN" });
      return telegramOk(url, init);
    }) as typeof fetch,
  });
  await Promise.all(pending);
  await processor.forceFlush();

  assert.ok(maxSlackInFlight <= 10, `expected Slack concurrency <= 10, got ${maxSlackInFlight}`);
  assert.equal(maxLogInFlight, 1);
  assert.equal(batches.reduce((sum, n) => sum + n, 0), 122);
  assert.ok(batches.length <= 10, `expected batched OTLP log exports, got ${batches.length} calls: ${batches.join(",")}`);
});

test("when all Slack checks stall, other channels still flush on time and budget-cut Slack checks are not logged as failures", async (t) => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({
    readers: [new PeriodicExportingMetricReader({ exporter: freshGauges(exporter, { retryDelayMs: 5 }), exportIntervalMillis: 3_600_000 })],
  });
  const flushSnapshots: string[][] = [];
  const flushTimes: number[] = [];
  const started = Date.now();
  setMetricsSink({
    meter: provider.getMeter("test"),
    flush: async () => {
      await provider.forceFlush();
      flushTimes.push(Date.now() - started);
      const latest = exporter.getMetrics().at(-1)?.scopeMetrics.flatMap((s) => s.metrics) ?? [];
      const up = latest.find((m) => m.descriptor.name === "openwaka.channel.up")?.dataPoints ?? [];
      flushSnapshots.push(up.map((p) => String(p.attributes.platform)).sort());
    },
  });
  t.mock.property(process, "env", { ...process.env, OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector.test" });
  t.after(async () => {
    setMetricsSink(undefined);
    await provider.shutdown();
  });

  const events: { attributes: EventAttributes; failed: boolean }[] = [];
  const slack = Array.from({ length: 20 }, (_, i) => ({
    id: `conn_${i}`, organizationId: `org_${i}`, botToken: () => SLACK_TOKEN,
  }));
  await checkChannelHealth({
    env: { ...whatsappEnv, ...telegramEnv } as Record<string, string> as NodeJS.ProcessEnv,
    now: () => NOW,
    slackConcurrency: 5,
    fastFlushGraceMs: 25,
    slackBudgetMs: 120,
    slackConnections: async () => slack,
    log: (attributes, failed) => events.push({ attributes, failed }),
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("https://slack.com/")) {
        return new Promise<Response>((_, reject) => {
          init?.signal?.addEventListener("abort", () => reject(init.signal?.reason ?? new DOMException("Aborted", "AbortError")), { once: true });
        });
      }
      if (url.startsWith("https://graph.facebook.com/")) return json({ status: "CONNECTED", quality_rating: "GREEN" });
      return telegramOk(url, init);
    }) as typeof fetch,
  });

  assert.equal(flushSnapshots.length, 2);
  assert.deepEqual(flushSnapshots[0], ["telegram", "whatsapp"]);
  assert.ok(flushTimes[0] < 100, `expected fast channels to flush before Slack budget expired, got ${flushTimes[0]}ms`);
  assert.deepEqual(events.filter((e) => e.attributes.platform === "slack"), []);
  assert.deepEqual(events.map((e) => [e.attributes.platform, e.attributes.ok]).sort(), [["telegram", true], ["whatsapp", true]]);
});
