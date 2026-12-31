import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { teamsMembership } from "./teams-member";
import { teamsMessaging } from "./teams-messaging";
import { isTeamsRoomFile, teamsUploadCard } from "./teams-upload-card";

after(async () => { await db.$client.end(); });

test("Teams recognizes room files and excludes message renderings and adaptive cards", () => {
  for (const contentType of ["reference", "application/vnd.microsoft.teams.file.download.info",
    "application/vnd.microsoft.teams.card.file.info", "image/*", "image/png; charset=utf-8"]) {
    assert.equal(isTeamsRoomFile({ contentType }), true);
  }
  assert.equal(isTeamsRoomFile({ contentType: "application/pdf", name: "agenda.pdf" }), true);
  assert.equal(isTeamsRoomFile({ contentType: "TEXT/HTML; charset=utf-8", contentUrl: "https://example.test/markup" }), false);
  assert.equal(isTeamsRoomFile({ contentType: "application/vnd.microsoft.card.adaptive" }), false);
  for (const [locale, label] of [["zh", "上传到 Setall"], ["pt-BR", "Enviar para a Setall"],
    ["de", "Bei Setall hochladen"], ["unknown", "Upload to Setall"]]) {
    assert.deepEqual(teamsUploadCard(locale, "https://waka.test/upload").content?.buttons,
      [{ type: "openUrl", title: label, value: "https://waka.test/upload" }]);
  }
});

test("Signed room file mentions offer one upload in the original thread and recheck access after rate limiting", async t => {
  const org = randomUUID(), tenant = randomUUID(), user = randomUUID();
  const email = user + "@example.test";
  const from = { id: "sender", aadObjectId: randomUUID(), userRole: "member", tenantId: tenant, email, userPrincipalName: email };
  const bot = { id: "bot" };
  const serviceUrl = "https://smba.trafficmanager.net/emea/";
  t.mock.property(process, "env", { ...process.env, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    WAKA_FLAG_TEAMS_CHANNEL: org, BETTER_AUTH_URL: "https://waka.test", CHANNEL_SECRET_KEY: randomUUID() });
  await db.insert(tables.organization).values({ id: org, slug: org, name: org, replyLanguage: "zh" });
  await db.insert(tables.user).values({ id: user, name: "Sender", email, emailVerified: true });
  await db.insert(tables.member).values({ id: user, organizationId: org, userId: user, role: "member" });
  await db.insert(tables.teamsConnection).values({ organizationId: org, teamsTenantId: tenant, botId: bot.id, serviceUrl });
  t.after(async () => {
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + org));
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await db.delete(tables.user).where(eq(tables.user.id, user));
  });
  const team = { aadGroupId: randomUUID() };
  t.mock.method(teamsMembership, "channelMembers", async () => [{ tenantId: tenant, aadObjectId: from.aadObjectId, roles: [] }]);
  const requests: string[] = [];
  const posts: { path: string; body: string }[] = [];
  let limited = false, guest = false, turns = 0;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    requests.push(url.href);
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    assert.equal(url.hostname, "smba.trafficmanager.net");
    if (url.pathname.endsWith("/members/sender")) return Response.json(from);
    const roster = guest ? [from, { ...from, id: "guest", userRole: "guest" }] : [from];
    if (url.pathname.endsWith("/pagedmembers")) return Response.json({ members: roster });
    if (url.pathname.endsWith("/members")) return Response.json(roster);
    assert.equal(init.method, "POST");
    posts.push({ path: url.pathname, body: String(init.body) });
    if (limited) {
      guest = true;
      return new Response(null, { status: 429, headers: { "retry-after": "0" } });
    }
    return Response.json({ id: randomUUID() });
  });
  const route = teamsMessaging({ credentials: {
    webhookVerifier: req => req.headers.has("fixture"), tokenProvider: () => "fixture",
  } }).routes[0]!;
  assert.ok(route.transport !== "websocket");
  const activity = {
    type: "message", id: "child", channelData: { team }, channelId: "msteams", from, recipient: bot, serviceUrl,
    conversation: { id: "room;messageid=root", conversationType: "channel", tenantId: tenant },
    text: "<at>Bot</at>", entities: [{ type: "mention", text: "<at>Bot</at>", mentioned: bot }],
    attachments: [{ contentType: "reference", contentUrl: "https://private.example.test/secret", name: "private.txt" }],
  };
  async function deliver(extra: Record<string, unknown> = {}, signed = true) {
    const work: Promise<unknown>[] = [];
    await route.handler(new Request("https://waka.test/eve/v1/teams", { method: "POST",
      headers: signed ? { fixture: "1" } : {}, body: JSON.stringify({ ...activity, ...extra }) }), {
      waitUntil: (job: Promise<unknown>) => work.push(job),
      resolveSession: async () => undefined, from: () => ({ async send() { turns++; } }),
    } as unknown as Parameters<typeof route.handler>[1]);
    await Promise.all(work);
  }
  await deliver({}, false);
  await deliver({ text: "please review", entities: [] });
  assert.equal(requests.length, 0);
  await Promise.all([deliver(), deliver()]);
  assert.equal(posts.length, 1);
  assert.match(posts[0]!.path, /activities\/root$/);
  assert.match(posts[0]!.body, /私聊/);
  assert.doesNotMatch(posts[0]!.body, /private\.example|private\.txt/);
  const button = JSON.parse(posts[0]!.body).attachments[0].content.buttons[0];
  assert.equal(new URL(button.value).origin, "https://waka.test");
  limited = true;
  await deliver({ id: "group-message", conversation: { id: "group", conversationType: "groupChat", tenantId: tenant } });
  assert.equal(posts.length, 2);
  assert.match(posts[1]!.path, /group\/activities\/group-message$/);
  assert.equal(guest, true);
  assert.equal(requests.some(url => url.includes("private.example")), false);
  assert.equal(turns, 0);
});
