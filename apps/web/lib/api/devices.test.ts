import { db, requireRow, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { GET as meContext } from "@/app/api/me/context/route";
import { DELETE as signOutOne } from "@/app/api/me/devices/[id]/route";
import { DELETE as signOutOthers, GET as list } from "@/app/api/me/devices/route";
import { POST as pushDevice } from "@/app/api/me/push-device/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { mintSignInCode } from "../auth/sign-in-code";
import { signInInstaller } from "../auth/slack-installer";
import type { SignedInDevice } from "./devices";

process.env.BETTER_AUTH_SECRET ||= "local-test-secret-at-least-32-chars";
process.env.BETTER_AUTH_URL ||= "http://localhost:3000";
process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
resetAuthForTests();
const BASE = process.env.BETTER_AUTH_URL;
const CHROME = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const EDGE = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0";
const DAY = 24 * 60 * 60_000;

const orgId = randomUUID();
const emails: string[] = [];

before(async () => {
  await db.insert(tables.organization).values({ id: orgId, name: "Devices", slug: orgId });
});
after(async () => {
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.email, emails));
  await db.$client.end();
});

type Credentials = Record<string, string>;

async function post(path: string, body: unknown, headers: Credentials = {}) {
  return (await getAuth()).handler(new Request(`${BASE}/api/auth${path}`, {
    method: "POST", headers: { "content-type": "application/json", origin: BASE, ...headers }, body: JSON.stringify(body),
  }));
}

const cookieOf = (cookies: string[]): Credentials => ({ cookie: cookies.map((value) => value.split(";")[0]).join("; ") });

async function newPerson(name: string) {
  const email = `waka.devices.${name}.${randomUUID()}@example.test`;
  emails.push(email);
  const signIn = async (agent?: string) => {
    const response = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }, agent ? { "user-agent": agent } : {});
    assert.equal(response.status, 200, await response.clone().text());
    return cookieOf(response.headers.getSetCookie());
  };
  const browser = await signIn(CHROME);
  const { id: userId } = await db.query.user.findFirst({ where: { email }, columns: { id: true } }).then(requireRow);
  await db.insert(tables.member).values({ id: randomUUID(), userId, organizationId: orgId, role: "member" });
  /** Signs in the Waka app from a browser, as a phone does. */
  const app = async (from: Credentials, agent: string): Promise<Credentials> => {
    const verifier = randomBytes(32).toString("base64url");
    const issued = await post("/native-app/code", { challenge: createHash("sha256").update(verifier).digest("base64url") }, from);
    const { code } = await issued.json() as { code: string };
    const response = await post("/native-app/session", { code, verifier }, { "user-agent": agent });
    return { authorization: `Bearer ${response.headers.get("set-auth-token")}` };
  };
  return { userId, browser, signIn, app };
}

const request = (path: string, as: Credentials, init: RequestInit = {}) => new Request(BASE + path, { ...init, headers: { ...as, ...init.headers } });
async function devices(as: Credentials) {
  const response = await list(request("/api/me/devices", as));
  const text = await response.text();
  return { status: response.status, text, devices: (JSON.parse(text) as { devices: SignedInDevice[] }).devices, headers: response.headers };
}
const idOf = async (as: Credentials) => (await devices(as)).devices.find(({ current }) => current)!.id;
async function end(as: Credentials, id: string) {
  const response = await signOutOne(request(`/api/me/devices/${id}`, as, { method: "DELETE" }), { params: Promise.resolve({ id }) });
  return [response.status, await response.text()];
}
async function endOthers(as: Credentials) {
  const response = await signOutOthers(request("/api/me/devices", as, { method: "DELETE" }));
  return [response.status, await response.json()];
}
const opens = async (as: Credentials) => (await meContext(request("/api/me/context", as))).status;
const age = (id: string, set: Partial<typeof tables.session.$inferInsert>) => db.update(tables.session).set(set).where(eq(tables.session.id, id));
const phones = async (userId: string) => (await db.select({ token: tables.pushDevice.token }).from(tables.pushDevice)
  .innerJoin(tables.session, eq(tables.session.id, tables.pushDevice.sessionId)).where(eq(tables.session.userId, userId))).map(({ token }) => token);

/** A phone with the Waka app that gets notifications. */
async function phone(person: Awaited<ReturnType<typeof newPerson>>) {
  const app = await person.app(person.browser, "Setall (iPhone)");
  const token = randomBytes(32).toString("hex");
  const response = await pushDevice(request("/api/me/push-device", app, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ platform: "ios", token }),
  }));
  assert.equal(response.status, 204);
  return { app, token };
}

test("lists the person's own sign-ins that have not run out, this one first, without anything that signs in", async () => {
  const [ana, ben] = [await newPerson("ana"), await newPerson("ben")];
  const windows = await ana.signIn(EDGE), nameless = await ana.signIn(), app = await ana.app(ana.browser, "Setall (iPhone)");
  const ranOut = await ana.signIn(CHROME);
  await age(await idOf(ranOut), { expiresAt: new Date(Date.now() - 1000) });
  const signedInAt = new Date(Date.now() - 3 * DAY), activeAt = new Date(Date.now() - 2 * DAY);
  await age(await idOf(nameless), { createdAt: signedInAt, updatedAt: activeAt });

  const seen = await devices(windows);
  assert.equal(seen.status, 200);
  assert.equal(seen.headers.get("cache-control"), "private, no-store");
  assert.deepEqual([seen.devices[0]!.current, seen.devices[0]!.app, seen.devices[0]!.system], [true, "Edge", "Windows"]);
  assert.deepEqual(seen.devices.slice(1).map(({ app: name, system, current }) => [name, system, current]).sort(), [["Chrome", "Mac", false], ["Setall", "iPhone", false], [null, null, false]].sort());
  assert.deepEqual(seen.devices.at(-1), { id: await idOf(nameless), app: null, system: null, signedInAt: signedInAt.toISOString(), activeAt: activeAt.toISOString(), current: false });

  const rows = await db.query.session.findMany({ where: { userId: { in: [ana.userId, ben.userId] } } });
  for (const { token, userAgent } of rows) {
    assert.equal(seen.text.includes(token), false);
    if (userAgent) assert.equal(seen.text.includes(userAgent), false);
  }
  assert.doesNotMatch(seen.text, /token|ipAddress|userId/i);
  assert.deepEqual((await devices(ben.browser)).devices.map(({ current }) => current), [true]);
  assert.equal((await devices(app)).devices[0]!.app, "Setall", "the app asks with its own session");
  assert.deepEqual([(await list(request("/api/me/devices", {}))).status, (await endOthers({}))[0], (await end({}, await idOf(windows)))[0]], [401, 401, 401]);
});

test("signs out one device at once, its notifications with it, and never says whose any other id is", async (t) => {
  const [ana, ben] = [await newPerson("one"), await newPerson("other")];
  const { app, token } = await phone(ana);
  const other = await phone(ben);
  const ranOut = await ana.signIn(CHROME), ranOutId = await idOf(ranOut);
  await age(ranOutId, { expiresAt: new Date(Date.now() - 1000) });
  const lost = await idOf(app), here = await idOf(ana.browser);
  assert.deepEqual([await opens(app), await phones(ana.userId)], [200, [token]]);
  const events = captureProductEvents(t);

  const refused = [404, '{"error":"not_found"}'];
  for (const id of [await idOf(ben.browser), await idOf(other.app), randomUUID(), "x", ranOutId, here]) assert.deepEqual(await end(ana.browser, id), refused, id);
  assert.deepEqual([await opens(ben.browser), await opens(other.app), await opens(ana.browser)], [200, 200, 200]);
  await events.none();

  assert.deepEqual(await end(ana.browser, lost), [200, '{"ok":true}']);
  assert.deepEqual([await opens(app), await phones(ana.userId), await phones(ben.userId)], [401, [], [other.token]]);
  assert.deepEqual(await end(ana.browser, lost), refused, "twice in a row");
  const sent = await events.next();
  assert.deepEqual([sent.event, sent.distinct_id, ownProperties(sent)], ["waka_device_signed_out", ana.userId, { product: "waka", source: "web", scope: "one", count: 1 }]);
  assert.doesNotMatch(JSON.stringify(sent), new RegExp(lost));
  await events.none();
  assert.equal(await opens(ana.browser), 200);
});

test("signs out all others, also those that have run out, and keeps the one in use", async (t) => {
  const [ana, ben] = [await newPerson("all"), await newPerson("stays")];
  const { app } = await phone(ana);
  const windows = await ana.signIn(EDGE);
  // A phone whose sign-in has run out would go on getting notifications.
  const forgotten = await phone(ana);
  await age(await idOf(forgotten.app), { expiresAt: new Date(Date.now() - 1000) });
  const events = captureProductEvents(t);

  assert.deepEqual(await endOthers(windows), [200, { signedOut: 2 }]);
  assert.deepEqual([await opens(windows), await opens(ana.browser), await opens(app), await opens(ben.browser)], [200, 401, 401, 200]);
  assert.deepEqual([await phones(ana.userId), await db.$count(tables.session, eq(tables.session.userId, ana.userId))], [[], 1]);
  assert.deepEqual(ownProperties(await events.next()), { product: "waka", source: "web", scope: "others", count: 2 });
  assert.deepEqual(await endOthers(windows), [200, { signedOut: 0 }]);
  await events.none();
});

test("signs out while analytics is off or fails", async (t) => {
  const ana = await newPerson("analytics");
  const first = await idOf(await ana.signIn(EDGE)), second = await idOf(await ana.signIn(EDGE));
  assert.equal((await end(ana.browser, first))[0], 200);
  captureProductEvents(t, () => new Response(null, { status: 500 }));
  assert.equal((await end(ana.browser, second))[0], 200);
});

test("names the sessions that the server opens itself by the browser they are for, and keeps the time of the first sign-in", async () => {
  const ana = await newPerson("server"), signedInAt = new Date("2026-01-02T03:04:05Z");
  // Adding Waka from Slack and a link from a chat both sign in this way (slack-installer.ts).
  const { cookies } = await signInInstaller(new Request(BASE, { headers: { "user-agent": EDGE } }), { userId: ana.userId, signedInAt }, orgId);
  const [here] = (await devices(cookieOf(cookies))).devices;
  assert.deepEqual([here!.app, here!.system, here!.current, here!.signedInAt], ["Edge", "Windows", true, signedInAt.toISOString()]);
});

test("Better Auth's own session routes, whose list has the tokens, are closed", async () => {
  const { browser } = await newPerson("closed");
  const auth = await getAuth();
  assert.equal((await auth.handler(request("/api/auth/list-sessions", browser))).status, 404);
  for (const path of ["/revoke-session", "/revoke-sessions", "/revoke-other-sessions"]) assert.equal((await post(path, { token: "x" }, browser)).status, 404, path);
  assert.equal(await opens(browser), 200);
});
