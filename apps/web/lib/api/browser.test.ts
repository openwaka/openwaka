import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";

import { GET as readTeam, PATCH as writeTeam } from "../../app/api/orgs/[orgId]/team/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { liveBrowserTicket, liveBrowserUrl, readLiveBrowser, removeLiveBrowser, saveLiveBrowser } from "../browser-live";
import { setConnectCallbackDeliveryForTests } from "../chat-connect-callback";
import { answerLiveBrowser } from "./browser";
import { isCloudBrowserEnabled } from "./team-settings";

const key = randomBytes(32).toString("hex"), address = "wss://sandbox.example", callback = "https://waka.test/resume/secret";
let orgId: string, otherOrg: string, requester: string, admin: string, stranger: string;
let signedIn: string | null = null, delivered: unknown[] = [], delivery: "delivered" | "ended" = "delivered";

before(async () => {
  process.env.CHANNEL_SECRET_KEY ||= "live-browser-tests-only-32-chars!!";
  [orgId, otherOrg] = [await makeTestOrg(), await makeTestOrg()];
  [requester, admin, stranger] = [await makeTestUser(), await makeTestUser(), await makeTestUser()];
  for (const [org, user] of [[orgId, requester], [orgId, admin], [otherOrg, stranger]]) await makeTestMember(org, user);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  process.env.WAKA_FLAG_CLOUD_BROWSER = `${orgId},${otherOrg}`;
  await switchBrowser(true);
  setSessionResolverForTests(async () => signedIn);
  setConnectCallbackDeliveryForTests(async (...call) => { delivered.push(call); return delivery; });
});
after(async () => {
  setSessionResolverForTests();
  setConnectCallbackDeliveryForTests(null);
  await dropTestOrgs([orgId, otherOrg]);
  await dropTestUsers([requester, admin, stranger]);
  await db.$client.end();
});

const switchBrowser = (cloudBrowserEnabled: boolean) => db.update(tables.organization).set({ cloudBrowserEnabled }).where(eq(tables.organization.id, orgId));
async function ask(user: string | null, sessionId: string, body: unknown = { action: "watch" }) {
  signedIn = user;
  const response = await answerLiveBrowser(new Request("http://waka.test/api/browser/x", { method: "POST", body: JSON.stringify(body) }), sessionId);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}
const running = async (waiting?: { reason: string; callback: string }) => {
  const sessionId = "session_" + randomUUID();
  await saveLiveBrowser(sessionId, { orgId, userId: requester, address, key, ...(waiting && { waiting }) });
  return sessionId;
};

test("only the requester gets a ticket; for everyone else the browser does not exist", async () => {
  const sessionId = await running({ reason: "Sign in", callback });
  const { status, body } = await ask(requester, sessionId);
  assert.deepEqual([status, body.address, body.reason], [200, address, "Sign in"]);
  assert.doesNotMatch(JSON.stringify(body), new RegExp(`${key}|secret`), "neither the key nor the callback leaves the server");
  for (const user of [admin, stranger, null]) {
    for (const action of ["watch", "done", "skipped"]) assert.deepEqual(await ask(user, sessionId, { action }), { status: 404, body: { error: "not_found" } });
  }
  assert.deepEqual(delivered, []);
  assert.equal((await ask(requester, sessionId, { action: "take" })).status, 400);
  assert.equal((await ask(requester, "session_unknown")).status, 404);

  const flag = process.env.WAKA_FLAG_CLOUD_BROWSER;
  process.env.WAKA_FLAG_CLOUD_BROWSER = otherOrg;
  assert.equal((await ask(requester, sessionId)).status, 404, "the team no longer has the feature");
  process.env.WAKA_FLAG_CLOUD_BROWSER = flag;
  await switchBrowser(false);
  assert.equal((await ask(requester, sessionId)).status, 404, "the team switched it off");
  await switchBrowser(true);
  await db.delete(tables.member).where(eq(tables.member.userId, requester));
  assert.equal((await ask(requester, sessionId)).status, 404, "they left the team");
  await makeTestMember(orgId, requester);
  assert.equal((await ask(requester, sessionId)).status, 200);
  await removeLiveBrowser(sessionId);
  assert.equal((await ask(requester, sessionId)).status, 404, "the browser closed");
});

test("an admin switches the browser for their own team, and only where the installation offers it", async t => {
  const listed = process.env.WAKA_FLAG_CLOUD_BROWSER;
  t.after(async () => { process.env.WAKA_FLAG_CLOUD_BROWSER = listed; await switchBrowser(true); });
  const [team, next] = [await makeTestOrg(), await makeTestOrg()];
  t.after(() => dropTestOrgs([team, next]));
  for (const [org, user, role] of [[team, admin, "admin"], [team, requester, "member"], [next, stranger, "admin"]]) {
    await makeTestMember(org, user);
    await db.update(tables.member).set({ role }).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, user)));
  }
  const events = captureProductEvents(t);
  const settings = async (user: string | null, org: string, body?: unknown) => {
    signedIn = user;
    const params = { params: Promise.resolve({ orgId: org }) };
    const response = await (body === undefined ? readTeam(new Request("http://waka.test"), params)
      : writeTeam(new Request("http://waka.test", { method: "PATCH", body: JSON.stringify(body) }), params));
    return [response.status, (await response.json() as { cloudBrowserEnabled?: boolean }).cloudBrowserEnabled];
  };
  const on = { cloudBrowserEnabled: true };

  process.env.WAKA_FLAG_CLOUD_BROWSER = "1";
  for (const [user, org] of [[admin, team], [requester, team], [stranger, next]]) assert.deepEqual(await settings(user, org), [200, false], "1 offers it to every team, and it starts off");
  assert.deepEqual([await isCloudBrowserEnabled(team), await isCloudBrowserEnabled(next)], [false, false]);
  assert.deepEqual([(await settings(requester, team, on))[0], (await settings(stranger, team, on))[0], (await settings(null, team, on))[0]], [403, 404, 401]);
  assert.equal((await settings(admin, team, { ...on, coverOutOfOffice: true }))[0], 400);
  await events.none();
  assert.equal(await isCloudBrowserEnabled(team), false);

  assert.deepEqual(await settings(admin, team, on), [200, true]);
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", org_id: team, source: "web", enabled: true });
  await settings(admin, team, on);
  await events.none();
  assert.deepEqual(await settings(requester, team), [200, true]);
  assert.deepEqual([await isCloudBrowserEnabled(team), await isCloudBrowserEnabled(next)], [true, false], "another team is not affected");

  for (const flag of ["", "0", next]) {
    process.env.WAKA_FLAG_CLOUD_BROWSER = flag;
    assert.equal(await isCloudBrowserEnabled(team), false, "the operator's flag wins over the team's switch");
    assert.deepEqual(await settings(admin, team), [200, undefined], "and the switch is not shown");
    assert.equal((await settings(admin, team, { cloudBrowserEnabled: false }))[0], 404);
  }
  process.env.WAKA_FLAG_CLOUD_BROWSER = team;
  assert.equal(await isCloudBrowserEnabled(team), true, "the team's choice is kept meanwhile");
});

test("a ticket is signed for one browser and lasts 30 seconds", () => {
  const now = Date.now();
  const [body, signature] = liveBrowserTicket(key, now).split(".");
  const { id, expires } = JSON.parse(Buffer.from(body, "base64url").toString());
  assert.equal(expires, now + 30_000);
  assert.equal(signature, createHmac("sha256", key).update(body).digest("base64url"));
  assert.notEqual(id, JSON.parse(Buffer.from(liveBrowserTicket(key, now).split(".")[0], "base64url").toString()).id);
});

test("Done and Skip end the agent's wait, and say when nothing was waiting any more", async () => {
  const waiting = await running({ reason: "Sign in", callback }), working = await running();
  delivered = [];
  assert.deepEqual((await ask(requester, waiting, { action: "done" })).body, { waited: true });
  assert.deepEqual((await ask(requester, waiting, { action: "skipped" })).body, { waited: true });
  assert.deepEqual(delivered, [[callback, { outcome: "done" }], [callback, { outcome: "skipped" }]]);
  delivery = "ended";
  assert.deepEqual((await ask(requester, waiting, { action: "done" })).body, { waited: false });
  assert.deepEqual((await ask(requester, working, { action: "done" })).body, { waited: false });
  assert.equal((await ask(requester, working)).body.reason, null);
  assert.equal(delivered.length, 3);
});

test("the stored row is encrypted, and it ends after an hour", async () => {
  const sessionId = await running({ reason: "Sign in", callback });
  const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "browser-live", cacheKey: sessionId } });
  assert.doesNotMatch(row!.value, new RegExp(`${key}|${requester}|sandbox\\.example|Sign in`));
  assert.ok(Math.abs(row!.expiresAt!.getTime() - Date.now() - 3_600_000) < 60_000);
  await db.update(tables.chatStateCache).set({ expiresAt: new Date(Date.now() - 1_000) }).where(eq(tables.chatStateCache.cacheKey, sessionId));
  assert.equal(await readLiveBrowser(sessionId), null);
  const next = await running();
  assert.equal(await db.query.chatStateCache.findFirst({ where: { keyPrefix: "browser-live", cacheKey: sessionId } }), undefined, "the next browser removes it");
  await removeLiveBrowser(next);
  await db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "browser-live"));
});

test("the page's address follows the deployment, and there is none when production does not know its own", () => {
  assert.equal(liveBrowserUrl("session_1", { BETTER_AUTH_URL: "https://waka.test" }), "https://waka.test/browser/session_1");
  assert.equal(liveBrowserUrl("session_1", { NODE_ENV: "production" }), null);
});
