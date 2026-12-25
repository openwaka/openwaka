import { db, listConnectionAccounts, requireRow, sealChannelSecret, tables } from "@waka/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, afterEach, before, beforeEach, describe, it } from "node:test";

import type { RouteHandlerArgs } from "eve/channels";
import type { SlackChannelState } from "eve/channels/slack";

import { CatalogTeamFixture } from "../../lib/api/catalog-team-fixture";
import { setOomolProjectClientForTests, setOomolTeamClientForTests } from "../../lib/api/catalog-connection";
import { connectsDirectly, finishChatConnect, readChatConnect, setConnectCallbackDeliveryForTests, startChatConnect } from "../../lib/api/chat-connect";
import { setSessionResolverForTests } from "../../lib/auth/session-user";
import { slackWorkspaceForReturn } from "../../lib/auth/slack-sign-in-team";
import { CLICKED_LINK_TTL_MS, openConnectLink, sealConnectLink } from "../../lib/connect-link";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import slack from "../channels/slack";
import { connectAuthKey, signInInstructions } from "./connector-sign-in";
import { dropSlackConnectOffer, NEW_ACCOUNT_ERROR, saveSlackConnectOffer, SLACK_CONNECT_ACTION_ID, slackConnectButton, takeNewAccountSignIn } from "./slack-connect";
import { placeholderEmail } from "./slack-member";
import { SLACK_SIGN_IN_OPEN_ACTION_ID, SLACK_SIGN_IN_PAGE_ACTION_ID } from "./slack-sign-in";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels/slack"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { SessionKey } = requireEve("#context/keys.js");
const { emptySessionView } = requireEve("#protocol/session-projection/fold.js");

const orgId = randomUUID();
const team = "T" + randomUUID().replaceAll("-", "").slice(0, 12).toUpperCase();
const secret = "slack-connect-signing";
const DAY = 24 * 60 * 60 * 1000;
const CALLBACK = "https://waka.test/eve/connections/connector/callback/attempt/secret";
const RESPONSE_URL = "https://hooks.slack.com/actions/T/1/private";
/** The boss is an admin. Fay and Max are ordinary members. */
const people = Object.fromEntries((["boss", "fay", "max"] as const).map((name) => {
  const userId = randomUUID();
  return [name, { userId, memberId: randomUUID(), slackId: `U${name.toUpperCase()}`, email: `${userId}@example.test` }];
})) as Record<"boss" | "fay" | "max", { userId: string; memberId: string; slackId: string; email: string }>;
const PRIVATE_ONLY = "UNEWCOMER";

type SlackUser = Record<string, unknown>;
type Sent = { operation: string; channel?: string; user?: string; text?: string; thread_ts?: string; blocks?: { elements?: { url?: string; value?: string; action_id?: string }[] }[] };

let fixture: CatalogTeamFixture;
let users: Record<string, SlackUser>;
let room: { external: boolean; unavailable: boolean };
let sent: Sent[];
let replaced: { url: string; text: string }[];
let delivered: { url: string; params: Record<string, string> }[];
let deliveryResult: "delivered" | "ended";
const realFetch = globalThis.fetch;
const savedEnv = { ...process.env };

const route = slack.routes.find((entry) => entry.method === "POST");
assert.ok(route && route.transport !== "websocket");
const slackRoute = route;

before(async () => {
  Object.assign(process.env, {
    SLACK_SIGNING_SECRET: secret, CHANNEL_SECRET_KEY: process.env.CHANNEL_SECRET_KEY || "test-channel-secret-key-32chars!!",
    BETTER_AUTH_URL: "http://localhost:3000", SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "client-secret",
  });
  await db.insert(tables.organization).values({ id: orgId, name: "Connect Org", slug: `connect-${orgId.slice(0, 8)}` });
  await db.insert(tables.user).values(Object.entries(people).map(([name, { userId, email }]) => ({ id: userId, name, email, emailVerified: true })));
  await db.insert(tables.member).values(Object.entries(people).map(([name, { userId, memberId }]) => ({
    id: memberId, organizationId: orgId, userId, role: name === "boss" ? "admin" : "member",
  })));
  await db.insert(tables.slackConnection).values({
    organizationId: orgId, slackTeamId: team, slackTeamName: "Workspace", appId: "AAPP", botUserId: "UBOT", botTokenSealed: sealChannelSecret("xoxb-test"),
  });
  setConnectCallbackDeliveryForTests(async (url, params) => {
    delivered.push({ url, params });
    return deliveryResult;
  });
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "hooks.slack.com") {
      replaced.push({ url: url.href, text: String(init?.body) });
      return new Response("ok");
    }
    if (url.hostname !== "slack.com") return realFetch(input, init);
    const raw = String(init?.body ?? "");
    const body = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const operation = url.pathname.split("/").at(-1)!;
    if (operation === "users.info") {
      const user = users[body.user];
      return Response.json(user ? { ok: true, user: { id: body.user, team_id: team, is_restricted: false, is_ultra_restricted: false, is_bot: false, deleted: false, ...user } } : { ok: false, error: "user_not_found" });
    }
    if (operation === "conversations.info") {
      return Response.json(room.unavailable ? { ok: false, error: "missing_scope" } : { ok: true, channel: {
        id: body.channel, name: "general", is_member: true, is_channel: true, is_private: false, is_shared: room.external, is_ext_shared: room.external,
      } });
    }
    sent.push({ operation, ...body, ...(typeof body.blocks === "string" && { blocks: JSON.parse(body.blocks) }) });
    return Response.json({ ok: true, ts: "1700000000.000100", message_ts: "1700000000.000100", channel: body.channel });
  };
});

beforeEach(async () => {
  users = Object.fromEntries(Object.values(people).map(({ slackId, email }) => [slackId, { profile: { email } }]));
  users[PRIVATE_ONLY] = { profile: { email: `newcomer-${orgId}@example.test`, real_name: "Newcomer" } };
  room = { external: false, unavailable: false };
  sent = [];
  replaced = [];
  delivered = [];
  deliveryResult = "delivered";
  invalidateSlackConnections();
  signIn(null);
  fixture = new CatalogTeamFixture();
  setOomolTeamClientForTests(await fixture.start());
  setOomolProjectClientForTests(fixture.projectClient());
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
});

afterEach(() => fixture.close());

after(async () => {
  globalThis.fetch = realFetch;
  for (const name of ["SLACK_SIGNING_SECRET", "BETTER_AUTH_URL", "SLACK_CLIENT_ID", "SLACK_CLIENT_SECRET"]) {
    if (savedEnv[name] === undefined) delete process.env[name];
    else process.env[name] = savedEnv[name];
  }
  setConnectCallbackDeliveryForTests(null);
  setSessionResolverForTests(undefined);
  setOomolTeamClientForTests(undefined);
  setOomolProjectClientForTests(undefined);
  const members = await db.query.member.findMany({ where: { organizationId: orgId }, columns: { userId: true } });
  await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, members.map(({ userId }) => userId)));
  await db.$client.end();
});

function signIn(userId: string | null) {
  setSessionResolverForTests(async () => userId);
}

/** A press on a button, signed by Slack, handled by the real webhook route. */
async function press(slackId: string, action: { action_id: string; value: string; url?: string }, options: { channel?: string; teamId?: string; threadTs?: string } = {}) {
  const payload = {
    type: "block_actions", api_app_id: "AAPP", team: { id: options.teamId ?? team }, user: { id: slackId, team_id: options.teamId ?? team },
    channel: { id: options.channel ?? "CGENERAL" }, response_url: RESPONSE_URL,
    container: { message_ts: "1700000000.000001" }, message: { ts: "1700000000.000001", ...(options.threadTs && { thread_ts: options.threadTs }) },
    actions: [action],
  };
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const timestamp = Math.floor(Date.now() / 1000);
  const request = new Request("http://localhost/eve/v1/slack", { method: "POST", body, headers: {
    "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": String(timestamp),
    "x-slack-signature": "v0=" + createHmac("sha256", secret).update(`v0:${timestamp}:${body}`).digest("hex"),
  } });
  const tasks: Promise<unknown>[] = [];
  const never = () => assert.fail("A button press starts no turn");
  const response = await slackRoute.handler(request, {
    from: never, resolveSession: never, waitUntil: (task: Promise<unknown>) => { tasks.push(task); },
  } as unknown as RouteHandlerArgs<SlackChannelState>);
  await Promise.all(tasks);
  return response;
}

const button = () => slackConnectButton({ service: "github", serviceName: "GitHub", locale: "en" }) as { action_id: string; value: string };

/** The link in the last private message to this person, or undefined when they were told something else. */
function linkFor(slackId: string) {
  const message = sent.findLast((item) => item.operation === "chat.postEphemeral" && item.user === slackId);
  const element = message?.blocks?.flatMap((block) => block.elements ?? []).find((item) => item.action_id === SLACK_SIGN_IN_PAGE_ACTION_ID);
  return element?.url ? { token: new URL(element.url).pathname.split("/").at(-1)!, nonce: element.value!, message: message! } : undefined;
}

async function clickConnect(slackId: string) {
  await press(slackId, button());
  const link = linkFor(slackId);
  assert.ok(link, `${slackId} gets a link: ${JSON.stringify(sent)}`);
  return link;
}

function start(fields: Record<string, string>) {
  return startChatConnect(new Request("http://localhost:3000/api/connect/start", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "http://localhost:3000" }, body: new URLSearchParams(fields).toString(),
  }));
}

const locationOf = (response: Response) => new URL(response.headers.get("location") ?? "", "http://localhost:3000");
const connections = () => db.query.connection.findMany({ where: { organizationId: orgId } });

/** Start the sign-in, let the service report success, and come back from it. */
async function authorize(token: string, fields: Record<string, string>, appId: string) {
  const known = new Set((await connections()).map(({ id }) => id));
  const started = await start({ token, use: "", ...fields });
  assert.equal(locationOf(started).protocol, "https:", started.headers.get("location") ?? "");
  const row = requireRow((await connections()).find(({ id }) => !known.has(id)));
  fixture.markConnected(row.connectionRequestId!, appId);
  const cookie = started.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ");
  const back = await finishChatConnect(new Request("http://localhost:3000/connect/callback?code=x", { headers: { cookie } }));
  return { id: row.id, back };
}

const accountsOf = async (userId: string) => (await listConnectionAccounts(orgId, "github", userId)).map(({ id }) => id);
const threadNotes = () => sent.filter(({ operation }) => operation === "chat.postMessage");

describe("Connect button for colleagues in Slack", { concurrency: 1 }, () => {
  it("holds no link, so a press days after it was posted creates a fresh one", async (t) => {
    const posted = button();
    assert.equal(posted.action_id, SLACK_CONNECT_ACTION_ID);
    assert.deepEqual(JSON.parse(posted.value), { service: "github", name: "GitHub" });
    assert.equal("url" in posted, false);
    const first = await clickConnect(people.fay.slackId);
    assert.ok(first.message.text?.includes("15 minutes"));

    // Three days later.
    const now = Date.now();
    t.mock.method(Date, "now", () => now + 3 * DAY);
    signIn(people.fay.userId);
    assert.equal((await readChatConnect(first.token, people.fay.userId)).ok, false, "the first link is long expired");
    await press(people.fay.slackId, posted);
    const link = linkFor(people.fay.slackId)!;
    assert.notEqual(link.token, first.token);
    const opened = openConnectLink(link.token)!;
    assert.equal(opened.expiresAt, now + 3 * DAY + CLICKED_LINK_TTL_MS);
    const read = await readChatConnect(link.token, people.fay.userId);
    assert.ok(read.ok && !read.signInRequired && !read.adminRequired);
    assert.equal(connectsDirectly(read, people.fay.userId), false, "the page stays, to choose who can use the account");
    assert.equal((await connections()).length, 0, "pressing and reading start nothing");
  });

  it("lets an ordinary member connect for the whole team, and the boss can use the account", async () => {
    const { token, nonce } = await clickConnect(people.fay.slackId);
    signIn(people.fay.userId);
    await press(people.fay.slackId, { action_id: SLACK_SIGN_IN_PAGE_ACTION_ID, value: nonce, url: "https://waka.test" });
    const { id, back } = await authorize(token, { scope: "team", label: "Books" }, "app_team");

    const row = requireRow((await connections())[0]);
    assert.deepEqual([row.status, row.ownerMemberId, row.connectedByUserId], ["active", null, people.fay.userId]);
    assert.deepEqual(await accountsOf(people.boss.userId), [id]);

    // The browser returns to the conversation. The private message and the thread show the result.
    assert.equal(locationOf(back).href, `https://slack.com/app_redirect?team=${team}&channel=CGENERAL`);
    assert.equal(replaced.length, 1);
    assert.match(replaced[0]!.text, /GitHub connected[^]*Books[^]*Everyone on the team/);
    const [note] = threadNotes();
    assert.equal(note?.thread_ts, "1700000000.000001");
    assert.match(note?.text ?? "", /<@UFAY> connected GitHub for the whole team/);
    assert.doesNotMatch(note?.text ?? "", /Books/, "the account's name stays private");
    assert.deepEqual(delivered, [], "no chat turn waits for this");
  });

  it("keeps an account for only me out of the boss's reach, and says so in the thread", async () => {
    const { token } = await clickConnect(people.fay.slackId);
    signIn(people.fay.userId);
    const { id } = await authorize(token, { scope: "personal", label: "Books" }, "app_personal");
    assert.deepEqual(await accountsOf(people.fay.userId), [id]);
    assert.deepEqual(await accountsOf(people.boss.userId), []);
    assert.equal(threadNotes()[0]?.text, "<@UFAY> connected GitHub. Only <@UFAY> can use it and see its data.");
    // The page button was never pressed, so the result comes as a new private message.
    assert.match(sent.findLast(({ operation }) => operation === "chat.postEphemeral")?.text ?? "", /GitHub connected/);
  });

  it("does nothing for someone the link was forwarded to", async () => {
    const { token } = await clickConnect(people.fay.slackId);
    // Not signed in: sign in first. Signed in as anyone else, the admin included: back to the page, which starts nothing.
    assert.equal(locationOf(await start({ token, use: "", scope: "team", label: "Stolen" })).pathname, "/login");
    for (const other of [people.max, people.boss]) {
      signIn(other.userId);
      const read = await readChatConnect(token, other.userId);
      assert.ok(read.ok && read.signInRequired && read.signedInAsOther);
      assert.deepEqual([read.summary.usable, read.summary.takenNames, connectsDirectly(read, other.userId)], [[], [], false]);
      assert.equal(locationOf(await start({ token, use: "", scope: "personal", label: "Stolen" })).pathname, `/connect/${token}`);
    }
    assert.equal((await connections()).length, 0);
    // The attempts did not use up the link of the person who pressed.
    signIn(people.fay.userId);
    await authorize(token, { scope: "personal", label: "Mine" }, "app_mine");
    assert.equal(requireRow((await connections())[0]).ownerMemberId, people.fay.memberId);
  });

  it("works once and for a short time", async (t) => {
    signIn(people.fay.userId);
    const used = await clickConnect(people.fay.slackId);
    await authorize(used.token, { scope: "personal", label: "Once" }, "app_once");
    assert.equal(locationOf(await start({ token: used.token, use: "", scope: "team", label: "Twice" })).searchParams.get("state"), "expired");
    const raced = await clickConnect(people.fay.slackId);
    const results = await Promise.all([start({ token: raced.token, use: "", label: "A" }), start({ token: raced.token, use: "", label: "B" })]);
    assert.equal(results.filter((response) => locationOf(response).searchParams.get("state") === "expired").length, 1, "two submits at once start one sign-in");

    const late = await clickConnect(people.fay.slackId);
    const now = Date.now();
    t.mock.method(Date, "now", () => now + CLICKED_LINK_TTL_MS + 1);
    assert.equal(locationOf(await start({ token: late.token, use: "", label: "Late" })).searchParams.get("state"), "expired");
    assert.equal((await connections()).length, 2);
  });

  it("gives everyone pressing the same button at once their own link and account", async () => {
    const all = [people.boss, people.fay, people.max];
    const posted = button();
    await Promise.all(all.map(({ slackId }) => press(slackId, posted)));
    const links = all.map(({ slackId }) => linkFor(slackId)!);
    assert.equal(new Set(links.map(({ nonce }) => nonce)).size, 3);
    links.forEach(({ token }, index) => {
      const link = openConnectLink(token)!;
      assert.deepEqual([link.userId, link.memberId, link.slack?.userId], [all[index]!.userId, all[index]!.memberId, all[index]!.slackId]);
    });
    // Interleaved: everyone starts before anyone finishes.
    const cookies: string[] = [];
    for (const [index, person] of all.entries()) {
      signIn(person.userId);
      const started = await start({ token: links[index]!.token, use: "", scope: "personal", label: `Account ${index}` });
      cookies.push(started.headers.getSetCookie().map((value) => value.split(";")[0]).join("; "));
    }
    for (const row of await connections()) fixture.markConnected(row.connectionRequestId!, `app_${row.ownerMemberId}`);
    await Promise.all(cookies.map((cookie) => finishChatConnect(new Request("http://localhost:3000/connect/callback", { headers: { cookie } }))));
    const rows = await connections();
    assert.equal(rows.length, 3);
    for (const person of all) {
      const own = rows.filter((row) => row.ownerMemberId === person.memberId);
      assert.deepEqual(own.map((row) => [row.connectedByUserId, row.connectedAccountId, row.status]), [[person.userId, `app_${person.memberId}`, "active"]]);
      assert.deepEqual(await accountsOf(person.userId), own.map(({ id }) => id));
    }
  });

  it("refuses guests, deactivated people and other organizations", async () => {
    const refuse = async (slackId: string, message: RegExp) => {
      sent = [];
      await press(slackId, button());
      assert.equal(linkFor(slackId), undefined);
      assert.match(sent.at(-1)?.text ?? "", message);
    };
    for (const flags of [{ is_restricted: true }, { is_ultra_restricted: true }, { is_stranger: true }, { deleted: true }, { is_bot: true }, { team_id: "TOTHER" }]) {
      users[people.max.slackId] = { profile: { email: people.max.email }, ...flags };
      await refuse(people.max.slackId, /Only full members/);
    }
    room.external = true;
    await refuse(people.fay.slackId, /shared with another organization/);
    room = { external: false, unavailable: true };
    await refuse(people.fay.slackId, /couldn't verify/);
    room.unavailable = false;
    delete users[people.fay.slackId];
    await refuse(people.fay.slackId, /Only full members/);

    sent = [];
    await press(people.boss.slackId, button(), { teamId: "TOTHER" });
    await press(people.boss.slackId, { action_id: SLACK_CONNECT_ACTION_ID, value: "{\"service\":\"../x\",\"name\":\"x\"}" });
    assert.deepEqual(sent, []);
    assert.equal((await connections()).length, 0);
  });

  it("asks Slack again when the link is opened and used", async () => {
    const { token } = await clickConnect(people.fay.slackId);
    signIn(people.fay.userId);
    // Made a guest after pressing.
    users[people.fay.slackId] = { profile: { email: people.fay.email }, is_restricted: true };
    assert.equal((await readChatConnect(token, people.fay.userId)).ok, false);
    assert.equal(locationOf(await start({ token, use: "", scope: "team", label: "Guest" })).searchParams.get("state"), "expired");
    assert.equal((await connections()).length, 0);
  });

  it("gives someone known only from Slack their own account when they sign in", async () => {
    const { token } = await clickConnect(PRIVATE_ONLY);
    const before = openConnectLink(token)!;
    const placeholder = await db.query.user.findFirst({ where: { id: before.userId }, columns: { email: true } });
    assert.equal(placeholder?.email, placeholderEmail(team, PRIVATE_ONLY));
    // They sign in with Slack, which gives them a web account with their Slack email on this team.
    const userId = randomUUID();
    const memberId = randomUUID();
    await db.insert(tables.user).values({ id: userId, name: "Newcomer", email: `newcomer-${orgId}@example.test`, emailVerified: true });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
    signIn(userId);
    await authorize(token, { scope: "team", label: "Newcomer's" }, "app_new");
    assert.equal(requireRow((await connections())[0]).connectedByUserId, userId);
    assert.equal((await accountsOf(people.boss.userId)).length, 1);

    // Without Slack sign-in on this deployment there is no way in, so they are told what to do instead.
    users.UOTHERNEW = { profile: { email: `other-${orgId}@example.test`, real_name: "Other" } };
    delete process.env.SLACK_CLIENT_ID;
    try {
      await press("UOTHERNEW", button());
    } finally {
      process.env.SLACK_CLIENT_ID = "client";
    }
    assert.equal(linkFor("UOTHERNEW"), undefined);
    assert.match(sent.at(-1)?.text ?? "", /Ask a team admin to invite/);
  });

  it("reports a cancelled sign-in in Slack, and tells the thread nothing", async () => {
    const { token } = await clickConnect(people.fay.slackId);
    signIn(people.fay.userId);
    const started = await start({ token, use: "", scope: "personal", label: "Books" });
    const row = requireRow((await connections())[0]);
    fixture.setConnectionRequest(row.connectionRequestId!, { status: "failed" });
    const cookie = started.headers.getSetCookie()[0]!.split(";")[0]!;
    const back = await finishChatConnect(new Request("http://localhost:3000/connect/callback", { headers: { cookie } }));
    assert.equal(locationOf(back).hostname, "slack.com");
    assert.match(sent.at(-1)?.text ?? "", /Couldn't connect GitHub/);
    assert.deepEqual(threadNotes(), []);
    assert.equal((await connections()).length, 0);
  });
});

describe("Connect on the sign-in card of a waiting chat turn", { concurrency: 1 }, () => {
  /** What the channel does when it posts a sign-in card for this person. */
  async function card(person: { userId: string; memberId: string; slackId: string }, extra: { scope?: "personal" | "team"; chooseScope?: boolean } = {}) {
    const interactionId = randomUUID();
    const callbackUrl = `${CALLBACK}/${interactionId}`;
    const token = sealConnectLink({
      orgId, userId: person.userId, memberId: person.memberId, service: "github", scope: "personal", ...extra, callbackUrl, expiresAt: Date.now() + 60 * 60 * 1000,
    });
    assert.equal(await saveSlackConnectOffer(interactionId, `http://localhost:3000/connect/${token}`, person.slackId, "GitHub"), true);
    return { interactionId, callbackUrl, action: { action_id: SLACK_SIGN_IN_OPEN_ACTION_ID, value: interactionId } };
  }

  it("creates the link days later, only for the person who asked, and resumes the turn", async (t) => {
    const { interactionId, callbackUrl, action } = await card(people.fay);
    const [offer] = (await db.execute<{ value: string; days: number }>(sql`
      SELECT value, extract(epoch FROM expires_at - now()) / 86400 AS days FROM chat_state_cache WHERE key_prefix = 'slack-connect-offer' AND cache_key = ${interactionId}
    `, "objects"));
    assert.ok(Number(offer?.days) > 3);
    assert.ok(!offer?.value.includes("callback"), "the callback is stored encrypted");

    const now = Date.now();
    t.mock.method(Date, "now", () => now + 3 * DAY);
    await press(people.max.slackId, action);
    assert.equal(linkFor(people.max.slackId), undefined);
    assert.match(sent.at(-1)?.text ?? "", /Only the person who asked/);

    await press(people.fay.slackId, action, { threadTs: "1700000000.000000" });
    const { token, message } = linkFor(people.fay.slackId)!;
    assert.equal(message.thread_ts, "1700000000.000000");
    signIn(people.fay.userId);
    const { id, back } = await authorize(token, { label: "Books" }, "app_card");
    assert.deepEqual(delivered, [{ url: callbackUrl, params: { outcome: "connected", connection: id } }]);
    assert.equal(locationOf(back).hostname, "slack.com");
    assert.deepEqual(threadNotes(), [], "the turn's own reply reports it");

    await dropSlackConnectOffer(interactionId);
    sent = [];
    await press(people.fay.slackId, action);
    assert.equal(linkFor(people.fay.slackId), undefined);
    assert.match(sent.at(-1)?.text ?? "", /request has ended/);
  });

  it("keeps the whole team for admins here, whatever a member's form says", async () => {
    signIn(people.fay.userId);
    // A member's personal card: the form cannot widen it.
    await press(people.fay.slackId, (await card(people.fay)).action);
    await authorize(linkFor(people.fay.slackId)!.token, { scope: "team", label: "Mine" }, "app_fixed");
    assert.equal(requireRow((await connections())[0]).ownerMemberId, people.fay.memberId);
    // A card that leaves the scope open, or asks for the team, still needs an admin.
    for (const extra of [{ chooseScope: true }, { scope: "team" as const }]) {
      await press(people.fay.slackId, (await card(people.fay, extra)).action);
      const response = await start({ token: linkFor(people.fay.slackId)!.token, use: "", scope: "team", label: "Widened" });
      assert.equal(locationOf(response).searchParams.get("state"), "admin_required");
    }
    assert.equal((await connections()).length, 1);

    signIn(people.boss.userId);
    await press(people.boss.slackId, (await card(people.boss, { chooseScope: true })).action);
    const { id } = await authorize(linkFor(people.boss.slackId)!.token, { scope: "team", label: "Shared" }, "app_shared");
    assert.equal((await db.select().from(tables.connection).where(and(eq(tables.connection.id, id)))).map(({ ownerMemberId }) => ownerMemberId)[0], null);
  });

  it("asks to send the request again when the account belongs to a web account they just got", async () => {
    const slackId = "ULATER";
    const email = `later-${orgId}@example.test`;
    users[slackId] = { profile: { email, real_name: "Later" } };
    await press(slackId, button());
    const slackOnly = openConnectLink(linkFor(slackId)!.token)!;
    const { interactionId, callbackUrl, action } = await card({ userId: slackOnly.userId, memberId: slackOnly.memberId, slackId });
    await press(slackId, action);
    const { token } = linkFor(slackId)!;
    const userId = randomUUID();
    const memberId = randomUUID();
    await db.insert(tables.user).values({ id: userId, name: "Later", email, emailVerified: true });
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
    signIn(userId);
    await authorize(token, { label: "Later's" }, "app_later");
    assert.equal(requireRow((await connections())[0]).ownerMemberId, memberId);
    assert.deepEqual(delivered, [{ url: callbackUrl, params: { outcome: "failed", error: NEW_ACCOUNT_ERROR } }]);
    assert.match(JSON.stringify(sent.at(-1)?.blocks), /Send me your request again/);
    assert.equal(await takeNewAccountSignIn(interactionId), true);
    assert.equal(await takeNewAccountSignIn(interactionId), false);
  });

  it("posts a card without a link, and ends it when the turn settles", async () => {
    const interactionId = randomUUID();
    const token = sealConnectLink({
      orgId, userId: people.fay.userId, memberId: people.fay.memberId, service: "github", scope: "personal", callbackUrl: `${CALLBACK}/${interactionId}`, expiresAt: Date.now() + 60 * 60 * 1000,
    });
    const attributes = { orgId, userId: people.fay.userId, memberId: people.fay.memberId, slackUserId: people.fay.slackId, slackTeamId: team };
    const updates: { blocks: unknown[] }[] = [];
    const thread = { postEphemeral: async () => assert.fail("The card is posted as a message"), startTyping: async () => undefined };
    const context = {
      view: emptySessionView(),
      state: { channelId: "CGENERAL", threadTs: "1700000000.000000", installationTeamId: team, triggeringUserId: people.fay.slackId },
      session: { id: randomUUID(), auth: { current: { attributes }, initiator: { attributes } }, turn: { id: "turn-1" } },
      slack: { channelId: "CGENERAL", threadTs: "1700000000.000000", teamId: team, request: async (_: string, body: { blocks: unknown[] }) => { updates.push(body); return { ok: true }; } },
      thread, postEphemeral: thread.postEphemeral,
    };
    const adapter = Reflect.get(slack, "adapter") as unknown as Record<string, (event: unknown, context: unknown) => Promise<void>>;
    const container = new ContextContainer();
    container.set(SessionKey, { sessionId: context.session.id, ...context.session });
    const emit = (type: string, data: object) => contextStorage.run(container, () => adapter[type]!({ type, scope: { turnId: "turn-1" }, data }, context));
    const asked = { service: "github", scope: "personal" as const, callId: "call_1" };
    const signIn = { name: connectAuthKey(asked), displayName: "GitHub", url: `http://localhost:3000/connect/${token}`, instructions: signInInstructions({ ...asked, locale: "en", serviceName: "GitHub" }) };
    await emit("interaction.opened", { interactionId, subject: {}, request: { kind: "sign-in", prompt: "", signIn } });

    const card = sent.find(({ operation }) => operation === "chat.postMessage")!;
    assert.equal(card.channel, people.fay.slackId, "a private account's card goes to the person's own chat");
    assert.doesNotMatch(JSON.stringify(card), /https?:|1 hour/);
    const open = card.blocks!.flatMap((block) => block.elements ?? []).find((element) => element.action_id === SLACK_SIGN_IN_OPEN_ACTION_ID)!;
    await press(people.fay.slackId, { action_id: open.action_id!, value: open.value! }, { channel: "DFAY" });
    const link = openConnectLink(linkFor(people.fay.slackId)!.token)!;
    assert.deepEqual([link.callbackUrl, link.slack?.interactionId, link.slack?.channelId], [`${CALLBACK}/${interactionId}`, interactionId, "DFAY"]);

    await emit("interaction.settled", { interactionId, outcome: "cancelled" });
    assert.equal(updates.length, 1);
    assert.doesNotMatch(JSON.stringify(updates[0]!.blocks), /action_id/);
    await press(people.fay.slackId, { action_id: open.action_id!, value: open.value! }, { channel: "DFAY" });
    assert.match(sent.at(-1)?.text ?? "", /request has ended/);
  });

  it("opens the workspace where Connect was pressed when signing in with Slack", async () => {
    const { token } = await clickConnect(people.fay.slackId);
    assert.equal(await slackWorkspaceForReturn(`/connect/${token}`), team);
    assert.equal(await slackWorkspaceForReturn(`/login?next=${encodeURIComponent(`/connect/${token}?scope=team`)}`), team);
    assert.equal(await slackWorkspaceForReturn("/connect/forged"), null);
  });

  it("leaves other cards' links alone", async () => {
    assert.equal(await saveSlackConnectOffer(randomUUID(), "https://waka.test/channels", people.fay.slackId, "Telegram"), false);
    // A chat-app card opens its own link: the press creates none.
    await press(people.fay.slackId, { action_id: SLACK_SIGN_IN_OPEN_ACTION_ID, value: randomUUID(), url: "https://waka.test/connect/x" });
    assert.deepEqual(sent, []);
  });
});
