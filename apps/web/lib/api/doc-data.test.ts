import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test, type TestContext } from "node:test";

import { eq } from "drizzle-orm";
import { startFakeMcpServer } from "@waka/connector-client/testing";
import { db, docDataConfirmation, docDataSources, DocDataFailure, eraseDocData, publishDoc, setConnectionToolPolicy, tables, toolPolicyStore, type DocDataSource } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser, MemoryBlobStore } from "@waka/db/testing";

import { sealCredentials } from "./custom-api-config";
import { docDataAccess, docLiveData, loadDocData, loadSiteData, readDocDataSource } from "./doc-data";

process.env.CHANNEL_SECRET_KEY ??= randomBytes(32).toString("hex");
const orgs: string[] = [], users: string[] = [];
after(async () => { await dropTestOrgs(orgs); await dropTestUsers(users); await db.$client.end(); });

const env = { ...process.env, OOMOL_PERSONAL_API_KEY: "team-key", OOMOL_PROJECT_API_KEY: "project-key", OOMOL_PROJECT_ID: "project", OOMOL_CONNECTOR_BASE_URL: "http://connector.test" };
const minute = 60_000;

async function member(organizationId: string) {
  const userId = await makeTestUser();
  users.push(userId);
  await makeTestMember(organizationId, userId);
  const row = await db.query.member.findFirst({ where: { organizationId, userId } });
  return { id: row!.id, userId };
}

async function setup() {
  const organizationId = await makeTestOrg(), blobs = new MemoryBlobStore();
  orgs.push(organizationId);
  const me = await member(organizationId);
  const account = async (ownerMemberId: string | null = null, provider = "crm") => {
    const [row] = await db.insert(tables.connection).values({
      organizationId, provider, ownerMemberId, accountLabel: "Sales " + randomBytes(4).toString("hex"), status: "active", remoteUserId: "remote", connectedAccountId: "account", providerConfigId: "config", remoteProjectId: "project",
    }).returning();
    return row!;
  };
  const source = (target: Partial<DocDataSource>): DocDataSource => ({
    name: "orders", memberId: me.id, connectionId: null, customApiId: null, mcpServerId: null, operation: "crm.list_orders", input: {},
    selection: { rows: "items", fields: ["id", "owner.name"] }, refreshMinutes: 60, ...target,
  });
  const allowed = async (target: DocDataSource) => await docDataAccess(organizationId, target, env) !== null;
  const publish = async (data: DocDataSource[], more: { docId?: string; expectedVersion?: number } = {}) => {
    const bytes = Buffer.from("<!doctype html><html><head></head><body>" + randomBytes(4).toString("hex") + "</body></html>");
    return publishDoc({ actor: { organizationId, userId: me.userId }, blobs, bytes, source: bytes, assets: [], sourceFormat: "html", data, ...(more.docId ? more : { title: "Board", confirmData: await docDataConfirmation(null, data, "team", []) }) });
  };
  return { organizationId, me, account, source, allowed, publish };
}

/** The connector service: one catalog entry and one result. Records which actions ran. */
function connector(t: TestContext, action: Record<string, unknown>, respond: (body: unknown) => Response = () => Response.json({ success: true, data: { output: { items: [{ id: 1, owner: { name: "Ana", email: "a@example.com" }, note: "private" }] } } })) {
  const executed: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, "http://connector.test");
    if (url.pathname.startsWith("/v1/saas/actions/")) { executed.push(decodeURIComponent(url.pathname.split("/").at(-1)!)); return respond(JSON.parse(String(init?.body))); }
    const { id } = JSON.parse(String(init?.body)) as { id: unknown };
    return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: { action } } });
  });
  return executed;
}

async function read(organizationId: string, source: DocDataSource, fetchImpl?: typeof fetch) {
  const access = await docDataAccess(organizationId, source, env);
  assert.ok(access);
  return readDocDataSource(access, source, env, fetchImpl);
}
const code = (expected: string) => (error: unknown) => {
  assert.ok(error instanceof DocDataFailure, String(error));
  assert.equal(error.message, expected);
  return true;
};

test("a personal account is read only for the member who owns it", async () => {
  const { organizationId, me, account, source, allowed } = await setup();
  const teammate = await member(organizationId);
  const own = await account(me.id), theirs = await account(teammate.id), team = await account();
  assert.ok(await allowed(source({ connectionId: team.id })));
  assert.ok(await allowed(source({ connectionId: own.id })));
  assert.equal(await allowed(source({ connectionId: theirs.id })), false);
  // Being allowed to use a teammate's account in chat is not permission to publish from it.
  await db.insert(tables.connectionMemberAccess).values({ organizationId, connectionId: theirs.id, memberId: me.id, grantedByUserId: teammate.userId });
  assert.equal(await allowed(source({ connectionId: theirs.id })), false);
  // A team account taken over by someone else stops at once.
  await db.update(tables.connection).set({ ownerMemberId: teammate.id }).where(eq(tables.connection.id, team.id));
  assert.equal(await allowed(source({ connectionId: team.id })), false);
  const other = await setup();
  assert.equal(await other.allowed(source({ connectionId: own.id })), false);
  await db.delete(tables.member).where(eq(tables.member.id, me.id));
  assert.equal(await allowed(source({ connectionId: own.id })), false);
});

test("a tool permission of off or ask stops reading, for connectors and APIs", async () => {
  const { organizationId, me, account, source, allowed } = await setup();
  const team = await account();
  const connected = source({ connectionId: team.id });
  for (const [mode, expected] of [["ask", false], ["auto", true], ["off", false], [null, true]] as const) {
    await setConnectionToolPolicy({ connectionId: team.id, actionId: connected.operation, mode, updatedByUserId: me.userId });
    assert.equal(await allowed(connected), expected, String(mode));
  }
  const [api] = await db.insert(tables.customApi).values({
    organizationId, name: "Orders", slug: "orders", baseUrl: "https://1.1.1.1/orders", allowedMethods: ["GET", "POST"], authType: "bearer", authMeta: {},
    credentialsSealed: sealCredentials("bearer", { secret: "api-secret" }),
  }).returning();
  const custom = source({ customApiId: api!.id, operation: "/list" });
  assert.ok(await allowed(custom));
  for (const [mode, expected] of [["ask", false], ["off", false], ["auto", true]] as const) {
    await toolPolicyStore({ organizationId, source: "custom_api", targetId: api!.id }).save(me.userId, [{ actionId: "GET", mode }]);
    assert.equal(await allowed(custom), expected, mode);
  }
  for (const change of [{ enabled: false }, { allowedMethods: ["POST"] }, { credentialsSealed: null }]) {
    await db.update(tables.customApi).set(change).where(eq(tables.customApi.id, api!.id));
    assert.equal(await allowed(custom), false, JSON.stringify(change));
    await db.update(tables.customApi).set(api!).where(eq(tables.customApi.id, api!.id));
  }
  assert.ok(await allowed(custom));
});

test("sources that are billed per call are refused however they are connected", async t => {
  const { organizationId, account, source, allowed } = await setup();
  assert.equal(await allowed(source({ connectionId: (await account(null, "aisa")).id })), false);
  assert.equal(await allowed(source({ connectionId: (await account(null, "aisa-search")).id })), false);
  const url = async (address: string) => {
    const [server] = await db.insert(tables.mcpServer).values({ organizationId, name: address, url: address }).returning();
    return allowed(source({ mcpServerId: server!.id }));
  };
  for (const paid of ["https://tools.aisa.one/mcp", "https://AISA.one/mcp", "https://api.aisa.one:8443/x"]) assert.equal(await url(paid), false, paid);
  assert.ok(await url("https://notaisa.one/mcp"));
  const moved = { ...env, AISA_MCP_URL: "https://paid.example/mcp" };
  const [server] = await db.insert(tables.mcpServer).values({ organizationId, name: "moved", url: "https://paid.example/other" }).returning();
  assert.equal(await docDataAccess(organizationId, source({ mcpServerId: server!.id }), moved), null);
  const [api] = await db.insert(tables.customApi).values({
    organizationId, name: "Paid", slug: "paid", baseUrl: "https://api.aisa.one/v1", allowedMethods: ["GET"], authType: "bearer", authMeta: {},
    credentialsSealed: sealCredentials("bearer", { secret: "x" }),
  }).returning();
  assert.equal(await allowed(source({ customApiId: api!.id, operation: "/" })), false);
  // The catalog does not mark paid actions. A bill refused by the service ends the source.
  connector(t, { id: "crm.list_orders", service: "crm", operationType: "read" }, () => Response.json({ success: false, errorCode: "insufficient_credit", message: "Top up at once" }, { status: 402 }));
  await assert.rejects(read(organizationId, source({ connectionId: (await account()).id })), code("not_allowed"));
});

test("a connector action must be positively read-only", async t => {
  const { organizationId, account, source } = await setup();
  const target = source({ connectionId: (await account()).id });
  const action: Record<string, unknown> = { id: "crm.list_orders", service: "crm", operationType: "read" };
  const executed = connector(t, action);
  assert.deepEqual((await read(organizationId, target)).rows, [{ id: 1, owner: { name: "Ana" } }]);
  assert.deepEqual(executed, ["crm.list_orders"]);
  // Catalog entries that report `actionId` instead of `id` remain accepted.
  delete action.id;
  action.actionId = "crm.list_orders";
  assert.deepEqual((await read(organizationId, target)).rows, [{ id: 1, owner: { name: "Ana" } }]);
  assert.equal(executed.length, 2);
  delete action.actionId;
  action.id = "crm.list_orders";
  for (const operationType of ["write", "destructive", "unknown", "READ", undefined]) {
    action.operationType = operationType;
    await assert.rejects(read(organizationId, target), code("not_allowed"), String(operationType));
  }
  // Another name for an action would miss the tool permission kept under its official one.
  for (const other of [
    { service: "other", id: "crm.list_orders", actionId: undefined },
    { service: "crm", id: "crm.orders", actionId: undefined },
    { service: "crm", id: "crm.list_orders", actionId: "crm.orders" },
    { service: "crm", id: undefined, actionId: undefined },
    { service: "crm", id: "", actionId: undefined },
    { service: "crm", id: "crm.list_orders", actionId: "" },
  ]) {
    Object.assign(action, { operationType: "read" }, other);
    await assert.rejects(read(organizationId, target), code("not_allowed"), JSON.stringify(other));
  }
  assert.equal(executed.length, 2);
});

test("a Google Sheets connector reads tabular rows through catalog id and isolates clients on a Site", async t => {
  const { organizationId, account, source, publish } = await setup();
  const sheets = await account(null, "googlesheets");
  const values = [
    ["client", "date", "spend", "Avg. CPC", "", 2026, "notes", "notes", "internal_margin"],
    ["Northwind", "2026-12-01", "120", "1.20", "", "q4", "a", "b", "45%"],
    [],
    ["Acme", "2026-12-01", "80", "0.95", "", "q4", "c", "d", "30%"],
  ];
  const action: Record<string, unknown> = { id: "googlesheets.values_get", service: "googlesheets", operationType: "read" };
  let output: unknown = { range: "Ads!A1:I4", majorDimension: "ROWS", values };
  const executed = connector(t, action, () => Response.json({ success: true, data: { output } }));

  const sheetSource = source({
    name: "ads",
    connectionId: sheets.id,
    operation: "googlesheets.values_get",
    input: { spreadsheetId: "sheet-1", range: "A1:I4" },
    selection: { rows: "values", fields: ["client", "date", "spend"], accountField: "client" },
  });
  const { version } = await publish([sheetSource]);
  const now = Date.now() + minute;
  const records = () => docDataSources(version.id);
  const readSource = (access: Parameters<typeof readDocDataSource>[0], s: DocDataSource) => readDocDataSource(access, s, env);

  const northwind = await loadSiteData(organizationId, await records(), { role: "client", account: "Northwind" }, ["ads"], { refresh: true, now: () => now, read: readSource });
  const acme = await loadSiteData(organizationId, await records(), { role: "client", account: "Acme" }, ["ads"], { refresh: true, now: () => now, read: readSource });
  const team = await loadSiteData(organizationId, await records(), { role: "team" }, ["ads"], { refresh: false, now: () => now, read: readSource });
  assert.deepEqual(executed, ["googlesheets.values_get"]);
  assert.deepEqual(northwind.sources.ads!.rows, [{ client: "Northwind", date: "2026-12-01", spend: "120" }]);
  assert.deepEqual(acme.sources.ads!.rows, [{ client: "Acme", date: "2026-12-01", spend: "80" }]);
  assert.deepEqual(team.sources.ads!.rows, [
    { client: "Northwind", date: "2026-12-01", spend: "120" },
    { client: "Acme", date: "2026-12-01", spend: "80" },
  ]);
  assert.equal(JSON.stringify(northwind).includes("Acme"), false);
  assert.equal(JSON.stringify(acme).includes("Northwind"), false);
  assert.equal(JSON.stringify(team).includes("internal_margin"), false);
  assert.equal(JSON.stringify(team).includes("Avg. CPC"), false);

  // Single-range batch_get succeeds; multi-range batch_get and missing/duplicated/dotted selected columns fail with "shape".
  action.id = "googlesheets.batch_get";
  output = { spreadsheetId: "sheet-1", valueRanges: [{ range: "Sheet1!A1:I4", majorDimension: "ROWS", values }] };
  const batchSource = { ...sheetSource, operation: "googlesheets.batch_get", selection: { rows: "valueRanges", fields: ["client", "spend"], accountField: "client" } };
  assert.deepEqual((await read(organizationId, batchSource)).rows, [
    { client: "Northwind", spend: "120" },
    { client: "Acme", spend: "80" },
  ]);
  output = { spreadsheetId: "sheet-1", valueRanges: [{ range: "A!A1:B2", majorDimension: "ROWS", values }, { range: "B!A1:B2", majorDimension: "ROWS", values }] };
  await assert.rejects(read(organizationId, batchSource), code("shape"));

  action.id = "googlesheets.values_get";
  for (const [badValues, selection] of [
    [[["date", "spend"], ["2026-12-01", "120"]], sheetSource.selection],
    [[["client", "date", "spend", "spend"], ["Northwind", "2026-12-01", "100", "120"]], sheetSource.selection],
    [[["client", "Avg. CPC"], ["Northwind", "1.20"]], { rows: "values", fields: ["client", "Avg. CPC"], accountField: "client" }],
  ] as const) {
    output = { range: "Sheet1!A1:D2", majorDimension: "ROWS", values: badValues };
    await assert.rejects(read(organizationId, { ...sheetSource, selection: { ...selection, fields: [...selection.fields] } }), code("shape"), JSON.stringify(badValues));
  }
});

test("a Google Drive source takes the same parameters as in chat", async t => {
  const { organizationId, account, source } = await setup();
  const operation = "googledrive.files.list";
  const inputSchema = { type: "object", properties: { q: {}, pageSize: {} }, additionalProperties: false };
  let sent: unknown;
  connector(t, { id: operation, service: "googledrive", operationType: "read", inputSchema }, body => {
    sent = body;
    return Response.json({ success: true, data: { output: { items: [{ id: 1, owner: { name: "Ana" } }] } } });
  });
  const target = source({ connectionId: (await account(null, "googledrive")).id, operation, input: { q: "a", fields: "files(id,name)" } });
  assert.equal((await read(organizationId, target)).rows.length, 1);
  assert.deepEqual((sent as { input: unknown }).input, { q: "a" });
  await assert.rejects(read(organizationId, { ...target, input: { folder: "x" } }), code("rejected"));
});

test("upstream errors become safe categories", async t => {
  const { organizationId, account, source } = await setup();
  const row = await account(), target = source({ connectionId: row.id });
  let response: Response;
  connector(t, { id: "crm.list_orders", service: "crm", operationType: "read" }, () => response.clone());
  const failing = (status: number, errorCode: string) => Response.json({ success: false, errorCode, message: "token sk-123 of ana@example.com" }, { status });
  for (const [result, expected] of [
    [failing(500, "provider_error"), "unavailable"], [failing(429, "rate_limited"), "unavailable"], [failing(400, "invalid_input"), "rejected"],
    [failing(401, "scope_missing"), "sign_in"], [Response.json({ success: true, data: { output: { items: "nope" } } }), "shape"],
  ] as const) {
    response = result;
    await assert.rejects(read(organizationId, target), code(expected), expected);
  }
  response = failing(401, "credential_expired");
  await assert.rejects(read(organizationId, target), code("sign_in"));
  assert.notEqual((await db.query.connection.findFirst({ where: { id: row.id } }))?.status, "active");
});

test("a custom API is read with GET and its credential stays out of the rows", async () => {
  const { organizationId, source } = await setup();
  const [api] = await db.insert(tables.customApi).values({
    organizationId, name: "Orders", slug: "orders", baseUrl: "https://1.1.1.1/orders", allowedMethods: ["GET"], authType: "bearer", authMeta: {},
    credentialsSealed: sealCredentials("bearer", { secret: "api-secret-value" }),
  }).returning();
  const target = source({ customApiId: api!.id, operation: "/list", input: { status: "open" }, selection: { rows: "", fields: ["id", "echo"] } });
  const requests: [string, string | undefined, string | null][] = [];
  const { rows } = await read(organizationId, target, async (url, init) => {
    requests.push([String(url), init?.method, new Headers(init?.headers).get("authorization")]);
    return Response.json([{ id: 1, echo: "api-secret-value", hidden: true }]);
  });
  assert.deepEqual(requests, [["https://1.1.1.1/orders/list?status=open", "GET", "Bearer api-secret-value"]]);
  assert.equal(JSON.stringify(rows).includes("api-secret-value"), false);
  assert.deepEqual(Object.keys(rows[0]!), ["id", "echo"]);
  for (const [status, expected] of [[401, "sign_in"], [404, "rejected"], [500, "unavailable"]] as const) {
    await assert.rejects(read(organizationId, target, async () => new Response("secret upstream text", { status })), code(expected));
  }
  await assert.rejects(read(organizationId, target, async () => new Response("<html>")), code("shape"));
});

test("an MCP tool needs the read-only hint and no Ask or Off, checked on every read", async t => {
  const { organizationId, me, source, allowed } = await setup();
  process.env.WAKA_MCP_ALLOW_PRIVATE = "1";
  t.after(() => { delete process.env.WAKA_MCP_ALLOW_PRIVATE; });
  const annotations: Record<string, unknown> = { readOnlyHint: true };
  const server = await startFakeMcpServer({ tools: [
    { name: "list", annotations, handler: () => ({ content: [{ type: "text", text: JSON.stringify({ items: [{ id: 1, secret: 2 }] }) }] }) },
    { name: "structured", annotations: { readOnlyHint: true }, handler: () => ({ content: [], structuredContent: { items: [{ id: 2 }] } }) },
    { name: "failing", annotations: { readOnlyHint: true }, handler: () => { throw new Error("password=hunter2"); } },
    { name: "plain", handler: () => assert.fail("a tool without hints ran") },
  ] });
  t.after(() => server.close());
  const [row] = await db.insert(tables.mcpServer).values({ organizationId, name: "Desk", url: server.url }).returning();
  const target = source({ mcpServerId: row!.id, operation: "list", selection: { rows: "items", fields: ["id"] } });
  assert.deepEqual((await read(organizationId, target)).rows, [{ id: 1 }]);
  assert.deepEqual((await read(organizationId, { ...target, operation: "structured" })).rows, [{ id: 2 }]);
  await assert.rejects(read(organizationId, { ...target, operation: "failing" }), code("rejected"));
  for (const operation of ["plain", "gone"]) await assert.rejects(read(organizationId, { ...target, operation }), code("not_allowed"));
  const calls = server.calls.length;
  for (const change of [{ destructiveHint: true }, { readOnlyHint: false, destructiveHint: undefined }]) {
    Object.assign(annotations, change);
    await assert.rejects(read(organizationId, target), code("not_allowed"));
  }
  assert.equal(server.calls.length, calls);
  Object.assign(annotations, { readOnlyHint: true, destructiveHint: undefined });
  const policy = toolPolicyStore({ organizationId, source: "mcp", targetId: row!.id });
  for (const [mode, shown] of [["ask", false], ["off", false], ["auto", true], [null, true]] as const) {
    await policy.save(me.userId, [{ actionId: "list", mode }]);
    assert.equal(await allowed(target), shown, `the tool is set to ${mode ?? "nothing"}`);
  }
  await db.update(tables.mcpServer).set({ enabled: false }).where(eq(tables.mcpServer.id, row!.id));
  assert.equal(await allowed(target), false);
});

test("many viewers cause one read, failures back off, and a stopped source is erased mid-read", async () => {
  const { organizationId, account, source, publish } = await setup();
  const target = await account();
  const { version } = await publish([source({ connectionId: target.id })]);
  const row = async () => (await docDataSources(version.id))[0]!;
  const start = Date.now() + minute;
  let now = start, reads = 0;
  let next: () => Promise<{ data: string }> = async () => ({ data: `[{"id":${reads}}]` });
  const load = async (refresh = true) => loadDocData(organizationId, await docDataSources(version.id), { refresh, now: () => now, read: () => { reads++; return next(); } });
  const view = async (refresh = true) => (await load(refresh)).sources.orders!;

  // Without a refresh request nothing is read, so serving the page never waits for an account.
  assert.deepEqual(await view(false), { rows: [], updatedAt: null, stale: true });
  assert.equal(reads, 0);
  let release = () => {};
  const first = next;
  next = () => new Promise(resolve => { release = () => resolve({ data: '[{"id":1}]' }); });
  let answered = 0;
  const all = Promise.all(Array.from({ length: 20 }, () => view().finally(() => { answered++; })));
  // Hold the read until everyone else has an answer. A viewer that arrives after it ends rightly gets the new rows.
  while (answered < 19) await new Promise(resolve => setTimeout(resolve, 5));
  // A second wave while the first read is running still waits for the claim.
  assert.equal((await view()).updatedAt, null);
  release();
  const views = await all;
  assert.equal(reads, 1);
  assert.equal(views.filter(result => result.rows.length === 1).length, 1);
  next = first;
  now += 59 * minute;
  assert.deepEqual(await view(), { rows: [{ id: 1 }], updatedAt: new Date(start).toISOString(), stale: false });
  assert.equal(reads, 1);

  // Failures keep the last rows and wait longer each time.
  next = async () => { throw new Error("upstream said: token sk-1"); };
  const waits: number[] = [];
  now = (await row()).nextAttemptAt.getTime();
  for (let i = 0; i < 4; i++) {
    const result = await load();
    assert.deepEqual(result.sources.orders!.rows, [{ id: 1 }]);
    assert.doesNotMatch(JSON.stringify([result, await row()]), /sk-1|upstream/);
    waits.push(((await row()).nextAttemptAt.getTime() - now) / minute);
    await view();
    now = (await row()).nextAttemptAt.getTime();
  }
  assert.equal(reads, 5);
  assert.deepEqual(waits, [30, 45, 67.5, 101.25]);
  assert.equal((await row()).lastError, "unavailable");
  now += 8 * 24 * 60 * minute;
  assert.deepEqual(await view(false), { rows: [], updatedAt: null, stale: true });

  // Stopping while a read is running: its rows are neither saved nor returned.
  next = async () => { await eraseDocData({ versionId: version.id, name: "orders" }); return { data: '[{"id":"late"}]' }; };
  assert.deepEqual((await view()).rows, []);
  assert.equal((await row()).data, null);
  next = async () => ({ data: '[{"id":9}]' });
  assert.deepEqual((await view()).rows, [{ id: 9 }]);
  await db.update(tables.connection).set({ accountLabel: null }).where(eq(tables.connection.id, target.id));
  const before = reads;
  assert.deepEqual(await load(false), { sources: { orders: { rows: [], updatedAt: null, stale: true } }, nextRefreshAt: null });
  assert.equal((await row()).data, null);
  await view();
  assert.equal(reads, before);
});

test("an earlier version never gets rows, and one team never reads another's source", async () => {
  const { organizationId, account, source, publish } = await setup(), stranger = await setup();
  const data = [source({ connectionId: (await account()).id })];
  const first = await publish(data);
  const fill = (versionId: string) => db.update(tables.docVersionSource).set({ data: '[{"id":1}]', fetchedAt: new Date(), nextAttemptAt: new Date(Date.now() + minute) }).where(eq(tables.docVersionSource.versionId, versionId));
  await fill(first.version.id);
  const found = { doc: { organizationId }, version: { id: first.version.id, number: 1, sourceFormat: "html" }, currentVersion: 1 };
  assert.deepEqual((await docLiveData(found, false))!.sources.orders!.rows, [{ id: 1 }]);
  assert.deepEqual((await docLiveData({ ...found, currentVersion: 2 }, true))!.sources.orders, { rows: [], updatedAt: null, stale: true });
  assert.equal(await docLiveData({ ...found, version: { ...found.version, id: "none" } }, true), null);
  // A row that names another team's account is refused and erased, whatever put it there.
  const foreign = await stranger.publish([stranger.source({ connectionId: data[0]!.connectionId })]);
  await fill(foreign.version.id);
  const view = await docLiveData({ doc: { organizationId: stranger.organizationId }, version: { id: foreign.version.id, number: 1, sourceFormat: "html" }, currentVersion: 1 }, true);
  assert.deepEqual(view!.sources.orders!.rows, []);
  assert.equal((await docDataSources(foreign.version.id))[0]!.data, null);
  assert.deepEqual((await docLiveData(found, false))!.sources.orders!.rows, [{ id: 1 }]);
});
