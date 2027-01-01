import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, starterClaimHashes, tables } from "@waka/db";
import { eq, inArray, sql } from "drizzle-orm";
import { getPlatformEarlyAccess, listPlatformEarlyAccess, reviewPlatformEarlyAccess } from "./platform-early-access";
import { GetPlatformEarlyAccessResponseSchema, ListPlatformEarlyAccessResponseSchema, ReviewPlatformEarlyAccessResponseSchema } from "../contracts/platform";
import { earlyAccessWelcome } from "../early-access-welcome";
import { hasEarlyAccess, pruneEarlyAccessApplications } from "../auth/early-access";
import { submitEarlyAccessApplication } from "./early-access";

after(() => db.$client.end());
const token = "local-platform-early-access-test";
function request(body?: object, authorization = token, query = "") {
  return new Request(`http://localhost/api/platform/early-access${query}`, {
    method: body ? "POST" : "GET", headers: { authorization: `Bearer ${authorization}`, "content-type": "application/json" },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
}
async function application() {
  const [row] = await db.insert(tables.earlyAccessApplication).values({
    email: `${randomUUID()}@example.test`, company: "Test company", role: "operations", companySize: "1-10", companyKind: "agency",
    chatApps: ["Slack"], tools: ["Notion"], firstTask: "Prepare a report", locale: "en", sourcePage: "direct",
  }).returning();
  return row;
}
/** The applicant sends the form again with other answers. */
function resubmit(row: Awaited<ReturnType<typeof application>>, company: string) {
  return submitEarlyAccessApplication(new Request("http://localhost/api/early-access/apply", { method: "POST", body: JSON.stringify({
    email: row.email, company, role: row.role, companySize: row.companySize, companyKind: row.companyKind,
    chatApps: row.chatApps, tools: row.tools, firstTask: row.firstTask, locale: row.locale, sourcePage: row.sourcePage,
  }) }));
}

test("platform applications require configuration and token; decisions serialize and mail failures remain recoverable", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token,
    BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "local-test-only", RESEND_EMAIL_DOMAIN: "example.test" });
  let fail = false;
  const messages: Array<{ text: string }> = [];
  let hold: Promise<void> | null = null;
  let started = () => {};
  t.mock.method(globalThis, "fetch", async (url: string, options: RequestInit) => {
    assert.equal(url, "https://api.resend.com/emails");
    messages.push(JSON.parse(String(options.body)));
    started();
    if (hold) await hold;
    return Response.json({}, { status: fail ? 500 : 200 });
  });
  const row = await application();
  const approve = { action: "approve", expectedStatus: "pending" };
  for (const enabled of [false, true]) {
    process.env.WAKA_EARLY_ACCESS_SINCE = enabled ? "2030-01-01T00:00:00Z" : "";
    for (const configured of [false, true]) {
      process.env.WAKA_PLATFORM_API_TOKEN = configured ? token : "";
      assert.equal((await listPlatformEarlyAccess(request(undefined, "wrong"))).status, enabled && configured ? 401 : 404);
      assert.equal((await getPlatformEarlyAccess(request(undefined, "wrong"), row.id)).status, enabled && configured ? 401 : 404);
      assert.equal((await reviewPlatformEarlyAccess(request(approve, ""), row.id)).status, enabled && configured ? 401 : 404);
    }
  }
  const listed = await listPlatformEarlyAccess(request());
  assert.equal(listed.status, 200);
  assert.ok(ListPlatformEarlyAccessResponseSchema.parse(await listed.json()).applications.some(item => item.id === row.id));
  let release!: () => void;
  hold = new Promise(resolve => { release = resolve; });
  const sending = new Promise<void>(resolve => { started = resolve; });
  const first = reviewPlatformEarlyAccess(request(approve), row.id);
  await sending;
  const concurrent = await reviewPlatformEarlyAccess(request(approve), row.id);
  assert.equal(concurrent.status, 200);
  assert.equal(ReviewPlatformEarlyAccessResponseSchema.parse(await concurrent.json()).emailSent, false);
  release(); hold = null;
  const approved = ReviewPlatformEarlyAccessResponseSchema.parse(await (await first).json());
  assert.equal(approved.emailSent, true);
  assert.equal(messages.length, 1);
  const firstToken = messages[0].text.match(/\/welcome\/([A-Za-z0-9_-]+)/)![1];
  const welcome = await earlyAccessWelcome(firstToken);
  assert.equal(welcome?.email, row.email);
  assert.equal(welcome?.locale, "en");
  assert.equal(welcome?.expired, false);
  assert.equal((await db.query.earlyAccessApplication.findFirst({ where: { id: row.id } }))?.claimedAt, null);
  assert.equal(await earlyAccessWelcome("invalid"), null);
  const repeated = await reviewPlatformEarlyAccess(request(approve), row.id);
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), { application: approved.application, emailSent: false });
  assert.deepEqual(GetPlatformEarlyAccessResponseSchema.parse(await (await getPlatformEarlyAccess(request(), row.id)).json()), { application: approved.application });
  assert.equal((await getPlatformEarlyAccess(request(), randomUUID())).status, 404);
  assert.equal(messages.length, 1);

  const nearEnd = new Date(Date.now() - 364 * 86_400_000);
  await db.update(tables.earlyAccessApplication).set({ reviewedAt: nearEnd }).where(eq(tables.earlyAccessApplication.id, row.id));
  const original = await db.query.earlyAccessApplication.findFirst({ where: { id: row.id } });
  fail = true;
  const failed = await reviewPlatformEarlyAccess(request({ action: "resend", expectedStatus: "approved" }), row.id);
  const failure = ReviewPlatformEarlyAccessResponseSchema.parse(await failed.json());
  assert.equal(failure.emailSent, false);
  assert.equal(failure.application.approvalEmailSentAt, null);
  assert.equal(await earlyAccessWelcome(firstToken), null);
  assert.notEqual((await db.query.earlyAccessApplication.findFirst({ where: { id: row.id } }))?.tokenHash, original?.tokenHash);
  fail = false;
  const resent = ReviewPlatformEarlyAccessResponseSchema.parse(await (await reviewPlatformEarlyAccess(request({ action: "resend", expectedStatus: "approved" }), row.id)).json());
  assert.equal(resent.emailSent, true);
  assert.equal(resent.application.reviewedAt, nearEnd.toISOString());
  assert.equal(resent.application.expiresAt, new Date(nearEnd.getTime() + 365 * 86_400_000).toISOString());
  const updated = await db.query.earlyAccessApplication.findFirst({ where: { id: row.id } });
  assert.notEqual(updated?.tokenHash, original?.tokenHash);
  assert.match(messages.at(-1)!.text, /This approval and link expire on/);
  assert.ok(!JSON.stringify(resent).includes("tokenHash"));
  assert.equal(await earlyAccessWelcome(firstToken), null);
  const currentToken = messages.at(-1)!.text.match(/\/welcome\/([A-Za-z0-9_-]+)/)![1];
  await db.update(tables.earlyAccessApplication).set({ reviewedAt: new Date(Date.now() - 365 * 86_400_000) }).where(eq(tables.earlyAccessApplication.id, row.id));
  assert.equal((await earlyAccessWelcome(currentToken))?.expired, true);
  assert.equal((await reviewPlatformEarlyAccess(request({ action: "resend", expectedStatus: "approved" }), row.id)).status, 409);
  assert.equal(messages.length, 3);
  await db.update(tables.earlyAccessApplication).set({ claimedAt: new Date() }).where(eq(tables.earlyAccessApplication.id, row.id));
  for (const action of ["approve", "decline", "resend"]) {
    assert.equal((await reviewPlatformEarlyAccess(request({ action, expectedStatus: "approved" }), row.id)).status, 409);
  }
  const second = await application();
  assert.equal((await reviewPlatformEarlyAccess(request({ action: "decline", expectedStatus: "pending" }), second.id)).status, 200);
  assert.equal(messages.length, 3);
  const declined = (await (await getPlatformEarlyAccess(request(), second.id)).json()).application;
  assert.deepEqual(await (await reviewPlatformEarlyAccess(request({ action: "decline", expectedStatus: "pending" }), second.id)).json(), { application: declined, emailSent: false });
  assert.equal((await reviewPlatformEarlyAccess(request({ action: "approve", expectedStatus: "pending" }), second.id)).status, 409);
  assert.equal((await reviewPlatformEarlyAccess(request({ action: "approve", expectedStatus: "declined" }), second.id)).status, 200);
  assert.equal(messages.length, 4);
});

test("a decline has its own 90-day clock and can be approved after the original submission clock", async t => {
  t.mock.property(process, "env", { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token,
    BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "resend_local_fixture", RESEND_EMAIL_DOMAIN: "example.test" });
  let sent = 0;
  t.mock.method(globalThis, "fetch", async () => { sent++; return Response.json({}); });
  const row = await application();
  const day = 86_400_000;
  const now = Date.now();
  const day0 = new Date(now - 95 * day);
  const day20 = new Date(now - 75 * day);
  const day110 = new Date(now + 15 * day);
  await db.update(tables.earlyAccessApplication).set({ status: "declined", createdAt: day0, reviewedAt: day20 }).where(eq(tables.earlyAccessApplication.id, row.id));
  await pruneEarlyAccessApplications(new Date(now));
  const before = GetPlatformEarlyAccessResponseSchema.parse(await (await getPlatformEarlyAccess(request(), row.id)).json()).application;
  assert.equal(before.deletesAt, day110.toISOString());
  assert.equal((await submitEarlyAccessApplication(new Request("http://localhost/api/early-access/apply", { method: "POST", body: JSON.stringify({
    email: row.email, company: "Changed", role: row.role, companySize: row.companySize, companyKind: row.companyKind,
    chatApps: row.chatApps, tools: row.tools, firstTask: row.firstTask, locale: row.locale, sourcePage: row.sourcePage,
  }) }))).status, 200);
  assert.deepEqual((await (await getPlatformEarlyAccess(request(), row.id)).json()).application, before);
  const response = await reviewPlatformEarlyAccess(request({ action: "approve", expectedStatus: "declined" }), row.id);
  assert.equal(response.status, 200);
  const approved = ReviewPlatformEarlyAccessResponseSchema.parse(await response.json());
  assert.equal(approved.emailSent, true);
  assert.equal(approved.application.deletesAt, null);
  assert.ok(Date.parse(approved.application.reviewedAt!) >= now);
  assert.equal(Date.parse(approved.application.expiresAt!) - Date.parse(approved.application.reviewedAt!), 365 * day);
  assert.equal(sent, 1);
  await pruneEarlyAccessApplications(day110);
  assert.equal((await getPlatformEarlyAccess(request(), row.id)).status, 200);
});

test("an application whose 90 days are over cannot be reviewed before the cleanup has deleted it", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token,
    BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "local-test-only", RESEND_EMAIL_DOMAIN: "example.test" });
  let sent = 0;
  t.mock.method(globalThis, "fetch", async () => { sent++; return Response.json({}); });
  const ago = (days: number, ms = 0) => new Date(Date.now() - days * 86_400_000 + ms);
  const table = tables.earlyAccessApplication;
  for (const { status, action, dates } of [
    { status: "pending", action: "approve", dates: { createdAt: ago(90) } },
    { status: "pending", action: "decline", dates: { createdAt: ago(90) } },
    { status: "declined", action: "approve", dates: { createdAt: ago(110), reviewedAt: ago(90) } },
  ] as const) {
    const row = await application();
    const [due] = await db.update(table).set({ status, ...dates }).where(eq(table.id, row.id)).returning();
    const response = await reviewPlatformEarlyAccess(request({ action, expectedStatus: status }), row.id);
    assert.equal(response.status, 409, `${action} on ${status}`);
    assert.equal((await response.json()).application.status, status);
    assert.deepEqual(await db.query.earlyAccessApplication.findFirst({ where: { id: row.id } }), due);
    assert.equal(sent, 0);
    // A minute before the end it still works.
    await db.update(table).set(status === "pending" ? { createdAt: ago(90, 60_000) } : { reviewedAt: ago(90, 60_000) }).where(eq(table.id, row.id));
    assert.equal((await reviewPlatformEarlyAccess(request({ action, expectedStatus: status }), row.id)).status, 200);
    assert.equal(sent, action === "approve" ? 1 : 0);
    sent = 0;
  }
});

test("a decision that names the submission it was made on never applies to another one", async t => {
  t.mock.property(process, "env", { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token,
    BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "local-test-only", RESEND_EMAIL_DOMAIN: "example.test" });
  let sent = 0;
  t.mock.method(globalThis, "fetch", async () => { sent++; return Response.json({}); });
  const table = tables.earlyAccessApplication;
  const stored = (id: string) => db.query.earlyAccessApplication.findFirst({ where: { id } });
  const read = async (id: string) => GetPlatformEarlyAccessResponseSchema.parse(await (await getPlatformEarlyAccess(request(), id)).json()).application;
  const review = (id: string, action: string, expectedStatus: string, expectedCreatedAt?: unknown) =>
    reviewPlatformEarlyAccess(request({ action, expectedStatus, expectedCreatedAt }), id);

  const row = await application();
  // The column holds microseconds here, and the API shows milliseconds.
  await db.update(table).set({ createdAt: sql`date_trunc('milliseconds', now()) + interval '999 microseconds'` }).where(eq(table.id, row.id));
  const first = (await read(row.id)).createdAt;
  const untouched = await stored(row.id);
  for (const malformed of ["", "yesterday", "2030-01-01", "2030-02-30T00:00:00.000Z", first.replace("Z", "+00:00"), Date.parse(first), null]) {
    const response = await review(row.id, "approve", "pending", malformed);
    assert.equal(response.status, 400, String(malformed));
    assert.deepEqual(await response.json(), { error: "invalid_request" });
  }
  // A valid date that Postgres itself cannot read is only another submission.
  assert.equal((await review(row.id, "approve", "pending", "0000-01-01T00:00:00.000Z")).status, 409);
  assert.deepEqual(await stored(row.id), untouched);

  assert.equal((await resubmit(row, "Changed")).status, 200);
  const changed = await read(row.id);
  assert.deepEqual([changed.id, changed.company], [row.id, "Changed"]);
  const pending = await stored(row.id);
  for (const action of ["approve", "decline"]) {
    const response = await review(row.id, action, "pending", first);
    assert.equal(response.status, 409, action);
    assert.deepEqual(await response.json(), { error: "conflict", application: changed });
    assert.deepEqual(await stored(row.id), pending);
  }
  assert.equal(sent, 0);

  // Repeating a decision is a replay for the answers it was made on, or without the field. It is a conflict for others.
  const approved = ReviewPlatformEarlyAccessResponseSchema.parse(await (await review(row.id, "approve", "pending", changed.createdAt)).json());
  assert.deepEqual([approved.application.status, approved.application.company, approved.application.createdAt, approved.emailSent], ["approved", "Changed", changed.createdAt, true]);
  for (const same of [changed.createdAt, undefined]) {
    const response = await review(row.id, "approve", "pending", same);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { application: approved.application, emailSent: false });
  }
  const conflict = await review(row.id, "approve", "pending", first);
  assert.equal(conflict.status, 409);
  assert.deepEqual(await conflict.json(), { error: "conflict", application: approved.application });
  assert.equal(sent, 1);

  // A refused resend keeps the link that was sent.
  const link = (await stored(row.id))?.tokenHash;
  assert.equal((await review(row.id, "resend", "approved", first)).status, 409);
  assert.deepEqual([(await stored(row.id))?.tokenHash, sent], [link, 1]);
  const resent = await review(row.id, "resend", "approved", changed.createdAt);
  assert.equal(resent.status, 200);
  assert.equal((await resent.json()).emailSent, true);
  assert.notEqual((await stored(row.id))?.tokenHash, link);
  assert.equal(sent, 2);

  const second = await application();
  const { createdAt } = await read(second.id);
  for (let i = 0; i < 2; i++) assert.equal((await review(second.id, "decline", "pending", createdAt)).status, 200);
  assert.equal((await review(second.id, "decline", "pending", first)).status, 409);
  assert.equal((await review(second.id, "approve", "declined", first)).status, 409);
  assert.equal((await stored(second.id))?.status, "declined");
  assert.equal(sent, 2);
  assert.equal((await review(second.id, "approve", "declined", createdAt)).status, 200);
  assert.equal(sent, 3);
});

test("a decision and a new submission that wait for the same row: the first one wins", async t => {
  t.mock.property(process, "env", { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token,
    BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "local-test-only", RESEND_EMAIL_DOMAIN: "example.test" });
  let sent = 0;
  t.mock.method(globalThis, "fetch", async () => { sent++; return Response.json({}); });
  for (const winner of ["submission", "decision"]) {
    const row = await application();
    const { createdAt } = GetPlatformEarlyAccessResponseSchema.parse(await (await getPlatformEarlyAccess(request(), row.id)).json()).application;
    const submit = () => resubmit(row, "Changed");
    const decide = () => reviewPlatformEarlyAccess(request({ action: "approve", expectedStatus: "pending", expectedCreatedAt: createdAt }), row.id);
    const running = await db.transaction(async tx => {
      const { rows: [{ holder }] } = await tx.execute<{ holder: number }>(sql`SELECT pg_backend_pid() AS holder FROM early_access_application WHERE id = ${row.id} FOR UPDATE`);
      /** Both have read what they need and wait in Postgres, in this order, until the row is released. */
      const waiting = async (count: number) => {
        for (const end = performance.now() + 5_000; performance.now() < end;) {
          const { rows } = await db.execute<{ pid: number }>(sql`WITH RECURSIVE queue(pid) AS (SELECT ${holder}::int UNION
            SELECT a.pid FROM pg_stat_activity a JOIN queue ON queue.pid = ANY(pg_blocking_pids(a.pid))) SELECT pid FROM queue`);
          if (rows.length > count) return;
        }
        assert.fail(`${count} statements should wait for the row`);
      };
      const queue = winner === "submission" ? [submit, decide] : [decide, submit];
      const first = queue[0]();
      await waiting(1);
      const second = queue[1]();
      await waiting(2);
      return winner === "submission" ? { submission: first, decision: second } : { submission: second, decision: first };
    });
    assert.equal((await running.submission).status, 200);
    const decision = await running.decision;
    const saved = await db.query.earlyAccessApplication.findFirst({ where: { id: row.id } });
    if (winner === "submission") {
      assert.equal(decision.status, 409);
      assert.equal((await decision.json()).application.company, "Changed");
      assert.deepEqual([saved?.status, saved?.company, saved?.tokenHash, sent], ["pending", "Changed", null, 0]);
    } else {
      assert.equal(decision.status, 200);
      assert.deepEqual([saved?.status, saved?.company, saved?.createdAt.toISOString(), sent], ["approved", "Test company", createdAt, 1]);
    }
  }
});

test("application lists paginate tied timestamps and search literal email or company substrings", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token });
  const company = `Paging_${randomUUID()}`;
  const createdAt = new Date();
  const rows = [];
  for (let i = 0; i < 27; i++) {
    const row = await application();
    await db.update(tables.earlyAccessApplication).set({ company, createdAt }).where(eq(tables.earlyAccessApplication.id, row.id));
    rows.push(row);
  }
  const first = ListPlatformEarlyAccessResponseSchema.parse(await (await listPlatformEarlyAccess(request(undefined, token, `?q=${company}`))).json());
  assert.equal(first.applications.length, 25);
  const filtered = ListPlatformEarlyAccessResponseSchema.parse(await (await listPlatformEarlyAccess(request(undefined, token, "?status=declined&q=absent"))).json());
  assert.ok(filtered.pendingCount >= 27);
  assert.ok(first.pendingCount >= 27);
  assert.ok(first.nextCursor);
  const second = ListPlatformEarlyAccessResponseSchema.parse(await (await listPlatformEarlyAccess(request(undefined, token, `?q=${company}&cursor=${first.nextCursor}`))).json());
  assert.equal(second.applications.length, 2);
  assert.equal(second.nextCursor, null);
  assert.deepEqual([...first.applications, ...second.applications].map(row => row.id), rows.map(row => row.id).sort());
  const found = ListPlatformEarlyAccessResponseSchema.parse(await (await listPlatformEarlyAccess(request(undefined, token, `?q=${rows[0].email.slice(0, 20)}`))).json());
  assert.deepEqual(found.applications.map(row => row.id), [rows[0].id]);
});

test("a new application replaces an unused one whose time is up, before the cleanup has run", async t => {
  t.mock.property(process, "env", { ...process.env, NODE_ENV: "test", VERCEL_ENV: "", WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token });
  const ago = (days: number, ms = 0) => new Date(Date.now() - days * 86_400_000 + ms);
  const table = tables.earlyAccessApplication;
  for (const { status, dates, replaced } of [
    { status: "approved", dates: { reviewedAt: ago(365) }, replaced: true },
    { status: "approved", dates: { reviewedAt: ago(365, 60_000) }, replaced: false },
    { status: "approved", dates: { reviewedAt: ago(400), claimedAt: ago(390) }, replaced: false },
    { status: "declined", dates: { reviewedAt: ago(90) }, replaced: true },
    { status: "declined", dates: { reviewedAt: ago(90, 60_000) }, replaced: false },
  ] as const) {
    const row = await application();
    const link = randomBytes(32).toString("base64url");
    const [old] = await db.update(table).set({ status, createdAt: ago(410), approvalEmailSentAt: ago(400), ...dates,
      tokenHash: createHash("sha256").update(link).digest("hex") }).where(eq(table.id, row.id)).returning();
    if (status === "approved") assert.equal((await earlyAccessWelcome(link))?.expired, replaced);
    const response = await submitEarlyAccessApplication(new Request("http://localhost/api/early-access/apply", { method: "POST", body: JSON.stringify({
      email: row.email, company: "Applied again", role: row.role, companySize: row.companySize, companyKind: row.companyKind,
      chatApps: row.chatApps, tools: row.tools, firstTask: row.firstTask, locale: row.locale, sourcePage: row.sourcePage,
    }) }));
    assert.deepEqual(await response.json(), { accepted: true });
    await pruneEarlyAccessApplications();
    const saved = await db.query.earlyAccessApplication.findFirst({ where: { email: row.email } });
    if (!replaced) {
      assert.deepEqual(saved, old, `${status} is kept`);
      continue;
    }
    assert.deepEqual([saved?.company, saved?.status, saved?.reviewedAt, saved?.tokenHash, saved?.approvalEmailSentAt], ["Applied again", "pending", null, null, null]);
    const listed = ListPlatformEarlyAccessResponseSchema.parse(await (await listPlatformEarlyAccess(request(undefined, token, `?status=pending&q=${encodeURIComponent(row.email)}`))).json());
    assert.deepEqual(listed.applications.map(item => item.email), [row.email]);
    assert.equal(await earlyAccessWelcome(link), null);
    assert.equal(await hasEarlyAccess({ email: row.email, emailVerified: true, createdAt: new Date("2030-02-01T00:00:00Z") }), false);
  }
});

test("reviewers see earlier credits and other applications of a tagged address, on any domain", async t => {
  t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2030-01-01T00:00:00Z", WAKA_PLATFORM_API_TOKEN: token });
  const ids: string[] = [], claims: string[] = [];
  t.after(async () => {
    await db.delete(tables.earlyAccessApplication).where(inArray(tables.earlyAccessApplication.id, ids));
    await db.delete(tables.starterCreditClaim).where(inArray(tables.starterCreditClaim.identityHash, claims));
  });
  const apply = async (email: string, used = false) => {
    const row = await application();
    ids.push(row.id);
    await db.update(tables.earlyAccessApplication).set({ email, ...(used && { status: "approved" as const, reviewedAt: new Date(), claimedAt: new Date() }) })
      .where(eq(tables.earlyAccessApplication.id, row.id));
    return async () => {
      const item = GetPlatformEarlyAccessResponseSchema.parse(await (await getPlatformEarlyAccess(request(), row.id)).json()).application;
      return [item.hadCredits, item.sameAddressApplied];
    };
  };
  const name = randomUUID();
  // The plain address had the starter offer: its tags show it, other people and other domains do not.
  claims.push(...starterClaimHashes({ email: `${name}@example.test`, emailVerified: true, accounts: [] }).primaryHashes);
  await db.insert(tables.starterCreditClaim).values(claims.map(identityHash => ({ identityHash })));
  assert.deepEqual(await (await apply(`${name}+two@example.test`))(), [true, false]);
  assert.deepEqual(await (await apply(`${name}+a+b@example.test`))(), [true, true]);
  assert.deepEqual(await (await apply(`${name}x+two@example.test`))(), [false, false]);
  assert.deepEqual(await (await apply(`${name}+two@other.test`))(), [false, false]);

  // Applications that wait at the same time show each other. Only a used one says that there were credits.
  const other = randomUUID();
  const plain = await apply(`${other}@example.test`);
  assert.deepEqual(await plain(), [false, false]);
  const second = await apply(`${other}+two@example.test`);
  assert.deepEqual([await plain(), await second()], [[false, true], [false, true]]);
  await apply(`${other}+one+more@example.test`, true);
  assert.deepEqual([await plain(), await second()], [[true, true], [true, true]]);
  // An address that starts with + has no name to fall back to.
  assert.deepEqual(await (await apply(`+${other}@example.test`))(), [false, false]);
});
