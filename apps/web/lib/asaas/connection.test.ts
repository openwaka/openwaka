import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, deleteCustomApi, lockCustomApi, readyCustomApis, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import * as route from "../../app/api/orgs/[orgId]/asaas/route";
import * as list from "../../app/api/orgs/[orgId]/custom-apis/route";
import * as detail from "../../app/api/orgs/[orgId]/custom-apis/[id]/route";
import * as policies from "../../app/api/orgs/[orgId]/custom-apis/[id]/tools/route";
import * as integrations from "../../app/api/orgs/[orgId]/integrations/route";
import { captureProductEvents } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { beginAttempt, clearAttempt, earlierAttempt, finishAttempt } from "./attempts";
import { FAKE_KEY, fakeAsaas } from "./asaas-fixture";
import { asaasConnection, openAsaas, setAsaasLimit } from "./connection";

after(() => db.$client.end());
const params = <T>(value: T) => ({ params: Promise.resolve(value) });
const request = (method = "GET", body?: unknown) => new Request("http://localhost", { method, ...(body !== undefined && { body: JSON.stringify(body) }) });

async function fixture(t: TestContext) {
  const [admin, member] = [await makeTestUser(), await makeTestUser()];
  const orgId = await makeTestOrg();
  await makeTestMember(orgId, admin);
  await makeTestMember(orgId, member);
  await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.userId, admin));
  let actor = admin;
  setSessionResolverForTests(async () => actor);
  process.env.WAKA_FLAG_ASAAS_PIX = orgId;
  const fake = await fakeAsaas();
  t.after(async () => {
    await fake.close();
    delete process.env.WAKA_FLAG_ASAAS_PIX;
    setSessionResolverForTests();
    await dropTestOrgs([orgId]);
    await dropTestUsers([admin, member]);
  });
  const call = async (method: "GET" | "PUT" | "PATCH" | "DELETE", body?: unknown) => {
    const response = await route[method](request(method, body), params({ orgId }));
    return { status: response.status, body: await response.json() };
  };
  return { orgId, admin, fake, call, as: (who: "admin" | "member") => { actor = who === "admin" ? admin : member; } };
}
const body = { environment: "sandbox", key: FAKE_KEY, maxCharge: "500.00" };

test("an admin connects, limits and disconnects Asaas, and the key is never returned or stored in the clear", async t => {
  const { orgId, call, as, fake } = await fixture(t);
  const events = captureProductEvents(t);
  as("member");
  for (const method of ["PUT", "PATCH", "DELETE"] as const) assert.equal((await call(method, body)).status, 403);
  as("admin");
  assert.deepEqual((await call("GET")).body, { offered: true, canManage: true, connection: null });
  const saved = await call("PUT", body);
  assert.deepEqual(saved, { status: 200, body: { connection: { environment: "sandbox", account: "Loja Teste Ltda", maxCharge: "500.00", defaultMax: false } } });
  const sent = [await events.next(), await events.next()];
  assert.deepEqual(sent.map(({ event }) => event).sort(), ["waka_connection_started", "waka_connector_connected"]);
  assert.deepEqual([...new Set(fake.requests.map(item => item.method))], ["GET"]);
  as("member");
  assert.deepEqual((await call("GET")).body, { offered: true, canManage: false, connection: saved.body.connection });
  as("admin");

  const [row] = await db.query.customApi.findMany({ where: { organizationId: orgId } });
  assert.equal(row.enabled, false);
  assert.doesNotMatch(JSON.stringify([row, saved, sent]), /fake-key/);
  assert.equal((await openAsaas(orgId))!.access.key, FAKE_KEY);

  const before = (await asaasConnection(orgId))!.version;
  await new Promise(resolve => setTimeout(resolve, 5));
  const cleared = (await call("PATCH", { maxCharge: null })).body.connection;
  assert.deepEqual([cleared.maxCharge, cleared.defaultMax], ["5000.00", true], "without a limit of its own a team has the default");
  assert.notEqual((await asaasConnection(orgId))!.version, before);
  assert.equal((await setAsaasLimit(orgId, 1990))!.maxCents, 1990);
  const raised = (await call("PATCH", { maxCharge: "20000.00" })).body.connection;
  assert.deepEqual([raised.maxCharge, raised.defaultMax], ["20000.00", false]);
  const replaced = (await call("PUT", { ...body, maxCharge: null })).body.connection;
  assert.deepEqual([replaced.maxCharge, replaced.defaultMax], ["5000.00", true]);
  for (const maxCharge of ["0", "1,50", 5, undefined]) assert.equal((await call("PATCH", { maxCharge })).status, 400);

  delete process.env.WAKA_FLAG_ASAAS_PIX;
  assert.equal((await call("GET")).body.offered, false);
  assert.equal((await call("PUT", body)).status, 404);
  assert.equal((await call("DELETE")).status, 200);
  assert.equal(await openAsaas(orgId), null);
  assert.equal((await db.query.customApi.findMany({ where: { organizationId: orgId } })).length, 0);
  assert.equal((await call("DELETE")).status, 404);
});

test("a key that is wrong, too weak or able to move money out is refused and not stored", async t => {
  const { orgId, call, fake } = await fixture(t);
  const refused = async (change: object = {}) => (await call("PUT", { ...body, ...change })).body.error;
  assert.equal(await refused({ environment: "production" }), "asaas_wrong_environment");
  assert.equal(await refused({ key: "$aact_prod_" + randomUUID() }), "asaas_wrong_environment");
  for (const key of ["not-a-key", "chave ç".repeat(5), "x".repeat(40)]) assert.equal(await refused({ key }), "asaas_invalid_key");
  assert.equal(fake.requests.length, 0);
  assert.equal(await refused({ key: "$aact_hmlg_" + randomUUID() }), "asaas_invalid_key");
  for (const path of ["/transfers", "/pix/transactions", "/bill"]) {
    fake.state.forbidden = ["/transfers", "/pix/transactions", "/bill"].filter(item => item !== path);
    assert.equal(await refused(), "asaas_key_too_broad", path);
  }
  fake.state.forbidden = ["/payments"];
  assert.equal(await refused(), "asaas_missing_permission");
  fake.fail("GET /customers", "error_after");
  assert.equal(await refused(), "asaas_unavailable");
  assert.equal(await refused({ maxCharge: "1.234,00" }), "invalid_input");
  assert.equal(await asaasConnection(orgId), null);
});

test("nothing that handles a team's custom APIs sees or uses the Asaas key", async t => {
  const { orgId, admin, call } = await fixture(t);
  await call("PUT", body);
  const [{ id }] = await db.query.customApi.findMany({ where: { organizationId: orgId } });
  assert.deepEqual((await (await list.GET(request(), params({ orgId }))).json()).apis, []);
  for (const run of [
    () => detail.GET(request(), params({ orgId, id })), () => detail.PATCH(request("PATCH", { enabled: true }), params({ orgId, id })),
    () => detail.DELETE(request("DELETE"), params({ orgId, id })), () => policies.GET(request(), params({ orgId, id })),
    () => policies.PATCH(request("PATCH", { actionId: "GET", mode: "auto" }), params({ orgId, id })),
  ]) assert.equal((await run()).status, 404);
  const all = await (await integrations.GET(request(), params({ orgId }))).json();
  assert.equal(all.accounts.some((account: { source: string }) => account.source === "custom_api"), false);
  // Even if the row were switched on, the reader and the row lock skip it.
  await db.update(tables.customApi).set({ enabled: true }).where(eq(tables.customApi.id, id));
  assert.deepEqual(await readyCustomApis(orgId), []);
  assert.equal(await db.transaction(tx => lockCustomApi(tx, { organizationId: orgId, userId: admin }, id)), undefined);
  assert.equal(await deleteCustomApi(orgId, id), undefined);
  assert.ok(await openAsaas(orgId));
});

test("only one of two attempts at the same charge may be sent", async t => {
  const { orgId } = await fixture(t);
  const what = randomUUID();
  const both = await Promise.all([beginAttempt(orgId, what), beginAttempt(orgId, what)]);
  assert.deepEqual(both.sort((a, b) => Number(!!a) - Number(!!b)), [null, { id: null }]);
  await finishAttempt(orgId, what, "pay_1");
  assert.deepEqual(await beginAttempt(orgId, what), { id: "pay_1" });
  assert.equal(await earlierAttempt("another-team", what), null);
  await clearAttempt(orgId, what);
  assert.equal(await beginAttempt(orgId, what), null);
  await clearAttempt(orgId, what);
});
