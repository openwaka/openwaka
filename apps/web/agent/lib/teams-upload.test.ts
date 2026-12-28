import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";

import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { chatUploadKey, chatUploadUrl, receiveChatUploadPart } from "../../lib/api/chat-upload";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { reserveTeamsUpload, teamsUpload } from "./teams-upload";

async function createTeamsUpload(input: Parameters<typeof reserveTeamsUpload>[0]) {
  const issue = await reserveTeamsUpload(input);
  return issue ? issue() : null;
}

after(async () => { await db.$client.end(); });

test("Only the original Teams sender can resume a live request once, with their own files", async t => {
  const orgId = randomUUID(), tenant = randomUUID(), installation = randomUUID();
  const dir = await mkdtemp(join(tmpdir(), "teams-upload-"));
  t.mock.property(process, "env", {
    ...process.env, WAKA_LOCAL_BLOB_DIR: dir, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    WAKA_FLAG_TEAMS_CHANNEL: orgId, BETTER_AUTH_URL: "https://example.test", CHANNEL_SECRET_KEY: randomUUID(),
    WAKA_DEV_HEADER_AUTH: "0",
  });
  const user = () => {
    const id = randomUUID();
    return { id, email: id + "@example.test", name: id, emailVerified: true };
  };
  const [sender, reader, outsider] = [user(), user(), user()] as const;
  const directory = (email: string) => ({
    id: randomUUID(), aadObjectId: randomUUID(), tenantId: tenant, email, userPrincipalName: email, userRole: "member",
  });
  const from = directory(sender.email);
  const other = directory(reader.email);
  const users = [sender, reader, outsider];
  const connection = { id: installation, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl: "https://smba.trafficmanager.net/emea/" };
  await db.insert(tables.organization).values({ id: orgId, name: orgId, slug: orgId });
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(u => ({ id: u.id, organizationId: orgId, userId: u.id, role: "member" })));
  await db.insert(tables.teamsConnection).values({ ...connection, serviceUrl: "https://smba.trafficmanager.net/amer/" });
  let session: string | null = null;
  setSessionResolverForTests(async () => session);
  t.after(async () => {
    setSessionResolverForTests();
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-upload:" + orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, users.map(u => u.id)));
    await rm(dir, { recursive: true, force: true });
  });
  let roster = [from, other];
  let unavailable = false;
  t.mock.method(globalThis, "fetch", async (input: string) => {
    const url = new URL(input);
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    assert.equal(url.hostname, "smba.trafficmanager.net");
    const members = "/emea/v3/conversations/internal/members";
    if (url.pathname === members + "/" + from.id) return Response.json(from);
    assert.equal(url.pathname, members);
    return unavailable ? new Response(null, { status: 403 }) : Response.json(roster);
  });
  const source = {
    attrs: { orgId, userId: sender.id, memberId: sender.id, teamsAddress: "original", teamsConversationType: "groupChat",
      teamsConversationId: "internal", teamsReplyToId: "anchor", teamsConnectionId: installation,
      teamsTenantId: tenant, teamsUserId: from.id, teamsAadObjectId: from.aadObjectId },
    botId: "bot", serviceUrl: connection.serviceUrl, activityId: "anchor", text: "Check the total",
  };
  const link = await createTeamsUpload(source);
  assert.ok(link);
  const endpoint = "https://example.test/eve/v1/teams-upload?ticket=" + link.split("/").at(-1);
  let turns = 0;
  const args = {
    from(address: string) {
      assert.equal(address, "original");
      return { async send(content: unknown, options: { state: { replyToActivityId: string } }) {
        turns++;
        assert.equal(options.state.replyToActivityId, "anchor");
        assert.ok(Array.isArray(content));
        assert.equal(content[0].text, source.text);
        assert.equal(Buffer.from(content[1].data).toString(), "77 units");
      } };
    },
  } as unknown as Parameters<typeof teamsUpload>[1];
  const post = (urls: string[], origin = "https://example.test") => teamsUpload(new Request(endpoint, {
    method: "POST", headers: { origin, "content-type": "application/json" },
    body: JSON.stringify({ urls, text: "replacement", teamsAddress: "elsewhere" }),
  }), args);
  const upload = (userId: string, data: string) => receiveChatUploadPart({
    orgId, userId, uploadId: randomUUID(), part: 0, parts: 1, name: "stock.txt", bytes: Buffer.from(data),
  });
  const url = (await upload(sender.id, "77 units"))!.url;
  const foreign = (await upload(reader.id, "private"))!.url;
  assert.equal((await post([url])).status, 401);
  session = reader.id;
  assert.equal((await post([url])).status, 404);
  session = sender.id;
  assert.equal((await post([url], "https://other.test")).status, 403);
  assert.equal((await post([foreign])).status, 400);
  assert.equal((await post([url, url])).status, 400);
  assert.equal((await post([url.replace(orgId, outsider.id)])).status, 400);
  // Web chat accepts larger files, but one Teams message still carries at most 25 MiB in total.
  const saved = async (size: number) => {
    const bytes = Buffer.alloc(size), hash = createHash("sha256").update(bytes).digest("hex").slice(0, 24);
    await workspaceBlobStore().objects().put(chatUploadKey(orgId, sender.id, hash, "stock.bin")!, bytes);
    return chatUploadUrl(orgId, hash, "stock.bin");
  };
  assert.equal((await post([await saved(25 * 1024 * 1024 + 1)])).status, 400);
  assert.equal((await post([await saved(25 * 1024 * 1024 - 7), url])).status, 400);
  unavailable = true;
  assert.equal((await post([url])).status, 404);
  unavailable = false;
  roster = [from, { ...other, userRole: "guest" }];
  assert.equal((await post([url])).status, 404);
  roster = [from, other];
  assert.equal(turns, 0);
  const results = await Promise.all([post([url]), post([url])]);
  assert.equal(results.filter(r => r.status === 202).length, 1);
  assert.equal(turns, 1);
  assert.equal(await createTeamsUpload(source), null);
  assert.equal((await post([url])).status, 404);
  const second = await createTeamsUpload({ ...source, activityId: "another" });
  assert.ok(second);
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(0) })
    .where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-upload:" + orgId));
  assert.equal((await teamsUpload(new Request(endpoint.split("=")[0] + "=" + second.split("/").at(-1)), args)).status, 404);
});
