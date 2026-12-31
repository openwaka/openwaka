import { createReminder, db, requireRow, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { aroundFirstUpdate, firstUpdateComing, repeatFirstUpdate } from "../../agent/lib/first-update";
import { placeholderEmail } from "../../agent/lib/slack-member";
import { captureSlackDms, slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { handoffLinkUrl, sealToolsLink } from "../connect-link";
import { invalidateSlackConnections } from "../slack-connection";
import { listSignInServices, saveOAuthApplication, setOomolProjectClientForTests, setOomolTeamClientForTests } from "./catalog-connection";
import { CatalogTeamFixture } from "./catalog-team-fixture";
import { readMemberDepartment } from "./member-department";
import { finishChatConnect, readHandoffLink, readToolsLink, setConnectCallbackDeliveryForTests, startChatConnect } from "./chat-connect";

const ORIGIN = "http://localhost:3000";

after(async () => {
  setConnectCallbackDeliveryForTests(null);
  setOomolTeamClientForTests(undefined);
  setOomolProjectClientForTests(undefined);
  await db.$client.end();
});

/** Mia is in the Slack workspace of a team and got its tools link. She has never written to Waka, which may not open her DM without a message. */
async function setup(t: TestContext) {
  const { orgId, userId, room } = await slackWorkspace(t, { UMIA: randomUUID() + "@example.test" });
  const slackCalls = captureSlackDms(t, false);
  process.env.BETTER_AUTH_URL = ORIGIN;
  delete process.env.WAKA_CONNECTOR_OAUTH_APPS;
  const { slackTeamId } = await db.query.slackConnection.findFirst({ where: { organizationId: orgId } }).then(requireRow);
  const catalog = new CatalogTeamFixture();
  setOomolTeamClientForTests(await catalog.start());
  setOomolProjectClientForTests(catalog.projectClient());
  setConnectCallbackDeliveryForTests(async () => assert.fail("no chat waits for a tools link"));
  t.after(async () => {
    await catalog.close();
    await db.delete(tables.user).where(eq(tables.user.email, placeholderEmail(slackTeamId, "UMIA")));
  });
  const token = sealToolsLink({ orgId, slackTeamId, slackUserId: "UMIA", name: "Mia Chen", expiresAt: Date.now() + 60_000 });
  const page = `/connect/${token}`;

  /** What the page shows, read like the page does. */
  const shown = async () => {
    const read = await readToolsLink(token);
    if (!read) return null;
    const services = await listSignInServices(orgId, read.actor) ?? assert.fail("the catalog is available");
    const ids = (connected: boolean) => services.filter((item) => item.connected === connected).map((item) => item.service);
    return { offered: ids(false), connected: ids(true) };
  };
  const answer = (form: Record<string, string>) => startChatConnect(new Request(`${ORIGIN}/api/connect/start`, {
    method: "POST", headers: { origin: ORIGIN }, body: new URLSearchParams({ token, ...form }),
  }));
  const press = (service: string) => answer({ service });
  const comeBack = (started: Response) => finishChatConnect(new Request(`${ORIGIN}/connect/callback`, {
    headers: { cookie: started.headers.getSetCookie().map((cookie) => cookie.split(";")[0]).join("; ") },
  }));
  const accounts = () => db.query.connection.findMany({
    where: { organizationId: orgId }, columns: { id: true, provider: true, status: true, connectionRequestId: true }, with: { owner: { columns: { userId: true } } },
    orderBy: { createdAt: "asc" },
  });
  /** Press a tool and approve it at its provider. */
  const connect = async (service: string) => {
    const started = await press(service);
    const pending = (await accounts()).find((account) => account.status === "pending");
    catalog.markConnected(pending!.connectionRequestId!, "app_" + randomUUID());
    return comeBack(started);
  };
  const members = () => db.$count(tables.member, eq(tables.member.organizationId, orgId));
  /** The automations of everyone but the admin. */
  const tasks = () => db.query.reminder.findMany({ where: { organizationId: orgId, NOT: { createdByUserId: userId } }, with: { chat: true } });
  return { orgId, userId, slackTeamId, room, slackCalls, catalog, token, page, shown, answer, press, comeBack, connect, accounts, members, tasks };
}

const location = (response: Response) => {
  assert.equal(response.status, 303);
  return response.headers.get("location") ?? "";
};
const atProvider = /^https:\/\/connector\.oomol\.com\/oauth\//;

test("one link connects several tools, and each sign-in comes back to its page", async (t) => {
  const { orgId, userId, page, shown, press, comeBack, connect, accounts, members, catalog, slackTeamId } = await setup(t);
  assert.deepEqual(await shown(), { offered: ["github"], connected: [] }, "the others need an app of the team or a key");
  process.env.WAKA_CONNECTOR_OAUTH_APPS = JSON.stringify({ quickbooks: { clientId: "id", clientSecret: "deployment-secret" } });
  const shopee = { clientId: "id", clientSecret: "team-secret", scopes: [], extra: { environment: "production" }, secretExtra: { partnerKey: "fixture-partner" } };
  assert.deepEqual(await saveOAuthApplication({ organizationId: orgId, userId, role: "admin" }, "shopee", shopee), { ok: true });
  assert.deepEqual(await shown(), { offered: ["github", "quickbooks", "shopee"], connected: [] });
  assert.equal(await members(), 1, "opening the page adds nobody to the team");

  const started = await press("github");
  assert.match(location(started), atProvider);
  assert.equal(await members(), 2);
  assert.equal(location(await comeBack(started)), "/connect/done?state=processing", "the provider has not reported yet");
  const [pending] = await accounts();
  catalog.markConnected(pending!.connectionRequestId!, "app_mia");
  const back = await comeBack(started);
  assert.equal(location(back), page);
  assert.match(back.headers.getSetCookie()[0] ?? "", /Max-Age=0/);
  assert.deepEqual(await shown(), { offered: ["quickbooks", "shopee"], connected: ["github"] });

  for (const service of ["quickbooks", "shopee"]) assert.equal(location(await connect(service)), page);
  assert.deepEqual(await shown(), { offered: [], connected: ["github", "quickbooks", "shopee"] });
  assert.equal(await members(), 2);
  const mia = await db.query.user.findFirst({ where: { email: placeholderEmail(slackTeamId, "UMIA") }, columns: { id: true } }).then(requireRow);
  assert.deepEqual((await accounts()).map((account) => account.owner?.userId), [mia.id, mia.id, mia.id], "only she can use them");
});

test("a tool that did not connect is named on the page and can be tried again", async (t) => {
  const { page, shown, press, comeBack, connect, accounts, catalog } = await setup(t);
  const started = await press("github");
  catalog.setConnectionRequest((await accounts())[0]!.connectionRequestId!, { status: "failed" });
  assert.equal(location(await comeBack(started)), `${page}?failed=github`);
  catalog.failNextPost("/connected-accounts/link", "provider_unavailable", "down");
  assert.equal(location(await press("github")), `${page}?failed=github`);
  assert.equal(location(await press("quickbooks")), `${page}?failed=quickbooks`, "not one that a sign-in alone connects");
  assert.deepEqual(await shown(), { offered: ["github"], connected: [] });
  assert.equal(location(await connect("github")), page);
  assert.deepEqual(await shown(), { offered: [], connected: ["github"] });
});

test("a service keeps one account: a page left open adds none, and an expired login is signed in to again", async (t) => {
  const { page, shown, press, connect, accounts } = await setup(t);
  await connect("github");
  const [first] = await accounts();
  assert.equal(location(await press("github")), page);
  assert.deepEqual(await accounts(), [first]);

  await db.update(tables.connection).set({ status: "expired" }).where(eq(tables.connection.id, first!.id));
  assert.deepEqual(await shown(), { offered: ["github"], connected: [] });
  assert.equal(location(await connect("github")), page);
  assert.deepEqual((await accounts()).map(({ id, status }) => ({ id, status })), [{ id: first!.id, status: "active" }]);
});

test("an invited colleague joins while new teams need an approved application", async (t) => {
  const { page, shown, connect, members } = await setup(t);
  Object.assign(process.env, { WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
  assert.equal(location(await connect("github")), page);
  assert.deepEqual([await members(), await shown()], [2, { offered: [], connected: ["github"] }]);
});

test("the page opens without Slack, but nobody joins the team unchecked", async (t) => {
  const { page, room, shown, press, members } = await setup(t);
  const fetch = globalThis.fetch;
  const outage = t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) =>
    String(input instanceof Request ? input.url : input).endsWith("/users.info") ? Response.json({ ok: false, error: "fatal_error" }) : fetch(input, init));
  assert.deepEqual(await shown(), { offered: ["github"], connected: [] });
  assert.equal(location(await press("github")), `${page}?failed=github`);
  outage.mock.restore();
  room.senderGuest = true;
  assert.equal(location(await press("github")), "/connect/done?state=expired", "a guest of the workspace");
  assert.equal(await members(), 1);
});

test("the link ends with a removal from the team, and with the team's Slack connection", async (t) => {
  const { orgId, slackTeamId, shown, press, members } = await setup(t);
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: orgId, email: placeholderEmail(slackTeamId, "UMIA") });
  assert.equal(location(await press("github")), "/connect/done?state=expired");
  assert.equal(await members(), 1);

  await db.delete(tables.slackAutoJoinBlock).where(eq(tables.slackAutoJoinBlock.organizationId, orgId));
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
  invalidateSlackConnections();
  assert.equal(await shown(), null);
  assert.equal(location(await press("github")), "/connect/done?state=expired");
  assert.equal(await members(), 1);
});

test("where she works is asked until she answers or skips it, and only her answer is saved", async (t) => {
  const { token, page, answer, members } = await setup(t);
  const read = async () => {
    const { department, actor } = (await readToolsLink(token))!;
    return { department, joined: actor !== null };
  };
  assert.deepEqual(await read(), { department: null, joined: false });
  const events = captureProductEvents(t);
  for (const [department, saved, action] of [["skip", "other", "skip"], ["marketing", "marketing", "role"], ["ceo", "marketing", null]] as const) {
    assert.equal(location(await answer({ department })), page);
    assert.deepEqual(await read(), { department: saved, joined: true });
    while (action) {
      const event = await events.next();
      assert.doesNotMatch(JSON.stringify(ownProperties(event)), /"(?:other|marketing)"/, "the answer itself stays private");
      if (event.event !== "waka_slack_invitation_answered") continue;
      assert.equal(event.properties.action, action);
      break;
    }
  }
  await events.none();
  assert.equal(await members(), 2);
  const { actor } = (await readToolsLink(token))!;
  assert.deepEqual(await readMemberDepartment(actor!), { department: "marketing", departmentWaiting: true }, "her answer opens no accounts by itself");
});

test("whoever wants no messages says so without joining the team, and can take it back", async (t) => {
  const { token, page, answer, members, connect, tasks } = await setup(t);
  const stopped = async () => (await readToolsLink(token))?.stopped;
  assert.equal(await stopped(), false);
  for (const messages of ["stop", "resume"]) {
    assert.equal(location(await answer({ messages })), page);
    assert.equal(await stopped(), messages === "stop");
  }
  assert.equal(await members(), 1);
  // The update that a connected tool brings stops too.
  await connect("github");
  for (const [messages, status] of [["stop", "paused"], ["resume", "active"]] as const) {
    await answer({ messages });
    assert.deepEqual((await tasks()).map((task) => task.status), [status]);
  }
  // Its time goes by before she takes it back.
  await answer({ messages: "stop" });
  await db.update(tables.reminder).set({ localStart: new Date("2020-01-01T08:00:00Z") }).where(eq(tables.reminder.id, (await tasks())[0]!.id));
  await answer({ messages: "resume" });
  const [late] = await tasks();
  assert.equal(late?.status, "active");
  assert.ok(late.nextRunAt && late.nextRunAt.getTime() > Date.now(), "it still comes");
});

test("a connected tool brings one first update to her own Slack DM, and another tool moves it back or brings a new one", async (t) => {
  const { orgId, room, slackCalls, page, connect, tasks } = await setup(t);
  room.timeZone = "America/Sao_Paulo";
  /** Signs in to one more tool. Returns her automations. */
  const connectOne = async () => {
    await db.delete(tables.connection).where(eq(tables.connection.organizationId, orgId));
    assert.equal(location(await connect("github")), page);
    return tasks();
  };
  const [task] = await connectOne();
  assert.ok(task?.createdByUserId);
  assert.deepEqual([task.kind, task.status, task.visibility, task.timeZone], ["once", "active", "personal", "America/Sao_Paulo"]);
  assert.deepEqual([task.chat?.platform, task.chat?.chatType, task.chat?.channelId], ["slack", "p2p", "DCREATOR"]);
  const mia = { organizationId: orgId, userId: task.createdByUserId };
  const change = (values: Partial<typeof tables.reminder.$inferInsert>) => db.update(tables.reminder).set(values).where(eq(tables.reminder.id, task.id));
  const minutesAhead = (at: Date | null) => (at!.getTime() - Date.now()) / 60_000;
  assert.ok(minutesAhead(task.nextRunAt) > 0.9 && minutesAhead(task.nextRunAt) <= 2);
  for (const status of ["active", "completed", "cancelled"]) {
    await change({ status, nextRunAt: status === "active" ? new Date() : null });
    assert.equal(await firstUpdateComing(mia), status === "active");
    const [again, ...others] = await connectOne();
    assert.deepEqual([again?.id, again?.status, others], [task.id, status === "cancelled" ? status : "active", []], "one that she deleted does not come back");
    if (again?.nextRunAt) assert.ok(minutesAhead(again.nextRunAt) > 0.9);
  }

  await change({ status: "completed" });
  const button = (await aroundFirstUpdate(task.id))!.actions.elements[0]!;
  await repeatFirstUpdate({ orgId, userId: mia.userId }, button.value);
  assert.deepEqual((await connectOne()).map(({ id, kind }) => [id, kind]), [[task.id, "weekly"]], "it comes every weekday already");

  await db.delete(tables.reminder).where(eq(tables.reminder.id, task.id));
  const own = await createReminder({ organizationId: orgId, createdByUserId: mia.userId, visibility: "personal", title: "Orders", instruction: "Count them", timeZone: "UTC", schedule: { kind: "once", at: "2100-01-01T09:00" } });
  assert.deepEqual((await connectOne()).map(({ id }) => id), [own.id], "she knows how to have Setall write to her");
  assert.deepEqual(slackCalls.filter(([call]) => call === "post"), [["post", "UMIA", "Your first update will be here in a few minutes."]], "one message opened her DM");
});

/** The admin of the team, signed in, on the pages that follow an ad. */
async function setupStart(t: TestContext) {
  const { orgId, userId, catalog, accounts, comeBack } = await setup(t);
  process.env.BETTER_AUTH_SECRET ??= "local-test-secret-at-least-32-chars";
  resetAuthForTests();
  const { headers } = await (await getAuth()).api.signInSlackInstaller({
    headers: new Headers(), body: { provider: "slack", account: { userId }, organizationId: orgId }, returnHeaders: true,
  });
  const cookie = sessionCookie(headers.getSetCookie());
  const readSession = async (value: string) => (await getAuth()).api.getSession({ headers: new Headers({ cookie: value }) });
  const session = (await readSession(cookie))!.session;
  const press = (form: Record<string, string>, browser = cookie) => startChatConnect(new Request(`${ORIGIN}/api/connect/start`, {
    method: "POST", headers: { origin: ORIGIN, cookie: browser }, body: new URLSearchParams(form),
  }));
  return { orgId, userId, catalog, accounts, comeBack, readSession, session, press };
}
const sessionCookie = (cookies: string[]) => cookies.find((value) => value.includes("session_token="))?.split(";")[0] ?? "";

test("a member connects what their first update needs, and comes back to that update", async (t) => {
  const { userId, catalog, accounts, comeBack, press } = await setupStart(t);
  const form = { update: "shipped", service: "github" };
  assert.equal(location(await press(form, "")), "/login?next=%2Fstart");
  assert.equal(location(await press({ ...form, update: "//evil.example" })), "/start");

  const refused = await press(form);
  assert.match(location(refused), atProvider);
  catalog.setConnectionRequest((await accounts())[0]!.connectionRequestId!, { status: "failed" });
  assert.equal(location(await comeBack(refused)), "/start/shipped?failed=github");

  const started = await press(form);
  const [pending] = await accounts();
  catalog.markConnected(pending!.connectionRequestId!, "app_start");
  assert.equal(location(await comeBack(started)), "/start/shipped");
  assert.deepEqual((await accounts()).map((account) => account.owner?.userId), [userId], "only the member can use it");
  assert.equal(location(await press(form)), "/start/shipped", "nothing left to connect");
});

test("a handoff link signs the member in to one other browser, and only while the first one is signed in", async (t) => {
  const { orgId, userId, readSession, session, press } = await setupStart(t);
  await db.update(tables.session).set({ createdAt: new Date("2026-01-02T03:04:05Z") }).where(eq(tables.session.id, session.id));
  const newLink = () => new URL(handoffLinkUrl(session.id)!).pathname.split("/").at(-1)!;
  const form = { update: "shipped", service: "github" };

  const token = newLink();
  assert.equal((await readHandoffLink(token))?.member.userId, userId);
  const started = await press({ ...form, token }, "");
  assert.match(location(started), atProvider, "reading the link did not use it up");
  const there = await readSession(sessionCookie(started.headers.getSetCookie()));
  assert.equal(there?.user.id, userId);
  assert.equal(there.session.activeOrganizationId, orgId);
  assert.notEqual(there.session.id, session.id);
  assert.equal(there.session.createdAt.toISOString(), "2026-01-02T03:04:05.000Z", "going on is not a recent sign-in");

  const refused = async (used: string) => {
    assert.equal(await readHandoffLink(used), null);
    const response = await press({ ...form, token: used }, "");
    assert.equal(location(response), "/start");
    assert.deepEqual(response.headers.getSetCookie(), []);
  };
  await refused(token);
  const unused = newLink();
  await db.delete(tables.session).where(eq(tables.session.id, session.id));
  await refused(unused);
});
