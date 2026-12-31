import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";

import { GET } from "../../app/api/teams/files/[ticket]/route";
import { workspaceBlobStore } from "../../lib/api/blob-runtime";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { teamsMembership } from "./teams-member";
import { teamsChannelHost } from "./teams-history";
import { teamsDownloadCard } from "./teams-download";

after(async () => { await db.$client.end(); });

test("Teams room file cards require current Setall and Teams access on every download", async t => {
  const orgId = randomUUID(), tenant = randomUUID(), installation = randomUUID();
  const dir = await mkdtemp(join(tmpdir(), "teams-download-"));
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
    await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId));
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(inArray(tables.user.id, users.map(u => u.id)));
    await rm(dir, { recursive: true, force: true });
  });
  await teamsChannelHost({ orgId, connectionId: installation, room: "internal" }, { channelData: { team: { aadGroupId: randomUUID() } } });
  let graphAvailable = true;
  let connectorSignal: AbortSignal | null | undefined;
  t.mock.method(teamsMembership, "channelMembers", async (_tenant: string, _team: string, _room: string, signal?: AbortSignal) => {
    assert.ok(signal);
    assert.equal(signal, connectorSignal);
    if (!graphAvailable) throw new Error("Graph membership unavailable");
    return [from, other].map(p => ({ tenantId: tenant, aadObjectId: p.aadObjectId, roles: [] }));
  });
  let roster = [from, other];
  let unavailable = false;
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", expires_in: 3600 });
    assert.equal(url.hostname, "smba.trafficmanager.net");
    assert.ok(url.pathname.startsWith("/emea/"));
    connectorSignal = init.signal;
    const members = "/emea/v3/conversations/internal/members";
    if (url.pathname === members + "/" + from.id) return Response.json(from);
    if (url.pathname.endsWith("/pagedmembers")) return unavailable ? new Response(null, { status: 403 }) : Response.json({ members: roster });
    assert.equal(url.pathname, members);
    return unavailable ? new Response(null, { status: 403 }) : Response.json(roster);
  });
  const card = (scope: string) => teamsDownloadCard({
    orgId, userId: sender.id, signal: new AbortController().signal, file: { filename: "Q4 (final).txt", data: Buffer.from("file contents") },
    attrs: { teamsServiceUrl: connection.serviceUrl, teamsConversationType: scope, teamsConversationId: scope === "channel" ? "internal;messageid=root" : "internal",
      teamsConnectionId: installation, teamsTenantId: tenant, teamsUserId: from.id, teamsAadObjectId: from.aadObjectId },
  });
  const open = async (url: URL) => GET(new Request(url), {
    params: Promise.resolve({ ticket: decodeURIComponent(url.pathname.split("/").at(-1)!) }),
  });
  for (const scope of ["groupChat", "channel"]) {
    const sent = await card(scope);
    const button = (sent.content as { buttons: { value: string }[] }).buttons[0]!;
    const url = new URL(button.value);
    assert.equal(url.origin, "https://example.test");
    assert.ok(!url.href.includes(tenant));
    session = null;
    const login = await open(url);
    assert.equal(login.status, 303);
    assert.equal(new URL(login.headers.get("location")!, url).searchParams.get("next"), url.pathname);
    session = reader.id;
    graphAvailable = false;
    assert.equal((await open(url)).status, scope === "channel" ? 404 : 200);
    graphAvailable = true;
    const ok = await open(url);
    assert.equal(ok.status, 200);
    assert.equal(await ok.text(), "file contents");
    assert.equal(ok.headers.get("content-disposition"), "attachment; filename*=UTF-8''Q4%20%28final%29.txt");
    assert.equal(ok.headers.get("cache-control"), "private, no-store");
    session = outsider.id;
    assert.equal((await open(url)).status, 404);
    session = reader.id;
    roster = [from];
    assert.equal((await open(url)).status, 404);
    roster = [from, { ...other, userRole: "guest" }];
    assert.equal((await open(url)).status, 404);
    await assert.rejects(card(scope));
    roster = [from, { ...other, userPrincipalName: from.email }];
    assert.equal((await open(url)).status, 404);
    roster = [from, other];
    unavailable = true;
    assert.equal((await open(url)).status, 404);
    unavailable = false;
    assert.equal((await open(new URL(url.href + "tampered"))).status, 404);
  }
  const link = (await card("groupChat")).content as { buttons: { value: string }[] };
  const url = new URL(link.buttons[0]!.value);
  session = reader.id;
  const now = Date.now() + 8 * 86_400_000;
  const clock = t.mock.method(Date, "now", () => now);
  assert.equal((await open(url)).status, 404);
  await card("groupChat");
  const keys: string[] = [];
  for await (const obj of workspaceBlobStore().objects().list(orgId + "/teams-downloads/")) keys.push(obj.key);
  assert.equal(keys.length, 1);
  clock.mock.restore();
  const fresh = (await card("groupChat")).content as { buttons: { value: string }[] };
  const freshUrl = new URL(fresh.buttons[0]!.value);
  await db.delete(tables.member).where(eq(tables.member.id, reader.id));
  assert.equal((await open(freshUrl)).status, 404);
  session = sender.id;
  process.env.WAKA_FLAG_TEAMS_CHANNEL = "0";
  assert.equal((await open(freshUrl)).status, 404);
  process.env.WAKA_FLAG_TEAMS_CHANNEL = orgId;
  await db.delete(tables.teamsConnection).where(eq(tables.teamsConnection.id, installation));
  await db.insert(tables.teamsConnection).values({ ...connection, id: randomUUID() });
  assert.equal((await open(freshUrl)).status, 404);
});
