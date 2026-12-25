import { db, tables } from "@waka/db";
import { dropTestUsers } from "@waka/db/testing";
import { and, eq, like } from "drizzle-orm";
import type { RouteHandlerArgs } from "eve/channels";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { connectedAccountOf } from "../../lib/web-chat";
import connectedAccount from "../channels/connected-account";
import slack from "../channels/slack";
import { adsTools } from "../tools/ads";
import { socialTools } from "../tools/social";
import { resetAisaCachesForTests } from "./aisa-api";
import { slackWorkspace } from "./slack-room-fixture";
import { teamAccountAccess, teamAccountActor } from "./team-account-access";
import { pollSignIns } from "./team-account-connect";
import { loadWebChannel } from "./web-channel-fixture";
import { memberAuth } from "./whatsapp-auth";

after(() => db.$client.end());

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- cards and answers are read by path
type Json = Record<string, any>;
type Tool = { execute(input: unknown, ctx: unknown): Promise<Json>; approval?: { request(arg: unknown): Promise<unknown> } };
type Kind = "ads" | "social";

const AISA = "https://aisa.example.test";
const secret = "fixture-secret";

function handler(channel: { routes: readonly { method: string; transport?: string }[] }, method: string) {
  const route = channel.routes.find(entry => entry.method === method) as unknown as { handler(request: Request, args: RouteHandlerArgs<never>): Promise<Response> };
  return route.handler;
}

/** Ada is an admin in Slack, Hugo an admin who is not. Lin, Gus (a Slack guest) and Nia (not in Slack) are members. */
async function fixture(t: TestContext) {
  const people = { lin: randomUUID(), gus: randomUUID(), nia: randomUUID(), hugo: randomUUID() };
  const email = (id: string) => id + "@example.test";
  const f = await slackWorkspace(t, { ULIN: email(people.lin), UGUS: email(people.gus) });
  const { orgId, userId: ada } = f;
  const memberId = (userId: string) => `m-${orgId}-${userId}`;
  Object.assign(process.env, {
    SLACK_SIGNING_SECRET: secret, WAKA_BILLING: "0", BETTER_AUTH_URL: "https://waka.example.test", RESEND_API_KEY: "re_test", RESEND_EMAIL_DOMAIN: "mail.example.test",
    AISA_API_KEY: "aisa-test-key", AISA_API_URL: AISA,
  });
  resetAisaCachesForTests();
  await db.insert(tables.user).values(Object.entries(people).map(([name, id]) => ({
    id, name: name[0]!.toUpperCase() + name.slice(1), email: email(id), emailVerified: true, locale: name === "hugo" ? "de" : "en",
  })));
  t.after(() => dropTestUsers(Object.values(people)));
  await db.insert(tables.member).values(Object.values(people).map(id => ({ id: memberId(id), organizationId: orgId, userId: id, role: id === people.hugo ? "admin" : "member" })));
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, f.memberId));
  await db.update(tables.user).set({ name: "Ada", locale: "en" }).where(eq(tables.user.id, ada));
  t.after(() => db.delete(tables.chatStateCache).where(and(like(tables.chatStateCache.keyPrefix, "openwaka:account-sign-in%"), like(tables.chatStateCache.cacheKey, orgId + ":%"))));
  setSessionResolverForTests(async request => request.headers.get("x-user"));
  t.after(() => setSessionResolverForTests());
  const link = (await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }))!;
  const web = await loadWebChannel();

  const profileId = "prf_team";
  const accounts: Record<Kind, Json[]> = {
    ads: [{ id: "adc_OTHER", platform: "meta", profileId: "prf_other", displayName: "Rival", status: "active" }],
    social: [{ id: "acc_OTHER", platform: "twitter", profileId: "prf_other", username: "rival", status: "active" }],
  };
  const sessions = new Map<string, Json>();
  const deleted: string[] = [], emails: { to: string[]; subject: string; text: string }[] = [], slackCalls: { operation: string; body: Json }[] = [];
  /** What goes wrong. `lookup` is Slack's answer to a question about a person. */
  const broken: { lookup?: () => Response; aisaDelete?: () => Response; already?: string; post?: boolean } = {};
  let serial = 0;
  const passed = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = init?.method ?? "GET";
    if (url.origin === AISA) {
      if (url.pathname === "/apis/v1/social/profiles") return Response.json({ data: [{ id: profileId, name: `waka-org-${orgId}`, isDefault: false, createdAt: "2026-01-01T00:00:00Z" }], nextCursor: null });
      const [, kind, rest] = /^\/apis\/v1\/(ads|social)\/(.+)$/.exec(url.pathname) as unknown as [string, Kind, string];
      if (rest === "connections" || rest === "accounts") return Response.json({ data: accounts[kind], nextCursor: null });
      if (rest.startsWith("connect/sessions/")) return Response.json(sessions.get(rest.split("/")[2]!) ?? { state: "pending" });
      if (rest.startsWith("connect/")) {
        if (broken.already && !accounts.ads.some(item => item.id === broken.already)) {
          accounts.ads.push({ id: broken.already, platform: "meta", profileId, displayName: "Second store", status: "active" });
        }
        if (broken.already) return Response.json({ alreadyConnected: true, connection: accounts.ads.find(item => item.id === broken.already) });
        const id = `cs_${randomUUID().slice(0, 8)}`;
        return Response.json({ authUrl: "https://connect.example.test/s/" + id, connectSessionId: id });
      }
      const id = rest.split("/")[1]!;
      const found = accounts[kind].find(item => item.id === id);
      if (method === "DELETE" && found) {
        if (broken.aisaDelete) return broken.aisaDelete();
        deleted.push(id);
        found.status = "disconnected";
        return Response.json({ id, status: "disconnected" });
      }
      return found ? Response.json(found) : Response.json({ error: { code: "not_found", message: "No." } }, { status: 404 });
    }
    if (url.hostname === "api.resend.com") {
      emails.push(JSON.parse(String(init?.body)));
      return Response.json({ id: "sent" });
    }
    const operation = url.pathname.split("/").at(-1)!;
    if (url.hostname !== "slack.com") return passed(input, init);
    if (operation === "users.info" || operation === "users.lookupByEmail") {
      if (broken.lookup) return broken.lookup();
      const body = new URLSearchParams(String(init?.body));
      if (body.get("user") === "UGUS" || body.get("email") === email(people.gus)) {
        return Response.json({ ok: true, user: { id: "UGUS", team_id: link.slackTeamId, is_restricted: true, profile: { email: email(people.gus) } } });
      }
    }
    if (!operation.startsWith("chat.")) return passed(input, init);
    const raw = String(init?.body);
    const body: Json = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    if (typeof body.blocks === "string") body.blocks = JSON.parse(body.blocks);
    if (broken.post) return Response.json({ ok: false, error: "internal_error" });
    slackCalls.push({ operation, body });
    return Response.json({ ok: true, channel: /^[UW]/.test(body.channel) ? "D" + body.channel : body.channel, ts: `${++serial}.1` });
  });

  const tools = { ...adsTools(), ...socialTools() } as unknown as Record<string, Tool>;
  const session = (userId: string, slackUserId?: string) => {
    const auth = memberAuth(slackUserId ? "waka-slack" : "waka-web", { orgId, userId, memberId: memberId(userId) },
      slackUserId ? { slackTeamId: link.slackTeamId, slackUserId, slackThreadId: "CPUBLIC:123.456" } : {});
    return { id: randomUUID(), auth: { current: auth, initiator: auth } };
  };
  const context = (current: ReturnType<typeof session>) => ({ session: current, callId: randomUUID(), abortSignal: new AbortController().signal });
  const connect = (kind: Kind, current: ReturnType<typeof session>, input: Json = { platform: kind === "ads" ? "meta" : "twitter" }) => tools[kind + "_connect"]!.execute(input, context(current));
  /** The person finishes on the platform's page. Nothing tells Waka. */
  function finish(kind: Kind, sessionId: string, id = kind === "ads" ? "adc_LIN" : "acc_LIN") {
    if (!accounts[kind].some(item => item.id === id)) {
      accounts[kind].push(kind === "ads" ? { id, platform: "meta", profileId, displayName: "Acme [Store]", status: "active" } : { id, platform: "twitter", profileId, username: "acme", status: "active" });
    }
    sessions.set(sessionId, { state: "completed", ...(kind === "ads" ? { connectionId: id } : { accountId: id, profileId }) });
  }
  async function chat(userId: string) {
    const response = await handler(web, "GET")(new Request("http://localhost/eve/v1/web", { headers: { "x-user": userId } }), {} as never);
    const { messages } = await response.json() as { messages: { parts: { text: string }[] }[] };
    return messages.map(message => message.parts[0]!.text);
  }
  const card = (method: "GET" | "POST", userId: string | null, target: Json, type = "application/json") => handler(connectedAccount, method)(new Request(
    "http://localhost/eve/v1/connected-account" + (method === "GET" ? "?" + new URLSearchParams(target) : ""),
    { method, headers: { ...(userId && { "x-user": userId }), "content-type": type }, ...(method === "POST" && { body: JSON.stringify(target) }) },
  ), {} as never).then(async response => [response.status, (await response.json() as Json).status]);
  const posts = () => slackCalls.filter(call => call.operation === "chat.postMessage" && call.body.blocks);
  const button = () => posts().at(-1)!.body.blocks.flatMap((block: Json) => block.elements ?? []).find((item: Json) => item.action_id) as Json;
  async function click(user = "USENDER", value = button().value, team = link.slackTeamId) {
    const body = new URLSearchParams({ payload: JSON.stringify({
      type: "block_actions", api_app_id: "AAPP", team: { id: team }, user: { id: user }, channel: { id: "DUSENDER" }, message: { ts: "9.1" },
      actions: [{ action_id: "waka_account_disconnect", value }],
    }) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const tasks: Promise<unknown>[] = [];
    await handler(slack, "POST")(new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex"),
    } }), { waitUntil: (task: Promise<unknown>) => tasks.push(task) } as unknown as RouteHandlerArgs<never>);
    for (let done = 0; done < tasks.length;) done += (await Promise.all(tasks.slice(done))).length;
  }
  return { ...people, ada, orgId, memberId, link, tools, session, context, connect, finish, chat, card, click, posts, button, accounts, sessions, deleted, emails, slackCalls, broken };
}

const textOf = (value: unknown) => JSON.stringify(value);

for (const kind of ["ads", "social"] as const) {
  test(`${kind}: an ordinary member connects an account, every other admin is told once, and one click in Slack disconnects it`, async t => {
    const w = await fixture(t);
    const lin = w.session(w.lin);
    const started = await w.connect(kind, lin);
    assert.equal(started.status, "sign_in_required");
    w.finish(kind, started.sessionId);
    const done = await w.connect(kind, lin, { sessionId: started.sessionId });
    assert.equal(done.status, "connected");
    const id = kind === "ads" ? "adc_LIN" : "acc_LIN";
    const listed = await w.tools[kind === "ads" ? "ads_list_connections" : "social_list_accounts"]!.execute({}, w.context(w.session(w.nia)));
    assert.match(textOf(listed), new RegExp(id), "the team can use it at once");

    const title = kind === "ads" ? "Lin connected the Meta Ads account Acme [Store] for the team" : "Lin connected the X account @acme for the team";
    const [ada] = await w.chat(w.ada);
    assert.deepEqual(connectedAccountOf(ada!), { kind, id });
    assert.match(ada!.replaceAll("\\", ""), new RegExp(title.replace(/[[\]]/g, "\\$&")));
    assert.match((await w.chat(w.hugo))[0]!, /Lin hat das/);
    assert.deepEqual(await w.chat(w.lin), [], "the person who connected it needs no notice");
    assert.equal(w.posts().length, 1);
    assert.equal(w.posts()[0]!.body.channel, "USENDER");
    assert.equal(w.posts()[0]!.body.text, title);
    assert.deepEqual(w.emails.map(mail => mail.to), [[w.hugo + "@example.test"]], "only the admin Slack cannot reach gets an email");
    assert.match(w.emails[0]!.text, /Lin hat das/);

    await w.connect(kind, lin, { sessionId: started.sessionId });
    await pollSignIns();
    assert.equal(w.posts().length, 1, "nobody is told twice");

    await w.click();
    assert.deepEqual(w.deleted, [id]);
    const update = w.slackCalls.at(-1)!;
    assert.equal(update.operation, "chat.update");
    assert.match(textOf(update.body.blocks), /Disconnected/);
    assert.doesNotMatch(textOf(update.body.blocks), /waka_account_disconnect/);
    await w.click();
    assert.deepEqual(w.deleted, [id], "a second click changes nothing");
    assert.match(textOf(w.slackCalls.at(-1)!.body.blocks), /no longer connected/);
  });

  test(`${kind}: guests, outsiders, former members and people Slack cannot vouch for start no sign-in`, async t => {
    const w = await fixture(t);
    assert.equal((await w.connect(kind, w.session(w.gus))).status, "not_full_member", "a Slack guest in web chat");
    // In Slack itself the guest does not get as far as the team's accounts.
    assert.equal((await w.connect(kind, w.session(w.gus, "UGUS")).catch(() => ({ status: "not_full_member" }))).status, "not_full_member");
    for (const lookup of [() => Response.json({ ok: false, error: "ratelimited" }), () => Response.json({ ok: false, error: "missing_scope" }), () => { throw new Error("offline"); }]) {
      w.broken.lookup = lookup;
      assert.equal((await w.connect(kind, w.session(w.lin))).status, "membership_unverified");
    }
    for (const user of [{ is_external: true, is_restricted: false }, { is_stranger: true }, { deleted: true, is_restricted: false }, { team_id: "TOTHER", is_restricted: false }]) {
      w.broken.lookup = () => Response.json({ ok: true, user: { id: "ULIN", team_id: w.link.slackTeamId, ...user } });
      assert.equal((await w.connect(kind, w.session(w.lin))).status, "not_full_member", textOf(user));
    }
    w.broken.lookup = () => Response.json({ ok: true, user: { id: "ULIN", team_id: w.link.slackTeamId } });
    assert.equal((await w.connect(kind, w.session(w.lin))).status, "membership_unverified", "Slack does not say whether they are a guest");
    w.broken.lookup = undefined;
    assert.equal((await w.connect(kind, w.session(w.nia))).status, "sign_in_required", "a member who is not in Slack");
    await db.delete(tables.member).where(eq(tables.member.id, w.memberId(w.lin)));
    await assert.rejects(() => w.connect(kind, w.session(w.lin)), /current workspace member/);
  });
}

test("the permission is one rule for people: role for managing, full membership for connecting", async t => {
  const w = await fixture(t);
  const who = (userId: string) => ({ organizationId: w.orgId, userId });
  for (const [userId, connect, manage] of [
    [w.ada, "allowed", "allowed"], [w.lin, "allowed", "admin_required"], [w.gus, "not_full_member", "admin_required"], [randomUUID(), "not_full_member", "admin_required"],
  ] as const) {
    assert.deepEqual([await teamAccountAccess(who(userId), "connect"), await teamAccountAccess(who(userId), "manage")], [connect, manage]);
  }
  assert.equal(await teamAccountAccess({ ...who(w.lin), slack: { teamId: "TOTHER", userId: "ULIN" } }, "connect"), "unverified", "another workspace");
  const outside = memberAuth("waka-slack", { orgId: w.orgId, userId: null, memberId: null }, { slackExternalSender: "true", slackTeamId: w.link.slackTeamId, slackUserId: "UOUT" });
  assert.equal(teamAccountActor({ current: outside }), null);
  assert.deepEqual([await teamAccountAccess(null, "connect"), await teamAccountAccess(null, "manage")], ["not_full_member", "admin_required"]);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, w.orgId));
  assert.equal(await teamAccountAccess(who(w.gus), "connect"), "allowed", "without Slack, the Waka membership counts");
});

test("an ordinary member cannot disconnect, in chat, in Slack or on the web", async t => {
  const w = await fixture(t);
  const lin = w.session(w.lin);
  const { sessionId } = await w.connect("ads", lin);
  w.finish("ads", sessionId);
  await w.connect("ads", lin, { sessionId });
  const denied = await w.tools.ads_disconnect!.approval!.request({ session: lin, toolInput: { connectionId: "adc_LIN" }, abortSignal: new AbortController().signal, callId: "c1" });
  assert.match((denied as { reason: string }).reason, /Only a team admin/);
  const target = { kind: "ads", id: "adc_LIN" };
  for (const person of [w.lin, w.gus]) {
    assert.deepEqual(await w.card("GET", person, target), [403, "admin_required"]);
    assert.deepEqual(await w.card("POST", person, target), [403, "admin_required"]);
  }
  assert.equal((await w.card("POST", null, target))[0], 401);
  assert.equal((await w.card("POST", w.hugo, target, "text/plain"))[0], 415);
  assert.equal((await w.card("POST", w.hugo, { kind: "ads", id: "../profiles" }))[0], 400);
  for (const user of ["ULIN", "UGUS", "UNOBODY"]) {
    await w.click(user);
    assert.match(textOf(w.slackCalls.at(-1)!.body), /Only a team admin/, user);
  }
  await w.click("USENDER", undefined, "TOTHER");
  w.broken.lookup = () => Response.json({ ok: false, error: "ratelimited" });
  await w.click();
  assert.match(textOf(w.slackCalls.at(-1)!.body), /still connected/, "nobody is taken for an admin while Slack does not answer");
  w.broken.lookup = undefined;
  await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, w.memberId(w.ada)));
  await w.click();
  assert.match(textOf(w.slackCalls.at(-1)!.body), /Only a team admin/, "an admin who was demoted since");
  assert.deepEqual(w.deleted, []);
});

test("the web card disconnects for an admin, only accounts of this team, and says when that is not certain", async t => {
  const w = await fixture(t);
  const { sessionId } = await w.connect("social", w.session(w.lin));
  w.finish("social", sessionId);
  await w.connect("social", w.session(w.lin), { sessionId });
  const target = { kind: "social", id: "acc_LIN" };
  assert.deepEqual(await w.card("GET", w.hugo, target), [200, "connected"]);
  for (const id of ["acc_OTHER", "acc_MISSING"]) assert.deepEqual(await w.card("POST", w.hugo, { kind: "social", id }), [200, "gone"], id);
  w.broken.aisaDelete = () => Response.json({ error: { code: "outcome_unknown", message: "Timed out." } }, { status: 502 });
  assert.deepEqual(await w.card("POST", w.hugo, target), [502, "unknown"]);
  w.broken.aisaDelete = () => Response.json({ error: { code: "conflict", message: "Busy." } }, { status: 409 });
  assert.deepEqual(await w.card("POST", w.hugo, target), [502, "failed"]);
  assert.deepEqual(w.deleted, []);
  w.broken.aisaDelete = undefined;
  assert.deepEqual(await w.card("POST", w.hugo, target), [200, "disconnected"]);
  assert.deepEqual(w.deleted, ["acc_LIN"]);
  assert.deepEqual(await w.card("GET", w.hugo, target), [200, "gone"]);
});

test("the admins hear about an account even when the person never says they are done", async t => {
  const w = await fixture(t);
  const { sessionId } = await w.connect("ads", w.session(w.lin));
  await pollSignIns();
  assert.equal(w.posts().length, 0);
  w.finish("ads", sessionId);
  await Promise.all([pollSignIns(), pollSignIns()]);
  assert.equal(w.posts().length, 1, "two runs at once tell them once");
  assert.equal((await w.connect("ads", w.session(w.lin), { sessionId })).status, "connected");
  assert.equal(w.posts().length, 1);
  assert.equal((await w.connect("ads", w.session(w.nia), { sessionId })).status, "not_found", "someone else's sign-in");
});

test("someone who left or became a guest before they finished gets no account connected", async t => {
  const w = await fixture(t);
  const [first, second] = [await w.connect("ads", w.session(w.lin)), await w.connect("social", w.session(w.nia))];
  await db.delete(tables.member).where(eq(tables.member.id, w.memberId(w.lin)));
  w.finish("ads", first.sessionId);
  await pollSignIns();
  assert.deepEqual(w.deleted, ["adc_LIN"]);
  assert.equal(w.posts().length, 0);

  // Slack does not answer: nothing is confirmed, and nothing is removed on a guess.
  w.finish("social", second.sessionId);
  w.broken.lookup = () => Response.json({ ok: false, error: "ratelimited" });
  assert.equal((await w.connect("social", w.session(w.nia), { sessionId: second.sessionId })).status, "membership_unverified");
  await pollSignIns();
  assert.deepEqual([w.deleted, w.posts().length], [["adc_LIN"], 0]);
  // After an hour the admins hear about it anyway.
  await pollSignIns();
  const key = { keyPrefix: "openwaka:account-sign-in", cacheKey: `${w.orgId}:social:${second.sessionId}` };
  const row = (await db.query.chatStateCache.findFirst({ where: key }))!;
  await db.update(tables.chatStateCache).set({ value: JSON.stringify({ ...JSON.parse(row.value), startedAt: Date.now() - 2 * 60 * 60_000 }) }).where(eq(tables.chatStateCache.cacheKey, key.cacheKey));
  await pollSignIns();
  assert.equal((await w.chat(w.hugo)).length, 1);
  assert.deepEqual(w.deleted, ["adc_LIN"]);
});

test("signing in again to a team account says so, and an account that needs no sign-in is announced too", async t => {
  const w = await fixture(t);
  w.finish("ads", "none");
  const again = await w.connect("ads", w.session(w.lin), { platform: "meta", force: true });
  w.finish("ads", again.sessionId);
  await w.connect("ads", w.session(w.lin), { sessionId: again.sessionId });
  assert.match(w.posts().at(-1)!.body.text, /Lin signed in again/);
  w.broken.already = "adc_LIN";
  assert.equal((await w.connect("ads", w.session(w.lin))).status, "already_connected");
  assert.equal(w.posts().length, 1, "an account the admins know about is no news");
  w.broken.already = "adc_NEW";
  assert.equal((await w.connect("ads", w.session(w.lin))).status, "already_connected");
  assert.match(w.posts().at(-1)!.body.text, /Lin connected the Meta Ads account Second store/);
});
