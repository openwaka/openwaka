import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, siteDatabase, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, TestClient } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { allowedMember, browserHash, challengeCookie, sitePath, siteSso } from "../../../../site-starter/lib/site-sso";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { siteLink } from "../site-link";
import { siteDataSecret } from "./site-data-api";
import { members, separateDatabase } from "./site-fixture";
import { openSite } from "./site-open";
import { siteSsoSecret } from "./site-sso-secret";

after(() => db.$client.end());

const id = "b8d32511-dac1-4fd1-b8c9-1722f14c41f5";
const origin = `https://waka-site-${id}.vercel.app`;
const domain = "sites.example.org";
const alias = "https://axwxfhqytesatr8ol74xdfd9x." + domain;
const to = "/orders?filter=open#today";
const jar = (...nonces: string[]) => (name: string) => nonces.find(nonce => challengeCookie(browserHash(nonce)) === name);
const browser = jar("browser");

test("chat and issuer agree on the entire HTTPS hostname and exact Site id", () => {
  assert.equal(siteLink(origin + to)?.docId, id);
  assert.equal(siteLink(alias, domain.toUpperCase() + ".")?.docId, id);
  assert.equal(siteLink(alias), null);
  for (const fake of [origin + ".evil.org", origin + ":8443", origin + "@example.org", origin.replace("https:", "http:"),
    origin.replace("site-", "prev-"), alias + ".evil.org", alias.replace("sites.", "fake-sites."), "https://evil-openwaka.ai",
    "https://openwaka.ai.evil.com", "https://waka-site-help.vercel.app", "https://orders." + domain]) {
    assert.equal(siteLink(fake, domain), null, fake);
  }
});

test("return paths stay local after decoding and URL normalization", () => {
  for (const path of ["//evil.org", "/\\evil.org", "/%5cevil.org", "/%2fevil.org", "/%252Fevil.org", "/%255Cevil.org",
    "/%09/evil.org", "/%0d%0aLocation:evil", "/x/..//evil", "/%2e%2e//evil", "https://evil.org", "javascript:bad", "///", null])
    assert.equal(sitePath(path), "/");
  for (const path of [to, "/%E4%B8%AD?x=https://example.org", "/a?b=%2F#c"]) assert.equal(sitePath(path), path);
});

test("tickets and sessions are purpose, browser, origin, Site and time bound", async t => {
  const sso = siteSso("a", id, origin);
  const ticket = sso.issue(sso.proof("browser"), "user@example.org", to)!;
  const never = async () => assert.fail("invalid ticket reached storage");
  assert.equal(await sso.redeem(ticket, jar("other"), never), null);
  assert.equal(await sso.redeem(ticket, () => "other", never), null);
  assert.equal(await sso.redeem(ticket + "a", browser, never), null);
  assert.equal(await sso.redeem((ticket[0] === "a" ? "b" : "a") + ticket.slice(1), browser, never), null);
  assert.equal(sso.email(ticket), undefined);
  const result = await sso.redeem(ticket, browser, async () => true);
  assert.equal(result?.to, to);
  assert.equal(sso.email(result?.session), "user@example.org");
  for (const other of [siteSso("a", id, alias), siteSso("a", randomUUID(), origin), siteSso("b", id, origin)]) {
    assert.equal(await other.redeem(ticket, browser, never), null);
    assert.equal(other.email(result?.session), undefined);
  }
  const now = Date.now();
  t.mock.method(Date, "now", () => now + 60_001);
  assert.equal(await sso.redeem(ticket, browser, never), null);
  t.mock.method(Date, "now", () => now + 8 * 3600_000 + 1);
  assert.equal(sso.email(result?.session), undefined);
});

test("two tabs opening the same Site each keep their own browser cookie", async () => {
  const sso = siteSso("a", id, origin);
  const first = sso.issue(sso.proof("first"), "user@example.org", "/first")!;
  const second = sso.issue(sso.proof("second"), "user@example.org", "/second")!;
  const both = jar("first", "second");
  assert.equal((await sso.redeem(first, both, async () => true))?.to, "/first");
  assert.equal((await sso.redeem(second, both, async () => true))?.to, "/second");
});

test("concurrent redemptions race on Postgres and every later request still needs a team grant", async t => {
  const site = siteDatabase(await separateDatabase(t));
  await site.migrate([members]);
  const email = "reader@example.org";
  await site.sync([{ email }], [{ email: "client@example.org", account: "studio" }]);
  const sso = siteSso("a", id, origin);
  const redeem = (ticket: string) => sso.redeem(ticket, browser, async ({ id, expires, email }) => {
    const client = new TestClient({ connectionString: site.connection });
    await client.connect();
    try {
      return (await client.query("SELECT waka_private.consume_ticket($1,$2,$3) AS ok", [id, expires, email])).rows[0].ok;
    } finally { await client.end(); }
  });
  const issue = (address: string) => sso.issue(sso.proof("browser"), address, to)!;
  const ticket = issue(email);
  const winners = (await Promise.all([redeem(ticket), redeem(ticket)])).filter(Boolean);
  assert.equal(winners.length, 1);
  assert.equal(await redeem(ticket), null);
  assert.equal(await redeem(issue("client@example.org")), null);
  assert.equal(await redeem(issue("stranger@example.org")), null);
  const identity = sso.email(winners[0]!.session);
  assert.equal(identity, email);
  const role = async () => (await site.data("SELECT role FROM waka_private.lookup_member('reader@example.org')", false)).rows[0]?.role;
  assert.ok(allowedMember(await role(), identity));
  await site.sync([]);
  assert.ok(!allowedMember(await role(), identity));
  await site.sync([], [{ email, account: "studio" }]);
  assert.ok(!allowedMember(await role(), identity));
  assert.ok(allowedMember(await role()), "verified Neon clients still have access");
  await assert.rejects(site.data("SELECT * FROM waka_private.used_tickets", false), /permission denied/);
});

test("open checks Doc access and verified identity before handing off, and preserves legacy links", async t => {
  const org = await makeTestOrg(), owner = await makeTestUser(), reader = await makeTestUser();
  const saved = { fetch, env: process.env };
  process.env = { ...saved.env, BETTER_AUTH_SECRET: randomUUID(), POSTHOG_KEY: "" };
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([org]);
    await dropTestUsers([owner, reader]);
  });
  await makeTestMember(org, owner);
  await db.insert(tables.doc).values({ id, organizationId: org, title: "Portal", createdByUserId: owner, visibility: "specific" });
  await db.insert(tables.docVersion).values({ docId: id, number: 1, sourceFormat: "app", size: 1, sha256: "a".repeat(64), sourceSha256: "b".repeat(64) });
  let ready = false, probes = 0;
  globalThis.fetch = async (input, init) => {
    assert.equal(String(input), origin + "/api/waka/open");
    assert.equal(init?.method, "HEAD");
    probes++;
    return new Response(null, ready ? { headers: { "Waka-Site-SSO": "1" } } : { status: 404 });
  };
  let userId: string | null = null;
  setSessionResolverForTests(async () => userId);
  const start = new URL(siteLink(origin + to)!.open, "https://app.example.org");
  const open = () => openSite(new Request(start), id);
  const checkFallback = async () => assert.equal((await open()).headers.get("location"), origin + to);
  const update = async (email: string) => db.update(tables.user).set({ email, emailVerified: true }).where(eq(tables.user.id, owner));
  try {
    await checkFallback();
    userId = reader;
    await checkFallback();
    await makeTestMember(org, reader);
    await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, reader));
    await checkFallback();
    userId = owner;
    await checkFallback();
    await update("reader@slack.invalid");
    await checkFallback();
    assert.equal(probes, 0);
    await update("member@example.org");
    await checkFallback();
    assert.equal(probes, 1);
    ready = true;
    assert.equal(new URL((await open()).headers.get("location")!).pathname, "/api/waka/open");
    const sso = siteSso(siteSsoSecret(id)!, id, origin);
    assert.notEqual(siteSsoSecret(id), siteDataSecret(id));
    const events = captureProductEvents(t);
    start.searchParams.set("proof", sso.proof("browser"));
    const response = await open();
    assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const ticket = /name="ticket" value="([^"]+)"/.exec(await response.text())?.[1];
    assert.ok(ticket);
    assert.equal((await sso.redeem(ticket, browser, async claim => claim.email === "member@example.org"))?.to, to);
    const sent = await events.next();
    assert.equal(sent.event, "waka_site_handoff");
    assert.deepEqual(ownProperties(sent), { org_id: org, source: "web", product: "waka", outcome: "issued" });
    assert.ok(!JSON.stringify(sent).includes(ticket));
    start.searchParams.set("proof", "wrong");
    await checkFallback();
    assert.equal((await events.next()).properties.outcome, "rejected");
    process.env.POSTHOG_KEY = "";
    await checkFallback();
    await events.none();
  } finally {
    t.after(() => { globalThis.fetch = saved.fetch; process.env = saved.env; });
  }
});
