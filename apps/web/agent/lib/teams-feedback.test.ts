import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { TeamsChannelState } from "eve/channels/teams";
import { stopTeamsTyping, teamsTypingEvents } from "./teams-feedback";
import { captureEvents } from "../../lib/event-log-fixture";
import { teamsHandle } from "./teams-directory";
import { teamsMessaging } from "./teams-messaging";

after(async () => { await db.$client.end(); });

test("Teams greets only a verified room once and answers exact help without model dispatch", async t => {
  const org = randomUUID(), tenant = randomUUID(), user = randomUUID();
  const email = user + "@example.test";
  const from = { id: "sender", aadObjectId: randomUUID(), userRole: "user", tenantId: tenant, email, userPrincipalName: email };
  const bot = { id: "bot" };
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: org });
  await db.insert(tables.organization).values({ id: org, name: org, slug: org, replyLanguage: "zh" });
  await db.insert(tables.teamsConnection).values({ teamsTenantId: tenant, organizationId: org });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-notice:" + org));
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + org));
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(eq(tables.user.id, user));
  });
  let external = false;
  let turns = 0;
  const posts: { path: string; text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const path = new URL(url).pathname;
    if (path.endsWith("/members/sender")) return Response.json(from);
    if (path.endsWith("/members")) return Response.json(external ? [from, { ...from, id: "guest", userRole: "guest" }] : [from]);
    posts.push({ path, text: JSON.parse(String(init.body)).text });
    return Response.json({ id: randomUUID() });
  });
  const route = teamsMessaging({ credentials: {
    webhookVerifier: req => !req.headers.has("reject"), tokenProvider: () => "fixture",
  } }).routes[0]!;
  assert.ok(route.transport !== "websocket");
  async function event(room: string, extra: Record<string, unknown> = {}, reject = false) {
    const pending: Promise<unknown>[] = [];
    const activity = {
      type: "conversationUpdate", id: randomUUID(), from, recipient: bot, membersAdded: [bot],
      channelId: "msteams", serviceUrl: "https://smba.trafficmanager.net/emea/",
      conversation: { id: room, conversationType: room === "dm" ? "personal" : "channel", tenantId: tenant },
      channelData: { tenant: { id: tenant } }, ...extra,
    };
    await route.handler(new Request("https://example.test/eve/v1/teams", {
      method: "POST", body: JSON.stringify(activity), headers: reject ? { reject: "1" } : {},
    }), {
      waitUntil: (work: Promise<unknown>) => pending.push(work),
      resolveSession: async () => undefined,
      from: () => ({ async send() { turns++; } }),
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(pending);
  }
  const share = { membersAdded: [], channelData: { tenant: { id: tenant }, eventType: "channelShared", channel: { id: "shared" } } };
  await event("general", share);
  await event("shared");
  assert.equal(posts.length, 0, "a later local-only roster does not erase the shared channel event");
  await event("rejected", {}, true);
  await event("dm");
  await event("someone", { membersAdded: [from] });
  await event("admin", { from: bot });
  const quiet = { channelData: { tenant: { id: tenant }, settings: { backgroundInstall: true } } };
  await event("silent", { ...quiet, type: "installationUpdate", action: "add" });
  await event("silent");
  await event("background", quiet);
  external = true;
  await event("guest");
  external = false;
  assert.equal(posts.length, 0);
  await Promise.all([event("room"), event("room")]);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.text, /大家好/);
  assert.match(posts[0]!.path, /room\/activities$/);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, org)), 0);

  await db.insert(tables.user).values({ id: user, name: "Sam", email, emailVerified: true });
  await db.insert(tables.member).values({ id: user, userId: user, role: "member", organizationId: org });
  const mention = { type: "message", text: "<at>Bot</at> HELP", id: "help1",
    attachments: [{ contentType: "text/html", content: "<p>HELP</p>" }],
    entities: [{ type: "mention", mentioned: bot, text: "<at>Bot</at>" }] };
  await event("room", { type: "message", text: "help" });
  await event("room", mention);
  await event("room", mention);
  assert.equal(posts.length, 2);
  assert.match(posts[1]!.text, /私聊/);
  assert.match(posts[1]!.path, /room\/activities\/help1$/);
  for (const [locale, expected] of [["en", /private chat/], ["pt-BR", /conversa privada/], ["de", /privaten Chat/]] as const) {
    await db.update(tables.organization).set({ replyLanguage: locale }).where(eq(tables.organization.id, org));
    await event("dm", { type: "message", text: " help " });
    assert.match(posts.at(-1)!.text, expected);
  }
  assert.equal(turns, 0);
  await event("dm", { type: "message", text: "help me draft a plan" });
  await event("dm", { type: "message", text: "help", attachments: [{ contentType: "text/html", name: "brief.html" }] });
  assert.equal(turns, 2);
});

test("Teams typing follows active work, throttles updates and skips scheduled turns", async t => {
  let now = 0, sent = 0;
  t.mock.method(Date, "now", () => now);
  const state = {} as TeamsChannelState;
  const pending: Promise<unknown>[] = [];
  const attributes: Record<string, string> = {};
  const ctx = {
    session: { auth: { current: { authenticator: "waka-teams", attributes } } },
    channel: { state, thread: { async startTyping() { sent++; throw new Error("unavailable"); } } },
    waitUntil: (work: Promise<unknown>) => pending.push(work),
  } as never;
  teamsTypingEvents["turn.started"]({} as never, ctx);
  now += 3000;
  teamsTypingEvents["call.requested"]({} as never, ctx);
  assert.equal(sent, 1);
  now += 1000;
  teamsTypingEvents["call.progress"]({} as never, ctx);
  assert.equal(sent, 2);
  stopTeamsTyping(state);
  now += 5000;
  teamsTypingEvents["content.delta"]({} as never, ctx);
  attributes.teamsFollow = "true";
  teamsTypingEvents["turn.started"]({} as never, ctx);
  delete attributes.teamsFollow;
  attributes.scheduledOccurrenceId = "scheduled";
  teamsTypingEvents["turn.started"]({} as never, ctx);
  delete attributes.scheduledOccurrenceId;
  attributes.scheduledSegmentId = "segment";
  teamsTypingEvents["turn.started"]({} as never, ctx);
  await Promise.all(pending);
  assert.equal(sent, 2);
});

test("Teams reports failed message delivery only after a rate-limit retry", async t => {
  const events = captureEvents(t);
  const channel = teamsMessaging({ credentials: { tokenProvider: () => "fixture" } });
  const handle = teamsHandle(channel, { serviceUrl: "https://smba.trafficmanager.net/emea/", conversationId: "room" });
  const responses = [429, 200, 429, 503];
  t.mock.method(globalThis, "fetch", async () => {
    const status = responses.shift();
    if (!status) throw new Error("private network details");
    return Response.json({ id: "id", detail: "private" }, { status, headers: { "retry-after": "0" } });
  });
  await handle.sendActivity("private reply");
  assert.equal(events.length, 0);
  await assert.rejects(handle.sendActivity("another reply"));
  await assert.rejects(handle.sendActivity("last reply"));
  assert.deepEqual(events.map(event => event.attributes), [
    { event: "channel.send_failed", platform: "teams", reason: "http_503" },
    { event: "channel.send_failed", platform: "teams", reason: "network" },
  ]);
});
