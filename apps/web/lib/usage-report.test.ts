import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { db, finishWorkspaceReport, readWorkspaceReport, startWorkspaceReport, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { scheduledToolsContext } from "../agent/lib/scheduled-tools-fixture";
import { slackWorkspace } from "../agent/lib/slack-room-fixture";
import { recordTurnCharge } from "../agent/lib/turn-credits";
import { GET, POST } from "../app/api/orgs/[orgId]/billing/report/route";
import { captureProductEvents, ownProperties } from "./analytics/capture-fixture";
import type { UsageBreakdown } from "./api/billing-usage";
import { acceptUsageInsight, usageInsight } from "./api/usage-insight";
import { setSessionResolverForTests } from "./auth/session-user";
import { LOCALES } from "./locale";
import { buildUsageReportMarkdown } from "./usage-report";

after(() => db.$client.end());

const CURRENCY = /\p{Sc}|\b(?:USD|EUR|BRL|dollars?|euros?|reais)\b|美元|欧元/iu;
const MINUTE = 60_000;

const usage: UsageBreakdown = {
  range: "30d", effectiveRange: "30d", from: "2026-11-23T00:00:00.000Z", to: "2026-12-22T08:00:00.000Z", scope: "team", daily: [],
  totals: { totalMicros: "12500000", turnCount: 10 },
  byMember: [{ userId: null, name: "Confidential", email: "hidden@example.test", totalMicros: "12500000", turnCount: 10 }],
  byChannel: [{ channel: "secret-channel", totalMicros: "987654", turnCount: 1 }, { channel: "slack", totalMicros: "11512346", turnCount: 9 }],
  byTask: [
    { reminderId: null, title: "Secret", visibility: "personal", runCount: 1, totalMicros: "2500" },
    { reminderId: "task", title: "Weekly [Q&A](javascript:alert)\n# $5 R$6 €7 USD", visibility: "team", runCount: 2, totalMicros: "10000" },
  ],
};

test("the report counts credits only and hides members and personal titles in every language", () => {
  for (const locale of LOCALES) {
    const text = buildUsageReportMarkdown(usage, locale);
    assert.doesNotMatch(text, CURRENCY);
    assert.doesNotMatch(text, /Secret|Confidential|example|\]\(|\n# /i);
    assert.match(text, /2026-11-23 – 2026-12-22 UTC/);
    assert.match(text, /Slack · 9 /);
    assert.equal(text.match(/Weekly/g)?.length, 2); // The task list and the highlight.
    assert.match(text, /\b15\b/); // Three scheduled runs at five minutes each.
    assert.match(text, /90\s?%/);
    const withInsight = buildUsageReportMarkdown(usage, locale, "Slack leads.");
    assert.match(withInsight, /Slack leads\./);
    assert.doesNotMatch(withInsight, /90\s?%/);

    const quiet = buildUsageReportMarkdown({ ...usage, totals: { totalMicros: "0", turnCount: 0 }, byChannel: [], byTask: [] }, locale);
    assert.doesNotMatch(quiet, CURRENCY);
    assert.doesNotMatch(quiet, /NaN|undefined|%/);
  }
});

test("the insight model sees run counts by channel only, and an unusable answer or an outage leaves the sentence out", async t => {
  t.mock.property(process, "env", { ...process.env, AI_GATEWAY_API_KEY: "local-fixture-only", VERCEL_OIDC_TOKEN: "" });
  let sent = "";
  let answer: string | null = "Most team activity was on Slack.\n";
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (answer === null || !String(url).endsWith("/language-model")) throw new Error("offline");
    sent = String(init?.body);
    return Response.json({
      content: [{ type: "text", text: answer }], finishReason: { unified: "stop", raw: "stop" }, warnings: [],
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
    });
  });
  assert.equal(await usageInsight(usage, "en"), "Most team activity was on Slack.");
  assert.match(sent, /slack/);
  assert.doesNotMatch(sent, /secret|Confidential|Weekly|example\.test|12500000|11512346|987654/i);
  for (answer of ["You saved $ today.", "You saved many dollars.", "节省了不少美元。", "You saved 12 hours.", "**Slack** leads.", "", null]) {
    assert.equal(await usageInsight(usage, "en"), undefined);
  }
});

test("admins generate one shared report that hides personal task titles", async t => {
  const team = await slackWorkspace(t); // Also gives this test its own process.env.
  Object.assign(process.env, { WAKA_BILLING: "1", AI_GATEWAY_API_KEY: "", VERCEL_OIDC_TOKEN: "" });
  const { orgId, userId: member } = team;
  const admin = randomUUID();
  await makeTestUser(admin);
  t.after(() => dropTestUsers([admin]));
  await makeTestMember(orgId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  t.after(() => setSessionResolverForTests());
  const call = (handler: typeof GET, caller: string | null, headers = {}) => {
    setSessionResolverForTests(async () => caller);
    return handler(new Request("http://localhost/report", { method: handler === POST ? "POST" : "GET", headers }), { params: Promise.resolve({ orgId }) });
  };
  const read = async (response: Response) => {
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
    return response.json();
  };

  const owner = { ...team, userId: admin, memberId: `m-${orgId}-${admin}` };
  for (const [title, visibility] of [["Admin agenda", "personal"], ["Team updates", "org"]] as const) {
    const { ctx, task } = await scheduledToolsContext(owner, "web", visibility);
    await db.update(tables.reminder).set({ title }).where(eq(tables.reminder.id, task.id));
    await recordTurnCharge({ auth: ctx.session.auth, sessionId: randomUUID(), turnId: "turn_0", chargeId: "model:scheduled", costMicrosUsd: 50_000 });
  }

  const events = captureProductEvents(t);
  for (const handler of [GET, POST]) {
    assert.equal((await call(handler, null)).status, 401);
    assert.equal((await call(handler, randomUUID())).status, 404);
    assert.equal((await call(handler, member)).status, 403);
    process.env.WAKA_BILLING = "0";
    assert.equal((await call(handler, admin)).status, 404);
    process.env.WAKA_BILLING = "1";
  }
  assert.deepEqual(await read(await call(GET, admin)), { status: "idle", reportMarkdown: null, periodFrom: null, periodTo: null, generatedAt: null });
  await events.none();

  const report = await read(await call(POST, admin));
  assert.equal(report.status, "ready");
  assert.match(report.reportMarkdown, /^2 runs · \d+ credits$/m);
  assert.match(report.reportMarkdown, /- Team updates · 1 run · /);
  assert.match(report.reportMarkdown, /- Private tasks · 1 run · /);
  assert.doesNotMatch(report.reportMarkdown, /Admin agenda/);
  assert.doesNotMatch(report.reportMarkdown, CURRENCY);
  assert.equal(Date.parse(report.periodTo) - Date.parse(report.periodFrom) > 29 * 86_400_000, true);
  assert.deepEqual(await read(await call(GET, admin)), report);
  // The usage read reports itself; the report adds one event of its own.
  const sent = [await events.next(), await events.next()];
  const generated = sent.find(event => event.event === "waka_usage_report_generated");
  assert.ok(generated && sent.some(event => event.event === "waka_usage_read"));
  assert.equal(generated.distinct_id, admin);
  assert.deepEqual(ownProperties(generated), { product: "waka", source: "web", org_id: orgId, outcome: "ready" });

  // Another run is generating: the request is turned away and the last report stays.
  const startedAt = new Date();
  assert.ok(await startWorkspaceReport(orgId, startedAt));
  const busy = await call(POST, admin);
  assert.equal(busy.status, 409);
  assert.deepEqual(await busy.json(), { error: "busy" });
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", source: "web", org_id: orgId, outcome: "busy" });
  assert.deepEqual(await read(await call(GET, admin)), { ...report, status: "generating" });
  await finishWorkspaceReport(orgId, startedAt);
  assert.deepEqual(await read(await call(GET, admin)), { ...report, status: "failed" });

  process.env.POSTHOG_KEY = "";
  assert.match((await read(await call(POST, admin, { cookie: "waka_locale=zh" }))).reportMarkdown, /^## 团队使用概览/);
  assert.equal(await db.$count(tables.workspaceUsageReport, eq(tables.workspaceUsageReport.organizationId, orgId)), 1);

  // A failed generation frees the claim and keeps the last report.
  const before = await readWorkspaceReport(orgId);
  process.env.WAKA_CREDIT_MARKUP = "invalid";
  await assert.rejects(call(POST, admin));
  assert.deepEqual(await readWorkspaceReport(orgId), { ...before, status: "failed" });
  await events.none();
});

test("only one run at a time, and an interrupted one can be replaced after 15 minutes", async t => {
  const orgId = await makeTestOrg();
  t.after(() => dropTestOrgs([orgId]));
  const result = (reportMarkdown: string) => ({ reportMarkdown, periodFrom: new Date(0), periodTo: new Date(1) });
  const now = Date.now();
  const recent = new Date(now - 14 * MINUTE);
  const claims = await Promise.all([1, 2, 3].map(() => startWorkspaceReport(orgId, recent)));
  assert.equal(claims.filter(Boolean).length, 1);
  assert.equal((await readWorkspaceReport(orgId)).status, "generating");
  assert.equal(await startWorkspaceReport(orgId, new Date(now)), false);

  const stale = new Date(now - 16 * MINUTE);
  await db.update(tables.workspaceUsageReport).set({ updatedAt: stale }).where(eq(tables.workspaceUsageReport.organizationId, orgId));
  assert.equal((await readWorkspaceReport(orgId)).status, "failed");
  const retry = new Date(now);
  assert.ok(await startWorkspaceReport(orgId, retry));
  await finishWorkspaceReport(orgId, stale, result("late")); // The interrupted run finishes after it was replaced.
  assert.equal((await readWorkspaceReport(orgId)).status, "generating");
  await finishWorkspaceReport(orgId, retry, result("current"));
  const { status, reportMarkdown, generatedAt } = await readWorkspaceReport(orgId);
  assert.deepEqual({ status, reportMarkdown }, { status: "ready", reportMarkdown: "current" });
  assert.ok(generatedAt);
});

test("acceptUsageInsight rejects length-truncated or incomplete outputs and keeps generous token headroom", () => {
  assert.equal(acceptUsageInsight("Most of the team's activity happens in Slack, so adding shared routines there will amplify impact.", "stop"),
    "Most of the team's activity happens in Slack, so adding shared routines there will amplify impact.");
  assert.equal(acceptUsageInsight("团队主要在 Slack 中使用助手，建议将常用协作沉淀为共享定时任务。", "stop"),
    "团队主要在 Slack 中使用助手，建议将常用协作沉淀为共享定时任务。");
  assert.equal(acceptUsageInsight("Most of the team's ass", "length"), undefined);
  assert.equal(acceptUsageInsight("Most of the team's activity happens in Slack.", "length"), undefined);
  assert.equal(acceptUsageInsight("Most of the team's ass", "stop"), undefined);
  assert.equal(acceptUsageInsight("Slack accounted for 660 runs.", "stop"), undefined);
  assert.equal(acceptUsageInsight("This saved around $20 this month.", "stop"), undefined);
  const src = readFileSync(new URL("./api/usage-insight.ts", import.meta.url), "utf8");
  const match = src.match(/maxOutputTokens:\s*(\d+)/);
  assert.ok(!match || Number(match[1]) >= 1024, "usage insight token budget must allow reasoning headroom");
});
