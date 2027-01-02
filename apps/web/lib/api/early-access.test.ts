import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import { COUNTRY_CODES } from "../countries";
import { submitEarlyAccessApplication } from "./early-access";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { earlyAccessWelcome } from "../early-access-welcome";
import { hasEarlyAccess } from "../auth/early-access";

after(() => db.$client.end());

test("public applications reveal no account or decision and update only pending answers", async t => {
  t.mock.property(process, "env", { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "" });
  const email = `${randomUUID()}@example.test`;
  const answers = { email, company: "Example", role: "operations", companySize: "11-50", companyKind: "agency",
    chatApps: ["Slack"], tools: ["HubSpot"], firstTask: "Prepare a report", locale: "en", sourcePage: "direct" };
  const send = (overrides: object = {}, headers: Record<string, string> = {}) => submitEarlyAccessApplication(new Request("http://localhost/api/early-access/apply", {
    method: "POST", body: JSON.stringify({ ...answers, ...overrides }), headers: { "content-type": "application/json", ...headers },
  }));
  assert.equal((await send()).status, 404);
  assert.equal(await db.$count(tables.earlyAccessApplication, eq(tables.earlyAccessApplication.email, email)), 0);
  process.env.WAKA_EARLY_ACCESS_SINCE = "2030-01-01T00:00:00Z";
  const events = captureProductEvents(t);
  const accepted = await send();
  assert.equal(accepted.status, 200);
  assert.deepEqual(await accepted.json(), { accepted: true });
  const event = await events.next();
  assert.equal(event.event, "waka_early_access_applied");
  assert.deepEqual(ownProperties(event), { role: "operations", size: "11-50", kind: "agency", source_page: "direct", source: "web", product: "waka" });
  for (const status of ["pending", "approved", "declined"] as const) {
    await db.update(tables.earlyAccessApplication).set({ status, company: "Original" }).where(eq(tables.earlyAccessApplication.email, email));
    const response = await send({ email: email.toUpperCase(), company: "Changed" });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { accepted: true });
    const row = (await db.query.earlyAccessApplication.findFirst({ where: { email } }))!;
    assert.equal(row.company, status === "pending" ? "Changed" : "Original");
    assert.equal(row.status, status);
    assert.equal((await events.next()).event, "waka_early_access_applied");
  }
  await db.insert(tables.user).values({ id: randomUUID(), name: "Registered", email, emailVerified: true });
  assert.deepEqual(await (await send()).json(), { accepted: true });
  await events.next();
  await db.update(tables.earlyAccessApplication).set({ status: "approved", claimedAt: new Date() }).where(eq(tables.earlyAccessApplication.email, email));
  assert.deepEqual(await (await send()).json(), { accepted: true });
  await events.next();
  assert.equal((await db.query.earlyAccessApplication.findFirst({ where: { email } }))?.company, "Original");
  for (const invalid of [{ role: "invented" }, { role: "other" }, { company: "x".repeat(201) }, { tools: ["unknown"] }, { firstTask: "" }, { locale: "fr" },
    { company: "Example\nBcc: other@example.test" }, { company: "Example\u0000" }, { role: "other", roleOther: "Other\u007f" },
    { firstTask: "text\u0000" }, { firstTask: "text\tmore" }, { firstTask: "x".repeat(1001) },
    { region: "DE" }, { targetMarkets: ["XX"] }, { targetMarkets: ["Germany"] }, { targetMarkets: ["global", "DE"] }, { targetMarkets: ["global", "global"] }, { targetMarkets: COUNTRY_CODES.slice(0, 51) }]) {
    assert.equal((await send(invalid)).status, 400);
  }
  await events.none();
  for (const [sourcePage, expected, category] of [["solutions-agencies", "solutions-agencies", "solutions"], ["private-campaign", "private-campaign", "other"], ["Bad/source", "direct", "direct"], ["x".repeat(41), "direct", "direct"]]) {
    const fresh = `${randomUUID()}@example.test`;
    assert.equal((await send({ email: fresh, sourcePage, company: "  Example   Company  ", firstTask: "Line one\r\nLine two" })).status, 200);
    const saved = (await db.query.earlyAccessApplication.findFirst({ where: { email: fresh } }))!;
    assert.deepEqual([saved.sourcePage, saved.company, saved.firstTask], [expected, "Example Company", "Line one\nLine two"]);
    assert.equal((await events.next()).properties.source_page, category);
  }
  for (const [country, region] of [["de", "DE"], ["DEU", null], ["", null], ["1.", null], [undefined, null]] as const) {
    const fresh = `${randomUUID()}@example.test`;
    // Only Vercel's country header counts. An address or another header leaves the region unknown.
    assert.equal((await send({ email: fresh, targetMarkets: ["JP", "US", "JP"] }, { "x-forwarded-for": "203.0.113.7", "cf-ipcountry": "FR", ...(country !== undefined && { "x-vercel-ip-country": country }) })).status, 200);
    const saved = (await db.query.earlyAccessApplication.findFirst({ where: { email: fresh } }))!;
    assert.deepEqual([saved.region, saved.targetMarkets], [region, ["JP", "US"]]);
    assert.ok(!JSON.stringify(saved).includes("203.0.113.7"));
    assert.deepEqual(ownProperties(await events.next()), { role: "operations", size: "11-50", kind: "agency", source_page: "direct", source: "web", product: "waka" });
  }
  const largest = `${randomUUID()}@example.test`;
  assert.equal((await send({ email: largest, targetMarkets: COUNTRY_CODES.slice(0, 50) })).status, 200);
  assert.equal((await db.query.earlyAccessApplication.findFirst({ where: { email: largest } }))?.targetMarkets.length, 50);
  await events.next();
  delete process.env.POSTHOG_KEY;
  await db.update(tables.earlyAccessApplication).set({ status: "pending", claimedAt: null }).where(eq(tables.earlyAccessApplication.email, email));
  assert.equal((await send({ role: "other", roleOther: "Research", tools: ["other"], toolsOther: "Internal tool" })).status, 200);
  const other = (await db.query.earlyAccessApplication.findFirst({ where: { email } }))!;
  assert.equal(other.role, "Other: Research");
  assert.deepEqual(other.tools, ["Other: Internal tool"]);
  await events.none();
  const token = randomBytes(32).toString("base64url");
  await db.update(tables.earlyAccessApplication).set({ status: "approved", reviewedAt: new Date(Date.now() - 366 * 86_400_000),
    tokenHash: createHash("sha256").update(token).digest("hex") }).where(eq(tables.earlyAccessApplication.email, email));
  assert.equal((await earlyAccessWelcome(token))?.expired, true);
  assert.equal((await send()).status, 200);
  const reapplied = (await db.query.earlyAccessApplication.findFirst({ where: { email } }))!;
  assert.equal(reapplied.status, "pending");
  assert.equal(reapplied.tokenHash, null);
  assert.equal(reapplied.reviewedAt, null);
  assert.equal(await earlyAccessWelcome(token), null, "the old link is unavailable after reapplication");
  assert.equal(await hasEarlyAccess({ email, emailVerified: true, createdAt: new Date("2030-01-02") }), false);
});

test("every accepted submission of a pending application gets a later createdAt, also in the same millisecond", async t => {
  t.mock.property(process, "env", { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z" });
  const now = Date.now();
  t.mock.timers.enable({ apis: ["Date"], now });
  const table = tables.earlyAccessApplication;
  const email = `${randomUUID()}@example.test`;
  const send = async (company: string) => assert.equal((await submitEarlyAccessApplication(new Request("http://localhost/api/early-access/apply", { method: "POST", body: JSON.stringify({
    email, company, role: "operations", companySize: "11-50", companyKind: "agency", chatApps: ["Slack"], tools: ["HubSpot"], firstTask: "Prepare a report", locale: "en", sourcePage: "direct",
  }) }))).status, 200);
  const saved = async () => (await db.query.earlyAccessApplication.findFirst({ where: { email } }))!;
  // What a reviewer reads, as an offset from the frozen clock.
  const offset = async () => Date.parse((await saved()).createdAt.toISOString()) - now;
  await send("First");
  const { id } = await saved();
  assert.equal(await offset(), 0);
  await send("Second");
  assert.equal(await offset(), 1);
  await Promise.all(["Third", "Fourth", "Fifth"].map(send));
  assert.equal(await offset(), 4, "each of three simultaneous submissions moves it");
  // Another server's clock can be behind.
  t.mock.timers.setTime(now - 5_000);
  await send("Sixth");
  assert.equal(await offset(), 5);
  t.mock.timers.setTime(now + 5_000);
  await send("Seventh");
  assert.equal(await offset(), 5_000);
  // Microseconds in the column do not hide a change from a reader of milliseconds.
  await db.update(table).set({ createdAt: sql`${table.createdAt} + interval '999 microseconds'` }).where(eq(table.email, email));
  assert.equal(await offset(), 5_000);
  await send("Eighth");
  assert.equal(await offset(), 5_001);
  assert.equal((await saved()).id, id);
  await db.update(table).set({ status: "declined", reviewedAt: new Date() }).where(eq(table.email, email));
  const decided = await saved();
  await send("Ninth");
  assert.deepEqual(await saved(), decided);
});
