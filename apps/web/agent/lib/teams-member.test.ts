import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import { teamsMessaging } from "./teams-messaging";

after(async () => { await db.$client.end(); });

test("Teams verifies the sender and audience before matching or creating a member", async t => {
  const org = randomUUID();
  const tenant = randomUUID();
  const owner = randomUUID();
  const email = owner + "@example.test";
  const previous = process.env.WAKA_FLAG_TEAMS_CHANNEL;
  const users = [owner];
  process.env.WAKA_FLAG_TEAMS_CHANNEL = org;
  t.after(async () => {
    if (previous === undefined) delete process.env.WAKA_FLAG_TEAMS_CHANNEL;
    else process.env.WAKA_FLAG_TEAMS_CHANNEL = previous;
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(inArray(tables.user.id, users));
  });
  await db.insert(tables.organization).values({ id: org, name: org, slug: org, replyLanguage: "zh" });
  await db.insert(tables.user).values({ id: owner, name: "Admin", email, emailVerified: true });
  await db.insert(tables.member).values({ id: owner, userId: owner, organizationId: org, role: "admin" });
  await db.insert(tables.teamsConnection).values({ organizationId: org, teamsTenantId: tenant });
  const alice = { id: "alice", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", name: "Alice" };
  const admin = { ...alice, id: "admin", aadObjectId: randomUUID(), email, userPrincipalName: email };
  const guest = { ...admin, id: "guest", aadObjectId: randomUUID(), userRole: "guest" };
  const outside = { ...admin, id: "away", aadObjectId: randomUUID(), tenantId: randomUUID() };
  let roster = [alice, admin];
  const notices: string[] = [];
  const messages: string[] = [];
  const profiles = [alice, admin, guest, outside];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (init.method === "GET") {
      if (path.endsWith("/members")) return Response.json(roster);
      const user = profiles.find(p => path.endsWith("/members/" + p.id));
      return user ? Response.json(user) : new Response(null, { status: 404 });
    }
    notices.push(JSON.parse(String(init.body)).text);
    return Response.json({ id: randomUUID() });
  });
  const channel = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } });
  const route = channel.routes[0]!;
  assert.ok(route.transport !== "websocket");
  let serviceUrl = "https://smba.trafficmanager.net/emea/";
  async function message(from: typeof alice, room = "room", type = "channel") {
    const pending: Promise<unknown>[] = [];
    await route.handler(new Request("https://example.test/eve/v1/teams", {
      method: "POST",
      body: JSON.stringify({
        id: randomUUID(), from, serviceUrl, channelId: "msteams", type: "message",
        recipient: { id: "bot" }, text: "<at>Bot</at> hello",
        conversation: { id: room, conversationType: type, tenantId: tenant },
        entities: [{ type: "mention", mentioned: { id: "bot" }, text: "<at>Bot</at>" }],
      }),
    }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      from: () => ({
        async send(_text: unknown, options: { auth: { principalId: string } }) {
          messages.push(options.auth.principalId);
        },
      }),
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  await message(admin, "dm", "personal");
  assert.deepEqual(messages, [owner]);
  await Promise.all([message(alice), message(alice)]);
  assert.equal(messages.length, 3);
  assert.equal(messages[1], messages[2]);
  users.push(messages[1]!);
  const row = await db.query.user.findFirst({ where: { id: messages[1]! } });
  assert.match(row!.email, /@teams\.invalid$/);
  assert.equal(row!.emailVerified, false);
  const link = await db.query.teamsConnection.findFirst({ where: { organizationId: org } });
  assert.equal(link?.botId, "bot");
  assert.equal(link?.serviceUrl, serviceUrl);
  await message(guest);
  await message(outside);
  await message({ ...alice, aadObjectId: randomUUID() });
  roster = [alice, outside];
  await message(alice);
  assert.equal(messages.length, 3);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /团队管理员/);
  await db.delete(tables.member).where(eq(tables.member.userId, row!.id));
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: org, email: row!.email });
  serviceUrl = "https://smba.trafficmanager.net/amer/";
  await message(alice, "direct", "personal");
  const afterDenial = await db.query.teamsConnection.findFirst({ where: { organizationId: org } });
  assert.equal(afterDenial?.serviceUrl, link?.serviceUrl);
  assert.equal(afterDenial?.updatedAt.getTime(), link?.updatedAt.getTime());
  assert.equal(messages.length, 3);
  assert.equal(notices.length, 2);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 1);
  await db.delete(tables.member).where(eq(tables.member.id, owner));
  admin.email = admin.userPrincipalName = randomUUID() + "@example.test";
  await message(admin, "private", "personal");
  assert.equal(messages.length, 3);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 0);
  await db.insert(tables.member).values({ id: owner, userId: owner, organizationId: org, role: "member" });
  admin.email = admin.userPrincipalName = email;
  await message(admin, "private", "personal");
  assert.equal(messages.length, 4);
  const afterReadmission = await db.query.teamsConnection.findFirst({ where: { organizationId: org } });
  assert.equal(afterReadmission?.serviceUrl, serviceUrl);
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  await message(admin, "private", "personal");
  assert.equal(messages.length, 4);
});
