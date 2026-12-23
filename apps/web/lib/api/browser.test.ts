import assert from "node:assert/strict";
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";

import { setSessionResolverForTests } from "../auth/session-user";
import { liveBrowserTicket, liveBrowserUrl, readLiveBrowser, removeLiveBrowser, saveLiveBrowser } from "../browser-live";
import { setConnectCallbackDeliveryForTests } from "../chat-connect-callback";
import { answerLiveBrowser } from "./browser";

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
  await db.delete(tables.member).where(eq(tables.member.userId, requester));
  assert.equal((await ask(requester, sessionId)).status, 404, "they left the team");
  await makeTestMember(orgId, requester);
  assert.equal((await ask(requester, sessionId)).status, 200);
  await removeLiveBrowser(sessionId);
  assert.equal((await ask(requester, sessionId)).status, 404, "the browser closed");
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
