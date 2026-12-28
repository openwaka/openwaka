import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";

import { GET, PATCH } from "../../app/api/orgs/[orgId]/member-department/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { saveMemberDepartment } from "./member-department";
import { listOrgMembers } from "./team-api";

after(() => db.$client.end());

test("department is a private, nullable self-service membership setting", async t => {
  t.mock.property(process, "env", { ...process.env, BETTER_AUTH_SECRET: "department-local-test-secret-32-characters",
    BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "", WAKA_DEV_HEADER_AUTH: "0", WAKA_BILLING: "0" });
  resetAuthForTests();
  const auth = await getAuth();
  const signed = await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ name: "Member", email: `${randomUUID()}@example.test`, password: "local-department-test-password" }),
  }));
  assert.equal(signed.status, 200, await signed.clone().text());
  const { user } = await signed.json();
  const cookie = signed.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const org = await makeTestOrg(), other = await makeTestOrg(), unrelated = await makeTestOrg(), peer = await makeTestUser();
  await makeTestMember(org, user.id);
  await makeTestMember(other, user.id);
  await makeTestMember(org, peer);
  t.after(async () => { await dropTestOrgs([org, other, unrelated]); await dropTestUsers([user.id, peer]); resetAuthForTests(); });
  const request = (body?: unknown, orgId = org, cookies = cookie) => (body === undefined ? GET : PATCH)(
    new Request("http://localhost:3000", { headers: { cookie: cookies }, ...(body !== undefined && { method: "PATCH", body: JSON.stringify(body) }) }),
    { params: Promise.resolve({ orgId }) },
  );
  const read = async (orgId = org) => (await request(undefined, orgId)).json();
  assert.deepEqual(await read(), { department: null });
  const events = captureProductEvents(t);
  for (const body of [{}, { department: "" }, { department: "Sales" }, { department: "unknown" }, { department: 1 }, { department: false }, { department: ["sales"] }, { department: "sales", userId: peer }]) {
    assert.equal((await request(body)).status, 400, JSON.stringify(body));
  }
  for (const body of [undefined, { department: "sales" }]) {
    assert.equal((await request(body, org, "")).status, 401);
    assert.equal((await request(body, unrelated)).status, 404);
  }
  await events.none();
  for (const department of ["sales", "engineering", "engineering", null]) {
    assert.equal((await request({ department })).status, 200);
    assert.deepEqual(await read(), { department });
    const event = await events.next();
    assert.equal(event.distinct_id, user.id);
    assert.deepEqual(ownProperties(event), { product: "waka", source: "web", org_id: org, scope: "member", setting_class: "department", action: department === null ? "remove" : "set" });
  }
  assert.equal((await request({ department: "finance" }, other)).status, 200);
  assert.equal((await events.next()).properties.org_id, other);
  assert.deepEqual(await read(), { department: null });
  assert.deepEqual(await read(other), { department: "finance" });
  delete process.env.POSTHOG_KEY;
  assert.equal((await request({ department: "marketing" })).status, 200);
  await events.none();
  const actor = { organizationId: org, userId: user.id };
  const listed = await listOrgMembers({ organizationId: org, userId: peer });
  assert.doesNotMatch(JSON.stringify(listed), /department|marketing/);
  for (const path of ["get-session", `organization/list-members?organizationId=${org}`, `organization/get-full-organization?organizationId=${org}`]) {
    const response = await auth.handler(new Request(`http://localhost:3000/api/auth/${path}`, { headers: { cookie } }));
    assert.equal(response.status, 200, path);
    assert.doesNotMatch(await response.text(), /department|marketing/, path);
  }
  // Admins have the same self-only write boundary.
  await db.update(tables.member).set({ role: "admin" }).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, user.id)));
  assert.equal((await request({ department: "sales", userId: peer })).status, 400);
  assert.equal((await db.query.member.findFirst({ where: { organizationId: org, userId: peer } }))!.department, null);
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, user.id)));
  assert.equal((await request()).status, 404);
  assert.equal((await request({ department: null })).status, 404);
  assert.deepEqual(await saveMemberDepartment(actor, { department: "sales" }), { ok: false, status: 404, error: "not_found" });
  await makeTestMember(org, user.id);
  assert.deepEqual(await read(), { department: null }, "a new membership does not recover the deleted department");
  assert.deepEqual(await read(other), { department: "finance" });
});
