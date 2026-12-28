import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import type { TeamsMessageActivity } from "eve/channels/teams";
import { sessions } from "eve/server";

import { clearStoppedRequests, readStoppedRequest, saveStoppedRequest, stoppedRequestKey } from "../../lib/stopped-requests";
import { teamsMembership } from "./teams-member";
import { teamsMessaging } from "./teams-messaging";
import { isTeamsStop } from "./teams-stop";
import { memberAuth } from "./whatsapp-auth";

after(async () => { await db.$client.end(); });

test("Only a standalone Teams command can stop work", () => {
  const stop = (text: string, attachments: TeamsMessageActivity["attachments"] = []) => isTeamsStop({ text, attachments });
  assert.ok(stop(" !STOP ", [{ contentType: "text/html" }]));
  assert.ok(!stop("explain !stop"));
  assert.ok(!stop("!stop", [{ contentType: "reference", name: "file" }]));
});

test("Teams stops only the sender's active turn in the addressed thread, once", async t => {
  const org = randomUUID(), tenant = randomUUID(), bot = { id: "bot" };
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_TEAMS_CHANNEL: org, TEAMS_APP_ID: randomUUID(),
    TEAMS_APP_PASSWORD: randomUUID(), BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID() });
  const people = ["alice", "bob", "other"].map(id => {
    const email = randomUUID() + "@example.test";
    return { id, aadObjectId: randomUUID(), tenantId: tenant, userRole: "member", email, userPrincipalName: email };
  });
  const users = people.slice(0, 2).map(p => ({ id: randomUUID(), email: p.email, emailVerified: true, name: p.id, locale: "zh" as const }));
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + org));
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(inArray(tables.user.id, users.map(u => u.id)));
  });
  await db.insert(tables.organization).values({ id: org, name: org, slug: org });
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(u => ({ id: randomUUID(), organizationId: org, userId: u.id, role: "member" as const })));
  await db.insert(tables.teamsConnection).values({ organizationId: org, teamsTenantId: tenant, botId: bot.id, serviceUrl });
  const team = { aadGroupId: randomUUID() };
  t.mock.method(teamsMembership, "channelMembers", async () => people.map(p => ({ tenantId: tenant, aadObjectId: p.aadObjectId, roles: [] })));
  const replies: string[] = [], cancelled: string[] = [], started: string[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const { hostname, pathname } = new URL(url);
    if (hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    if (pathname.endsWith("/pagedmembers")) return Response.json({ members: people });
    if (pathname.endsWith("/members")) return Response.json(people);
    if (pathname.includes("/members/")) return Response.json(people.find(p => pathname.endsWith("/" + p.id)));
    replies.push(JSON.parse(String(init.body)).text);
    return Response.json({ id: randomUUID() });
  });
  const route = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "fixture" } }).routes[0]!;
  assert.ok(route.transport !== "websocket");
  const startedAt = Date.now() - 5000;
  const active = new Map<string, string>();
  let idle = false;
  async function send(type: string, text: string, sender = 0, root = "root", id: string = randomUUID(), at = Date.now()) {
    const pending: Promise<unknown>[] = [];
    const mention = text.startsWith("<at>");
    const activity = { type: "message", id, channelId: "msteams", timestamp: new Date(at).toISOString(), from: people[sender],
      serviceUrl, recipient: bot, text, conversation: { id: type, conversationType: type, tenantId: tenant, isGroup: type !== "personal" },
      ...(type === "channel" && { replyToId: root }), channelData: { ...(type === "channel" && { team }), tenant: { id: tenant } },
      entities: mention ? [{ type: "mention", mentioned: bot, text: "<at>Bot</at>" }] : [] };
    await route.handler(new Request("https://example.test/eve/v1/teams", { method: "POST", body: JSON.stringify(activity) }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      from: (key: string) => ({ async send() { started.push(key); active.set(key, type); } }),
      resolveSession: async (key: string) => {
        const turnId = active.get(key);
        if (!turnId) return;
        return {
          id: key,
          async *stream() { if (!idle) yield { type: "turn.started", meta: { at: new Date(startedAt).toISOString() }, data: { turnId } }; },
          async cancel(input: { turnId: string }) {
            cancelled.push(input.turnId);
            return { result: async () => ({ outcome: "applied" }) };
          },
        };
      },
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  for (const type of ["personal", "groupChat", "channel"]) {
    await send(type, type === "personal" ? "report" : "<at>Bot</at> report");
    await send(type, "!stop", 1);
    await send(type, "!stop", 2);
    await send(type, "!stop", 0, "root", randomUUID(), startedAt - 20);
    if (type === "channel") await send(type, "!stop", 0, "elsewhere");
    const command = type === "groupChat" ? "<at>Bot</at> !stop" : "!stop";
    await Promise.all([send(type, command, 0, "root", "duplicate"), send(type, command, 0, "root", "duplicate")]);
  }
  assert.equal(started.length, 3);
  assert.deepEqual(cancelled, ["personal", "groupChat", "channel"]);
  assert.deepEqual(replies, Array(3).fill("已停止。"));
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 2);

  // A request that waits for credits is called off without a turn that runs, by its own person and in its own thread.
  idle = true;
  t.after(() => clearStoppedRequests({ orgId: org }));
  const auth = memberAuth("waka-teams", { orgId: org, userId: users[0]!.id, memberId: "member" });
  for (const sessionId of started) await saveStoppedRequest({ orgId: org, userId: users[0]!.id, sessionId, turnId: "turn", auth, audience: "direct", url: null,
    channel: "teams", requests: [{ turnId: "turn", title: "Report", text: "Report", digest: sessionId }] }, new AbortController().signal, 5_000);
  const waiting = async () => Promise.all(started.map(async (id) => Boolean(await readStoppedRequest(stoppedRequestKey(id, users[0]!.id)))));
  await send("channel", "!stop", 1);
  await send("channel", "!stop", 0, "elsewhere");
  assert.deepEqual(await waiting(), [true, true, true]);
  for (const type of ["personal", "groupChat", "channel"]) await send(type, type === "personal" ? "!stop" : "<at>Bot</at> !stop");
  assert.deepEqual(await waiting(), [false, false, false]);
  assert.deepEqual(replies.splice(3), Array(3).fill("好的，我不继续了。"));
  await send("personal", "!stop");
  assert.equal(replies.length, 3, "nothing is left to call off");
  idle = false;

  const answered = t.mock.method(sessions, "respond", async () => ({}));
  const [person] = await db.select().from(tables.member).where(eq(tables.member.userId, users[0]!.id));
  await db.insert(tables.chatStateCache).values({ keyPrefix: "scheduled-budget", cacheKey: org, expiresAt: new Date(Date.now() + 60_000), value: JSON.stringify({
    sessionId: "run", interactionId: "budget", creatorId: users[0]!.id, auth: { authenticator: "waka-teams", attributes: {
      orgId: org, scheduledRecipientMemberId: person!.id, scheduledContextMode: "conversation" } } }) });
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, org)));
  await send("personal", "继续");
  assert.equal(answered.mock.callCount(), 1);
  assert.equal(started.length, 3, "a typed choice answers the scheduled card");
  await send("personal", "What is new?");
  assert.equal(answered.mock.callCount(), 2);
  assert.equal(started.length, 4, "an ordinary message ends the wait and gets its own turn");
});
