import assert from "node:assert/strict";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq, like } from "drizzle-orm";
import { NextRequest } from "next/server";
import { GET, POST } from "@/app/api/orgs/[orgId]/docs/[docId]/domains/route";
import { proxy } from "../../proxy";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import type { DocDomain } from "../doc-domain";
import { pruneDocDomains } from "./doc-domain-cleanup";
import { lookupDocDomain } from "./doc-domain-proxy";
import { docDomainsResponse } from "./doc-domains";

after(() => db.$client.end());
const { docDomain: domains, doc } = tables;
const hostname = "status.domain-test.example";
const visit = (path = "/") => proxy(new NextRequest("https://" + hostname + path, {
  headers: { cookie: "session=member", "x-forwarded-host": "app.example" },
}));

async function fixture(t: TestContext) {
  t.mock.property(process, "env", { ...process.env, WAKA_DOCS_VERCEL_TOKEN: "", WAKA_DEV_HEADER_AUTH: "", POSTHOG_KEY: "" });
  const orgId = await makeTestOrg(), otherId = await makeTestOrg();
  const creator = await makeTestUser(), member = await makeTestUser(), admin = await makeTestUser();
  t.after(async () => {
    setSessionResolverForTests();
    await dropTestOrgs([orgId, otherId]);
    await dropTestUsers([creator, member, admin]);
    await db.delete(domains).where(like(domains.hostname, "%.domain-test.example"));
  });
  for (const user of [creator, member, admin]) await makeTestMember(orgId, user);
  await makeTestMember(otherId, admin);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  const [first, second] = await db.insert(doc).values([orgId, otherId].map(organizationId => ({
    organizationId, title: "Report", visibility: "public" as const, createdByUserId: organizationId === orgId ? creator : admin,
  }))).returning();
  const primary = { orgId, docId: first.id };
  const other = { orgId: otherId, docId: second.id };
  setSessionResolverForTests(async request => request.headers.get("test-user"));
  const provider = {
    status: "pending" as DocDomain["status"],
    adds: [] as string[], deletes: [] as string[], failDelete: false,
    async exists(name: string) { return name.startsWith("reserved."); },
    async add(name: string) { this.adds.push(name); return true; },
    async remove(name: string) {
      this.deletes.push(name);
      if (this.failDelete) throw new Error("provider unavailable");
    },
    async inspect(name: string) { return { hostname: name, status: this.status, records: [] }; },
  };
  const call = (user: string, action?: string, target = primary, name = hostname) =>
    docDomainsResponse(new Request("https://app.example", {
      method: action ? "POST" : "GET", headers: { "test-user": user },
      body: action && JSON.stringify({ action, hostname: name }),
    }), target, provider);
  return { creator, admin, member, primary, other, provider, call };
}

test("only the public Doc creator or a team admin can list and change domains, and settings are required", async t => {
  const { creator, admin, member, primary, other, call, provider } = await fixture(t);
  for (const handler of [GET, POST]) assert.equal((await handler(new Request("https://app.example"), { params: Promise.resolve(primary) })).status, 404);
  for (const action of [undefined, "add", "check", "remove"]) {
    assert.equal((await call(member, action)).status, 403);
    assert.equal((await call(creator, action, other)).status, 404);
    assert.equal((await call(admin, action, { ...primary, docId: other.docId })).status, 404);
  }
  assert.equal((await call(admin, "add", primary, "localhost")).status, 400);
  assert.deepEqual(provider.adds, []);
  assert.equal((await call(creator, "add", primary, hostname.toUpperCase())).status, 200);
  assert.equal((await (await call(admin)).json()).items[0].hostname, hostname);
  assert.equal((await call(admin, "add", other)).status, 409);
  assert.equal((await call(admin, "remove", other)).status, 404);
  assert.deepEqual(provider.adds, [hostname]);
  assert.deepEqual(provider.deletes, []);
  assert.equal((await call(admin, "remove")).status, 200);
  assert.deepEqual(provider.deletes, [hostname]);
  const reserved = "reserved.domain-test.example";
  assert.equal((await call(creator, "add", primary, reserved)).status, 409);
  assert.equal(await lookupDocDomain(reserved), undefined);
  assert.deepEqual(provider.adds, [hostname], "a pre-existing alias never reaches POST");
  assert.deepEqual(provider.deletes, [hostname]);
});

test("a 409 racing the preflight drops only the local claim and never deletes the project alias", async t => {
  const { creator, call, provider } = await fixture(t);
  provider.add = async () => false;
  assert.equal((await call(creator, "add")).status, 409);
  assert.equal(await lookupDocDomain(hostname), undefined);
  assert.equal(await pruneDocDomains(provider), 0);
  assert.deepEqual(provider.deletes, []);
});

test("a timeout after remote registration leaves a durable isolated row for cleanup without locking the team", async t => {
  const { creator, primary, provider, call } = await fixture(t);
  let attached = false;
  provider.add = async name => {
    const row = await lookupDocDomain(name);
    await db.transaction(async tx => {
      await tx.select().from(tables.organization).where(eq(tables.organization.id, primary.orgId)).for("update", { noWait: true });
    });
    attached = row?.docId === primary.docId && !row.verifiedAt;
    throw new Error("response timed out");
  };
  assert.equal((await call(creator, "add")).status, 503);
  assert.ok(attached);
  assert.equal((await lookupDocDomain(hostname))?.docId, null);
  assert.equal((await visit()).status, 404);
  assert.equal(await pruneDocDomains(provider), 1);
  assert.deepEqual(provider.deletes, [hostname]);
  assert.equal(await lookupDocDomain(hostname), undefined);
});

test("expired claims stop checking and can be reclaimed by another team immediately", async t => {
  const { creator, admin, other, call, provider } = await fixture(t);
  await call(creator, "add");
  await db.update(domains).set({ createdAt: new Date(Date.now() - 7_201_000) }).where(eq(domains.hostname, hostname));
  provider.status = "issuing";
  assert.deepEqual(await (await call(creator, "check")).json(), { error: "expired" });
  assert.deepEqual(await (await call(creator)).json(), { items: [] });
  assert.equal((await call(admin, "add", other)).status, 200);
  assert.deepEqual(provider.deletes, [hostname]);
  assert.equal((await lookupDocDomain(hostname))?.docId, other.docId);
  await db.update(domains).set({ createdAt: new Date(0) }).where(eq(domains.hostname, hostname));
  assert.equal(await pruneDocDomains(provider), 0);
  assert.equal((await call(creator, "add")).status, 409);
});

test("the last team slot admits one concurrent claim and ignores expired reservations", async t => {
  const { creator, primary, call } = await fixture(t);
  await db.insert(domains).values(Array.from({ length: 20 }, (_, i) => ({
    organizationId: primary.orgId, docId: primary.docId, hostname: i + ".domain-test.example", createdAt: i ? new Date() : new Date(0),
  })));
  const results = await Promise.all([call(creator, "add"), call(creator, "add", primary, "two.domain-test.example")]);
  assert.deepEqual(results.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(await results.find(r => r.status === 409)!.json(), { error: "domain_limit" });
});

test("the real proxy checks all resources on pending, verified, restricted, republished and deleted Docs", async t => {
  const { creator, primary, call, provider } = await fixture(t);
  const id = primary.docId;
  const paths = ["/", "/p/" + id + "/raw", ...["", "/file", "/pdf", "/data", "/attachments/data.csv"].map(s => "/api/docs/" + id + s)];
  async function expectPaths(status: number) {
    for (const path of paths) {
      const response = await visit(path);
      assert.equal(response.status, status, path);
      assert.equal(response.headers.has("x-middleware-request-cookie"), false);
      assert.equal(response.headers.has("location"), false);
      if (status === 404) assert.equal(await response.text(), "Not found");
      assert.equal((await visit(path + "?version=1")).status, 404);
    }
  }
  await call(creator, "add");
  await expectPaths(404);
  provider.status = "live";
  assert.equal((await call(creator, "check")).status, 200);
  await expectPaths(200);
  for (const visibility of ["team", "specific", "public"] as const) {
    await db.update(doc).set({ visibility }).where(eq(doc.id, id));
    await expectPaths(visibility === "public" ? 200 : 404);
    if (visibility !== "public") assert.equal((await call(creator, "check")).status, 404);
  }
  await db.delete(doc).where(eq(doc.id, id));
  await expectPaths(404);
  assert.equal(await pruneDocDomains(provider), 1);
  assert.deepEqual(provider.deletes, [hostname]);
});

test("one domain missing at the provider hides no other domain and can be removed", async t => {
  const { creator, primary, call, provider } = await fixture(t);
  const second = "two.domain-test.example";
  await call(creator, "add");
  await call(creator, "add", primary, second);
  provider.inspect = async name => {
    if (name === hostname) throw new Error("Domain provider returned 404");
    return { hostname: name, status: "live", records: [] };
  };
  const { items } = await (await call(creator)).json();
  assert.deepEqual(items.map((item: DocDomain) => [item.hostname, item.status]), [[hostname, "failed"], [second, "pending"]]);
  assert.equal((await call(creator, "remove")).status, 200);
  assert.equal(await lookupDocDomain(hostname), undefined);
});

test("a Doc that is no longer public lists its domains as paused and only lets them go", async t => {
  const { creator, member, primary, call, provider } = await fixture(t);
  provider.status = "live";
  await call(creator, "add");
  await db.update(doc).set({ visibility: "specific" }).where(eq(doc.id, primary.docId));
  assert.deepEqual(await (await call(creator)).json(), { items: [{ hostname, status: "paused", records: [] }] });
  for (const action of ["add", "check"]) assert.equal((await call(creator, action)).status, 404);
  assert.equal((await call(member, "remove")).status, 403);
  assert.equal((await call(creator, "remove")).status, 200);
  assert.equal(await lookupDocDomain(hostname), undefined);
});

test("failed project deletion after manual removal or team deletion stays isolated until one successful retry", async t => {
  const { creator, admin, primary, other, provider, call } = await fixture(t);
  provider.status = "live";
  provider.failDelete = true;
  await call(creator, "add");
  assert.equal((await call(creator, "remove")).status, 200);
  assert.equal((await visit()).status, 404);
  assert.equal((await call(admin, "add", other)).status, 409);
  provider.failDelete = false;
  assert.equal(await pruneDocDomains(provider), 1);
  assert.equal(await lookupDocDomain(hostname), undefined);
  await call(creator, "add");
  await dropTestOrgs([primary.orgId]);
  assert.equal((await visit()).status, 404);
  provider.failDelete = true;
  assert.equal(await pruneDocDomains(provider), 0);
  provider.failDelete = false;
  const attempts = provider.deletes.length;
  await Promise.all([pruneDocDomains(provider), pruneDocDomains(provider)]);
  assert.equal(provider.deletes.length, attempts + 1);
  assert.equal(await lookupDocDomain(hostname), undefined);
});

test("server SDK sends only action and outcome with the acting user and team, including retry, team switch and disabled capture", async t => {
  const { admin, primary, other, call } = await fixture(t);
  const events = captureProductEvents(t);
  for (const [target, outcome] of [[primary, "pending"], [primary, "rejected"], [other, "rejected"]] as const) {
    await call(admin, "add", target);
    const event = await events.next();
    assert.equal(event.event, "waka_doc_domain_finished");
    assert.equal(event.distinct_id, admin);
    assert.deepEqual(ownProperties(event), { source: "web", product: "waka", org_id: target.orgId, action: "add", outcome });
    assert.ok(!JSON.stringify(event).includes(hostname));
  }
  delete process.env.POSTHOG_KEY;
  assert.equal((await call(admin, "remove")).status, 200);
  await events.none();
});

test("Sites with sign-in connect custom domains without public visibility, sync trusted origin and preserve docId on failed cleanup", async t => {
  const { creator, member, primary, other, call, provider } = await fixture(t);
  await db.update(doc).set({ visibility: "team" }).where(eq(doc.id, primary.docId));
  await db.insert(tables.docVersion).values({
    docId: primary.docId,
    number: 1,
    sourceFormat: "app",
    size: 10,
    sha256: "a".repeat(64),
    sourceSha256: "a".repeat(64),
  });
  const verifiedOrigins: string[] = [];
  const siteProvider = {
    ...provider,
    async onVerified(name: string) { verifiedOrigins.push("https://" + name); },
  };
  const callSite = (user: string, action?: string, name = hostname) =>
    docDomainsResponse(new Request("https://app.example", {
      method: action ? "POST" : "GET", headers: { "test-user": user },
      body: action && JSON.stringify({ action, hostname: name }),
    }), primary, siteProvider);

  assert.equal((await callSite(member, "add")).status, 403);
  assert.equal((await callSite(creator, "add")).status, 200);
  assert.deepEqual(verifiedOrigins, [], "never trusts origin while DNS is pending");
  assert.equal((await (await callSite(creator)).json()).items[0].status, "pending");

  siteProvider.status = "live";
  assert.equal((await callSite(creator, "check")).status, 200);
  assert.deepEqual(verifiedOrigins, ["https://" + hostname]);
  assert.equal((await (await callSite(creator)).json()).items[0].status, "live");
  // The public Doc proxy still refuses a Site custom domain because Sites are never public.
  assert.equal((await visit()).status, 404);

  // If provider removal fails, Site domain keeps docId with epoch createdAt so cleanup knows which Site project to retry.
  siteProvider.failDelete = true;
  assert.equal((await callSite(creator, "remove")).status, 200);
  const pendingCleanup = await lookupDocDomain(hostname);
  assert.equal(pendingCleanup?.docId, primary.docId);
  assert.equal(pendingCleanup?.verifiedAt, null);
  assert.deepEqual((await (await callSite(creator)).json()).items, []);
  // Double-remove returns 404 once already marked for cleanup.
  assert.equal((await callSite(creator, "remove")).status, 404);

  // Once provider recovers, pruneDocDomains receives the Site's docId and cleans it up cleanly.
  siteProvider.failDelete = false;
  const cleanedDocIds: (string | null)[] = [];
  assert.equal(await pruneDocDomains(async docId => {
    cleanedDocIds.push(docId);
    return siteProvider;
  }), 1);
  assert.deepEqual(cleanedDocIds, [primary.docId]);
  assert.equal(await lookupDocDomain(hostname), undefined);

  // Another team's public Doc can immediately claim the hostname after cleanup.
  assert.equal((await call(creator, "add", other)).status, 404);
});
