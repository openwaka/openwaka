import { db, requireRow, tables, whereSql } from "@waka/db";

import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, it, type TestContext } from "node:test";
import type Stripe from "stripe";
import { GET as getGrant, PUT as putGrant } from "../../app/api/platform/credit-grants/[grantId]/route";
import { POST as revokeGrant } from "../../app/api/platform/credit-grants/[grantId]/revoke/route";
import { GET as getOrganization } from "../../app/api/platform/organizations/[organizationId]/route";
import { GET as listOrganizations } from "../../app/api/platform/organizations/route";

import { captureProductEvents } from "../analytics/capture-fixture";
import { getStripeConnection, resetStripeForTests } from "../billing/stripe";
import {
  GetPlatformGrantResponseSchema, GetPlatformOrganizationResponseSchema, ListPlatformOrganizationsResponseSchema,
  PlatformCreditGrantSchema, PlatformErrorSchema, PlatformMemberOrganizationSummarySchema, PlatformOrganizationSummarySchema,
  PutPlatformGrantResponseSchema, RevokePlatformGrantResponseSchema,
} from "../contracts/platform";
import { API_VERSIONS, LATEST_API_VERSION, WAKA_VERSION_HEADER } from "./versioning";

const token = "local-platform-api-test-token";
const actor = "employee@example.test";
const prefix = randomUUID();
const oldest = new Date("2080-01-01T00:00:00Z");
const newest = new Date("2080-01-02T00:00:00Z");
const pastExpiry = new Date("2000-01-01T00:00:00Z");
const orgIds = [prefix + "-a", prefix + "-b", prefix + "-c"] as const;
const [alpha, beta, gamma] = orgIds;
const email = "Customer." + prefix + "@example.test";
const origin = "http://localhost/api/platform";

before(async () => {
  process.env.WAKA_PLATFORM_API_TOKEN = token;
  process.env.WAKA_CREDIT_USD = "0.01";
  process.env.WAKA_BILLING = "1";
  process.env.STRIPE_SECRET_KEY = "sk_test_fixture";
  process.env.STRIPE_WEBHOOK_SECRET = "whsec_fixture";
  process.env.STRIPE_API_URL = "http://127.0.0.1:1";
  resetStripeForTests();
  await db.insert(tables.organization).values([
    { id: alpha, name: "North Star " + prefix, slug: "north-" + prefix, createdAt: oldest },
    { id: beta, name: "South Star " + prefix, slug: "south-team-" + prefix, createdAt: newest },
    { id: gamma, name: "Third " + prefix, slug: "third-" + prefix, createdAt: newest },
  ]);
  await db.insert(tables.user).values({ id: prefix, name: "Test Customer", email });
  await db.insert(tables.member).values([
    { id: prefix + "-1", organizationId: alpha, userId: prefix, role: "owner", createdAt: oldest },
    { id: prefix + "-2", organizationId: beta, userId: prefix, role: "member", createdAt: newest },
  ]);
  await db.insert(tables.subscription).values([
    {
      id: prefix + "-active",
      referenceId: beta,
      plan: "team_50",
      status: "active",
      stripeSubscriptionId: "sub_active",
      createdAt: oldest,
    },
    {
      id: prefix + "-incomplete",
      referenceId: beta,
      plan: "team_100",
      status: "incomplete",
      stripeSubscriptionId: "sub_incomplete",
      createdAt: newest,
    },
  ]);
});

after(async () => {
  await db.delete(tables.organization).where(inArray(tables.organization.id, [...orgIds]));
  await db.delete(tables.user).where(whereSql("user", { id: { like: prefix + "%" } }));
  await db.$client.end();
});

function request(path: string, auth: string | null = token, body?: unknown, method = body === undefined ? "GET" : "PUT") {
  const headers = new Headers({ "X-Waka-Admin-Actor": actor });
  if (auth !== null) headers.set("Authorization", "Bearer " + auth);
  if (body === undefined) return new Request(origin + path, { method, headers });
  headers.set("Content-Type", "application/json");
  return new Request(origin + path, { method, headers, body: JSON.stringify(body) });
}

function organizationRoute(id: string, auth?: string | null, trial = false) {
  return getOrganization(request("/organizations/" + id + (trial ? "?trial=1" : ""), auth), { params: Promise.resolve({ organizationId: id }) });
}

function grantRoute(id: string, body?: unknown, auth?: string | null) {
  const req = request("/credit-grants/" + id, auth, body);
  const ctx = { params: Promise.resolve({ grantId: id }) };
  return body === undefined ? getGrant(req, ctx) : putGrant(req, ctx);
}

function revokeRoute(id: string, auth?: string | null, body: unknown = {}) {
  return revokeGrant(request(`/credit-grants/${id}/revoke`, auth, body, "POST"), { params: Promise.resolve({ grantId: id }) });
}

function list(params: Record<string, string> = {}, auth?: string | null) {
  return listOrganizations(request("/organizations?" + new URLSearchParams(params), auth));
}

async function expectError(response: Response, status: number, error: string) {
  assert.equal(response.status, status);
  assert.deepEqual(PlatformErrorSchema.parse(await response.json()), { error });
  if (error === "unauthorized" || error === "not_found") {
    assert.equal(response.headers.get(WAKA_VERSION_HEADER), null);
    assert.equal(response.headers.get("Vary"), null);
  } else {
    assert.equal(response.headers.get(WAKA_VERSION_HEADER), LATEST_API_VERSION);
    assert.equal(response.headers.get("Vary"), WAKA_VERSION_HEADER);
  }
}

const grantBody = { organizationId: alpha, credits: 800, expiresAt: null };

it("returns 404 on every endpoint when the token is unset or empty", async (t) => {
  t.after(() => { process.env.WAKA_PLATFORM_API_TOKEN = token; });
  for (const disabled of [undefined, ""]) {
    if (disabled === undefined) delete process.env.WAKA_PLATFORM_API_TOKEN;
    else process.env.WAKA_PLATFORM_API_TOKEN = disabled;
    await expectError(await list(), 404, "not_found");
    await expectError(await organizationRoute(alpha), 404, "not_found");
    await expectError(await grantRoute(prefix), 404, "not_found");
    await expectError(await grantRoute(prefix, grantBody), 404, "not_found");
    await expectError(await revokeRoute(prefix), 404, "not_found");
  }
});

it("requires the bearer token on each endpoint regardless of the actor header", async () => {
  for (const auth of [null, "wrong-platform-api-test-token", "wrong-length"]) {
    await expectError(await list({}, auth), 401, "unauthorized");
    await expectError(await organizationRoute(alpha, auth), 401, "unauthorized");
    await expectError(await grantRoute(prefix, undefined, auth), 401, "unauthorized");
    await expectError(await grantRoute(prefix, grantBody, auth), 401, "unauthorized");
    await expectError(await revokeRoute(prefix, auth), 401, "unauthorized");
  }
});

it("negotiates a supported version only after checking platform access", async (t) => {
  function versionedList(version: string | undefined, auth: string | null = token) {
    const req = request("/organizations?limit=1", auth);
    if (version !== undefined) req.headers.set("waka-version", version);
    return listOrganizations(req);
  }
  for (const version of [undefined, "2026-12-10"]) {
    const response = await versionedList(version);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get(WAKA_VERSION_HEADER), version ?? LATEST_API_VERSION);
    assert.equal(response.headers.get("Vary"), WAKA_VERSION_HEADER);
    ListPlatformOrganizationsResponseSchema.parse(await response.json());
  }
  for (const requested of ["2020-01-01", "v1"]) {
    const response = await versionedList(requested);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get(WAKA_VERSION_HEADER), LATEST_API_VERSION);
    assert.equal(response.headers.get("Vary"), WAKA_VERSION_HEADER);
    assert.equal(response.headers.get("Cache-Control"), "no-store");
    assert.deepEqual(PlatformErrorSchema.parse(await response.json()), {
      error: "unsupported_api_version", requested, supported: [...API_VERSIONS], latest: LATEST_API_VERSION,
    });
    await expectError(await versionedList(requested, null), 401, "unauthorized");
  }
  t.after(() => { process.env.WAKA_PLATFORM_API_TOKEN = token; });
  delete process.env.WAKA_PLATFORM_API_TOKEN;
  await expectError(await versionedList("v1"), 404, "not_found");
});

it("lists newest first, breaks timestamp ties by id and paginates with an opaque cursor", async () => {
  const first = await list({ limit: "2", q: prefix });
  assert.equal(first.status, 200);
  assert.equal(first.headers.get("cache-control"), "no-store");
  const page = ListPlatformOrganizationsResponseSchema.parse(await first.json());
  assert.deepEqual(page.organizations.map((row) => row.id), [gamma, beta]);
  assert.deepEqual(PlatformOrganizationSummarySchema.parse(page.organizations[0]), {
    id: gamma, name: "Third " + prefix, slug: "third-" + prefix, createdAt: newest.toISOString(),
    memberCount: 0, plan: "free", subscriptionStatus: null, balanceCredits: 0, balanceMicros: "0",
  });
  assert.equal(page.organizations[1].plan, "team_50");
  assert.equal(page.organizations[1].subscriptionStatus, "active");
  assert.equal(page.organizations[1].memberCount, 1);
  assert.ok(page.nextCursor);
  const second = ListPlatformOrganizationsResponseSchema.parse(await (await list({ limit: "2", q: prefix, cursor: page.nextCursor })).json());
  assert.deepEqual(second.organizations.map((row) => row.id), [alpha]);
  assert.equal(second.nextCursor, null);

  const unfiltered = await (await list({ limit: "1" })).json();
  assert.equal(unfiltered.organizations[0].id, gamma);
  const invalid: Record<string, string>[] = [{ limit: "0" }, { limit: "101" }, { limit: "2.5" }, { cursor: "invalid" }, { extra: "x" }, { email: " " }];
  for (const params of invalid) {
    await expectError(await list(params), 400, "invalid_request");
  }
});

it("keeps the first occurrence of repeated list parameters", async () => {
  const response = await listOrganizations(request("/organizations?limit=1&limit=invalid"));
  assert.equal(response.status, 200);
  assert.equal(ListPlatformOrganizationsResponseSchema.parse(await response.json()).organizations.length, 1);
});

it("searches literal name and slug substrings case-insensitively and matches an exact id", async () => {
  for (const [q, ids] of [
    ["  NORTH sTaR  ", [alpha]], ["SOUTH-TEAM-" + prefix.toUpperCase(), [beta]],
    [gamma, [gamma]], [gamma.slice(0, -1) + "C", []], ["%", []],
  ] as const) {
    const response = await list({ q });
    assert.equal(response.status, 200);
    const { organizations } = ListPlatformOrganizationsResponseSchema.parse(await response.json());
    assert.deepEqual(organizations.map((row) => row.id), ids);
  }
  await expectError(await list({ q: " ".repeat(3) }), 400, "invalid_request");
  await expectError(await list({ q: "a".repeat(101) }), 400, "invalid_request");
});

it("matches email case-insensitively and returns all memberships and their roles", async () => {
  const response = await list({ email: email.toUpperCase(), limit: "1" });
  assert.equal(response.status, 200);
  const { organizations, nextCursor } = ListPlatformOrganizationsResponseSchema.parse(await response.json());
  assert.deepEqual(organizations.map((row) => PlatformMemberOrganizationSummarySchema.parse(row)).map(({ id, memberRole }) => [id, memberRole]), [
    [beta, "member"], [alpha, "owner"],
  ]);
  assert.equal(nextCursor, null);
  const legacy = await list({ email, limit: "unused", cursor: "unused" });
  assert.equal(legacy.status, 200);
  assert.deepEqual(ListPlatformOrganizationsResponseSchema.parse(await legacy.json()), { organizations, nextCursor });
  assert.deepEqual(await (await list({ email: email.slice(1) })).json(), { organizations: [], nextCursor: null });
  await expectError(await list({ q: prefix, email }), 400, "invalid_request");
});

it("returns members and the latest 50 grants across all sources with status, remaining credits, and live balance", async () => {
  await expectError(await organizationRoute("missing-" + prefix), 404, "organization_not_found");
  const manual = Array.from({ length: 47 }, (_, index) => ({
    id: prefix + "-history-" + index, organizationId: beta, source: "manual", amountMicros: BigInt(25_001),
    remainingMicros: BigInt(index === 46 ? 17_777 : index === 45 ? 7_777 : 0), createdAt: new Date(oldest.getTime() + index),
    expiresAt: index === 46 ? null : pastExpiry,
  }));
  const otherGrants = [
    { source: "starter", amountMicros: BigInt(16_000), remainingMicros: BigInt(16_000) },
    { source: "subscription", amountMicros: BigInt(30_000), remainingMicros: BigInt(11_111), expiresAt: new Date("2099-01-01T00:00:00Z"), stripeInvoiceId: prefix + "-plan" },
    { source: "top_up", amountMicros: BigInt(20_000), remainingMicros: BigInt(19_999), stripeInvoiceId: prefix + "-top-up" },
    { source: "auto_top_up", amountMicros: BigInt(20_000), remainingMicros: BigInt(0), stripeInvoiceId: prefix + "-auto" },
  ].map((grant, index) => ({
    ...grant, id: prefix + "-other-" + index, organizationId: beta, createdAt: new Date(newest.getTime() - index),
  }));
  await db.insert(tables.creditGrant).values([...manual, ...otherGrants]);
  const response = await organizationRoute(beta);
  assert.equal(response.status, 200);
  const { organization, members, recentGrants } = GetPlatformOrganizationResponseSchema.parse(await response.json());
  assert.equal(organization.balanceMicros, "64887");
  assert.equal(organization.balanceCredits, 6);
  assert.deepEqual(members, [{
    userId: prefix, email, name: "Test Customer", role: "member", joinedAt: newest.toISOString(),
  }]);
  assert.deepEqual(recentGrants.map((grant) => grant.id), [...otherGrants, ...manual.slice(1).reverse()].map(({ id }) => id));
  assert.deepEqual(recentGrants.slice(0, 7).map(({ source, status, remainingCredits }) => [source, status, remainingCredits]), [
    ["starter", "active", 1], ["subscription", "active", 1], ["top_up", "active", 1], ["auto_top_up", "spent", 0],
    ["manual", "active", 1], ["manual", "expired", 0], ["manual", "spent", 0],
  ]);
  assert.deepEqual(PlatformCreditGrantSchema.parse(recentGrants[4]), {
    id: manual[46]!.id, organizationId: beta, source: "manual", credits: 2, amountMicros: "25001",
    remainingMicros: "17777", remainingCredits: 1, expiresAt: null, createdAt: manual[46]!.createdAt.toISOString(), status: "active",
  });
  await expectError(await grantRoute(otherGrants[0]!.id), 404, "grant_not_found");
});

it("loads a full page and email memberships without per-team queries", async (t) => {
  const pageKey = randomUUID();
  const teams = Array.from({ length: 20 }, (_, index) => ({
    id: pageKey + "-" + index, name: pageKey, slug: pageKey + "-" + index, createdAt: oldest,
  }));
  await db.insert(tables.organization).values(teams);
  t.after(async () => { await db.delete(tables.organization).where(inArray(tables.organization.id, teams.map(row => row.id))); });
  const extraUser = prefix + "-extra";
  await db.insert(tables.user).values({ id: extraUser, name: "Extra", email: extraUser + "@example.test" });
  await db.insert(tables.member).values([prefix, extraUser].map(userId => ({
    id: randomUUID(), organizationId: teams[0].id, userId, role: "member", createdAt: oldest,
  })));
  await db.insert(tables.creditGrant).values([
    { organizationId: teams[0].id, source: "manual", amountMicros: BigInt(30_000), remainingMicros: BigInt(12_345) },
    { organizationId: teams[0].id, source: "manual", amountMicros: BigInt(30_000), remainingMicros: BigInt(30_000), expiresAt: pastExpiry },
    { organizationId: teams[1].id, source: "manual", amountMicros: BigInt(50_000), remainingMicros: BigInt(50_000) },
  ]);

  const queries = t.mock.method(db.$client, "query");
  const page = ListPlatformOrganizationsResponseSchema.parse(await (await list({ q: pageKey })).json());
  assert.equal(page.organizations.length, 20);
  assert.equal(queries.mock.callCount(), 2);
  const first = page.organizations.find(row => row.id === teams[0].id)!;
  assert.equal(first.memberCount, 2);
  assert.equal(first.balanceMicros, "12345");
  assert.equal(first.balanceCredits, 1);
  assert.equal(page.organizations.find(row => row.id === teams[1].id)?.balanceMicros, "50000");

  queries.mock.resetCalls();
  const byEmail = ListPlatformOrganizationsResponseSchema.parse(await (await list({ email })).json());
  assert.equal(queries.mock.callCount(), 2);
  assert.deepEqual(byEmail.organizations.find(row => row.id === first.id), { ...first, memberRole: "member" });
});

it("books a grant, returns the same row on retry, and rejects changes to its terms", async (t) => {
  const log = t.mock.method(console, "info", () => {});
  const grantId = randomUUID();
  const body = { ...grantBody, expiresAt: "2099-05-04T10:00:00+02:00" };
  const response = await grantRoute(grantId, body);
  assert.equal(response.status, 201);
  const { grant, created } = PutPlatformGrantResponseSchema.parse(await response.json());
  assert.equal(created, true);
  assert.deepEqual(grant, {
    id: grantId, organizationId: alpha, source: "manual", credits: 800, amountMicros: "8000000", remainingMicros: "8000000",
    remainingCredits: 800, expiresAt: "2099-05-04T08:00:00.000Z", createdAt: grant.createdAt, status: "active",
  });
  assert.equal(new Date(grant.createdAt).toISOString(), grant.createdAt);
  const retry = await grantRoute(grantId, { ...body, expiresAt: grant.expiresAt });
  assert.equal(retry.status, 200);
  assert.deepEqual(PutPlatformGrantResponseSchema.parse(await retry.json()), { grant, created: false });
  for (const changed of [{ credits: 801 }, { expiresAt: null }, { organizationId: beta }]) {
    await expectError(await grantRoute(grantId, { ...body, ...changed }), 409, "grant_conflict");
  }
  assert.equal(log.mock.callCount(), 5);
  assert.deepEqual(log.mock.calls.slice(0, 3).map(({ arguments: [line] }) => JSON.parse(String(line))), [
    { event: "platform.credit_grant.put", grantId, organizationId: alpha, status: 201, created: true, conflict: false, actor },
    { event: "platform.credit_grant.put", grantId, organizationId: alpha, status: 200, created: false, conflict: false, actor },
    { event: "platform.credit_grant.put", grantId, organizationId: alpha, status: 409, created: false, conflict: true, actor },
  ]);
  assert.deepEqual(GetPlatformGrantResponseSchema.parse(await (await grantRoute(grantId)).json()), { grant });
  await expectError(await grantRoute(randomUUID()), 404, "grant_not_found");
  assert.equal((await (await organizationRoute(alpha)).json()).organization.balanceCredits, 800);
});

it("rejects invalid grant ids, credits, request bodies, dates, and organizations", async () => {
  const grantId = randomUUID();
  for (const bad of ["short", "a".repeat(65), "A".repeat(20)]) {
    await expectError(await grantRoute(bad, grantBody), 400, "invalid_grant_id");
  }
  for (const changes of [
    { credits: 0 }, { credits: 1.5 }, { credits: "1" }, { credits: 1_000_001 }, { organizationId: "" },
    { expiresAt: "2000-01-01T00:00:00Z" }, { expiresAt: "2099-01-01T00:00:00" }, { expiresAt: "2099-02-30T00:00:00Z" },
    { expiresAt: undefined }, { unexpected: true },
  ]) {
    await expectError(await grantRoute(grantId, { ...grantBody, ...changes }), 400, "invalid_request");
  }
  const malformed = new Request(origin + "/credit-grants/" + grantId, {
    method: "PUT", headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" }, body: "{",
  });
  await expectError(await putGrant(malformed, { params: Promise.resolve({ grantId }) }), 400, "invalid_request");
  await expectError(await grantRoute(grantId, { ...grantBody, organizationId: randomUUID() }), 404, "organization_not_found");
});

it("books exactly one row when identical PUTs race", async () => {
  const grantId = randomUUID();
  const body = { ...grantBody, organizationId: gamma, credits: 1_000_000 };
  const responses = await Promise.all(Array.from({ length: 6 }, () => grantRoute(grantId, body)));
  const results = await Promise.all(responses.map(async (response) => ({ status: response.status, ...await response.json() })));
  assert.deepEqual(results.map(({ status }) => status).sort(), [200, 200, 200, 200, 200, 201]);
  const winner = results.find((result) => result.created);
  assert.equal(winner.status, 201);
  for (const result of results) assert.deepEqual(result.grant, winner.grant);
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, gamma)), 1);
});

it("revokes only the unspent remainder, preserves history, and logs one event per attempt", async (t) => {
  const log = t.mock.method(console, "info", () => {});
  const { id } = await db.insert(tables.creditGrant).values({
    organizationId: alpha, source: "manual", amountMicros: BigInt(30_000), remainingMicros: BigInt(23_777), expiresAt: newest,
  }).returning().then(([row]) => requireRow(row));
  const before = await (await organizationRoute(alpha)).json();
  const response = await revokeRoute(id);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const { grant, revoked, revokedMicros, revokedCredits } = RevokePlatformGrantResponseSchema.parse(await response.json());
  assert.equal(revoked, true);
  assert.equal(revokedMicros, "23777");
  assert.equal(revokedCredits, 2);
  const original = before.recentGrants.find((row: { id: string }) => row.id === id);
  assert.deepEqual(grant, { ...original, expiresAt: grant.expiresAt, status: "expired" });
  assert.ok(grant.expiresAt && Date.parse(grant.expiresAt) <= Date.now());

  const detail = await (await organizationRoute(alpha)).json();
  assert.equal(BigInt(before.organization.balanceMicros) - BigInt(detail.organization.balanceMicros), BigInt(23_777));
  assert.deepEqual(detail.recentGrants.find((row: { id: string }) => row.id === id), grant);
  assert.deepEqual(await (await grantRoute(id)).json(), { grant });

  const retry = await revokeRoute(id);
  assert.equal(retry.status, 200);
  assert.deepEqual(await retry.json(), { grant, revoked: false, revokedMicros: "0", revokedCredits: 0 });
  assert.deepEqual(log.mock.calls.map(({ arguments: [line] }) => JSON.parse(String(line))), [true, false].map((revoked) => ({
    event: "platform.credit_grant.revoke", grantId: id, organizationId: alpha, status: 200, revoked, actor,
  })));
});

it("leaves spent and expired manual grants unchanged on revoke", async () => {
  for (const [status, remainingMicros, expiresAt] of [["spent", BigInt(0), null], ["expired", BigInt(20_000), pastExpiry]] as const) {
    const original = await db.insert(tables.creditGrant).values({
      organizationId: alpha, source: "manual", amountMicros: BigInt(20_000), remainingMicros, expiresAt,
    }).returning().then(([row]) => requireRow(row));
    const response = await revokeRoute(original.id);
    assert.equal(response.status, 200);
    const { grant, ...result } = await response.json();
    assert.equal(grant.status, status);
    assert.deepEqual(result, { revoked: false, revokedMicros: "0", revokedCredits: 0 });
    assert.deepEqual(await db.query.creditGrant.findFirst({ where: { id: original.id } }).then(requireRow), original);
  }
});

it("rejects revocation for starter or missing grants, or a body other than an empty JSON object", async () => {
  const grant = await db.insert(tables.creditGrant).values({
    organizationId: gamma, source: "starter", amountMicros: BigInt(20_000), remainingMicros: BigInt(20_000),
  }).returning().then(([row]) => requireRow(row));
  await expectError(await revokeRoute(grant.id), 409, "grant_not_revocable");
  assert.deepEqual(await db.query.creditGrant.findFirst({ where: { id: grant.id } }).then(requireRow), grant);
  await expectError(await revokeRoute("unknown"), 404, "grant_not_found");
  for (const body of [[], null, { credits: 1 }, { unexpected: true }]) {
    await expectError(await revokeRoute(grant.id, token, body), 400, "invalid_request");
  }
});

it("revokes a manual grant only once under concurrent requests", async () => {
  const { id } = await db.insert(tables.creditGrant).values({
    organizationId: gamma, source: "manual", amountMicros: BigInt(30_000), remainingMicros: BigInt(17_777),
  }).returning().then(([row]) => requireRow(row));
  const results = await Promise.all(Array.from({ length: 6 }, async () => {
    const response = await revokeRoute(id);
    assert.equal(response.status, 200);
    return response.json();
  }));
  const winners = results.filter(({ revoked }) => revoked);
  assert.equal(winners.length, 1);
  assert.equal(winners[0].revokedMicros, "17777");
  assert.equal(winners[0].revokedCredits, 1);
  for (const result of results.filter(({ revoked }) => !revoked)) {
    assert.deepEqual(result, { grant: winners[0].grant, revoked: false, revokedMicros: "0", revokedCredits: 0 });
  }
});

it("revokes one-time and automatic top-ups once while preserving legacy version contract and protecting subscription credits", async () => {
  for (const source of ["top_up", "auto_top_up", "subscription"] as const) {
    const { id } = await db.insert(tables.creditGrant).values({
      organizationId: gamma, source, stripeInvoiceId: randomUUID(), amountMicros: BigInt(100), remainingMicros: BigInt(75),
      expiresAt: source === "subscription" ? newest : null,
    }).returning().then(([row]) => requireRow(row));
    if (source === "subscription") {
      await expectError(await revokeRoute(id), 409, "grant_not_revocable");
    } else {
      for (const expected of ["75", "0"]) {
        const req = request(`/credit-grants/${id}/revoke`, token, {}, "POST");
        req.headers.set(WAKA_VERSION_HEADER, "2026-12-10");
        const res = await revokeGrant(req, { params: Promise.resolve({ grantId: id }) });
        assert.equal(res.status, 200);
        assert.equal(res.headers.get(WAKA_VERSION_HEADER), "2026-12-10");
        const { revokedMicros, grant, revoked } = RevokePlatformGrantResponseSchema.parse(await res.json());
        assert.equal(revoked, expected !== "0");
        assert.equal(revokedMicros, expected);
        assert.equal(grant.source, source);
        assert.equal(grant.remainingMicros, "0");
        assert.equal(grant.status, "spent");
        assert.ok(grant.expiresAt);
      }
    }
  }
});

const trialDuration = 30 * 86_400_000;
const trialId = () => "trial-v1-" + randomUUID();

async function trialFixture(t: TestContext, catalog: "available" | "missing" | "offline" = "available") {
  resetStripeForTests();
  const prices = t.mock.method(getStripeConnection()!.stripe.prices, "list", async function* ({ type }: Stripe.PriceListParams) {
    assert.equal(type, "recurring");
    if (catalog === "offline") throw new Error("Stripe unavailable");
    const monthly = { active: true, type, recurring: { interval: "month", interval_count: 1, usage_type: "licensed" } };
    yield {
      ...monthly, id: "price_local", lookup_key: "waka_plan_local", currency: "brl",
      unit_amount: 1000, metadata: { waka_value_usd: "10" },
    };
    if (catalog === "missing") return;
    yield {
      ...monthly, id: "price_large", lookup_key: "waka_plan_large", currency: "usd",
      unit_amount: 8000, metadata: { waka_value_usd: "100" },
    };
    yield {
      ...monthly, id: "price_basic", lookup_key: "waka_plan_basic", currency: "usd",
      unit_amount: 2000, metadata: { waka_value_usd: "25" },
    };
  });
  const organizationId = randomUUID();
  await db.insert(tables.organization).values({ id: organizationId, name: "Trial team", slug: organizationId });
  t.after(async () => {
    resetStripeForTests();
    await db.delete(tables.organization).where(eq(tables.organization.id, organizationId));
  });
  const body = { organizationId, credits: 2500, expiresAt: new Date(Date.now() + trialDuration).toISOString() };
  return { organizationId, body, prices };
}

async function trialStatus(id: string) {
  const response = await organizationRoute(id, token, true);
  assert.equal(response.status, 200);
  const { organization, teamTrial } = GetPlatformOrganizationResponseSchema.parse(await response.json());
  assert.equal(organization.id, id);
  assert.ok(teamTrial);
  return teamTrial;
}

it("quotes the lowest USD plan's included credits only on authorized trial requests and validates the quote and expiry", async (t) => {
  const { organizationId, body, prices } = await trialFixture(t);
  const regular = await organizationRoute(organizationId);
  assert.equal(regular.status, 200);
  assert.equal("teamTrial" in await regular.json(), false);
  await expectError(await organizationRoute(organizationId, null, true), 401, "unauthorized");
  await expectError(await grantRoute(trialId(), body, null), 401, "unauthorized");
  assert.equal(prices.mock.callCount(), 0);
  assert.deepEqual(await trialStatus(organizationId), { offerCredits: 2500, current: null });
  assert.deepEqual(await trialStatus(beta), { offerCredits: null, current: null });
  await expectError(await grantRoute(trialId(), { ...body, organizationId: beta }), 409, "trial_paid");
  await expectError(await grantRoute(trialId(), { ...body, credits: 2000 }), 409, "trial_offer_changed");
  for (const expiresAt of [null, "invalid", pastExpiry.toISOString(), new Date(Date.now() + trialDuration + 120_000).toISOString()]) {
    await expectError(await grantRoute(trialId(), { ...body, expiresAt }), 400, "invalid_request");
  }
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, organizationId)), 0);
});

it("issues a manual Team trial once, replays its terms, and revokes only the unspent credits", async (t) => {
  const { organizationId, body } = await trialFixture(t);
  const id = trialId();
  const product = captureProductEvents(t);
  const first = await grantRoute(id, body);
  assert.equal(first.status, 201);
  const { grant, created } = PutPlatformGrantResponseSchema.parse(await first.json());
  assert.equal(created, true);
  assert.equal(grant.id, id);
  assert.equal(grant.source, "manual");
  assert.equal(grant.amountMicros, "25000000");
  const retry = await grantRoute(id, body);
  assert.equal(retry.status, 200);
  assert.deepEqual(PutPlatformGrantResponseSchema.parse(await retry.json()), { created: false, grant });
  await expectError(await grantRoute(id, { ...body, credits: 2000 }), 409, "grant_conflict");
  await db.update(tables.creditGrant).set({ remainingMicros: BigInt(1_250_000) }).where(eq(tables.creditGrant.id, id));
  assert.deepEqual(await trialStatus(organizationId), {
    offerCredits: null, current: { id, credits: 2500, remainingCredits: 125, expiresAt: body.expiresAt },
  });
  const response = await revokeRoute(id);
  assert.equal(response.status, 200);
  const revoked = RevokePlatformGrantResponseSchema.parse(await response.json());
  assert.equal(revoked.revoked, true);
  assert.equal(revoked.revokedCredits, 125);
  const transitions = [await product.next(), await product.next()];
  assert.ok(transitions.every(e => e.event === "waka_trial_state_changed" && e.properties.org_id === organizationId));
  assert.deepEqual(transitions.map(e => e.properties.to_state).sort(), ["active", "revoked"]);
  await product.none();
  assert.deepEqual(await trialStatus(organizationId), { offerCredits: 2500, current: null });
});

it("serializes competing trial IDs and keeps a spent trial active until its deadline", async (t) => {
  const { organizationId, body } = await trialFixture(t);
  const results = await Promise.all([grantRoute(trialId(), body), grantRoute(trialId(), body)]);
  assert.deepEqual(results.map((r) => r.status).sort(), [201, 409]);
  await expectError(results.find((r) => r.status === 409)!, 409, "trial_active");
  const { grant } = PutPlatformGrantResponseSchema.parse(await results.find((r) => r.status === 201)!.json());
  assert.equal(await db.$count(tables.creditGrant, eq(tables.creditGrant.organizationId, organizationId)), 1);
  const winner = eq(tables.creditGrant.id, grant.id);
  await db.update(tables.creditGrant).set({ remainingMicros: BigInt(0) }).where(winner);
  assert.deepEqual(await trialStatus(organizationId), {
    offerCredits: null, current: { id: grant.id, credits: 2500, remainingCredits: 0, expiresAt: body.expiresAt },
  });
  await expectError(await grantRoute(trialId(), body), 409, "trial_active");
  await db.update(tables.creditGrant).set({ expiresAt: pastExpiry }).where(winner);
  assert.deepEqual(await trialStatus(organizationId), { offerCredits: 2500, current: null });
  assert.equal((await grantRoute(trialId(), body)).status, 201);
  await db.insert(tables.subscription).values({
    id: randomUUID(), referenceId: organizationId, plan: "team_50", status: "active", stripeSubscriptionId: "sub_" + randomUUID(),
  });
  await expectError(await grantRoute(trialId(), body), 409, "trial_paid");
});

for (const catalog of ["missing", "offline"] as const) {
  it(`blocks new trials when the USD catalog is ${catalog} but still accepts ordinary grants`, async (t) => {
    const { organizationId, body } = await trialFixture(t, catalog);
    assert.deepEqual(await trialStatus(organizationId), { offerCredits: null, current: null });
    const id = trialId();
    await expectError(await grantRoute(id, body), 409, "trial_offer_changed");
    await expectError(await grantRoute(id), 404, "grant_not_found");
    assert.equal((await grantRoute(randomUUID(), { ...grantBody, organizationId })).status, 201);
  });
}
