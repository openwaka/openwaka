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
  await db.insert(tables.teamsConnection).values({ id: install, organizationId: orgId, teamsTenantId: tenant, botId, serviceUrl });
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
  const ctx = { teams: {
    async request() { return { ok: true, body: guest ? { ...from, userRole: "guest" } : from }; },
    async sendActivity(message: { attachments: TeamsAttachment[] }) { sent.push(...message.attachments); },
  } } as unknown as TeamsContext;
  let uploads = 0, status = 201;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url === `https://login.microsoftonline.com/${info.tenantId}/oauth2/v2.0/token`) return Response.json({ access_token: "test" });
    assert.equal(url, info.uploadUrl);
    assert.deepEqual(Buffer.from(init.body as Uint8Array), file.data);
    assert.equal(new Headers(init.headers).get("content-range"), "bytes 0-4/5");
    assert.equal(new Headers(init.headers).get("content-length"), "5");
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer test");
    assert.equal(init.method, "PUT");
    uploads++;
    return new Response(null, { status });
  });
  async function offer() {
    await requestTeamsConsent({ ...input, post: async card => { sent.push(card); } });
    const card = sent.pop()!;
    assert.equal(card.name, file.filename);
    assert.equal(card.contentType, "application/vnd.microsoft.teams.card.file.consent");
    const context = card.content?.acceptContext as { fileId: string };
    assert.deepEqual(card.content, { description: file.filename, sizeInBytes: 5, acceptContext: context, declineContext: context });
    keys.push(context.fileId);
    return { ...activity, value: { action: "accept", context, uploadInfo: info } };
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
  await Promise.all([handleTeamsConsent(accepted, ctx), handleTeamsConsent(accepted, ctx)]);
  assert.equal(uploads, 1);
  assert.deepEqual(sent.splice(0), [{ contentType: "application/vnd.microsoft.teams.card.file.info", contentUrl: info.contentUrl,
    name: file.filename, content: { uniqueId: info.uniqueId, fileType: "txt" } }]);
  const declined = await offer();
  await handleTeamsConsent({ ...declined, value: { action: "decline", context: declined.value.context } }, ctx);
  await handleTeamsConsent(declined, ctx);
  const expired = await offer();
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) }).where(eq(tables.chatStateCache.cacheKey, expired.value.context.fileId));
  await handleTeamsConsent(expired, ctx);
  const mutated = await offer();
  await workspaceBlobStore().objects().put(chatFileKey(orgId, userId, sha256Hex(file.data), file.filename), Buffer.from("other"));
  await assert.rejects(handleTeamsConsent(mutated, ctx), /copy unavailable/);
  const incomplete = await offer();
  status = 202;
  await assert.rejects(handleTeamsConsent(incomplete, ctx), /upload failed/);
  await handleTeamsConsent(incomplete, ctx);
  assert.equal(uploads, 2);
  const stale = await offer();
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, install));
  await db.insert(tables.teamsConnection).values({ id: randomUUID(), organizationId: orgId, teamsTenantId: tenant, botId, serviceUrl });
  await handleTeamsConsent(stale, ctx);
  assert.equal(uploads, 2);
  assert.deepEqual(sent, []);
});
