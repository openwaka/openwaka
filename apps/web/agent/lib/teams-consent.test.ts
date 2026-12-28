import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { db, sha256Hex, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { TeamsAttachment, TeamsContext, TeamsInvokeActivity } from "eve/channels/teams";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { chatFileKey } from "../../lib/api/chat-file";
import { teamsMessaging } from "./teams-messaging";
import { handleTeamsConsent, requestTeamsConsent } from "./teams-consent";

after(async () => { await db.$client.end(); });

test("personal Teams file consent binds the immutable bytes, caller and installation, and consumes one decision", async t => {
  const dir = mkdtempSync(join(tmpdir(), "waka-consent-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1",
    "-subj", "/CN=consent-test", "-keyout", join(dir, "key"), "-out", join(dir, "cert")], { stdio: "ignore" });
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID(), tenant = randomUUID(), install = randomUUID();
  const botId = "bot", room = "direct-chat", serviceUrl = "https://smba.trafficmanager.net/emea/";
  const email = userId + "@example.test";
  const from = { id: "sender", aadObjectId: randomUUID(), tenantId: tenant, userRole: "member", email, userPrincipalName: email };
  const attrs = { orgId, userId, memberId, teamsConnectionId: install, teamsTenantId: tenant, teamsAadObjectId: from.aadObjectId,
    teamsUserId: from.id, teamsConversationId: room, teamsConversationType: "personal" };
  t.mock.property(process, "env", {
    ...process.env, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    WAKA_FLAG_TEAMS_CHANNEL: orgId, CHANNEL_SECRET_KEY: randomUUID(), BETTER_AUTH_URL: "https://example.test",
    WAKA_LOCAL_BLOB_DIR: dir, TEAMS_FILE_CERTIFICATE: readFileSync(join(dir, "cert"), "utf8"),
    TEAMS_FILE_PRIVATE_KEY: readFileSync(join(dir, "key"), "utf8"),
  });
  await db.insert(tables.user).values({ id: userId, email, emailVerified: true, name: "Test user" });
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await db.insert(tables.teamsConnection).values({ id: install, organizationId: orgId, teamsTenantId: tenant, botId, serviceUrl: "https://smba.trafficmanager.net/amer/" });
  const keys: string[] = [];
  t.after(async () => {
    for (const key of keys) await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, key));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  const file = { filename: "agenda.txt", data: Buffer.from("hello") };
  const input = { orgId, userId, attrs, file, signal: new AbortController().signal };
  const info = { uniqueId: randomUUID(), fileType: "txt", name: file.filename, tenantId: randomUUID(),
    contentUrl: "https://example-my.sharepoint.com/agenda.txt", uploadUrl: "https://example-my.sharepoint.com/upload?opaque=123" };
  const activity: TeamsInvokeActivity = {
    type: "invoke", name: "fileConsent/invoke", id: randomUUID(), scope: "personal", raw: { channelId: "msteams" },
    conversation: { id: room, conversationType: "personal", tenantId: tenant }, recipient: { id: botId },
    from, channelData: {}, tenantId: tenant, serviceUrl,
  };
  const sent: TeamsAttachment[] = [];
  let guest = false;
  const notices: string[] = [], spent: string[] = [];
  const ctx = { teams: { serviceUrl, conversationId: room,
    async request() { return { ok: true, body: guest ? { ...from, userRole: "guest" } : from }; },
    async sendActivity(message: { attachments?: TeamsAttachment[]; text?: string }) {
      if (message.attachments) sent.push(...message.attachments);
      if (message.text) (/already handled/.test(message.text) ? spent : notices).push(message.text);
    },
  } } as unknown as TeamsContext;
  let uploads = 0, status = 201;
  let duringPut: (() => Promise<void>) | undefined;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === `https://login.microsoftonline.com/${info.tenantId}/oauth2/v2.0/token`) return Response.json({ access_token: "test" });
    if (url.startsWith(serviceUrl) && new URL(url).pathname.endsWith("/members/" + from.id)) return Response.json(from);
    if (url.startsWith(serviceUrl) && init.method === "POST") {
      sent.push(...JSON.parse(String(init.body)).attachments);
      return Response.json({ id: "posted" });
    }
    assert.equal(url, info.uploadUrl);
    assert.deepEqual(Buffer.from(init.body as Uint8Array), file.data);
    assert.equal(new Headers(init.headers).get("content-range"), "bytes 0-4/5");
    assert.equal(new Headers(init.headers).get("content-length"), "5");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test");
    assert.equal(init.method, "PUT");
    uploads++;
    await duringPut?.();
    return new Response(null, { status });
  });
  // Every offer has its own card in the chat.
  let cards = 0;
  async function offer() {
    await requestTeamsConsent({ ...input, post: async card => { sent.push(card); } });
    const card = sent.pop()!;
    assert.equal(card.name, file.filename);
    assert.equal(card.contentType, "application/vnd.microsoft.teams.card.file.consent");
    const context = card.content?.acceptContext as { fileId: string };
    assert.deepEqual(card.content, { description: file.filename, sizeInBytes: 5, acceptContext: context, declineContext: context });
    keys.push(context.fileId);
    return { ...activity, replyToId: "card-" + ++cards, value: { action: "accept", context, uploadInfo: info } };
  }
  for (const field of ["TEAMS_FILE_CERTIFICATE", "TEAMS_FILE_PRIVATE_KEY"]) {
    const original = process.env[field];
    process.env[field] = " ";
    await assert.rejects(requestTeamsConsent({ ...input, post: async () => assert.fail("unexpected consent card") }), /credential unavailable/);
    process.env[field] = original;
  }
  const accepted = await offer();
  for (const fields of [{ scope: "channel" }, { from: { ...from, id: "copied" } }, { tenantId: randomUUID() },
    { conversation: { ...activity.conversation, id: "another-chat" } }, { recipient: { id: "another-bot" } }]) {
    await handleTeamsConsent({ ...accepted, ...fields } as TeamsInvokeActivity, ctx);
  }
  guest = true;
  await handleTeamsConsent(accepted, ctx);
  guest = false;
  assert.equal(uploads, 0);
  const channel = teamsMessaging({ credentials: { webhookVerifier: () => true, tokenProvider: () => "test" } });
  const route = channel.routes[0]!;
  assert.ok(route.transport !== "websocket");
  const jobs: Promise<unknown>[] = [];
  const putStarted = Promise.withResolvers<void>();
  const releasePut = Promise.withResolvers<void>();
  duringPut = () => { putStarted.resolve(); return releasePut.promise; };
  const response = route.handler(new Request("https://example.test/eve/v1/teams", {
    method: "POST", body: JSON.stringify({ ...accepted, channelId: "msteams", channelData: { tenant: { id: tenant } } }),
  }), { resolveSession: async () => undefined, from: () => assert.fail("unexpected session"),
    waitUntil: (job: Promise<unknown>) => { jobs.push(job); } } as unknown as Parameters<typeof route.handler>[1]);
  try {
    const ack = await Promise.race([response, putStarted.promise]);
    assert.equal(ack?.status, 200, "Teams must get its acknowledgment before the pending upload finishes");
    assert.ok(ack instanceof Response);
    assert.deepEqual(await ack.json(), {});
    assert.equal(jobs.length, 1);
    await Promise.race([putStarted.promise, Promise.all(jobs).then(() => assert.fail("expected upload"))]);
    await handleTeamsConsent(accepted, ctx);
  } finally {
    releasePut.resolve();
    await response;
    await Promise.all(jobs);
    duringPut = undefined;
  }
  assert.equal(uploads, 1);
  assert.equal(spent.length, 1, "a second click on the same card is answered once");
  assert.deepEqual(sent.splice(0), [{ contentType: "application/vnd.microsoft.teams.card.file.info", contentUrl: info.contentUrl,
    name: file.filename, content: { uniqueId: info.uniqueId, fileType: "txt" } }]);
  const declined = await offer();
  await handleTeamsConsent({ ...declined, value: { action: "decline", context: declined.value.context } }, ctx);
  await handleTeamsConsent(declined, ctx);
  await handleTeamsConsent(declined, ctx);
  assert.equal(spent.length, 2);
  const expired = await offer();
  const row = await db.query.chatStateCache.findFirst({ where: { cacheKey: expired.value.context.fileId }, columns: { expiresAt: true } });
  assert.ok(+row!.expiresAt! > Date.now() + 23 * 60 * 60_000, "a file waits a day for its owner");
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, expired.value.context.fileId));
  await handleTeamsConsent(expired, ctx);
  assert.equal(spent.length, 3);
  assert.doesNotMatch(spent.join(), /agenda/, "it does not repeat the card");
  const mutated = await offer();
  await workspaceBlobStore().objects().put(chatFileKey(orgId, userId, sha256Hex(file.data), file.filename), Buffer.from("other"));
  await handleTeamsConsent(mutated, ctx);
  assert.equal(notices.length, 1);
  assert.match(notices[0]!, /check OneDrive/);
  const incomplete = await offer();
  status = 202;
  await handleTeamsConsent(incomplete, ctx);
  await handleTeamsConsent(incomplete, ctx);
  assert.equal(uploads, 2);
  assert.deepEqual(notices, [notices[0], notices[0]]);
  const revoked = await offer();
  duringPut = async () => { guest = true; };
  await handleTeamsConsent(revoked, ctx);
  guest = false;
  assert.equal(notices.length, 2);
  assert.equal(uploads, 3);
  const stale = await offer();
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, install));
  await db.insert(tables.teamsConnection).values({ id: randomUUID(), organizationId: orgId, teamsTenantId: tenant, botId, serviceUrl });
  await handleTeamsConsent(stale, ctx);
  assert.equal(uploads, 3);
  assert.deepEqual(sent, []);
});
