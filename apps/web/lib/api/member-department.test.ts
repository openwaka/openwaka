import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { db, requireRow, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";

import { GET, PATCH } from "../../app/api/orgs/[orgId]/member-department/route";
import { GET as listMembers } from "../../app/api/orgs/[orgId]/members/route";
import { PATCH as confirm } from "../../app/api/orgs/[orgId]/members/[memberId]/department/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { confirmMemberDepartment, saveMemberDepartment } from "./member-department";
import { listOrgMembers } from "./team-api";

after(() => db.$client.end());

test("department is a nullable self-service membership setting that only admins see and confirm", async t => {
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
  /** A named department of a member waits until an admin confirms it. */
  const own = (department: string | null) => ({ department, departmentWaiting: department !== null && department !== "other" });
  assert.deepEqual(await read(), own(null));
  const events = captureProductEvents(t);
  for (const body of [{}, { department: "" }, { department: "Sales" }, { department: "unknown" }, { department: 1 }, { department: false }, { department: ["sales"] }, { department: "sales", userId: peer }]) {
    assert.equal((await request(body)).status, 400, JSON.stringify(body));
  }
  for (const body of [undefined, { department: "sales" }]) {
    assert.equal((await request(body, org, "")).status, 401);
    assert.equal((await request(body, unrelated)).status, 404);
  }
  await events.none();
  for (const department of ["sales", "engineering", "engineering", "other", null]) {
    const saved = await request({ department });
    assert.deepEqual([saved.status, await saved.json()], [200, own(department)]);
    assert.deepEqual(await read(), own(department));
    const event = await events.next();
    assert.equal(event.distinct_id, user.id);
    assert.deepEqual(ownProperties(event), { product: "waka", source: "web", org_id: org, scope: "member", setting_class: "department", action: department === null ? "remove" : "set" });
  }
  assert.equal((await request({ department: "finance" }, other)).status, 200);
  assert.equal((await events.next()).properties.org_id, other);
  assert.deepEqual(await read(), own(null));
  assert.deepEqual(await read(other), own("finance"));

  // The confirmation is counted for the admin who gives or withdraws it, without the member or the department.
  const saved = () => db.query.member.findFirst({ where: { organizationId: org, userId: user.id } }).then(requireRow);
  const { id: memberId } = await saved();
  const role = (value: string, userId = user.id) => db.update(tables.member).set({ role: value }).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, userId)));
  const answer = async (body: unknown, id = memberId) => {
    const response = await confirm(new Request("http://localhost:3000", { method: "PATCH", headers: { cookie }, body: JSON.stringify(body) }), { params: Promise.resolve({ orgId: org, memberId: id }) });
    return [response.status, await response.json()];
  };
  assert.equal((await request({ department: "sales" })).status, 200);
  await events.next();
  assert.deepEqual(await answer({ department: "sales", confirmed: true }), [403, { error: "forbidden_role" }]);
  await role("admin");
  assert.deepEqual([await read(), (await saved()).confirmedDepartment], [own("sales"), null], "becoming an admin confirms nothing");
  assert.deepEqual(await answer({ department: "engineering", confirmed: true }), [409, { error: "conflict" }]);
  assert.deepEqual(await answer({ department: "sales", confirmed: true }, "someone-else"), [404, { error: "not_found" }]);
  await events.none();
  for (const confirmed of [true, false]) {
    assert.deepEqual(await answer({ department: "sales", confirmed }), [200, { department: "sales", departmentWaiting: !confirmed }]);
    const event = await events.next();
    assert.equal(event.distinct_id, user.id);
    assert.deepEqual(ownProperties(event), { product: "waka", source: "web", org_id: org, scope: "member", setting_class: "departmentConfirmation", action: confirmed ? "set" : "remove" });
  }
  // An admin's own choice needs nobody else.
  assert.deepEqual(await (await request({ department: "finance" })).json(), { department: "finance", departmentWaiting: false });
  await events.next();
  await role("member");
  // Code that does not know the confirmation leaves it behind. It counts for nothing then.
  await db.update(tables.member).set({ department: "sales" }).where(eq(tables.member.id, memberId));
  assert.deepEqual([await read(), (await saved()).confirmedDepartment], [own("sales"), "finance"]);
  await request({ department: "finance" });
  await events.next();
  assert.deepEqual([await read(), (await saved()).confirmedDepartment], [own("finance"), null]);
  delete process.env.POSTHOG_KEY;
  // A change at the same moment as a confirmation of the earlier department is never confirmed by it.
  await role("admin", peer);
  const actingAdmin = { organizationId: org, userId: peer, role: "admin" };
  await Promise.all([request({ department: "marketing" }), confirmMemberDepartment(actingAdmin, memberId, { department: "finance", confirmed: true })]);
  assert.deepEqual(await read(), own("marketing"));
  await role("member", peer);
  assert.deepEqual(await confirmMemberDepartment({ ...actingAdmin, role: "member" }, memberId, { department: "marketing", confirmed: true }), { ok: false, status: 403, error: "forbidden_role" });
  assert.equal((await request({ department: "marketing" })).status, 200);
  await events.none();
  const actor = { organizationId: org, userId: user.id };
  const listed = await listOrgMembers({ organizationId: org, userId: peer });
  assert.doesNotMatch(JSON.stringify(listed), /department|marketing/i);
  const members = async () => (await listMembers(new Request("http://localhost:3000", { headers: { cookie } }), { params: Promise.resolve({ orgId: org }) })).json();
  assert.doesNotMatch(JSON.stringify(await members()), /department|marketing/i, "a member's list has none, not even their own");
  await role("admin");
  assert.deepEqual((await members()).members.map((row: { userId: string; department: string | null; departmentWaiting: boolean }) => [row.userId, row.department, row.departmentWaiting]).sort(),
    [[user.id, "marketing", true], [peer, null, false]].sort());
  for (const path of ["get-session", `organization/list-members?organizationId=${org}`, `organization/get-full-organization?organizationId=${org}`]) {
    const response = await auth.handler(new Request(`http://localhost:3000/api/auth/${path}`, { headers: { cookie } }));
    assert.equal(response.status, 200, path);
    assert.doesNotMatch(await response.text(), /department|marketing/i, path);
  }
  // Admins confirm a department and choose nobody else's.
  assert.equal((await request({ department: "sales", userId: peer })).status, 400);
  assert.equal((await db.query.member.findFirst({ where: { organizationId: org, userId: peer } }))!.department, null);
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, org), eq(tables.member.userId, user.id)));
  assert.equal((await request()).status, 404);
  assert.equal((await request({ department: null })).status, 404);
  assert.deepEqual(await saveMemberDepartment(actor, { department: "sales" }), { ok: false, status: 404, error: "not_found" });
  await makeTestMember(org, user.id);
  assert.deepEqual(await read(), own(null), "a new membership does not recover the deleted department");
  assert.deepEqual(await read(other), own("finance"));
});
