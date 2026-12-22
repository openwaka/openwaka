import { createMcpServer, db, requireRow, tables, whereSql } from "@waka/db";

import { eq, inArray } from "drizzle-orm";
import { captureProductEvents } from "../analytics/capture-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, it } from "node:test";
import { setSessionResolverForTests } from "../auth/session-user";
import { createReminderForOrg } from "./reminders-api";
import { soonOnceAt } from "./reminder-view-model";
import { GET as readSetup } from "../../app/api/orgs/[orgId]/setup/route";
import { POST as postReminder } from "../../app/api/orgs/[orgId]/reminders/route";

const orgId = randomUUID();
const alice = randomUUID();
const bob = randomUUID();
const outsider = randomUUID();

function as(userId: string) {
  setSessionResolverForTests(async () => userId);
}

function req(method: string, body?: unknown) {
  return new Request("http://localhost/api/orgs/x", {
    method,
    ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
  });
}

async function progress() {
  const res = await readSetup(req("GET"), { params: Promise.resolve({ orgId }) });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

async function createTask(schedule: unknown) {
  const res = await postReminder(
    req("POST", { title: "Competitor news", instruction: "What did our competitors announce?", schedule, platform: "web" }),
    { params: Promise.resolve({ orgId }) },
  );
  return res.status;
}

before(async () => {
  for (const id of [alice, bob, outsider]) {
    await db.insert(tables.user).values({ id, name: id.slice(0, 8), email: `${id}@example.com` });
  }
  await db.insert(tables.organization).values({ id: orgId, name: "Setup Org", slug: `setup-${orgId.slice(0, 8)}`, timeZone: "Asia/Tokyo" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: alice, role: "admin" });
});

after(async () => {
  setSessionResolverForTests();
  await db.delete(tables.reminderOccurrence).where(whereSql("reminderOccurrence", { reminder: { organizationId: orgId } }));
  await db.delete(tables.reminder).where(eq(tables.reminder.organizationId, orgId));
  await db.delete(tables.message).where(eq(tables.message.organizationId, orgId));
  await db.delete(tables.chat).where(eq(tables.chat.organizationId, orgId));
  await db.delete(tables.mcpServer).where(eq(tables.mcpServer.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [alice, bob, outsider]));
  await db.$client.end();
});

describe("setup progress", () => {
  it("is for team members only", async () => {
    as(outsider);
    assert.equal((await progress()).status, 404);
  });

  it("stores the setup task at its absolute minute across both occurrences of a repeated time", async (context) => {
    await db.update(tables.user).set({ timeZone: "America/New_York" }).where(eq(tables.user.id, alice));
    const events = captureProductEvents(context);
    try {
      for (const [from, zone] of [["2026-11-01T05:15Z", "America/New_York"], ["2026-11-01T06:15Z", "UTC"]] as const) {
        const now = new Date(from);
        const result = await createReminderForOrg({ organizationId: orgId, userId: alice }, {
          title: "Check the forecast", instruction: "Check tomorrow's forecast", platform: "web", entryPoint: "setup", setupTemplate: "edited",
          schedule: { kind: "once", at: soonOnceAt(now) },
        }, now);
        assert.ok(result.ok);
        const pair = [await events.next(), await events.next()];
        const created = pair.find(event => event.event === "waka_scheduled_task_created");
        assert.equal(created?.properties.entry_point, "setup");
        const started = pair.find(event => event.event === "waka_setup_try_started")!;
        assert.equal(started.event, "waka_setup_try_started");
        assert.equal(started.distinct_id, alice);
        assert.equal(started.properties.edited, true);
        assert.equal(started.properties.channel, "web");
        assert.equal(result.reminder.timeZone, zone);
        assert.equal(new Date(result.reminder.nextRunAt!).getTime(), now.getTime() + 120_000);
      }
    } finally {
      await db.update(tables.user).set({ timeZone: null }).where(eq(tables.user.id, alice));
    }
  });

  it("marks each step done from the team's and the member's own state", async () => {
    const saved = process.env;
    try {
      // Only Telegram is set up on this deployment.
      process.env = {
        ...saved,
        TELEGRAM_BOT_TOKEN: "123:test",
        SLACK_CLIENT_ID: "", SLACK_CLIENT_SECRET: "", SLACK_SIGNING_SECRET: "",
        WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_APP_SECRET: "",
        LINQ_API_KEY: "", PHOTON_API_KEY: "",
      };
      as(alice);
      assert.deepEqual((await progress()).body, { apps: ["telegram"], linked: [], tools: false, routine: false, teammates: false });

      const member = await db.query.member.findFirst({ where: { organizationId: orgId, userId: alice }, columns: { id: true } }).then(requireRow);
      // A code issued but not yet sent from Telegram does not count.
      await db.insert(tables.telegramBinding).values({ memberId: member.id, telegramUserId: null, boundAt: null, codeHash: "pending", codeExpiresAt: new Date(Date.now() + 600_000) });
      assert.deepEqual((await progress()).body.linked, []);
      await db.update(tables.telegramBinding).set({ telegramUserId: String(Date.now()), boundAt: new Date(), codeHash: null, codeExpiresAt: null }).where(eq(tables.telegramBinding.memberId, member.id));
      assert.deepEqual((await progress()).body.linked, ["telegram"]);

      // The first task from the setup page runs once, soon: it is accepted, and is not yet a routine.
      assert.equal(await createTask({ kind: "once", at: soonOnceAt() }), 201);
      assert.equal((await progress()).body.routine, false);
      assert.equal(await createTask({ kind: "weekly", time: "09:00", weekdays: [1] }), 201);
      assert.equal((await progress()).body.routine, true);

      const accountId = randomUUID();
      await db.insert(tables.connection).values({
        id: accountId, organizationId: orgId, provider: "calendar", accountLabel: "Work",
        connectedByUserId: alice, ownerMemberId: member.id, status: "expired",
        connectedAccountId: randomUUID(), remoteProjectId: randomUUID(), providerConfigId: randomUUID(), remoteUserId: randomUUID(),
      });
      assert.equal((await progress()).body.tools, false);
      await db.update(tables.connection).set({ status: "pending" }).where(eq(tables.connection.id, accountId));
      assert.equal((await progress()).body.tools, false);
      await db.update(tables.connection).set({ status: "active" }).where(eq(tables.connection.id, accountId));
      assert.equal((await progress()).body.tools, true);
      await db.delete(tables.connection).where(eq(tables.connection.id, accountId));

      await createMcpServer({ organizationId: orgId, createdByUserId: alice, name: "Pending",
        url: "https://mcp.example.test", headersCiphertext: null, oauthCiphertext: "unreadable" });
      assert.equal((await progress()).body.tools, false);
      const server = await createMcpServer({ organizationId: orgId, createdByUserId: alice, name: "Shop", url: "https://mcp.example.test", headersCiphertext: null });
      assert.ok(server.ok);
      assert.equal((await progress()).body.tools, true);

      await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgId, userId: bob, role: "member" });
      assert.equal((await progress()).body.teammates, true);

      // Another member's progress is their own: Alice's Telegram and routine are not Bob's.
      as(bob);
      assert.deepEqual((await progress()).body, { apps: ["telegram"], linked: [], tools: true, routine: false, teammates: true });
    } finally {
      process.env = saved;
    }
  });
});
