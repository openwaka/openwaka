import { createReminder, db, readStarterOffer, requireRow, tables, whereSql } from "@waka/db";

import { and, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setSessionResolverForTests } from "../auth/session-user";
import { requireOrgMember } from "./org-context";
import { listChannelsForOrg } from "./channels-api";
import { REMINDER_LIST_FINISHED, cancelReminderForOrg, listRemindersForOrg, updateReminderForOrg } from "./reminders-api";
import { POST as postReminder } from "../../app/api/orgs/[orgId]/reminders/route";
import { POST as runReminder } from "../../app/api/orgs/[orgId]/reminders/[reminderId]/run/route";
import { GET as getBilling } from "../../app/api/orgs/[orgId]/billing/route";
import { POST as requestCredits } from "../../app/api/orgs/[orgId]/billing/credit-request/route";

const orgA = randomUUID();
const orgB = randomUUID();
const userA = randomUUID();
const userB = randomUUID();
const outsider = randomUUID();
const memberUser = randomUUID();

after(async () => {
  await db.delete(tables.connection).where(inArray(tables.connection.organizationId, [orgA, orgB]));
  await db.delete(tables.reminderOccurrence).where(whereSql("reminderOccurrence", { reminder: { organizationId: { in: [orgA, orgB] } } }));
  await db.delete(tables.reminder).where(inArray(tables.reminder.organizationId, [orgA, orgB]));
  await db.delete(tables.member).where(inArray(tables.member.organizationId, [orgA, orgB]));
  await db.delete(tables.organization).where(inArray(tables.organization.id, [orgA, orgB]));
  await db.delete(tables.user).where(inArray(tables.user.id, [userA, userB, outsider, memberUser]));
  await db.$client.end();
});

async function seed() {
  for (const [id, email] of [
    [userA, `a_${userA}@example.com`],
    [userB, `b_${userB}@example.com`],
    [outsider, `o_${outsider}@example.com`],
    [memberUser, `m_${memberUser}@example.com`],
  ] as const) {
    await db.insert(tables.user).values({ id, name: id.slice(0, 8), email });
  }
  for (const [id, name] of [
    [orgA, "Org A"],
    [orgB, "Org B"],
  ] as const) {
    await db.insert(tables.organization).values({ id, name, slug: `slug-${id.slice(0, 8)}` });
  }
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: userA, role: "admin" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgB, userId: userB, role: "admin" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: memberUser, role: "member" });
}

describe("org API tenancy", () => {
  before(async () => {
    await seed();
  });

  it("serves Billing to team members while enabled and grants each unlocked starter stage once", async () => {
    const prior = process.env.WAKA_BILLING;
    const params = { params: Promise.resolve({ orgId: orgA }) };
    const request = new Request(`http://localhost/api/orgs/${orgA}/billing`);
    try {
      process.env.WAKA_BILLING = "true";
      setSessionResolverForTests(async () => userA);
      assert.equal((await getBilling(request, params)).status, 404);
      assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, orgA)), 0);
      process.env.WAKA_BILLING = "1";
      setSessionResolverForTests(async () => outsider);
      assert.equal((await getBilling(request, params)).status, 404);
      assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, orgA)), 0);
      setSessionResolverForTests(async () => memberUser);
      await db.update(tables.user).set({ emailVerified: true }).where(inArray(tables.user.id, [userA, memberUser]));
      for (const response of await Promise.all([getBilling(request, params), getBilling(request, params)])) {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), {
          // Two members unlock the team stage with signup; Slack and the other chat apps are still to do.
          balanceMicros: "12500000", periodMicros: "12500000",
          breakdown: { rolledOverMicros: "0", planMicros: "0", topUpMicros: "0", freeMicros: "12500000" },
          freeExpiresAt: null,
          runway: { dailyMicros: "0", runOutAt: null },
          starter: {
            totalMicros: "25000000",
            locked: [{ stage: "slack", amountMicros: "10000000" }, { stage: "chat_app", amountMicros: "2500000" }],
          },
          subscription: null, continuing: { own: [], others: 0 },
        });
      }
      setSessionResolverForTests(async () => userA);
      const large = await db.insert(tables.creditGrant).values({
        organizationId: orgA, source: "manual", amountMicros: BigInt("9007199254740993"),
        remainingMicros: BigInt("9007199254740993"),
      }).returning().then(([row]) => requireRow(row));
      for (const response of await Promise.all([getBilling(request, params), getBilling(request, params)])) {
        assert.equal(response.status, 200);
        const body = await response.json();
        assert.equal(body.balanceMicros, "9007199267240993");
        assert.equal(body.periodMicros, "12500000");
        assert.deepEqual(body.grants.map(({ source }: { source: string }) => source), ["manual", "starter", "starter_team"]);
        assert.equal(body.grants[0].amountMicros, String(large.amountMicros));
        assert.equal(body.grants[0].expiresAt, null);
      }
      for (const source of ["starter", "starter_team"] as const) {
        assert.equal(await db.$count(tables.creditGrant, and(eq(tables.creditGrant.organizationId, orgA), eq(tables.creditGrant.source, source))), 1);
      }
    } finally {
      if (prior === undefined) delete process.env.WAKA_BILLING;
      else process.env.WAKA_BILLING = prior;
      setSessionResolverForTests();
    }
  });

  it("shows no starter offer when every starter stage is set to 0", async () => {
    const prior = { ...process.env };
    const params = { params: Promise.resolve({ orgId: orgB }) };
    const off = { WAKA_STARTER_USD: "0", WAKA_STARTER_SLACK_USD: "0", WAKA_STARTER_CHAT_APP_USD: "0", WAKA_STARTER_TEAM_USD: "0" };
    try {
      Object.assign(process.env, { WAKA_BILLING: "1", ...off });
      assert.ok(await readStarterOffer(orgB), "the team is eligible; only the amounts are off");
      setSessionResolverForTests(async () => userB);
      const response = await getBilling(new Request(`http://localhost/api/orgs/${orgB}/billing`), params);
      assert.equal(response.status, 200);
      assert.equal((await response.json()).starter, null);
      assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, orgB)), 0);
    } finally {
      process.env = prior;
      setSessionResolverForTests();
    }
  });

  it("emails a member's request for credits to the verified admins once every 10 minutes", async (t) => {
    const prior = { ...process.env };
    const params = { params: Promise.resolve({ orgId: orgA }) };
    const post = () => requestCredits(new Request(`http://localhost/api/orgs/${orgA}/billing/credit-request`, { method: "POST" }), params);
    const sends: { to: string[]; subject: string; text: string }[] = [];
    t.mock.method(globalThis, "fetch", async (url: string, request: RequestInit) => {
      assert.equal(url, "https://api.resend.com/emails");
      sends.push(JSON.parse(String(request.body)));
      return new Response("{}");
    });
    try {
      Object.assign(process.env, { WAKA_BILLING: "1", RESEND_API_KEY: "re_test_fixture", RESEND_EMAIL_DOMAIN: "example.test", BETTER_AUTH_URL: "http://localhost:3000" });
      setSessionResolverForTests(async () => outsider);
      assert.equal((await post()).status, 404);
      setSessionResolverForTests(async () => memberUser);
      await db.update(tables.user).set({ emailVerified: false }).where(eq(tables.user.id, userA));
      assert.equal((await post()).status, 409, "no verified admin to ask");
      await db
        .update(tables.user)
        .set({ emailVerified: true, name: "Ada", locale: "zh" })
        .where(eq(tables.user.id, userA))
        .returning()
        .then(([row]) => requireRow(row));
      const response = await post();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { admins: ["Ada"] });
      assert.equal(sends.length, 1);
      assert.equal(sends[0]!.to[0], `a_${userA}@example.com`);
      assert.match(sends[0]!.subject, /请你补充 Setall 积分/);
      assert.ok(sends[0]!.text.includes("http://localhost:3000/billing"));
      assert.equal((await post()).status, 429);
      assert.equal(sends.length, 1);
      process.env.WAKA_BILLING = "";
      assert.equal((await post()).status, 404);
    } finally {
      process.env = prior;
      setSessionResolverForTests();
    }
  });

  it("membership gate: outsider and cross-org get not_found, not enumerable data", async () => {


    const reqOut = new Request("http://localhost/api/orgs/x");
    setSessionResolverForTests(async () => outsider);
    const denied = await requireOrgMember(reqOut, orgA);
    assert.equal(denied.ok, false);
    if (!denied.ok) {
      assert.equal(denied.status, 404);
      assert.equal(denied.error, "not_found");
    }

    const reqB = new Request("http://localhost/api/orgs/x");
    setSessionResolverForTests(async () => userB);
    const cross = await requireOrgMember(reqB, orgA);
    setSessionResolverForTests();
    assert.equal(cross.ok, false);
    if (!cross.ok) assert.equal(cross.status, 404);
  });

  it("reminders empty/error and cancel stay org-scoped", async () => {
    const empty = await listRemindersForOrg({ organizationId: orgA, userId: userA });
    // may already have none
    assert.ok(Array.isArray(empty.items));

    const daily = { kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5, 6, 7] } as const;
    const reminder = await createReminder({
      organizationId: orgA,
      visibility: "personal",
      createdByUserId: userA,
      title: "daily",
      instruction: "x",
      timeZone: "Asia/Shanghai",
      schedule: { ...daily, weekdays: [...daily.weekdays] },
    });
    const other = await createReminder({
      organizationId: orgB,
      visibility: "personal",
      createdByUserId: userB,
      title: "secret",
      instruction: "y",
      timeZone: "Asia/Shanghai",
      schedule: { ...daily, weekdays: [...daily.weekdays] },
    });

    const listA = await listRemindersForOrg({ organizationId: orgA, userId: userA });
    assert.equal(listA.items.some((r) => r.id === reminder.id), true);
    assert.equal(listA.items.some((r) => r.id === other.id), false);

    const cancelCross = await cancelReminderForOrg(
      { organizationId: orgA, userId: userA },
      other.id,
    );
    assert.deepEqual(cancelCross, { ok: false, error: "not_found" });
  });

  it("lists every unfinished task and caps only the finished ones", async () => {
    const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);
    const base = { organizationId: orgB, visibility: "org", instruction: "x", timeZone: "UTC", kind: "interval", everyMinutes: 60, localStart: new Date("2026-01-01T09:00:00Z") };
    // The oldest rows: a running and a paused recurring task, created before 101 finished ones.
    await db.insert(tables.reminder).values([
        { ...base, title: "old active", status: "active", createdAt: at(10_000) },
        { ...base, title: "old paused", status: "paused", createdAt: at(9_999) },
        ...Array.from({ length: REMINDER_LIST_FINISHED + 1 }, (_, i) => ({
          ...base, title: `done ${i}`, status: i % 2 ? "completed" : "cancelled", createdAt: at(1_000 - i),
        })),
      ]);
    const list = await listRemindersForOrg({ organizationId: orgB, userId: userB });
    const titles = list.items.map((item) => item.title);
    assert.ok(titles.includes("old active") && titles.includes("old paused"));
    assert.equal(list.items.filter((item) => item.status === "completed" || item.status === "cancelled").length, REMINDER_LIST_FINISHED);
    assert.equal(titles.includes("done 0"), false, "the oldest finished task is the one left out");
    assert.equal(list.hasMore, true);
    await db.delete(tables.reminder).where(and(eq(tables.reminder.organizationId, orgB), eq(tables.reminder.title, "done 0")));
    assert.equal((await listRemindersForOrg({ organizationId: orgB, userId: userB })).hasMore, false);
  });

  it("rejects a reminder aimed at a channel that is not really connected", async () => {
    setSessionResolverForTests(async () => userA);
    const body = {
      title: "Needs a channel",
      instruction: "ping",
      schedule: { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5] },
    };
    const create = () => postReminder(
      new Request("http://localhost/api/orgs/x", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ orgId: orgA }) },
    );
    const denied = await create();
    assert.equal(denied.status, 400);
    // The web creates tasks only for the creator's own WhatsApp conversation; without a link it is refused.
    assert.equal((await denied.json()).error, "channel_not_connected");

    // Another member's linked WhatsApp does not count for userA.
    const memberRow = await db.query.member.findFirst({ where: { organizationId: orgA, userId: memberUser }, columns: { id: true } }).then(requireRow);
    await db.insert(tables.whatsappBinding).values({ memberId: memberRow.id, waUserId: `wa-member-${orgA}`, boundAt: new Date() });
    const otherMember = await create();
    assert.equal(otherMember.status, 400);
    assert.equal((await otherMember.json()).error, "channel_not_connected");

    // Once userA links their own WhatsApp, the task can be created and run now.
    const ownRow = await db.query.member.findFirst({ where: { organizationId: orgA, userId: userA }, columns: { id: true } }).then(requireRow);
    await db.insert(tables.whatsappBinding).values({ memberId: ownRow.id, waUserId: `wa-own-${orgA}`, boundAt: new Date() });
    const created = await create();
    assert.equal(created.status, 201);
    const createdBody = (await created.json()) as { reminder: { id: string } };
    const ran = await runReminder(
      new Request("http://localhost/api/orgs/x", { method: "POST" }),
      { params: Promise.resolve({ orgId: orgA, reminderId: createdBody.reminder.id }) },
    );
    assert.equal(ran.status, 201);
    const ranBody = (await ran.json()) as { deferred?: boolean };
    assert.equal(ranBody.deferred, true);
    const queued = await db.query.reminderOccurrence.findFirst({ where: { reminderId: createdBody.reminder.id } }).then((row) => row ?? null);
    assert.equal(queued?.status, "pending");
    assert.equal(queued?.messageId, null);

    // After the link is removed, running now is refused and nothing is queued.
    await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, ownRow.id)).returning().then(([row]) => requireRow(row));
    const offline = await runReminder(
      new Request("http://localhost/api/orgs/x", { method: "POST" }),
      { params: Promise.resolve({ orgId: orgA, reminderId: createdBody.reminder.id }) },
    );
    assert.equal(offline.status, 400);
    assert.equal((await offline.json()).error, "channel_not_connected");
    await db.delete(tables.whatsappBinding).where(whereSql("whatsappBinding", { member: { organizationId: orgA } }));
    setSessionResolverForTests();
  });

  it("reminder edits stay on the org row and do not revive a cancel", async () => {
    const reminder = await createReminder({
      organizationId: orgA,
      visibility: "personal",
      createdByUserId: userA,
      title: "before",
      instruction: "old",
      timeZone: "Asia/Shanghai",
      schedule: { kind: "once", at: "2099-01-01T09:00" },
    });
    const updated = await updateReminderForOrg(
      { organizationId: orgA, userId: userA },
      reminder.id,
      { title: "after", status: "paused" },
    );
    assert.ok(updated.ok);
    assert.equal(updated.reminder?.status, "paused");
    assert.equal(updated.reminder?.title, "after");
    await cancelReminderForOrg({ organizationId: orgA, userId: userA }, reminder.id);
    const revived = await updateReminderForOrg(
      { organizationId: orgA, userId: userA },
      reminder.id,
      { status: "active" },
    );
    assert.equal(revived.ok, false);
    assert.equal(revived.error, "not_found");
  });

  it("pause and resume rewrite nextRunAt in the same update, without a heal pass", async () => {
    const reminder = await createReminder({
      organizationId: orgA,
      visibility: "personal",
      createdByUserId: userA,
      title: "resume me",
      instruction: "ping",
      timeZone: "Asia/Shanghai",
      schedule: { kind: "once", at: "2099-01-01T09:00" },
    });
    const actor = { organizationId: orgA, userId: userA };
    const paused = await updateReminderForOrg(actor, reminder.id, { status: "paused" });
    assert.equal(paused.reminder?.nextRunAt, null);
    const resumed = await updateReminderForOrg(actor, reminder.id, { status: "active" });
    assert.equal(resumed.reminder?.status, "active");
    assert.equal(resumed.reminder?.nextRunAt, reminder.nextRunAt?.toISOString());
    assert.equal((await db.query.reminder.findFirst({ where: { id: reminder.id } }).then(requireRow)).scheduleVersion, reminder.scheduleVersion + 2);
    await db.delete(tables.reminder).where(eq(tables.reminder.id, reminder.id)).returning().then(([row]) => requireRow(row));
  });

  it("lists WhatsApp only with a complete configuration and follows the member's own link", async (t) => {
    const settings = {
      WHATSAPP_DISPLAY_NUMBER: "+55 11 90000-0000",
      WHATSAPP_PHONE_NUMBER_ID: "1000001",
      WHATSAPP_ACCESS_TOKEN: "test-token",
      WHATSAPP_APP_SECRET: "test-secret",
      WHATSAPP_VERIFY_TOKEN: "test-verify-token",
    };
    const original = Object.fromEntries(Object.keys(settings).map((key) => [key, process.env[key]]));
    t.after(() => {
      for (const [key, value] of Object.entries(original)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    });
    Object.assign(process.env, settings);
    delete process.env.WHATSAPP_VERIFY_TOKEN;
    assert.deepEqual((await listChannelsForOrg({ organizationId: orgA, userId: userA })).channels, []);

    process.env.WHATSAPP_VERIFY_TOKEN = settings.WHATSAPP_VERIFY_TOKEN;
    const before = (await listChannelsForOrg({ organizationId: orgA, userId: userA })).channels;
    assert.equal(before.length, 1);
    assert.equal(before[0]?.platform, "whatsapp");
    assert.equal(before[0]?.phase, "not_bound");
    assert.equal(before[0]?.live, false);
    assert.equal(before[0]?.canDeliver, false);
    assert.equal(before[0]?.canManage, true);

    const memberRow = await db.query.member.findFirst({ where: { organizationId: orgA, userId: userA }, columns: { id: true } }).then(requireRow);
    await db.insert(tables.whatsappBinding).values({ memberId: memberRow.id, waUserId: `wa-${orgA}`, boundAt: new Date(), teamNumber: "5511900000000" });
    const linked = (await listChannelsForOrg({ organizationId: orgA, userId: userA })).channels;
    assert.equal(linked[0]?.phase, "connected");
    assert.equal(linked[0]?.live, true);
    assert.equal(linked[0]?.canDeliver, true);
    // Another team's member is not affected by it.
    assert.equal((await listChannelsForOrg({ organizationId: orgB, userId: userB })).channels[0]?.canDeliver, false);
    await db.delete(tables.whatsappBinding).where(eq(tables.whatsappBinding.memberId, memberRow.id)).returning().then(([row]) => requireRow(row));
  });
});
