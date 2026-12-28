import {
  db,
  listConnectionAccounts,
  requireRow,
  tables,
} from "@waka/db";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, it, mock } from "node:test";

import { connectorFingerprint } from "../../agent/lib/connector-batch";
import { signedInFromRoom } from "../connector-approval-target";
import { setSessionResolverForTests } from "../auth/session-user";
import { sealConnectLink, type ConnectLink } from "../connect-link";
import { CatalogTeamFixture } from "./catalog-team-fixture";
import { setOomolProjectClientForTests, setOomolTeamClientForTests } from "./catalog-connection";
import { twitterDetail } from "./twitter-oauth-fixture";
import { GET as connectIcon } from "../../app/(app)/connect/[token]/icon/route";
import {
  connectsDirectly,
  directStartPath,
  finishChatConnect,
  isDirectNavigation,
  readChatConnect,
  saveChatCredentials,
  setConnectCallbackDeliveryForTests,
  startChatConnect,
  startChatConnectDirect,
} from "./chat-connect";

const orgId = randomUUID();
const adminUser = randomUUID();
const memberUser = randomUUID();
const adminMember = randomUUID();
const memberMember = randomUUID();
const CALLBACK = "https://waka.test/eve/connections/connector/callback/attempt/secret";
const callbackUrls = new Set<string>();
const execute = db.execute;

let fixture: CatalogTeamFixture;
let delivered: { url: string; params: Record<string, string> }[] = [];
let deliveryResult: "delivered" | "ended" | "failed" = "delivered";

before(async () => {
  process.env.CHANNEL_SECRET_KEY ||= "test-channel-secret-key-32chars!!";
  process.env.BETTER_AUTH_URL = "http://localhost:3000";
  await db.insert(tables.user).values([
    { id: adminUser, name: "Admin", email: `${adminUser}@example.com` },
    { id: memberUser, name: "Mia", email: `${memberUser}@example.com` },
  ]);
  await db.insert(tables.organization).values({ id: orgId, name: "Chat Org", slug: `chat-${orgId.slice(0, 8)}` });
  await db.insert(tables.member).values([
    { id: adminMember, organizationId: orgId, userId: adminUser, role: "admin" },
    { id: memberMember, organizationId: orgId, userId: memberUser, role: "member" },
  ]);
  setConnectCallbackDeliveryForTests(async (url, params) => {
    delivered.push({ url, params });
    return deliveryResult;
  });
});

beforeEach(async () => {
  delivered = [];
  deliveryResult = "delivered";
  setSessionResolverForTests(async () => null);
  fixture = new CatalogTeamFixture();
  setOomolTeamClientForTests(await fixture.start());
  setOomolProjectClientForTests(fixture.projectClient());
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
  // Only this file's links: test files share the database, and another one relies on its link staying used.
  for (const url of callbackUrls) {
    const key = createHash("sha256").update(url).digest("hex");
    await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = 'connect-link' AND cache_key = ${key}`);
  }
  callbackUrls.clear();
});

afterEach(async () => {
  await fixture.close();
});

after(async () => {
  setConnectCallbackDeliveryForTests(null);
  setOomolTeamClientForTests(undefined);
  setOomolProjectClientForTests(undefined);
  setSessionResolverForTests(undefined);
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [adminUser, memberUser]));
  await db.$client.end();
});

function link(overrides: Partial<ConnectLink> = {}): ConnectLink {
  const made: ConnectLink = {
    orgId, userId: memberUser, memberId: memberMember, service: "github", scope: "personal",
    callbackUrl: CALLBACK, expiresAt: Date.now() + 60_000, ...overrides,
  };
  callbackUrls.add(made.callbackUrl);
  return made;
}

function post(fields: Record<string, string>, headers: Record<string, string> = {}) {
  return new Request("http://localhost:3000/api/connect/start", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000", ...headers },
    body: new URLSearchParams(fields).toString(),
  });
}

async function credentials(body: Record<string, unknown>, headers: Record<string, string> = {}) {
  const response = await saveChatCredentials(new Request("http://localhost:3000/api/connect/credentials", {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://localhost:3000", ...headers },
    body: JSON.stringify(body),
  }));
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

function cookiesOf(response: Response): string {
  return response.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ");
}

function doneOf(response: Response) {
  assert.equal(response.status, 303);
  const location = new URL(response.headers.get("location") ?? "", "http://localhost:3000");
  assert.equal(location.pathname, "/connect/done");
  return Object.fromEntries(location.searchParams);
}

/** Start a personal sign-in from a chat link and return the attempt's cookie and connection request. */
async function startPersonal(callbackUrl = CALLBACK) {
  const response = await startChatConnect(post({ token: sealConnectLink(link({ callbackUrl })) }));
  assert.equal(response.status, 303);
  assert.match(response.headers.get("location") ?? "", /^https:/);
  const started = fixture.recorded.find((call) => call.method === "POST" && call.path === "/v1/saas/connected-accounts/link");
  assert.equal(started?.body?.returnUri, "http://localhost:3000/connect/callback");
  const row = await db.query.connection.findFirst({ where: { organizationId: orgId, provider: "github" } }).then(requireRow);
  assert.equal(row.status, "pending");
  const cookie = cookiesOf(response);
  assert.match(response.headers.getSetCookie()[0] ?? "", /HttpOnly; SameSite=Lax/);
  return { cookie, row };
}

function callback(cookie: string) {
  return finishChatConnect(new Request("http://localhost:3000/connect/callback?code=x", { headers: { cookie } }));
}

describe("connecting an account from a chat link", { concurrency: 1 }, () => {
  it("shows the link read-only, and a personal account is usable as soon as the sign-in finishes", async () => {
    const token = sealConnectLink(link());
    const read = await readChatConnect(token, null);
    assert.ok(read.ok);
    if (!read.ok) return;
    assert.equal(read.summary.memberName, "Mia");
    assert.equal(read.summary.serviceName, "GitHub");
    assert.equal(read.adminRequired, false);
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0, "reading the link starts nothing");

    const { cookie, row } = await startPersonal();
    // Back before the provider reported: wait and try again, nothing resumes yet.
    assert.equal(doneOf(await callback(cookie)).state, "processing");
    assert.equal(delivered.length, 0);

    fixture.markConnected(row.connectionRequestId!, "app_mia");
    const response = await callback(cookie);
    const done = doneOf(response);
    assert.equal(done.state, "connected");
    assert.equal(done.service, "GitHub");
    assert.match(response.headers.getSetCookie()[0] ?? "", /Max-Age=0/);
    assert.equal((await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow)).status, "active");
    assert.deepEqual(delivered, [{ url: CALLBACK, params: { outcome: "connected", connection: row.id } }]);
    const [account] = await listConnectionAccounts(orgId, "github", memberUser);
    assert.equal(account?.status, "active");
  });

  it("keeps an account a second callback activated while this one was still settling it", async () => {
    const { cookie, row } = await startPersonal();
    fixture.markConnected(row.connectionRequestId!, "app_race");
    const client = fixture.projectClient();
    // While this callback asks OOMOL, another one settles the attempt.
    setOomolProjectClientForTests(new Proxy(client, {
      get(target, key, receiver) {
        if (key !== "getConnectionRequest") return Reflect.get(target, key, receiver);
        return async (...args: Parameters<typeof client.getConnectionRequest>) => {
          const remote = await client.getConnectionRequest(...args);
          await db.update(tables.connection).set({ status: "active", connectedAccountId: "app_race", accountLabel: "race" }).where(eq(tables.connection.id, row.id));
          return remote;
        };
      },
    }));
    await callback(cookie);
    const kept = await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow);
    assert.equal(kept.status, "active");
    assert.equal(kept.connectedAccountId, "app_race");
    assert.equal(fixture.recorded.filter((call) => call.method === "DELETE").length, 0, "the activated account is not revoked");
  });

  it("records the reads agreed to on a Slack room's link before the chat goes on", async () => {
    const session = `wrun_${randomUUID()}`;
    const agreed = async () => {
      const [account] = await listConnectionAccounts(orgId, "github", memberUser);
      return Boolean(account) && signedInFromRoom(orgId, memberUser, session, connectorFingerprint(null, account!));
    };
    const seen: boolean[] = [];
    setConnectCallbackDeliveryForTests(async (url, params) => {
      seen.push(await agreed());
      delivered.push({ url, params });
      return deliveryResult;
    });
    let step = 0;
    const connect = async (fields: Partial<ConnectLink>, form: Record<string, string> = {}, status: "active" | "failed" = "active") => {
      await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
      seen.length = 0;
      step += 1;
      const token = sealConnectLink(link({ callbackUrl: `${CALLBACK}/room-${step}`, ...fields }));
      const response = await startChatConnect(post({ token, label: `Room ${step}`, ...form }));
      const row = await db.query.connection.findFirst({ where: { organizationId: orgId, provider: "github" } }).then(requireRow);
      if (status === "failed") fixture.setConnectionRequest(row.connectionRequestId!, { status: "failed" });
      else fixture.markConnected(row.connectionRequestId!, `app_room_${step}`);
      return doneOf(await callback(cookiesOf(response)));
    };
    const roomLink = { roomSession: session, chooseScope: true };
    try {
      assert.equal((await connect(roomLink, { scope: "personal" })).state, "connected");
      assert.deepEqual(seen, [true]);
      // The agreement is the account's, so it still counts for a chat that stopped waiting.
      deliveryResult = "ended";
      assert.equal((await connect({ roomSession: session })).delivery, "ended");
      assert.deepEqual(seen, [true]);
      deliveryResult = "delivered";

      await connect({});
      assert.deepEqual(seen, [false], "not asked for in a room");
      assert.equal((await connect(roomLink, { scope: "personal" }, "failed")).state, "failed");
      assert.deepEqual(seen, [false]);
      // Someone else's browser finishes it: the account is theirs to hand over, the agreement is not.
      setSessionResolverForTests(async () => adminUser);
      await connect(roomLink, { scope: "personal" });
      assert.deepEqual(seen, [false]);
      setSessionResolverForTests(async () => memberUser);
      await connect(roomLink, { scope: "team" });
      assert.deepEqual(seen, [false], "the team's account");
      setSessionResolverForTests(async () => null);

      await connect({});
      const [account] = await listConnectionAccounts(orgId, "github", memberUser);
      const token = sealConnectLink(link({ ...roomLink, callbackUrl: `${CALLBACK}/room-use` }));
      seen.length = 0;
      assert.equal(doneOf(await startChatConnect(post({ token, use: account!.id }))).state, "used");
      assert.deepEqual(seen, [false], "an account that already worked");

      // The record cannot be written: the chat still goes on, and asks there.
      const broken = mock.method(db, "execute", async function (this: typeof db, query: SQL, ...rest: unknown[]) {
        if (new PgDialect().sqlToQuery(query).params.includes("connector-room-sign-in") && /INSERT/.test(new PgDialect().sqlToQuery(query).sql)) throw new Error("down");
        return Reflect.apply(execute, db, [query, ...rest]);
      } as never);
      try {
        assert.equal((await connect(roomLink, { scope: "personal" })).delivery, "delivered");
        assert.deepEqual(seen, [false]);
      } finally { broken.mock.restore(); }
    } finally {
      setConnectCallbackDeliveryForTests(async (url, params) => {
        delivered.push({ url, params });
        return deliveryResult;
      });
    }
  });

  it("tells the chat when the sign-in failed and when the chat stopped waiting", async () => {
    const failed = await startPersonal();
    fixture.setConnectionRequest(failed.row.connectionRequestId!, { status: "failed" });
    assert.equal(doneOf(await callback(failed.cookie)).state, "failed");
    assert.deepEqual(delivered.at(-1)?.params, { outcome: "failed", error: "connect_failed" });
    assert.equal(await db.$count(tables.connection, eq(tables.connection.id, failed.row.id)), 0);

    deliveryResult = "ended";
    const ended = await startPersonal(`${CALLBACK}/2`);
    fixture.markConnected(ended.row.connectionRequestId!, "app_3");
    const done = doneOf(await callback(ended.cookie));
    assert.equal(done.state, "connected");
    assert.equal(done.delivery, "ended");
    // The account stays saved: asking again in the chat finds it connected.
    assert.equal((await listConnectionAccounts(orgId, "github", memberUser))[0]?.status, "active");
  });

  it("connects a team account for any member signed in as themself, and makes it usable at once", async () => {
    const token = sealConnectLink(link({ scope: "team" }));
    const start = async () => startChatConnect(post({ token }));
    const location = async () => (await start()).headers.get("location");
    assert.equal(await location(), `/login?next=${encodeURIComponent(`/connect/${token}`)}`, "not signed in");
    setSessionResolverForTests(async () => adminUser);
    assert.equal(await location(), `/connect/${token}?stay=1`, "signed in as someone else, an admin included");
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0);
    setSessionResolverForTests(async () => memberUser);
    const response = await start();
    assert.equal(response.status, 303);
    const row = await db.query.connection.findFirst({ where: { organizationId: orgId, provider: "github" } }).then(requireRow);
    assert.deepEqual([row.ownerMemberId, row.connectedByUserId], [null, memberUser]);
    fixture.markConnected(row.connectionRequestId!, "app_team");
    assert.equal(doneOf(await callback(cookiesOf(response))).state, "connected");
    assert.equal((await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow)).status, "active");
  });

  it("lets a member without a web login add and reconnect their team account, but not one someone else connected", async () => {
    const { email } = await db.query.user.findFirst({ where: { id: memberUser }, columns: { email: true } }).then(requireRow);
    await db.update(tables.user).set({ email: `slack-t1-${randomUUID()}@slack.invalid` }).where(eq(tables.user.id, memberUser));
    try {
      const response = await startChatConnect(post({ token: sealConnectLink(link({ scope: "team" })) }));
      assert.match(response.headers.get("location") ?? "", /^https:/);
      const row = await db.query.connection.findFirst({ where: { organizationId: orgId, provider: "github" } }).then(requireRow);
      assert.deepEqual([row.ownerMemberId, row.connectedByUserId], [null, memberUser]);
      fixture.markConnected(row.connectionRequestId!, "app_slack_only");
      assert.equal(doneOf(await callback(cookiesOf(response))).state, "connected");

      await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, row.id));
      const own = await startChatConnect(post({ token: sealConnectLink(link({ scope: "team", connectionId: row.id, callbackUrl: `${CALLBACK}/own` })) }));
      assert.match(own.headers.get("location") ?? "", /^https:/);
      const again = await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow);
      fixture.markConnected(again.connectionRequestId!, "app_slack_only_again");
      assert.equal(doneOf(await callback(cookiesOf(own))).state, "connected");

      await db.update(tables.connection).set({ connectedByUserId: adminUser, status: "expired" }).where(eq(tables.connection.id, row.id));
      const reconnect = sealConnectLink(link({ scope: "team", connectionId: row.id, callbackUrl: `${CALLBACK}/other` }));
      assert.equal(doneOf(await startChatConnect(post({ token: reconnect }))).state, "admin_required");
    } finally { await db.update(tables.user).set({ email }).where(eq(tables.user.id, memberUser)); }
  });

  it("tells apart another person's sign-in from a link that needs an admin", async () => {
    const reading = async (overrides: Partial<ConnectLink>, session: string | null) => {
      const read = await readChatConnect(sealConnectLink(link({ callbackUrl: `${CALLBACK}/who`, ...overrides })), session);
      assert.ok(read.ok);
      const { adminRequired, notForAdmin, signedInAsOther } = read;
      return { adminRequired, notForAdmin, signedInAsOther };
    };
    const { cookie, row } = await startPersonal();
    fixture.markConnected(row.connectionRequestId!, "app_mine");
    await callback(cookie);
    // A team account someone else connected: only an admin can sign in to it again.
    await db.update(tables.connection).set({ ownerMemberId: null, status: "expired", connectedByUserId: null }).where(eq(tables.connection.id, row.id));
    const team = { scope: "team", connectionId: row.id } as const;
    const forAdmin = { ...team, userId: adminUser, memberId: adminMember };
    assert.deepEqual(await reading(forAdmin, null), { adminRequired: true, notForAdmin: false, signedInAsOther: false });
    assert.deepEqual(await reading(forAdmin, memberUser), { adminRequired: true, notForAdmin: false, signedInAsOther: true });
    assert.deepEqual(await reading(forAdmin, adminUser), { adminRequired: false, notForAdmin: false, signedInAsOther: false });
    assert.deepEqual(await reading(team, memberUser), { adminRequired: true, notForAdmin: true, signedInAsOther: false });
  });

  it("lets the member who connected a team account reconnect it once signed in as themself", async () => {
    const { cookie, row: { id, connectionRequestId } } = await startPersonal();
    fixture.markConnected(connectionRequestId!, "app_mine");
    await callback(cookie);
    await db.update(tables.connection).set({ ownerMemberId: null, status: "expired" }).where(eq(tables.connection.id, id));
    const reconnect = sealConnectLink(link({ scope: "team", connectionId: id, callbackUrl: `${CALLBACK}/reconnect` }));
    const location = async () => new URL((await startChatConnect(post({ token: reconnect }))).headers.get("location") ?? "", "http://localhost:3000");
    // They are asked to sign in as themself, not as an admin.
    assert.equal((await location()).pathname, "/login");
    setSessionResolverForTests(async () => adminUser);
    assert.match((await location()).pathname, /^\/connect\//);
    const read = await readChatConnect(reconnect, memberUser);
    assert.ok(read.ok && !read.adminRequired && connectsDirectly(read, memberUser));

    // Anyone else on the team still needs to be an admin.
    await db.update(tables.connection).set({ connectedByUserId: adminUser }).where(eq(tables.connection.id, id));
    setSessionResolverForTests(async () => memberUser);
    assert.equal(doneOf(await startChatConnect(post({ token: reconnect }))).state, "admin_required");
    await db.update(tables.connection).set({ connectedByUserId: memberUser }).where(eq(tables.connection.id, id));

    const response = await startChatConnect(post({ token: reconnect }));
    const row = await db.query.connection.findFirst({ where: { id } }).then(requireRow);
    assert.equal(row.status, "pending");
    fixture.markConnected(row.connectionRequestId!, "app_again");
    assert.equal(doneOf(await callback(cookiesOf(response))).state, "connected");
    const done = await db.query.connection.findFirst({ where: { id } }).then(requireRow);
    assert.deepEqual([done.status, done.ownerMemberId, done.connectedByUserId], ["active", null, memberUser]);

    // An admin who reconnects it from chat takes it over, and the member's own link no longer works.
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, id));
    setSessionResolverForTests(async () => adminUser);
    const byAdmin = await startChatConnect(post({ token: sealConnectLink(link({ scope: "team", userId: adminUser, memberId: adminMember, connectionId: id, callbackUrl: `${CALLBACK}/admin` })) }));
    const pending = await db.query.connection.findFirst({ where: { id } }).then(requireRow);
    fixture.markConnected(pending.connectionRequestId!, "app_admin");
    assert.equal(doneOf(await callback(cookiesOf(byAdmin))).state, "connected");
    const taken = await db.query.connection.findFirst({ where: { id } }).then(requireRow);
    assert.deepEqual([taken.status, taken.ownerMemberId, taken.connectedByUserId], ["active", null, adminUser]);
    setSessionResolverForTests(async () => memberUser);
    assert.equal(doneOf(await startChatConnect(post({ token: sealConnectLink(link({ scope: "team", connectionId: id, callbackUrl: `${CALLBACK}/late` })) }))).state, "admin_required");
  });

  it("offers an account that already works instead of a new sign-in", async () => {
    const first = await startPersonal();
    fixture.markConnected(first.row.connectionRequestId!, "app_1");
    await callback(first.cookie);
    delivered = [];
    const second = `${CALLBACK}/2`;
    const token = sealConnectLink(link({ callbackUrl: second }));
    const read = await readChatConnect(token, null);
    assert.ok(read.ok && read.summary.usable.length === 1);
    const done = doneOf(await startChatConnect(post({ token, use: first.row.id })));
    assert.equal(done.state, "used");
    assert.deepEqual(delivered, [{ url: second, params: { outcome: "connected", connection: first.row.id } }]);
    assert.equal(doneOf(await startChatConnect(post({ token, use: first.row.id }))).state, "expired", "the link was used");
    assert.equal(doneOf(await startChatConnect(post({ token: sealConnectLink(link({ callbackUrl: `${CALLBACK}/3` })), use: randomUUID() }))).state, "expired");
  });

  it("uses a link once: a second open or click neither adds an account nor restarts a finished reconnect", async () => {
    const token = sealConnectLink(link());
    const { cookie, row } = await startPersonal();
    fixture.markConnected(row.connectionRequestId!, "app_once");
    assert.equal(doneOf(await callback(cookie)).state, "connected");
    assert.equal((await readChatConnect(token, null)).ok, false, "the page shows the link as used");
    assert.equal(doneOf(await startChatConnect(post({ token }))).state, "expired");
    const kept = await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow);
    assert.equal(kept.status, "active");
    assert.equal(kept.connectedAccountId, "app_once");
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 1);

    // A reconnect link used once cannot reset the account it just reconnected.
    const reconnect = sealConnectLink(link({ callbackUrl: `${CALLBACK}/re`, connectionId: row.id }));
    const started = await startChatConnect(post({ token: reconnect }));
    assert.equal(started.status, 303);
    const pending = await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow);
    fixture.markConnected(pending.connectionRequestId!, "app_once_2");
    assert.equal(doneOf(await callback(cookiesOf(started))).state, "connected");
    assert.equal(doneOf(await startChatConnect(post({ token: reconnect }))).state, "expired");
    const after = await db.query.connection.findFirst({ where: { id: row.id } }).then(requireRow);
    assert.equal(after.status, "active");
    assert.equal(after.connectedAccountId, "app_once_2");
  });

  it("names a new account as the person chose, and asks again for a name another account has", async () => {
    const connect = async (label: string, callbackUrl: string) => {
      const response = await startChatConnect(post({ token: sealConnectLink(link({ callbackUrl })), use: "", label }));
      const row = await db.query.connection.findFirst({ where: { organizationId: orgId, status: "pending" } }).then(requireRow);
      fixture.markConnected(row.connectionRequestId!, `app_${row.id}`);
      return { cookie: cookiesOf(response), id: row.id };
    };
    const labelOf = async (id: string) => (await db.query.connection.findFirst({ where: { id } }).then(requireRow)).accountLabel;

    const work = await connect("  Work  GitHub ", CALLBACK);
    assert.equal(doneOf(await callback(work.cookie)).state, "connected");
    assert.equal(await labelOf(work.id), "Work GitHub");
    assert.equal(doneOf(await callback(work.cookie)).state, "connected", "a repeated callback reports the same result");
    assert.equal(await labelOf(work.id), "Work GitHub");

    // Taken: back to the page with the refused name; the link still works with another one.
    const token = sealConnectLink(link({ callbackUrl: `${CALLBACK}/taken` }));
    const refused = await startChatConnect(post({ token, use: "", label: "Work GitHub" }));
    assert.equal(refused.headers.get("location"), `/connect/${token}?stay=1&taken=Work+GitHub`);
    assert.match((await startChatConnect(post({ token, use: "", label: "Side GitHub" }))).headers.get("location") ?? "", /^https:/);
    await db.delete(tables.connection).where(and(eq(tables.connection.organizationId, orgId), eq(tables.connection.status, "pending")));

    // An expired account is not offered, but its name stays taken, so the page does not propose it.
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, work.id));
    const another = await readChatConnect(sealConnectLink(link({ callbackUrl: `${CALLBACK}/another` })), null);
    assert.ok(another.ok);
    assert.deepEqual([another.summary.usable, another.summary.takenNames], [[], ["Work GitHub"]]);

    // Taken while the person was signing in: the account is still connected, under the default name.
    const raced = await connect("Raced", `${CALLBACK}/raced`);
    await db.update(tables.connection).set({ accountLabel: "Raced" }).where(eq(tables.connection.id, work.id));
    assert.equal(doneOf(await callback(raced.cookie)).state, "connected");
    assert.equal(await labelOf(raced.id), "Mia's GitHub");
  });

  it("lets a person pick who a new account is for, and holds the team choice to the same checks", async () => {
    const open = (fields: Partial<ConnectLink> = {}) => sealConnectLink(link({ userId: adminUser, memberId: adminMember, chooseScope: true, ...fields }));
    const ownerOf = async () => (await db.query.connection.findFirst({ where: { organizationId: orgId, status: "pending" } }).then(requireRow)).ownerMemberId;
    const clear = () => db.delete(tables.connection).where(and(eq(tables.connection.organizationId, orgId), eq(tables.connection.status, "pending")));

    // Not signed in: the team needs a sign-in first, and comes back to the same choice. The link is not used up.
    const token = open();
    const login = await startChatConnect(post({ token, scope: "team", label: "Shared GitHub" }));
    assert.equal(login.headers.get("location"), `/login?next=${encodeURIComponent(`/connect/${token}?scope=team&name=Shared+GitHub`)}`);
    // Signed in as someone else: back to the page, which says whose link it is.
    setSessionResolverForTests(async () => memberUser);
    assert.equal((await startChatConnect(post({ token, scope: "team", label: "Shared GitHub" }))).headers.get("location"), `/connect/${token}?scope=team&name=Shared+GitHub`);
    setSessionResolverForTests(async () => adminUser);
    assert.match((await startChatConnect(post({ token, scope: "team", label: "Shared GitHub" }))).headers.get("location") ?? "", /^https:/);
    assert.equal(await ownerOf(), null);
    await clear();

    // Left as preselected, or picked: the admin's own.
    for (const [index, scope] of [undefined, "personal"].entries()) {
      const response = await startChatConnect(post({ token: open({ callbackUrl: `${CALLBACK}/own-${index}` }), ...(scope ? { scope } : {}), label: `Own ${index}` }));
      assert.match(response.headers.get("location") ?? "", /^https:/);
      assert.equal(await ownerOf(), adminMember);
      await clear();
    }

    // The chat asked for a personal account: the form cannot widen it to the team.
    await startChatConnect(post({ token: open({ chooseScope: undefined, callbackUrl: `${CALLBACK}/fixed` }), scope: "team", label: "Fixed" }));
    assert.equal(await ownerOf(), adminMember);
    await clear();
    // A regular member has the same choice.
    setSessionResolverForTests(async () => memberUser);
    await startChatConnect(post({ token: sealConnectLink(link({ chooseScope: true, callbackUrl: `${CALLBACK}/member` })), scope: "team", label: "Ours" }));
    assert.equal(await ownerOf(), null);
    await clear();

    // The team's accounts are offered to the admin, not to whoever holds the link.
    await db.insert(tables.connection).values({
      organizationId: orgId, provider: "github", accountLabel: "Team GitHub", status: "active", connectedByUserId: adminUser,
      connectedAccountId: randomUUID(), remoteProjectId: "proj", providerConfigId: "pc", ownerMemberId: null, remoteUserId: orgId,
    });
    const list = async (session: string | null) => {
      const read = await readChatConnect(open({ callbackUrl: `${CALLBACK}/list` }), session);
      assert.ok(read.ok);
      return [read.summary.usable.map((item) => [item.label, item.scope]), read.summary.takenNames];
    };
    assert.deepEqual(await list(adminUser), [[["Team GitHub", "team"]], ["Team GitHub"]]);
    assert.deepEqual(await list(null), [[], []]);
    setSessionResolverForTests(async () => null);
  });

  it("lets the same link try again when the sign-in could not start", async () => {
    const token = sealConnectLink(link());
    fixture.failNextPost("/connected-accounts/link", "upstream_error", "down");
    assert.equal(doneOf(await startChatConnect(post({ token }))).state, "error");
    const retried = await startChatConnect(post({ token }));
    assert.equal(retried.status, 303);
    assert.match(retried.headers.get("location") ?? "", /^https:/);
  });

  it("skips the page only for the person the link is for, signed in, with one sign-in to start", async () => {
    const token = sealConnectLink(link());
    const direct = () => startChatConnectDirect(new Request(`http://localhost:3000${directStartPath(token)}`));
    const backToPage = (response: Response) => {
      assert.equal(response.status, 303);
      assert.equal(response.headers.get("location"), `/connect/${token}?stay=1`);
    };

    // A link preview or a forwarded link: no session, or someone else's. The page stays and nothing starts.
    for (const session of [null, adminUser]) {
      setSessionResolverForTests(async () => session);
      const read = await readChatConnect(token, session);
      assert.ok(read.ok);
      if (!read.ok) return;
      assert.equal(connectsDirectly(read, session), false);
      backToPage(await direct());
    }
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0, "nothing started");
    assert.equal((await readChatConnect(token, null)).ok, true, "the link is still unused");

    // The person's own browser prefetching, prerendering, sending HEAD or embedding the link: the page stays too.
    setSessionResolverForTests(async () => memberUser);
    const url = `http://localhost:3000${directStartPath(token)}`;
    for (const init of [
      { method: "HEAD" },
      { headers: { "sec-purpose": "prefetch" } },
      { headers: { "sec-purpose": "prefetch;prerender" } },
      { headers: { purpose: "prefetch" } },
      { headers: { "next-router-prefetch": "1" } },
      { headers: { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "image" } },
      { headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "iframe" } },
      { headers: { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" } },
    ] as RequestInit[]) {
      backToPage(await startChatConnectDirect(new Request(url, init)));
    }
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0, "still nothing started");
    assert.equal(isDirectNavigation(new Headers({ "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" }), "GET"), true);
    assert.equal(isDirectNavigation(new Headers(), "GET"), true, "a browser without Fetch Metadata");

    // A new account stops at the page even for the person themself: they name it and see what they are connecting.
    const read = await readChatConnect(token, memberUser);
    assert.ok(read.ok && !connectsDirectly(read, memberUser));
    backToPage(await direct());
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0, "nothing started without a choice");

    // Reconnecting one named account leaves nothing to choose: it goes straight to the service, and the link is used.
    const first = await startPersonal();
    fixture.markConnected(first.row.connectionRequestId!, "app_first");
    await callback(first.cookie);
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, first.row.id));
    delivered = [];
    const again = `${CALLBACK}/again`;
    const reconnect = sealConnectLink(link({ callbackUrl: again, connectionId: first.row.id }));
    const reopen = () => startChatConnectDirect(new Request(`http://localhost:3000${directStartPath(reconnect)}`));
    const expired = await readChatConnect(reconnect, memberUser);
    assert.ok(expired.ok && connectsDirectly(expired, memberUser));
    const started = await reopen();
    assert.equal(started.status, 303);
    assert.match(started.headers.get("location") ?? "", /^https:/);
    const row = await db.query.connection.findFirst({ where: { id: first.row.id } }).then(requireRow);
    fixture.markConnected(row.connectionRequestId!, "app_direct");
    assert.equal(doneOf(await callback(cookiesOf(started))).state, "connected");
    assert.deepEqual(delivered, [{ url: again, params: { outcome: "connected", connection: row.id } }]);
    assert.equal(doneOf(await reopen()).state, "expired", "a second open does not start again");

    // With an account to choose from, the page stays so the person can pick it.
    const choose = sealConnectLink(link({ callbackUrl: `${CALLBACK}/choose` }));
    const withAccount = await readChatConnect(choose, memberUser);
    assert.ok(withAccount.ok && withAccount.summary.usable.length === 1);
    assert.equal(connectsDirectly(withAccount, memberUser), false);

    // A link for a new team account stays on the page too.
    const team = await readChatConnect(sealConnectLink(link({ scope: "team", callbackUrl: `${CALLBACK}/team` })), memberUser);
    assert.ok(team.ok && !team.adminRequired && !team.signInRequired);
    assert.equal(connectsDirectly(team, memberUser), false);
  });

  it("points the web chat card at the service's catalog logo, without using the link", async () => {
    const icon = (token: string) => connectIcon(new Request("http://localhost:3000/connect/x/icon"), { params: Promise.resolve({ token }) });
    const withLogo = await icon(sealConnectLink(link({ service: "document_service" })));
    assert.equal(withLogo.status, 302);
    assert.equal(withLogo.headers.get("location"), "https://example.test/document-service.svg");
    assert.equal((await icon(sealConnectLink(link()))).status, 404, "GitHub has no logo in the fixture");
    assert.equal((await icon("not-a-token")).status, 404);
    assert.equal((await readChatConnect(sealConnectLink(link({ service: "document_service" })), null)).ok, true, "the link is still unused");
  });

  it("refuses cross-site posts, expired links and a member who left", async () => {
    const token = sealConnectLink(link());
    assert.equal((await startChatConnect(post({ token }, { origin: "https://evil.example" }))).status, 403);
    assert.equal(doneOf(await startChatConnect(post({ token: sealConnectLink(link({ expiresAt: Date.now() - 1 })) }))).state, "expired");
    assert.equal(doneOf(await startChatConnect(post({ token: sealConnectLink(link({ memberId: adminMember })) }))).state, "expired");
    assert.equal(doneOf(await callback("")).state, "expired");
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0);
  });

  it("saves an API key entered on the link's page and resumes the chat", async () => {
    const callbackUrl = `${CALLBACK}/api-key`;
    const token = sealConnectLink(link({ service: "notification_webhook", callbackUrl }));
    const read = await readChatConnect(token, memberUser);
    assert.ok(read.ok);
    assert.equal(read.summary.mode, "credentials");
    assert.deepEqual([read.summary.credentials?.methods, read.summary.credentials?.apiKeyLabel, read.summary.credentials?.apiKeyFields.map((field) => field.key)],
      [["api_key"], "Webhook Token", ["signingSecret"]]);
    assert.equal(connectsDirectly(read, memberUser), false, "the page stays open for the key");
    // A press before the page's script ran comes back to the form.
    assert.equal((await startChatConnect(post({ token }))).headers.get("location"), `/connect/${token}?stay=1`);

    const entered = { token, method: "api_key", label: "Mia's webhook", apiKey: "secret-key", extra: { signingSecret: "secret-extra" } };
    const cached = async () => JSON.stringify(await db.execute<{ value: string }>(sql`SELECT value FROM chat_state_cache`, "objects"));
    // A key the service refuses can be corrected on the same page.
    fixture.failNextPost("/connected-accounts/api-key", "invalid_input", "bad key", 422);
    assert.deepEqual(await credentials(entered), { status: 422, body: { error: "credential_rejected" } });
    assert.deepEqual(delivered, []);
    const saved = await credentials(entered);
    assert.equal(saved.status, 200);
    assert.match(String(saved.body.location), /^\/connect\/done\?state=connected&.*svc=notification_webhook&delivery=delivered$/);
    const row = await db.query.connection.findFirst({ where: { organizationId: orgId, provider: "notification_webhook", status: "active" } }).then(requireRow);
    assert.deepEqual([row.ownerMemberId, row.accountLabel], [memberMember, "Mia's webhook"]);
    assert.deepEqual(delivered, [{ url: callbackUrl, params: { outcome: "connected", connection: row.id } }]);
    assert.doesNotMatch(JSON.stringify([saved, delivered, row]) + await cached(), /secret-key|secret-extra/);
    assert.match(String((await credentials(entered)).body.location), /state=expired/, "the link works once");
  });

  it("saves other entered values, for the team only after a Waka sign-in", async () => {
    const token = sealConnectLink(link({ service: "notification_app", chooseScope: true, callbackUrl: `${CALLBACK}/custom` }));
    const entered = { token, method: "custom", label: "Alerts", scope: "team", values: { appId: "app-1", appSecret: "secret-app" } };
    assert.equal((await credentials(entered, { origin: "https://evil.example" })).status, 403);
    assert.equal((await credentials({ ...entered, scope: "personal", method: "api_key" })).status, 400, "not how this service connects");
    assert.equal((await credentials({ ...entered, scope: "personal", values: {} })).status, 400);
    assert.deepEqual((await credentials(entered)).body, { location: `/login?next=${encodeURIComponent(`/connect/${token}?scope=team&name=Alerts`)}` });
    setSessionResolverForTests(async () => adminUser);
    assert.deepEqual((await credentials(entered)).body, { location: `/connect/${token}?scope=team&name=Alerts` });
    assert.equal(await db.$count(tables.connection, eq(tables.connection.organizationId, orgId)), 0);
    setSessionResolverForTests(async () => memberUser);
    assert.match(String((await credentials(entered)).body.location), /state=connected/);
    const row = await db.query.connection.findFirst({ where: { organizationId: orgId, provider: "notification_app" } }).then(requireRow);
    assert.deepEqual([row.status, row.ownerMemberId, row.connectedByUserId], ["active", null, memberUser]);

    // An expired account is reconnected in place, under its own name.
    await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, row.id));
    const again = sealConnectLink(link({ service: "notification_app", scope: "team", connectionId: row.id, callbackUrl: `${CALLBACK}/custom-again` }));
    assert.match(String((await credentials({ token: again, method: "custom", values: entered.values })).body.location), /state=connected/);
    assert.equal((await db.query.connection.findFirst({ where: { id: row.id } }))?.status, "active");
    // A service that signs in has nothing to enter.
    const oauth = sealConnectLink(link({ callbackUrl: `${CALLBACK}/no-values` }));
    assert.equal((await credentials({ token: oauth, method: "api_key", label: "GitHub", apiKey: "secret-key" })).status, 400);
  });

  it("does not offer an account that lacks a permission as it is", async () => {
    const id = randomUUID();
    await db.insert(tables.connection).values({ id, organizationId: orgId, provider: "github", accountLabel: "Work", status: "active", ownerMemberId: memberMember,
      connectedByUserId: memberUser, remoteUserId: memberMember, connectedAccountId: "ca_work", providerConfigId: "pc_work", remoteProjectId: "project" });
    const lacking = sealConnectLink(link({ connectionId: id, missingAccess: true }));
    const read = async (token: string) => {
      const result = await readChatConnect(token, memberUser);
      assert.ok(result.ok);
      return result;
    };
    assert.deepEqual((await read(sealConnectLink(link({ connectionId: id })))).summary.usable.map((account) => account.id), [id]);
    const again = await read(lacking);
    assert.deepEqual(again.summary.usable, []);
    // It still works, and starting a sign-in signs it out. So the person sees the page and decides there.
    assert.equal(connectsDirectly(again, memberUser), false);
    setSessionResolverForTests(async () => memberUser);
    const opened = await startChatConnectDirect(new Request(`http://localhost:3000${directStartPath(lacking)}`));
    assert.equal(opened.headers.get("location"), `/connect/${lacking}?stay=1`);
    const row = await db.query.connection.findFirst({ where: { id } }).then(requireRow);
    assert.deepEqual([row.status, row.connectedAccountId], ["active", "ca_work"]);
  });

  it("distinguishes services an admin must set up from unsupported services on the connect page and start route", async () => {
    const unsupportedToken = sealConnectLink(link({ service: "unknown_service", callbackUrl: `${CALLBACK}/unsupported` }));
    const unsupportedRead = await readChatConnect(unsupportedToken, null);
    assert.ok(unsupportedRead.ok);
    if (unsupportedRead.ok) assert.equal(unsupportedRead.summary.mode, "unsupported");
    assert.equal(doneOf(await startChatConnect(post({ token: unsupportedToken }))).state, "unsupported");

    for (const service of ["shopee", "document_service"]) {
      const token = sealConnectLink(link({ service, callbackUrl: `${CALLBACK}/setup-${service}` }));
      const read = await readChatConnect(token, null);
      assert.ok(read.ok);
      assert.equal(read.summary.mode, "setup_required");
      assert.equal(doneOf(await startChatConnect(post({ token }))).state, "unavailable");
    }
  });

  it("signs in from a chat link with the deployment's app when the team has none", async () => {
    const app = { clientId: "docs-deployment-client", clientSecret: "docs-deployment-fixture", extra: { appId: "docs-app" } };
    process.env.WAKA_CONNECTOR_OAUTH_APPS = JSON.stringify({ document_service: app });
    try {
      const token = sealConnectLink(link({ service: "document_service", callbackUrl: `${CALLBACK}/deployment-app` }));
      const read = await readChatConnect(token, null);
      assert.ok(read.ok);
      if (read.ok) assert.equal(read.summary.mode, "oauth");
      const response = await startChatConnect(post({ token }));
      assert.equal(response.status, 303);
      assert.match(response.headers.get("location") ?? "", /^https:/);
      const [config] = await fixture.projectClient().listProviderConfigs();
      assert.match(config?.slug ?? "", /^waka-deployment-[0-9a-f]{40}$/);
      const created = fixture.recorded.find((call) => call.method === "POST" && call.path.endsWith("/provider-configs"));
      assert.deepEqual((created?.body?.oauth as Record<string, unknown> | undefined)?.extra, { appId: "docs-app" });
      const started = fixture.recorded.find((call) => call.path === "/v1/saas/connected-accounts/link");
      assert.equal(started?.body?.providerConfigId, config?.id);
    } finally {
      delete process.env.WAKA_CONNECTOR_OAUTH_APPS;
    }
  });

  it("signs in to X from a chat link with the deployment's app", async () => {
    setOomolTeamClientForTests({
      async listServices() { return { services: [twitterDetail()], totalCount: 1 }; },
      async getService() { return twitterDetail(); },
    });
    const token = sealConnectLink(link({ service: "twitter", callbackUrl: `${CALLBACK}/twitter` }));
    const unset = await readChatConnect(token, null);
    assert.ok(unset.ok);
    if (unset.ok) assert.equal(unset.summary.mode, "setup_required", "an admin can register the team's app on Integrations");
    process.env.WAKA_CONNECTOR_OAUTH_APPS = JSON.stringify({ twitter: { clientId: "twitter-deployment-client", clientSecret: "twitter-deployment-fixture" } });
    try {
      const read = await readChatConnect(token, null);
      assert.ok(read.ok);
      if (read.ok) assert.equal(read.summary.mode, "oauth");
      const response = await startChatConnect(post({ token }));
      assert.equal(response.status, 303);
      assert.match(response.headers.get("location") ?? "", /^https:/);
      const started = fixture.recorded.find((call) => call.path === "/v1/saas/connected-accounts/link");
      assert.equal(started?.body?.returnUri, "http://localhost:3000/connect/callback");
      assert.equal(started?.body && "extra" in started.body, false, "the connector applies the default requested scopes");
    } finally {
      delete process.env.WAKA_CONNECTOR_OAUTH_APPS;
    }
  });
});
