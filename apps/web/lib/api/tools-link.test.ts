import { db, requireRow, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { placeholderEmail } from "../../agent/lib/slack-member";
import { slackWorkspace } from "../../agent/lib/slack-room-fixture";
import { sealToolsLink } from "../connect-link";
import { invalidateSlackConnections } from "../slack-connection";
import { listSignInServices, saveOAuthApplication, setOomolProjectClientForTests, setOomolTeamClientForTests } from "./catalog-connection";
import { CatalogTeamFixture } from "./catalog-team-fixture";
import { finishChatConnect, readToolsLink, setConnectCallbackDeliveryForTests, startChatConnect } from "./chat-connect";

const ORIGIN = "http://localhost:3000";

after(async () => {
  setConnectCallbackDeliveryForTests(null);
  setOomolTeamClientForTests(undefined);
  setOomolProjectClientForTests(undefined);
  await db.$client.end();
});

/** Mia is in the Slack workspace of a team and got its tools link. She has never written to Waka. */
async function setup(t: TestContext) {
  const { orgId, userId, room } = await slackWorkspace(t, { UMIA: randomUUID() + "@example.test" });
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
  const press = (service: string) => startChatConnect(new Request(`${ORIGIN}/api/connect/start`, {
    method: "POST", headers: { origin: ORIGIN }, body: new URLSearchParams({ token, service }),
  }));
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
  return { orgId, userId, slackTeamId, room, catalog, page, shown, press, comeBack, connect, accounts, members };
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
