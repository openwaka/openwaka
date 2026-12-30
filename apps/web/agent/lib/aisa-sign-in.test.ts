import { db, tables, webThreadId } from "@waka/db";
import { and, eq, inArray, like, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, afterEach, before, beforeEach, test } from "node:test";

import { isConnectionAuthorizationRequiredError } from "eve/connections";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { connectsDirectly, readChatConnect, setConnectCallbackDeliveryForTests, startChatConnect, startChatConnectDirect } from "../../lib/api/chat-connect";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { LOCALES } from "../../lib/locale";
import type { CallbackDelivery } from "../../lib/connect-link";
import { adsTools } from "../integrations/ads";
import { socialTools } from "../integrations/social";
import { aisaSignInLocale, aisaSignInText, checkAisaSignIns, watchAisaSignIn } from "./aisa-sign-in";
import { orgProfileId, aisaApiConfigFromEnv, resetAisaCachesForTests } from "./aisa-api";
import { memberAuth } from "./whatsapp-auth";

const base = "http://localhost:3000";
const PAGE = "https://connect.example.test/s/";
const orgId = randomUUID();
const [adminUserId, adminMemberId, memberUserId, memberMemberId] = Array.from({ length: 4 }, () => randomUUID());
const savedEnv = { ...process.env };

/** AIsa's side: a sign-in per connect request, settled by the test. */
const profiles: Record<string, unknown>[] = [];
const sessions = new Map<string, Record<string, unknown>>();
const connections = new Map<string, Record<string, unknown>>();
const accounts = new Map<string, Record<string, unknown>>();
let lifetimeMs = 60_000;
const server = createServer(async (req, res) => {
  const { pathname } = new URL(req.url ?? "/", "http://fake.test");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const send = (value: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  if (pathname === "/apis/v1/social/profiles") {
    if (req.method === "POST") profiles.push({ id: "prf_team", name: JSON.parse(Buffer.concat(chunks).toString()).name, isDefault: false, createdAt: new Date().toISOString() });
    return send(req.method === "POST" ? profiles.at(-1) : { data: profiles, nextCursor: null });
  }
  if (pathname === "/apis/v1/ads/connections") return send({ data: [...connections.values()], nextCursor: null });
  if (pathname === "/apis/v1/social/accounts") return send({ data: [...accounts.values()], nextCursor: null });
  const [, kind, id] = pathname.match(/^\/apis\/v1\/(?:ads|social)\/(connect\/sessions|connections|connect)\/([^/]+)$/) ?? [];
  if (kind === "connect") {
    const session = `cs_${sessions.size + 1}`;
    sessions.set(session, { id: session, state: "pending" });
    return send({ authUrl: PAGE + session, connectSessionId: session, expiresAt: new Date(Date.now() + lifetimeMs).toISOString() });
  }
  const found = (kind === "connections" ? connections : sessions).get(id);
  return found ? send(found) : send({ error: { code: "not_found", message: "Nothing here." } }, 404);
});

type Params = Record<string, string>;
let delivered: { url: string; params: Params }[] = [];
let answer: CallbackDelivery = "delivered";

type Provider = {
  getToken: (input: unknown) => Promise<{ token: string }>;
  startAuthorization: (input: unknown) => Promise<{ challenge: { url: string; displayName: string; instructions: string } }>;
  completeAuthorization: (input: unknown) => Promise<{ token: string }>;
};
class Waiting extends Error {}

/** A web chat of this person, with eve's part of a sign-in: a card that the callback finishes, then the same call again. */
function chatOf(userId = adminUserId, memberId = adminMemberId) {
  const auth = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: webThreadId(memberId) });
  const chat = {
    callbackUrl: `https://waka.test/eve/connections/aisa/callback/${randomUUID()}/secret`,
    card: null as { url: string; displayName: string; instructions: string } | null,
    async run(product: "ads" | "social", input: Record<string, unknown>) {
      const tools = (product === "ads" ? adsTools() : socialTools()) as unknown as Record<string, { execute: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>> }>;
      return tools[`${product}_connect`].execute(input, {
        callId: "call-1", abortSignal: AbortSignal.timeout(20_000), session: { id: chat.callbackUrl, auth: { current: auth, initiator: auth } },
        async getToken(provider: Provider) {
          const done = delivered.find((item) => item.url === chat.callbackUrl);
          if (done) return provider.completeAuthorization({ callback: { params: done.params } });
          try {
            return await provider.getToken({});
          } catch (error) {
            if (!isConnectionAuthorizationRequiredError(error)) throw error;
            chat.card = (await provider.startAuthorization({ principal: { type: "user", id: userId }, callbackUrl: chat.callbackUrl })).challenge;
            throw new Waiting();
          }
        },
      });
    },
    /** Ask for the account and return the token of the link on the card. */
    async ask(product: "ads" | "social", platform: string) {
      await assert.rejects(() => chat.run(product, { platform, language: "en" }), Waiting);
      return new URL(chat.card!.url).pathname.split("/").at(-1)!;
    },
  };
  return chat;
}

let later: Promise<void>[] = [];
const goOn = (work: () => Promise<void>) => { later.push(work()); };
const start = async (token: string) => (await startChatConnect(new Request(`${base}/api/connect/start`, {
  method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: base }, body: new URLSearchParams({ token }).toString(),
}))).headers.get("location");
const signedInAs = (userId: string | null) => setSessionResolverForTests(async () => userId);
/** This team's open sign-ins. Other test files share the table. */
const open = and(eq(tables.chatStateCache.keyPrefix, "aisa-sign-in"), like(tables.chatStateCache.value, `%${orgId}%`));
const rows = () => db.select().from(tables.chatStateCache).where(open);

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  Object.assign(process.env, {
    CHANNEL_SECRET_KEY: process.env.CHANNEL_SECRET_KEY || "test-channel-secret-key-32chars!!", BETTER_AUTH_URL: base,
    AISA_API_KEY: "fake-aisa-key", AISA_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Acme", slug: `aisa-${orgId.slice(0, 8)}` });
  await db.insert(tables.user).values([
    { id: adminUserId, name: "Ana Admin", email: `${adminUserId}@example.test`, emailVerified: true },
    { id: memberUserId, name: "Max Member", email: `${memberUserId}@example.test`, emailVerified: true },
  ]);
  await db.insert(tables.member).values([
    { id: adminMemberId, organizationId: orgId, userId: adminUserId, role: "admin" },
    { id: memberMemberId, organizationId: orgId, userId: memberUserId, role: "member" },
  ]);
  resetAisaCachesForTests();
  await orgProfileId(aisaApiConfigFromEnv()!, orgId, AbortSignal.timeout(5000));
  setConnectCallbackDeliveryForTests(async (url, params) => {
    if (answer === "delivered") delivered.push({ url, params });
    return answer;
  });
});

beforeEach(async () => {
  delivered = [];
  later = [];
  answer = "delivered";
  lifetimeMs = 60_000;
  signedInAs(adminUserId);
  await db.delete(tables.chatStateCache).where(and(like(tables.chatStateCache.keyPrefix, "aisa-%"), like(tables.chatStateCache.value, `%${orgId}%`)));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMemberId));
});

afterEach(() => Promise.all(later));

after(async () => {
  server.close();
  setConnectCallbackDeliveryForTests(null);
  setSessionResolverForTests(undefined);
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [adminUserId, memberUserId]));
  await db.$client.end();
  process.env = savedEnv;
});

test("an ad account connected from chat carries the turn on, even when the admin closed the browser", async () => {
  const chat = chatOf();
  const token = await chat.ask("ads", "google");
  assert.equal(chat.card!.displayName, "Google Ads");
  assert.match(chat.card!.instructions, /which Google Ads account this browser is signed in to[^]*I'll carry on here/);
  assert.doesNotMatch(JSON.stringify(chat.card), /connect\.example\.test/, "only the admin's click leads to the platform");

  const read = await readChatConnect(token, adminUserId);
  assert.ok(read.ok && !read.adminRequired && !read.signInRequired && connectsDirectly(read, adminUserId));
  assert.equal(read.summary.serviceName, "Google Ads");
  const session = (await start(token))!.replace(PAGE, "");
  assert.equal(await start(token), PAGE + session, "the page opens again while the sign-in runs");

  await checkAisaSignIns();
  assert.deepEqual(delivered, [], "nothing to say yet");
  connections.set("adc_1", { id: "adc_1", platform: "google", profileId: "prf_team", status: "active", accountName: "Acme" });
  sessions.set(session, { id: session, state: "completed", connectionId: "adc_1" });
  // Two checks at once, as from the link's request and the schedule.
  await Promise.all([checkAisaSignIns(), checkAisaSignIns()]);
  assert.deepEqual(delivered, [{ url: chat.callbackUrl, params: { outcome: "connected", connection: "adc_1" } }]);
  const result = await chat.run("ads", { platform: "google" });
  assert.deepEqual([result.status, (result.connection as { connectionId: string }).connectionId], ["connected", "adc_1"]);
  assert.equal((await readChatConnect(token, adminUserId)).ok, false, "the link is used up");
  assert.match((await start(token))!, /state=expired/);
});

test("a social account is picked up seconds after the admin approved it", async () => {
  const chat = chatOf();
  const token = await chat.ask("social", "linkedin");
  const response = await startChatConnectDirect(new Request(`${base}/api/connect/start?token=${token}`, {
    headers: { "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
  }), goOn);
  const session = response.headers.get("location")!.replace(PAGE, "");
  assert.equal(later.length, 1, "the start request goes on looking for the result");
  accounts.set("acc_1", { id: "acc_1", platform: "linkedin", profileId: "prf_team", displayName: "Acme Inc", username: null, status: "active" });
  sessions.set(session, { id: session, state: "completed", accountId: "acc_1" });
  await Promise.all(later);
  assert.deepEqual(delivered.map((item) => item.params), [{ outcome: "connected", connection: "acc_1" }]);
  const result = await chat.run("social", { platform: "linkedin" });
  assert.deepEqual([result.status, (result.account as { accountId: string }).accountId], ["connected", "acc_1"]);
});

test("only the person who asked reaches the platform's page", async () => {
  const token = await chatOf().ask("social", "tiktok");
  signedInAs(null);
  assert.equal(await start(token), `/login?next=${encodeURIComponent(`/connect/${token}`)}`);
  signedInAs(memberUserId);
  assert.equal(await start(token), `/connect/${token}?stay=1`, "a forwarded link only says whose it is");
  signedInAs(adminUserId);
  assert.ok((await start(token))!.startsWith(PAGE));

  signedInAs(memberUserId);
  const own = await chatOf(memberUserId, memberMemberId).ask("social", "tiktok");
  assert.ok((await start(own))!.startsWith(PAGE), "a member connects an account of their own");
  accounts.set("acc_old", { id: "acc_old", platform: "tiktok", profileId: "prf_team", displayName: "Acme", username: null, status: "active" });
  const again = { platform: "tiktok", reconnectAccountId: "acc_old", language: "en" };
  assert.equal((await chatOf(memberUserId, memberMemberId).run("social", again)).status, "admin_required", "signing in again to a team account stays with the admins");
  const admin = chatOf();
  await assert.rejects(() => admin.run("social", again), Waiting);
  signedInAs(adminUserId);
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, adminMemberId));
  assert.match((await start(new URL(admin.card!.url).pathname.split("/").at(-1)!))!, /state=admin_required/, "the role is read again");
});

test("a sign-in that failed, belongs to another team or ran out tells the chat why", async () => {
  const settle = async (state: Record<string, unknown>) => {
    const chat = chatOf();
    const session = (await start(await chat.ask("ads", "meta")))!.replace(PAGE, "");
    sessions.set(session, { id: session, ...state });
    await watchAisaSignIn(chat.callbackUrl, { everyMs: 1, forMs: 5000 });
    assert.deepEqual(await rows(), []);
    await assert.rejects(() => chat.run("ads", { platform: "meta" }), (error: { reason?: string }) => error.reason === delivered.at(-1)!.params.error);
    return delivered.at(-1)!.params;
  };
  assert.deepEqual(await settle({ state: "failed", error: { code: "access_denied", message: "Ana declined." } }), { outcome: "failed", error: "access_denied" });
  assert.deepEqual(await settle({ state: "cancelled" }), { outcome: "failed", error: "cancelled" });
  connections.set("adc_9", { id: "adc_9", platform: "meta", profileId: "prf_other", status: "active" });
  assert.deepEqual(await settle({ state: "completed", connectionId: "adc_9" }), { outcome: "failed", error: "not_found" });

  // Never opened: the link ends with AIsa's sign-in, and a few minutes later the chat hears about it.
  lifetimeMs = -60_000;
  const chat = chatOf();
  const token = await chat.ask("ads", "meta");
  assert.match((await start(token))!, /state=expired/);
  await checkAisaSignIns();
  assert.equal(delivered.some((item) => item.url === chat.callbackUrl), false);
  await db.update(tables.chatStateCache).set({ value: sql`jsonb_set(value::jsonb, '{expiresAt}', to_jsonb(${Date.now() - 10 * 60_000}::bigint))::text` })
    .where(open);
  await checkAisaSignIns();
  assert.deepEqual(delivered.at(-1), { url: chat.callbackUrl, params: { outcome: "failed", error: "expired" } });
});

test("each step is measured once, without the account or AIsa's own words", async (t) => {
  const events = captureProductEvents(t);
  const begin = async () => {
    const chat = chatOf();
    const token = await chat.ask("social", "youtube");
    const session = (await start(token))!.replace(PAGE, "");
    const opened = await events.next();
    assert.deepEqual([opened.event, ownProperties(opened)], ["waka_connection_started",
      { kind: "connector", provider_class: "social", method: "oauth", scope: "team", entry_point: "chat", product: "waka", source: "web", org_id: orgId }]);
    await start(token);
    assert.equal((await events.next()).uuid, opened.uuid, "opening the page again is the same sign-in");
    return session;
  };
  sessions.set(await begin(), { state: "failed", error: { code: "access_denied", message: "Ana declined." } });
  await checkAisaSignIns();
  const failed = await events.next();
  assert.deepEqual([failed.event, ownProperties(failed)], ["waka_connection_failed",
    { kind: "connector", provider_class: "social", phase: "exchange", reason: "denied", entry_point: "chat", product: "waka", source: "web", org_id: orgId }]);
  accounts.set("acc_2", { id: "acc_2", platform: "youtube", profileId: "prf_team", displayName: "Acme TV", username: null, status: "active" });
  sessions.set(await begin(), { state: "completed", accountId: "acc_2" });
  await checkAisaSignIns();
  const connected = await events.next();
  assert.equal(connected.event, "waka_connector_connected");
  assert.doesNotMatch(JSON.stringify(connected), /acc_2|Acme TV/);
  await checkAisaSignIns();
  await events.none();
});

test("a chat that could not be reached is tried again at the next check", async () => {
  const chat = chatOf();
  const session = (await start(await chat.ask("ads", "meta")))!.replace(PAGE, "");
  connections.set("adc_1", { id: "adc_1", platform: "meta", profileId: "prf_team", status: "active" });
  sessions.set(session, { id: session, state: "completed", connectionId: "adc_1" });
  answer = "failed";
  await checkAisaSignIns();
  assert.equal((await rows()).length, 1);
  answer = "delivered";
  await checkAisaSignIns();
  assert.deepEqual(delivered, [{ url: chat.callbackUrl, params: { outcome: "connected", connection: "adc_1" } }]);
});

test("the X card names the access beyond posting, and other platforms' cards do not", () => {
  const messages: Record<(typeof LOCALES)[number], RegExp> = {
    en: /direct messages, liking and bookmarking posts, following accounts and hiding replies/,
    zh: /私信、点赞、加书签、关注，以及隐藏回复/,
    "pt-BR": /mensagens diretas, curtir e salvar posts, seguir contas e ocultar respostas/,
    de: /Direktnachrichten, zum Liken und Merken von Beiträgen, zum Folgen von Konten und zum Ausblenden von Antworten/,
  };
  for (const locale of LOCALES) {
    assert.match(aisaSignInText("social", "twitter", locale), messages[locale]);
    assert.doesNotMatch(aisaSignInText("social", "linkedin", locale), messages[locale]);
  }
});

test("the card's language is read back from its text", () => {
  for (const locale of LOCALES) assert.equal(aisaSignInLocale("social", "twitter", aisaSignInText("social", "twitter", locale)), locale);
  assert.equal(aisaSignInLocale("ads", "meta", aisaSignInText("social", "twitter", "en")), null);
});
