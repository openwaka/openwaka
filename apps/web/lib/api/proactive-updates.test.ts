import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { after, test } from "node:test";
import { db, startWorkspaceReport, tables } from "@waka/db";
import { makeTestOrg, makeTestUser, dropTestOrgs, dropTestUsers } from "@waka/db/testing";
import { GET as routines } from "../../app/api/orgs/[orgId]/proactive-routines/route";
import { PATCH as change } from "../../app/api/orgs/[orgId]/proactive-routines/[kind]/route";
import { GET as readTeam, PATCH as update } from "../../app/api/orgs/[orgId]/team/route";
import { GET as report, POST as generate } from "../../app/api/orgs/[orgId]/billing/report/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { usageInsight } from "./usage-insight";

after(() => db.$client.end());

test("the report model receives only counts and allowed categories, with a fallback for unsafe output or outages", async t => {
  t.mock.property(process, "env", { ...process.env, AI_GATEWAY_API_KEY: "local-fixture-only", VERCEL_OIDC_TOKEN: "" });
  const usage = {
    range: "30d" as const, effectiveRange: "30d" as const, from: "", to: "", scope: "team" as const, daily: [],
    totals: { turnCount: 10, totalMicros: "987654" },
    byChannel: [{ channel: "slack", turnCount: 9, totalMicros: "987654" }, { channel: "secret-channel", turnCount: 1, totalMicros: "0" }],
    byMember: [{ userId: null, name: "Private name", email: "private@example.test", turnCount: 10, totalMicros: "987654" }],
    byTask: [{ reminderId: null, title: "Private title", visibility: "personal" as const, runCount: 3, totalMicros: "987654" }],
  };
  let sent = "";
  let text = "Most team activity was on Slack.";
  t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (!text || !String(url).endsWith("/language-model")) throw new Error("offline");
    sent = String(init?.body);
    return Response.json({
      content: [{ type: "text", text }], finishReason: { unified: "stop", raw: "stop" }, warnings: [],
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
    });
  });
  assert.equal(await usageInsight(usage, "en"), text);
  assert.match(sent, /slack/);
  assert.doesNotMatch(sent, /987654|secret-channel|Private name|Private title|private@example/);
  for (text of ["You saved $22 today.", "You saved 12 hours.", ""]) {
    assert.equal(await usageInsight(usage, "en"), undefined);
  }
});

test("only an admin can change a routine, set Slack cover and generate or read a shared report", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", AI_GATEWAY_API_KEY: "", VERCEL_OIDC_TOKEN: "" });
  const orgId = await makeTestOrg(), other = await makeTestOrg();
  const admin = await makeTestUser(), member = await makeTestUser();
  await db.insert(tables.member).values([
    { id: randomUUID(), organizationId: orgId, userId: admin, role: "admin" },
    { id: randomUUID(), organizationId: orgId, userId: member, role: "member" },
  ]);
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId, other]);
    await dropTestUsers([admin, member]);
  });
  let user: string | null = null;
  setSessionResolverForTests(async () => user);
  const ctx = { params: Promise.resolve({ orgId, kind: "heartbeat" }) };
  const req = (body?: unknown) => new Request("http://localhost", body ? { method: "PATCH", body: JSON.stringify(body) } : {});
  const events = captureProductEvents(t);
  assert.equal((await routines(req(), ctx)).status, 401);
  user = member;
  assert.equal((await report(req(), { params: Promise.resolve({ orgId: other }) })).status, 404);
  const defaults = await (await routines(req(), ctx)).json();
  assert.deepEqual(defaults.map((row: { kind: string }) => row.kind), ["heartbeat", "workflow_discovery"]);
  assert.equal(defaults[0].canManage, false);
  assert.doesNotMatch(JSON.stringify(defaults), /prompt|instruction|pausedByUserId/);
  assert.deepEqual(await (await readTeam(req(), ctx)).json(), { coverOutOfOffice: false });
  for (const action of ["pause", "resume"]) assert.equal((await change(req({ action }), ctx)).status, 403);
  assert.equal((await update(req({ coverOutOfOffice: true }), ctx)).status, 403);
  assert.equal((await report(req(), ctx)).status, 403);
  assert.equal((await generate(req(), ctx)).status, 403);
  await events.none();

  user = admin;
  for (const body of [{ action: "delete" }, { action: "pause", instruction: "replace" }]) {
    assert.equal((await change(req(body), ctx)).status, 400);
  }
  assert.equal((await change(req({ action: "pause" }), { params: Promise.resolve({ orgId, kind: "unknown" }) })).status, 404);
  assert.equal((await change(req({ action: "pause" }), ctx)).status, 200);
  const event = await events.next();
  assert.equal(event.event, "waka_routine_changed");
  assert.equal(event.distinct_id, admin);
  assert.equal(event.properties.org_id, orgId);
  assert.equal(event.properties.kind, "heartbeat");
  assert.equal(event.properties.action, "pause");
  const [one, two] = await (await routines(req(), ctx)).json();
  assert.equal(one.pauseReason, "manual");
  assert.equal(one.canManage, true);
  assert.equal(two.status, "active");
  assert.equal((await change(req({ action: "resume" }), ctx)).status, 200);
  assert.equal((await events.next()).properties.action, "resume");
  assert.equal((await update(req({ coverOutOfOffice: "yes" }), ctx)).status, 400);
  assert.equal((await update(req({ coverOutOfOffice: true }), ctx)).status, 200);
  assert.equal((await events.next()).properties.enabled, true);
  assert.deepEqual(await (await readTeam(req(), ctx)).json(), { coverOutOfOffice: true });
  assert.equal((await (await report(req(), ctx)).json()).status, "idle");
  const post = () => generate(new Request("http://localhost", { method: "POST" }), ctx);
  assert.ok(await startWorkspaceReport(orgId, new Date()));
  assert.equal((await (await post()).json()).status, "generating");
  assert.equal((await events.next()).properties.outcome, "busy");
  await db.update(tables.workspaceUsageReport).set({ updatedAt: new Date(Date.now() - 360_000) })
    .where(eq(tables.workspaceUsageReport.organizationId, orgId));
  assert.equal((await (await report(req(), ctx)).json()).status, "failed");
  for (let round = 0; round < 2; round++) {
    const result = await (await post()).json();
    assert.equal(result.status, "ready");
    assert.doesNotMatch(result.reportMarkdown, /\$|USD/);
    assert.match(result.reportMarkdown, /0 runs · 0 credits/);
    assert.deepEqual(await (await report(req(), ctx)).json(), result);
    const sent = [await events.next(), await events.next()];
    assert.ok(sent.some(e => e.event === "waka_usage_report_generated" && e.properties.outcome === "ready"));
    assert.doesNotMatch(JSON.stringify(sent), /Workspace impact/);
  }
  assert.equal((await db.query.workspaceUsageReport.findMany({ where: { organizationId: orgId } })).length, 1);
  delete process.env.POSTHOG_KEY;
  assert.equal((await update(req({ coverOutOfOffice: false }), ctx)).status, 200);
  await events.none();
});
