import { db, tables } from "@waka/db";
import { eq, inArray, or } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, afterEach, before, describe, it } from "node:test";
import { resolveMeContext } from "../api/me-context";
import { requireOrgAdmin, requireOrgMember } from "../api/org-context";
import type { MeContextBody } from "../contracts/me";
import { setActiveOrgResolverForTests, setSessionResolverForTests } from "./session-user";

const env = process.env as Record<string, string | undefined>;
const orgA = randomUUID();
const alice = randomUUID();
const mallory = randomUUID();
const bob = randomUUID();
const cara = randomUUID();
const userIds: string[] = [alice, mallory, bob, cara];
const orgIds: string[] = [orgA];
const saved = {
  node: env.NODE_ENV,
  flag: env.WAKA_DEV_HEADER_AUTH,
};

function forged(userId: string) {
  return new Request("http://localhost/api/orgs/x/home", { headers: { "x-waka-user-id": userId } });
}

before(async () => {
  for (const id of [alice, mallory, bob, cara]) {
    await db.insert(tables.user).values({ id, name: id.slice(0, 8), email: `${id}@example.com` });
  }
  await db.insert(tables.organization).values({ id: orgA, name: "AliceCo", slug: `alice-${orgA.slice(0, 8)}` });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: alice, role: "admin" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: bob, role: "member" });
  await db.insert(tables.member).values({ id: randomUUID(), organizationId: orgA, userId: cara, role: "admin" });
});

afterEach(() => {
  setSessionResolverForTests();
  setActiveOrgResolverForTests();
  env.NODE_ENV = saved.node;
  if (saved.flag === undefined) delete env.WAKA_DEV_HEADER_AUTH;
  else env.WAKA_DEV_HEADER_AUTH = saved.flag;
});

after(async () => {
  await db.delete(tables.connection).where(inArray(tables.connection.organizationId, orgIds));
  await db.delete(tables.member).where(or(inArray(tables.member.organizationId, orgIds), inArray(tables.member.userId, userIds)));
  await db.delete(tables.organization).where(inArray(tables.organization.id, orgIds));
  await db.delete(tables.user).where(inArray(tables.user.id, userIds));
  await db.$client.end();
});

describe("org API session auth", () => {
  it("forged x-waka-user-id without session => 401 (flag off)", async () => {
    delete env.WAKA_DEV_HEADER_AUTH;
    setSessionResolverForTests(async () => null);
    const res = await requireOrgMember(forged(alice), orgA);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 401);
  });

  it("forged header => 401 in production even with WAKA_DEV_HEADER_AUTH=1", async () => {
    env.NODE_ENV = "production";
    env.WAKA_DEV_HEADER_AUTH = "1";
    setSessionResolverForTests(async () => null);
    const res = await requireOrgMember(forged(alice), orgA);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 401);
    const me = await resolveMeContext(forged(alice));
    assert.equal(me.status, 401);
  });

  it("session user wins over a forged header", async () => {
    delete env.WAKA_DEV_HEADER_AUTH;
    setSessionResolverForTests(async () => mallory);
    const res = await requireOrgMember(forged(alice), orgA);
    assert.equal(res.ok, false);
    if (!res.ok) assert.equal(res.status, 404);
  });

  it("session member is allowed", async () => {
    setSessionResolverForTests(async () => alice);
    const res = await requireOrgMember(new Request("http://localhost/x"), orgA);
    assert.equal(res.ok, true);
    if (res.ok) assert.equal(res.actor.userId, alice);
    const me = await resolveMeContext(new Request("http://localhost/x"));
    assert.deepEqual(me, {
      status: 200,
      body: {
        userId: alice,
        orgId: orgA,
        role: "admin",
        organizations: [{ id: orgA, name: "AliceCo", role: "admin", logo: null, timeZone: null }],
        // The test database already holds teams and WAKA_MULTI_TEAM is unset.
        canCreateTeam: false,
      },
    });
  });

  it("names the user only to the app, which asks: tabs opened before this field reject an answer with it", async () => {
    await db.update(tables.user).set({ image: "data:image/webp;base64,UklGRg==" }).where(eq(tables.user.id, mallory));
    // The picture is an address, never the stored bytes.
    for (const [id, picture] of [[alice, /^null$/], [mallory, new RegExp(`^/api/members/${mallory}/photo\\?v=[a-f0-9]{64}$`)]] as const) {
      setSessionResolverForTests(async () => id);
      const context = async (query: string) => (await resolveMeContext(new Request(`http://localhost/api/me/context${query}`))).body as MeContextBody;
      const { user, ...rest } = await context("?user");
      assert.equal(user?.name, id.slice(0, 8));
      assert.match(String(user?.image), picture);
      assert.deepEqual(await context(""), rest);
      assert.deepEqual(await context("?goals=1&activity=1"), { ...rest, ...(rest.orgId && { goals: true }) }, "what the web pages ask for");
      assert.deepEqual(Object.keys(rest), ["userId", "orgId", "role", "organizations", "canCreateTeam"]);
    }
  });

  it("dev header auth works only outside production with the flag", async () => {
    env.NODE_ENV = "test";
    env.WAKA_DEV_HEADER_AUTH = "1";
    setSessionResolverForTests(async () => null);
    const res = await requireOrgMember(forged(alice), orgA);
    assert.equal(res.ok, true);
  });
});

describe("org admin role and active organization", () => {
  function contextOf(result: Awaited<ReturnType<typeof resolveMeContext>>) {
    assert.equal(result.status, 200);
    if ("error" in result.body) assert.fail(result.body.error);
    return result.body;
  }

  it("plain member is 403 forbidden_role; admin passes", async () => {
    setSessionResolverForTests(async () => bob);
    const member = await requireOrgAdmin(new Request("http://localhost/x"), orgA);
    assert.equal(member.ok, false);
    if (!member.ok) {
      assert.equal(member.status, 403);
      assert.equal(member.error, "forbidden_role");
    }

    setSessionResolverForTests(async () => alice);
    const owner = await requireOrgAdmin(new Request("http://localhost/x"), orgA);
    assert.equal(owner.ok, true);

    setSessionResolverForTests(async () => cara);
    const admin = await requireOrgAdmin(new Request("http://localhost/x"), orgA);
    assert.equal(admin.ok, true);

    setSessionResolverForTests(async () => mallory);
    const outsider = await requireOrgAdmin(new Request("http://localhost/x"), orgA);
    assert.equal(outsider.ok, false);
    if (!outsider.ok) assert.equal(outsider.status, 404);
  });

  it("has no legacy connection registration route, so /api/orgs/{orgId}/connections is a 404", () => {
    // Connectors use /connectors/{service}. The old named registration and private connection routes were removed.
    assert.equal(existsSync(join(process.cwd(), "app/api/orgs/[orgId]/connections")), false);
    assert.equal(existsSync(join(process.cwd(), "app/api/orgs/[orgId]/connectors")), true);
  });

  it("uses activeOrganizationId when the user is a member, otherwise the earliest membership", async t => {
    const early = randomUUID();
    const late = randomUUID();
    const multi = randomUUID();
    orgIds.push(early, late);
    userIds.push(multi);
    await db.insert(tables.user).values({ id: multi, name: "Multi", email: `${multi}@example.com` });
    await db.insert(tables.organization).values({ id: early, name: "Early Org", slug: `early-${early.slice(0, 8)}` });
    await db.insert(tables.organization).values({ id: late, name: "Late Org", slug: `late-${late.slice(0, 8)}` });
    await db.insert(tables.member).values({
        id: randomUUID(),
        organizationId: early,
        userId: multi,
        role: "member",
        createdAt: new Date("2020-01-01T00:00:00.000Z"),
      });
    await db.insert(tables.member).values({
        id: randomUUID(),
        organizationId: late,
        userId: multi,
        role: "admin",
        createdAt: new Date("2021-01-01T00:00:00.000Z"),
      });

    setSessionResolverForTests(async () => multi);
    setActiveOrgResolverForTests(async () => late);
    t.mock.property(process, "env", { ...process.env, FLAGS: "", WAKA_FLAG_UNIFIED_GOALS: "", WAKA_FLAG_PLUGIN_PREVIEW: "" });
    const workbench = async () => contextOf(await resolveMeContext(new Request("http://localhost/api/me/context?unifiedGoals=1&pluginPreview=1")));
    assert.equal((await workbench()).unifiedGoals, undefined, "off by default");
    assert.equal((await workbench()).pluginPreview, undefined);
    process.env.WAKA_FLAG_PLUGIN_PREVIEW = late;
    assert.equal((await workbench()).pluginPreview, true);
    process.env.WAKA_FLAG_UNIFIED_GOALS = late;
    assert.equal((await workbench()).unifiedGoals, true);
    const active = contextOf(await resolveMeContext(new Request("http://localhost/api/me/context")));
    assert.equal("unifiedGoals" in active, false, "older clients do not request the field");
    assert.equal("pluginPreview" in active, false, "older clients do not request the directory label");
    assert.equal(active.orgId, late);
    assert.equal(active.role, "admin");
    assert.deepEqual(
      active.organizations.map((org) => org.id),
      [early, late],
    );

    setActiveOrgResolverForTests(async () => "not-a-member");
    assert.equal((await workbench()).unifiedGoals, undefined, "the fallback team is outside the rollout");
    assert.equal((await workbench()).pluginPreview, undefined, "a team switch drops the directory label");
    const fallback = contextOf(await resolveMeContext(new Request("http://localhost/api/me/context")));
    assert.equal(fallback.orgId, early);
    assert.equal(fallback.role, "member");

    setActiveOrgResolverForTests(async () => null);
    const earliest = contextOf(await resolveMeContext(new Request("http://localhost/api/me/context")));
    assert.equal(earliest.orgId, early);
    assert.equal(earliest.role, "member");
  });
});
