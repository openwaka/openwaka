import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { pathToFileURL } from "node:url";

import { commentBody, deploymentUrl, parseArgs, publish } from "./publish-report.mjs";
import { buildReport, parseStory, testSlug } from "./report.mjs";
import { adInsights, RAISED_ADSET, SHOP_HISTORY_DAYS, shopOrders } from "./connector-data.mjs";
import { startFakeConnector } from "./fake-connector.mjs";
import { startFakeSlack } from "./fake-slack.mjs";
import { answered, hasToolResult, reply, toolCall, toolResultText } from "./model-messages.mjs";
import { startMemberEvals } from "./member-evals.mjs";
import { localDatabaseUrl } from "../local-db.mjs";
import { root } from "../root-env.mjs";
import { BUILD_DIR, BUILD_ENV, PLACEHOLDERS, assertPlaceholders, withOwnValues } from "./one-build.mjs";
import { splitSpecs } from "./split.mjs";
import { assertLocalOnly, buildStackEnv } from "./stack.mjs";

test("scripted model messages preserve the stream and distinguish previous tool results", () => {
  const finish = reason => `data: {"type":"finish","finishReason":{"unified":"${reason}"},"providerMetadata":{"gateway":{"cost":"0.000080"}},"usage":{"inputTokens":{"total":10,"noCache":10},"outputTokens":{"total":5,"text":5}}}\n\n`;
  assert.equal(reply("r", "OK"), 'data: {"type":"text-start","id":"r"}\n\ndata: {"type":"text-delta","id":"r","delta":"OK"}\n\ndata: {"type":"text-end","id":"r"}\n\n' + finish("stop"));
  assert.equal(toolCall("a", "read", {}), 'data: {"type":"tool-call","toolCallId":"a","toolName":"read","input":"{}"}\n\n' + finish("tool-calls"));
  const result = { role: "tool", content: [{ toolCallId: "a", output: 0 }] };
  const prompt = [result, { role: "user", content: "Again" }];
  assert.ok(hasToolResult(prompt, "a"));
  assert.equal(answered(prompt, "a"), false);
  assert.ok(answered([...prompt, result], "a"));
  assert.equal(toolResultText(prompt, "a"), "0");
  assert.equal(toolResultText(prompt, "missing"), "");
});

const base = {
  dev: {
    DATABASE_URL: "postgresql://waka:waka@localhost:5432/waka",
    GOOGLE_CLIENT_ID: "google_dev",
    WAKA_DEMO_BOOKING_URL: "https://calendar.app.google/demo",
    WAKA_DEMO_BOOKING_FALLBACK_URL: "https://booking.example.com/demo",
    FLAGS: "fixture",
    WAKA_FLAG_SLACK_EXTERNAL_UX: "1",
    SLACK_CLIENT_ID: "slack_dev",
    SLACK_CLIENT_SECRET: "slack_dev_secret",
    SLACK_SIGNING_SECRET: "slack_dev_signing",
    S3_BUCKET_NAME: "installed-bucket",
    WAKA_S3_BUCKET_NAME: "workspace-bucket",
    AWS_ENDPOINT_URL_S3: "https://storage.example.com",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.com",
  },
  databaseUrl: "postgresql://waka:waka@localhost:5432/waka_e2e_x",
  webPort: 4100,
  runId: "x",
  shell: { PATH: "/bin", DATABASE_URL: "postgresql://u:p@prod.example.com/db", HTTPS_PROXY: "http://proxy.example.com:8080" },
};

test("the parts of a run cover every spec once, with or without a time, and share the slow ones", () => {
  const specs = readdirSync(new URL("specs/", import.meta.url)).filter((name) => name.endsWith(".spec.mjs"));
  const files = [...specs, "web-not-timed-yet.spec.mjs"];
  for (const total of [1, 10, files.length + 1]) {
    const parts = Array.from({ length: total }, (_, index) => splitSpecs(files, { part: index + 1, total }));
    assert.deepEqual(parts.flat().sort(), files.toSorted());
  }
  const slowest = Object.entries(JSON.parse(readFileSync(new URL("spec-seconds.json", import.meta.url), "utf8")))
    .sort(([, a], [, b]) => b - a).map(([name]) => `${name}.spec.mjs`).filter((file) => specs.includes(file)).slice(0, 10);
  for (let part = 1; part <= 10; part++) {
    assert.equal(splitSpecs(specs, { part, total: 10 }).filter((file) => slowest.includes(file)).length, 1);
  }
});

// The specs run once a day on main, so a pull request that renames the product in a text does not see that a spec still waits for
// the old one. This finds a text that a spec looks for and that the app has only under its other name.
test("no spec looks for a text under the product's other name", () => {
  const files = (...paths) => execFileSync("git", ["ls-files", "-z", "--", ...paths], { cwd: root, encoding: "utf8" }).split("\0").filter(Boolean);
  const read = (file) => readFileSync(join(root, file), "utf8");
  const app = files("apps/web/**/*.ts", "apps/web/**/*.tsx", "apps/web/**/*.json", "packages/**/*.ts")
    .filter((file) => !/\.test\.|\/evals\//.test(file)).map(read).filter((text) => /Waka|Setall/.test(text)).join("\n").replace(/\\n|\s+/g, " ");
  // A placeholder in the app stands for one word or for nothing, as in "Add Waka to {app}" and "Hi{name}, I’m Setall".
  const [marked, bare] = ["\0", ""].map((mark) => app.replace(/\{\w+\}|\$\{[^{}]*\}/g, mark));
  const has = (text) => app.includes(text) || bare.includes(text) || text.split(" ").some((word, at, words) =>
    words.length > 2 && !/Waka|Setall/.test(word) && marked.includes(words.with(at, "\0").join(" ")));
  const other = { Waka: "Setall", Setall: "Waka" }, stale = [];
  for (const file of files("scripts/e2e/specs/*.spec.mjs")) {
    for (const [index, line] of read(file).split("\n").entries()) {
      // What a locator or a comparison waits for, and regular expressions. Other texts are what a spec writes itself.
      for (const [, , text, pattern] of line.matchAll(/(?:getBy\w+\(|hasText: |name: |title\(\), |=== )(["'`])((?:\\.|(?!\1).)*)\1|\/((?:\\.|[^/\\])+)\//g)) {
        for (const part of text?.split(/\$\{[^}]*\}/) ?? pattern.split(/\\[a-z][*+?]?|[()^$|[\]*+?{}]/)) {
          const words = part.replaceAll("\\", "").trim(), name = /\b(?:Waka|Setall)\b/.exec(words)?.[0];
          if (name && words !== name && !has(words) && has(words.replaceAll(name, other[name]))) stale.push(`${file}:${index + 1} ${words}`);
        }
      }
    }
  }
  assert.deepEqual(stale, [], "Read the text from the app (scripts/e2e/copy.mjs) or write it as the app has it now.");
});

test("a server that starts from the one build gets its own values, and none that the build cannot hold", () => {
  const env = { WAKA_NEXT_DIST_DIR: ".next-e2e-x", EVE_BASE_URL: "http://127.0.0.1:4200", NEXT_PUBLIC_POSTHOG_KEY: "phc_own", WAKA_DOCS_PUBLIC_ORIGIN: "http://127.0.0.1:4300" };
  const text = [BUILD_DIR, BUILD_ENV.EVE_BASE_URL + "/eve", ...Object.values(PLACEHOLDERS), "127\\\\.0\\\\.0\\\\.1:65125"].join("|");
  assert.equal(withOwnValues(text, env), ".next-e2e-x|http://127.0.0.1:4200/eve|phc_own|||127\\\\.0\\\\.0\\\\.1:4300");
  assert.doesNotThrow(() => assertPlaceholders({ ...env, NEXT_PUBLIC_UNSET: "" }));
  assert.throws(() => assertPlaceholders({ ...env, NEXT_PUBLIC_NEW: "1" }), /NEXT_PUBLIC_NEW.*PLACEHOLDERS/);
});

test("the fake model has a million-token window unless a spec provides its own", () => {
  const dev = { ...base.dev, WAKA_MODEL_CONTEXT_TOKENS: "200000" };
  assert.equal(buildStackEnv({ ...base, dev }).WAKA_MODEL_CONTEXT_TOKENS, "1000000");
  const extra = { WAKA_MODEL_CONTEXT_TOKENS: "8000", WAKA_COMPACTION_TOKENS: "4000" };
  const env = buildStackEnv({ ...base, dev, extra });
  assert.equal(env.WAKA_MODEL_CONTEXT_TOKENS, "8000");
  assert.equal(env.WAKA_COMPACTION_TOKENS, "4000");
});

test("stack env blanks external services", () => {
  const env = buildStackEnv({ ...base });
  assert.equal(env.GOOGLE_CLIENT_ID, "");
  assert.equal(env.WAKA_DEMO_BOOKING_URL, "");
  assert.equal(env.WAKA_DEMO_BOOKING_FALLBACK_URL, "");
  assert.equal(env.FLAGS, "");
  assert.equal(env.WAKA_FLAG_SLACK_EXTERNAL_UX, "");
  assert.equal(env.SLACK_CLIENT_ID, "");
  assert.equal(env.SLACK_CLIENT_SECRET, "");
  assert.equal(env.SLACK_SIGNING_SECRET, "");
  assert.equal(env.S3_BUCKET_NAME, "");
  assert.equal(env.WAKA_S3_BUCKET_NAME, "");
  assert.equal(env.AWS_ENDPOINT_URL_S3, "");
  assert.equal(env.OOMOL_CONNECTOR_BASE_URL, "");
  assert.equal(env.WHATSAPP_DISPLAY_NUMBER, "15550001111", "the deployment has a WhatsApp number");
  assert.equal(env.DATABASE_URL, base.databaseUrl);
  assert.equal(env.BETTER_AUTH_URL, "http://localhost:4100");
  assert.equal(env.PATH, "/bin");
  assert.equal(env.HTTPS_PROXY, undefined, "the shell proxy is not inherited");
  const shared = buildStackEnv({ ...base, blobDir: "/tmp/e2e-x/blobs" });
  assert.equal(shared.WAKA_LOCAL_BLOB_DIR, "/tmp/e2e-x/blobs");
});

test("member connector fixtures record attachment bytes and isolate upstream faults by account", async (t) => {
  const connector = await startFakeConnector({ memberData: true });
  t.after(() => connector.close());
  async function execute(actionId, input, fault = null) {
    const account = connector.seedAccount(actionId.split(".")[0], "fixture-member", fault);
    const response = await fetch(connector.origin + "/v1/saas/actions/" + actionId, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...account, userId: "fixture-member", input }),
    });
    return { status: response.status, result: await response.json() };
  }
  await execute("gmail.send_email", { to: "x@example.test", subject: "Sample", body: "Attached",
    attachments: [{ name: "hello.txt", contentBase64: "aGVsbG8=" }] });
  assert.deepEqual(connector.executions[0].input.attachments, [{
    name: "hello.txt", sha256: "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
  }]);
  for (const [fault, status, code] of [["provider_error", 502, "provider_error"], ["timeout", 504, "timeout"], ["expired", 401, "credential_expired"]]) {
    const actual = await execute("attio.search_records", { query: "客户 X" }, fault);
    assert.equal(actual.status, status);
    assert.equal(actual.result.errorCode, code);
  }
  // A one-action timeout fails only that action on the account; the service's other actions still answer.
  const partial = connector.seedAccount("shopify", "fixture-member", "timeout:shopify.list_products");
  const run = async (actionId, input = {}) => (await fetch(connector.origin + "/v1/saas/actions/" + actionId, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...partial, userId: "fixture-member", input }),
  })).status;
  assert.equal(await run("shopify.list_products"), 504);
  assert.equal(await run("shopify.get_shop"), 200);
  assert.throws(() => connector.seedAccount("shopify", "fixture-member", "timeout:meta_ads.list_adsets"), /Unknown fixture fault/);
  const { records } = (await execute("attio.search_records", { query: "客户 X" })).result.data.output;
  assert.deepEqual((await execute("attio.get_record", { id: records[0].id })).result.data.output, records[0]);
  assert.ok((await execute("attio.list_notes", { record_id: records[0].id })).result.data.output.notes.length);
  const fresh = (await execute("posthog.run_query", { query: "events" })).result.data.output;
  const stale = (await execute("posthog.run_query", { query: "events" }, "empty_stale")).result.data.output;
  assert.deepEqual(fresh.rows, [{ event: "order_placed", count: 17 }]);
  assert.deepEqual(stale.rows, []);
  assert.ok(Date.parse(fresh.freshness.latestEventAt) - Date.parse(stale.freshness.latestEventAt) > 8 * 86400000);
});

test("store and ad account fixtures return the totals their generators report", async (t) => {
  const connector = await startFakeConnector({ memberData: true });
  t.after(() => connector.close());
  const accounts = new Map();
  async function execute(actionId, input = {}) {
    const service = actionId.split(".")[0];
    if (!accounts.has(service)) accounts.set(service, connector.seedAccount(service, "fixture-member"));
    const response = await fetch(connector.origin + "/v1/saas/actions/" + actionId, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...accounts.get(service), userId: "fixture-member", input }),
    });
    return { status: response.status, result: await response.json() };
  }
  const date = (daysAgo) => new Date(Date.now() - daysAgo * 86400000).toISOString().slice(0, 10);
  const sum = (rows, field) => Math.round(rows.reduce((total, row) => total + Number(row[field]), 0) * 100) / 100;

  const listed = (await execute("shopify.list_orders", { created_at_min: date(14), created_at_max: date(1) })).result.data.output;
  assert.deepEqual(listed.orders, shopOrders(date(14), date(1)));
  assert.equal(listed.count, listed.orders.length);
  assert.ok(listed.orders.length >= 14 * 4);
  for (const order of listed.orders) {
    assert.equal(Number(order.total_price), sum(order.line_items.map((line) => ({ amount: line.quantity * line.price })), "amount"));
    assert.ok(order.created_at >= date(14) && order.created_at < date(0));
  }
  // A two-day window equals the two single days, and nothing is dated in the future.
  assert.equal(shopOrders(date(3), date(2)).length, shopOrders(date(3), date(3)).length + shopOrders(date(2), date(2)).length);
  assert.deepEqual(shopOrders(date(-5), date(-1)), []);
  assert.equal((await execute("shopify.list_orders", { created_at_min: "last week", created_at_max: date(1) })).status, 400);

  // Two products stopped selling more than 30 days ago and one never sold; all three are still in the catalog.
  const { products } = (await execute("shopify.list_products")).result.data.output;
  const sold = (from, to) => new Set(shopOrders(date(from), date(to)).flatMap((order) => order.line_items.map((line) => line.sku)));
  const recent = sold(30, 0), earlier = sold(SHOP_HISTORY_DAYS, 46);
  const idle = products.map((product) => product.sku).filter((sku) => !recent.has(sku));
  assert.equal(idle.length, 3);
  assert.equal(idle.filter((sku) => earlier.has(sku)).length, 2);
  assert.deepEqual((await execute("shopify.get_shop")).result.data.output, { name: "Northwind Outdoor", currency: "USD", timezone: "UTC" });

  // Yesterday's account spend is twice its usual level because of one ad set, and the change log names the edit.
  const insights = async (level, from, to) =>
    (await execute("meta_ads.get_insights", { level, date_start: date(from), date_end: date(to) })).result.data.output.rows;
  const yesterday = await insights("adset", 1, 1), before = await insights("adset", 2, 2);
  assert.deepEqual(yesterday, adInsights(date(1), date(1)));
  const raised = yesterday.find((row) => row.adset_id === RAISED_ADSET.id);
  const usual = sum(yesterday, "spend") - raised.spend;
  assert.ok(raised.spend > usual && raised.spend < usual * 1.6);
  assert.ok(sum(yesterday, "spend") > 1.8 * sum(before, "spend"));
  assert.equal(sum(await insights("campaign", 1, 1), "spend"), sum(yesterday, "spend"));
  const { activities } = (await execute("meta_ads.list_activities", { date_start: date(1), date_end: date(1) })).result.data.output;
  assert.equal(activities.length, 1);
  assert.equal(activities[0].adset_id, RAISED_ADSET.id);
  assert.equal(Number(activities[0].new_value), RAISED_ADSET.bid);
  assert.deepEqual((await execute("meta_ads.list_activities", { date_start: date(9), date_end: date(3) })).result.data.output.activities, []);
  const { adsets } = (await execute("meta_ads.list_adsets")).result.data.output;
  assert.equal(Number(adsets.find((adset) => adset.id === RAISED_ADSET.id).bid_amount), RAISED_ADSET.bid);
  assert.equal((await execute("meta_ads.get_insights", { level: "ad", date_start: date(1), date_end: date(1) })).status, 400);

  assert.equal((await execute("meta_ads.update_adset", { adset_id: RAISED_ADSET.id, status: "PAUSED" })).result.data.output.status, "PAUSED");
  assert.equal((await execute("meta_ads.update_adset", { adset_id: RAISED_ADSET.id, status: "DELETED" })).status, 400);
  assert.deepEqual(connector.executions.filter((call) => call.actionId === "meta_ads.update_adset").map((call) => [call.input.status, call.status]),
    [["PAUSED", 200], ["DELETED", 400]]);
});

test("the Slack fake supports browser consent, code exchange, revoke and uninstall", async (t) => {
  const fake = await startFakeSlack();
  t.after(fake.close);
  const { WAKA_E2E_SLACK_ORIGIN: origin, SLACK_CLIENT_ID: clientId, SLACK_CLIENT_SECRET: clientSecret } = fake.env;
  const redirectUri = "http://localhost:4100/api/slack/oauth/callback";
  const authorize = await fetch(`${origin}/oauth/v2/authorize?${new URLSearchParams({
    state: "test-state", client_id: clientId, redirect_uri: redirectUri,
  })}`);
  assert.equal(authorize.status, 200);
  const html = await authorize.text();
  const allow = new URL(html.match(/href="([^"]+)">Allow/)[1].replaceAll("&amp;", "&"));
  assert.equal(allow.searchParams.get("state"), "test-state");
  assert.match(html, /error=access_denied/);
  const exchange = () => fetch(`${origin}/api/oauth.v2.access`, {
    method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString("base64")}` },
    body: new URLSearchParams({ code: allow.searchParams.get("code"), redirect_uri: redirectUri }),
  });
  const installation = await (await exchange()).json();
  assert.equal(installation.token_type, "bot");
  assert.equal(installation.team.name, "E2E Slack");
  assert.deepEqual(await (await exchange()).json(), { ok: false, error: "invalid_code" });

  const headers = { Authorization: `Bearer ${installation.access_token}` };
  const revoked = await fetch(`${origin}/api/auth.revoke`, { method: "POST", headers });
  assert.deepEqual(await revoked.json(), { ok: true, revoked: true });
  const uninstalled = await fetch(`${origin}/api/apps.uninstall`, {
    method: "POST", headers, body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret }),
  });
  assert.deepEqual(await uninstalled.json(), { ok: true });
});

test("analytics in the e2e stack cannot inherit external ingestion credentials", () => {
  const analytics = { POSTHOG_KEY: "phc_dev", POSTHOG_HOST: "https://us.i.posthog.com", NEXT_PUBLIC_POSTHOG_KEY: "phc_dev", NEXT_PUBLIC_POSTHOG_HOST: "https://us.i.posthog.com" };
  const off = buildStackEnv({ ...base, dev: { ...base.dev, ...analytics }, shell: { ...base.shell, ...analytics } });
  for (const key of Object.keys(analytics)) assert.equal(off[key], "");
  const local = { ...analytics, POSTHOG_KEY: "phc_e2e", NEXT_PUBLIC_POSTHOG_KEY: "phc_e2e", POSTHOG_HOST: "http://127.0.0.1:4105", NEXT_PUBLIC_POSTHOG_HOST: "http://127.0.0.1:4105" };
  const env = buildStackEnv({ ...base, dev: { ...base.dev, ...analytics }, extra: local });
  for (const [key, value] of Object.entries(local)) assert.equal(env[key], value);
});

test("telemetry only goes to the in-process fake collector", () => {
  const dev = { ...base.dev, OTEL_EXPORTER_OTLP_ENDPOINT: "https://otlp.vendor.example.com", OTEL_EXPORTER_OTLP_HEADERS: "x-api-key=secret" };
  const env = buildStackEnv({ ...base, dev, otlpOrigin: "http://127.0.0.1:4103" });
  assert.equal(env.OTEL_EXPORTER_OTLP_ENDPOINT, "http://127.0.0.1:4103");
  assert.equal(env.OTEL_EXPORTER_OTLP_PROTOCOL, "http/json");
  assert.equal(env.OTEL_EXPORTER_OTLP_HEADERS, "");
  const off = buildStackEnv({ ...base, dev });
  assert.equal(off.OTEL_EXPORTER_OTLP_ENDPOINT, "");
});

test("refuses any non-local URL", () => {
  assert.throws(() => buildStackEnv({ ...base, extra: { SOME_URL: "https://prod.example.com" } }), /SOME_URL/);
  assert.throws(() => assertLocalOnly({ DATABASE_URL: "postgresql://u:p@ep-x.neon.tech/db" }), /DATABASE_URL/);
  assert.throws(() => assertLocalOnly({ DATABASE_URL: base.databaseUrl, S3_BUCKET_NAME: "installed-bucket" }), /S3_BUCKET_NAME/);
  assert.throws(() => assertLocalOnly({ DATABASE_URL: base.databaseUrl, WAKA_S3_BUCKET_NAME: "workspace-bucket" }), /WAKA_S3_BUCKET_NAME/);
  assert.throws(() => localDatabaseUrl("postgresql://u:p@ep-x.neon.tech/db", "waka_e2e_x"), /non-local/);
  assert.equal(localDatabaseUrl("postgresql://waka:waka@localhost:5432/waka?schema=public", "waka_e2e_x"), "postgresql://waka:waka@localhost:5432/waka_e2e_x");
});

/** Fake .e2e/<run> with two tests: the first has two screenshots and a recording, the failed second test has only a failure screenshot. sidecar=false reproduces older run.mjs output. */
function fakeRun({ sidecar = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "e2e-report-"));
  const names = ["auth: signs in", "invite: joins"];
  const results = names.map((name, index) => ({
    name,
    file: "scripts/e2e/specs/auth.spec.mjs",
    ok: index === 0,
    ms: 1234,
    error: index === 0 ? null : "Error: <boom>",
    shots: [],
    pageErrors: index === 0 ? [] : ["console: <script>x</script>"],
    ...(sidecar ? { dir: testSlug(index, name), videos: index === 0 ? [{ file: "video/a.webm", label: "未登录 · en" }] : [] } : {}),
  }));
  const first = join(dir, testSlug(0, names[0]));
  mkdirSync(join(first, "video"), { recursive: true });
  // Use a filename order that differs from shots.json to verify the report follows the sidecar when present.
  writeFileSync(join(first, "02-b.png"), "png-b");
  writeFileSync(join(first, "01-登录页 发码后.png"), "png-a");
  writeFileSync(join(first, "video/a.webm"), "webm");
  if (sidecar) {
    writeFileSync(
      join(first, "shots.json"),
      JSON.stringify([
        { file: "02-b.png", name: "b", caption: "第一张" },
        { file: "01-登录页 发码后.png", name: "登录页 发码后", caption: "登录页 发码后" },
      ]),
    );
  }
  const second = join(dir, testSlug(1, names[1]));
  mkdirSync(second, { recursive: true });
  writeFileSync(join(second, "01-fail-1.png"), "png-fail");
  const summary = sidecar
    ? {
        runId: "r1",
        git: { branch: "feat/x", commit: "abc1234", dirty: false },
        specs: ["scripts/e2e/specs/auth.spec.mjs"],
        finishedAt: "2026-11-05T01:00:00.000Z",
        total: 3,
        results,
      }
    : { runId: "r1", results };
  writeFileSync(join(dir, "summary.json"), JSON.stringify(summary));
  return dir;
}

test("report: screenshots follow shots.json with captions; standalone embeds images and videos", () => {
  const { html, standalone, run } = buildReport(fakeRun(), { log: () => {} });
  assert.deepEqual(run.tests[0].shots.map((s) => s.caption), ["第一张", "登录页 发码后"]);
  const page = readFileSync(html, "utf8");
  assert.ok(page.indexOf("1. 第一张") < page.indexOf("2. 登录页 发码后"));
  assert.match(page, /src="01-auth-signs-in\/01-%E7%99%BB/, "relative, URL-encoded src");
  assert.match(page, /feat\/x/);
  assert.match(page, /失败 1/);
  assert.match(page, /未运行 1/);
  assert.match(page, /&lt;boom&gt;/, "failure details escaped");
  assert.match(page, /console: &lt;script&gt;/, "page errors escaped");
  assert.doesNotMatch(page, /<script>x/);
  const single = readFileSync(standalone, "utf8");
  assert.ok(single.includes(`data:image/png;base64,${Buffer.from("png-b").toString("base64")}`));
  assert.ok(single.includes(`data:video/webm;base64,${Buffer.from("webm").toString("base64")}`));
  assert.match(single, /未登录 · en/);
  assert.doesNotMatch(single, /https?:\/\//, "no network requests");
});

test("report: a run from an older harness falls back to file names and the video folder", () => {
  const { run } = buildReport(fakeRun({ sidecar: false }), { log: () => {} });
  assert.deepEqual(run.tests[0].shots.map((s) => s.caption), ["登录页 发码后", "b"]);
  assert.deepEqual(run.tests[1].shots.map((s) => s.caption), ["失败时的页面 1"]);
  assert.deepEqual(run.tests[0].videos.map((v) => v.path), ["01-auth-signs-in/video/a.webm"]);
  assert.deepEqual(run.specs, ["scripts/e2e/specs/auth.spec.mjs"]);
});

test("report: over the size limit, the standalone file links videos (then screenshots) and says so", () => {
  const dir = fakeRun();
  const warnings = [];
  const single = readFileSync(buildReport(dir, { limit: 30, log: (line) => warnings.push(line) }).standalone, "utf8");
  assert.doesNotMatch(single, /data:video/);
  assert.match(single, /data:image\/png/);
  assert.match(single, /src="01-auth-signs-in\/video\/a.webm"/);
  assert.equal(warnings.length, 1);
  const none = readFileSync(buildReport(dir, { limit: 1, log: () => {} }).standalone, "utf8");
  assert.doesNotMatch(none, /data:image/);
});

test("report: a story file tells each change (problem, change, effect) with its own screenshots", () => {
  const dir = fakeRun();
  const storyFile = join(dir, "demo.md");
  writeFileSync(
    storyFile,
    [
      "# PR #1 登录修复",
      "这次修了<登录>。",
      "",
      "## 发码后看不到验证码",
      "**原来**：要切到邮箱。",
      "",
      "**改了什么**：同屏显示。",
      "**现在**：看第一张。",
      "用例：SIGNS IN",
      "截图：b",
      "",
      "## 页面不再多拉数据",
      "**原来**：多拉。",
      "用例：no such test",
    ].join("\n"),
  );
  const story = parseStory(readFileSync(storyFile, "utf8"));
  assert.equal(story.title, "PR #1 登录修复");
  assert.deepEqual(story.changes.map((c) => [c.tests, c.shots]), [[["SIGNS IN"], ["b"]], [["no such test"], []]]);
  assert.equal(story.changes[0].paragraphs.length, 2, "a blank line starts a new paragraph");

  const warnings = [];
  const { html } = buildReport(dir, { story: storyFile, log: (line) => warnings.push(line) });
  const page = readFileSync(html, "utf8");
  assert.match(page, /<title>PR #1 登录修复<\/title>/);
  assert.match(page, /这次修了&lt;登录&gt;。/, "summary escaped");
  assert.match(page, /<strong>原来<\/strong>：要切到邮箱。/);
  assert.match(page, /<strong>改了什么<\/strong>：同屏显示。<br><strong>现在<\/strong>/);
  const first = page.slice(page.indexOf('id="c1"'), page.indexOf('id="c2"'));
  assert.match(first, /1\. 第一张/);
  assert.doesNotMatch(first, /登录页 发码后/, "only the screenshots named in 截图");
  assert.match(first, /录屏（1 段）/);
  assert.doesNotMatch(page, /用例：|截图：/, "directives are not shown as text");
  assert.match(page, /没有找到名字包含「no such test」的用例/);
  assert.equal(warnings.length, 1);
  const others = page.slice(page.indexOf('class="others"'));
  assert.match(others, /其他用例（1，<b class="bad">失败 1<\/b>）/);
  assert.match(others, /invite: joins/);
  assert.doesNotMatch(others, /auth: signs in/, "tests used by a change are not repeated");
});

test("publish-report reads its arguments and refuses anything else", () => {
  assert.deepEqual(parseArgs([".e2e/run1"]), { dir: ".e2e/run1", pr: null });
  assert.deepEqual(parseArgs([".e2e/run1", "--pr", "122"]), { dir: ".e2e/run1", pr: 122 });
  assert.throws(() => parseArgs([]), /usage/);
  assert.throws(() => parseArgs([".e2e/run1", "--pr", "abc"]), /PR number/);
  assert.throws(() => parseArgs([".e2e/run1", "--prod"]), /unknown argument/);
});

test("publish-report takes the deployment URL from vercel's output", () => {
  const stdout = "Inspect: https://vercel.com/example-team/reports/abc\nhttps://reports-preview.vercel.app\n";
  assert.equal(deploymentUrl(stdout), "https://reports-preview.vercel.app");
  assert.equal(deploymentUrl("Error: no deployment"), null);
});

test("publish-report's PR comment links the demo and says who can open it", () => {
  const body = commentBody({
    url: "https://reports-preview.vercel.app",
    summary: { git: { branch: "idan/x", commit: "5cb9a8b1234" }, specs: ["web-landing"], total: 2, results: [{ ok: true }, { ok: false }] },
  });
  assert.match(body, /^\*\*Change demo\*\*: https:\/\/reports-preview\.vercel\.app/);
  assert.match(body, /idan\/x · 5cb9a8b; specs: web-landing; 2 tests, 1 failed/);
  assert.match(body, /If Vercel asks you to sign in, use an account with access to the preview project/);
  assert.match(commentBody({ url: "https://x.vercel.app", summary: null }), /https:\/\/x\.vercel\.app/);
});

test("publish-report requires an explicit preview project", () => {
  const args = { dir: ".e2e/run1" };
  const env = { VERCEL_ORG_ID: "team_app", VERCEL_PROJECT_ID: "prj_app" };
  assert.throws(() => publish(args, env), /Set VERCEL_REPORT_ORG_ID and VERCEL_REPORT_PROJECT_ID/);
  assert.throws(() => publish(args, { VERCEL_REPORT_ORG_ID: "team_reports", VERCEL_REPORT_PROJECT_ID: " " }), /preview project/);
});

test("publish-report passes the preview project and scope to the deploy command", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "waka-report-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  writeFileSync(join(dir, "report.standalone.html"), "<p>Example report</p>");
  writeFileSync(join(dir, "vercel"), `#!/bin/sh
    [ "$VERCEL_ORG_ID" = team_reports ] || exit 1
    [ "$VERCEL_PROJECT_ID" = prj_reports ] || exit 1
    [ "$1" = deploy ] && [ -f "$2/index.html" ] || exit 1
    [ "$3" = --yes ] && [ "$4" = --scope ] && [ "$5" = example-team ] || exit 1
    printf '%s\\n' https://reports-preview.vercel.app
  `, { mode: 0o755 });

  const published = publish({ dir }, {
    PATH: dir,
    VERCEL_ORG_ID: "team_app",
    VERCEL_PROJECT_ID: "prj_app",
    VERCEL_REPORT_ORG_ID: " team_reports ",
    VERCEL_REPORT_PROJECT_ID: "prj_reports",
    VERCEL_REPORT_SCOPE: "example-team",
  });
  assert.equal(published.url, "https://reports-preview.vercel.app");
  assert.equal(published.commented, false);
});

test("an eval run survives Postgres closing one of its idle connections", async (t) => {
  const saved = { ...process.env };
  t.after(() => {
    for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
    Object.assign(process.env, saved);
  });
  t.mock.method(console, "warn", () => {});
  const members = await startMemberEvals();
  t.after(members.close);
  const admin = await members.pool.connect();
  try {
    const { rows: [idle] } = await members.pool.query("SELECT pg_backend_pid() AS pid");
    // Without a listener on the pool, this error ends the process even when every case passed.
    const closed = once(members.pool, "error");
    await admin.query("SELECT pg_terminate_backend($1)", [idle.pid]);
    await closed;
    assert.equal(members.pool.listenerCount("error"), 1);
  } finally {
    admin.release();
  }
});
