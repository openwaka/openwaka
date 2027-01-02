import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, beforeEach, test, type TestContext } from "node:test";

import { OomolConnectorError, OomolProjectClient, OomolTeamClient } from "@waka/connector-client";
import { db, deleteConnections, markConnectionExpired, requireRow, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq, inArray, like } from "drizzle-orm";
import type { ToolContext } from "eve/tools";

import { createFakePlaid, FAKE_PLAID_ENV, FAKE_PLAID_TOKEN } from "../../../../scripts/e2e/fake-plaid.mjs";
import { connectorTools } from "../../agent/integrations/connectors";
import { defaultConnectorToolPolicy } from "../../agent/lib/connector-approval";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import {
  disconnectServiceAccount, listConnectorCatalog, listServiceAccounts, saveOAuthApplication, setOomolTeamClientForTests, startCatalogOAuth,
} from "../api/catalog-connection";
import { connectorToolCatalog } from "../api/connector-tools";
import { docDataAccess } from "../api/doc-data";
import { PLAID_ACTIONS } from "./actions";
import { plaidService, retryPlaidRemovals, withPlaidCatalog, withPlaidProject } from "./connector";

const ENV = {
  ...FAKE_PLAID_ENV, WAKA_FLAG_BANK_ACCOUNTS: "1", CHANNEL_SECRET_KEY: "test-channel-secret-key-32chars!!", BETTER_AUTH_URL: "http://localhost:3000",
  OOMOL_PERSONAL_API_KEY: "fixture", OOMOL_PROJECT_API_KEY: "fixture", OOMOL_PROJECT_ID: "fixture", OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test",
};
const RANGE = { startDate: "2026-12-01", endDate: "2026-12-31" };
const orgs: string[] = [], users: string[] = [];
const realFetch = globalThis.fetch;

beforeEach(() => { Object.assign(process.env, ENV); });
after(async () => {
  setOomolTeamClientForTests(undefined);
  globalThis.fetch = realFetch;
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
  await db.delete(tables.chatStateCache).where(like(tables.chatStateCache.keyPrefix, "openwaka:plaid-item:%"));
  await db.delete(tables.connectorRevocation).where(like(tables.connectorRevocation.providerConfigId, "plaid-%"));
  await db.$client.end();
});

/** A team with an admin and a member, a fake Plaid, and an app catalog that knows one other service. */
async function setup(t: TestContext) {
  const plaid = createFakePlaid();
  const catalogCalls: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === "sandbox.plaid.com") {
      const { status, body } = plaid.answer(url.pathname, new Headers(init?.headers), JSON.parse(String(init?.body)));
      return Response.json(body, { status });
    }
    if (url.hostname !== "connector.example.test") return realFetch(input, init);
    catalogCalls.push(url.pathname + String(init?.body ?? ""));
    if (url.pathname.endsWith("/mcp")) {
      const { id } = JSON.parse(String(init?.body));
      return Response.json({ jsonrpc: "2.0", id, result: { structuredContent: { actions: [{ actionId: "stripe.get_balance", service: "stripe", description: "Read the balance" }] } } });
    }
    return Response.json({ success: true, data: [], meta: { totalCount: 0 } });
  });
  // Next.js has no cache here, so the app catalog's client is set by hand. The project client comes from the environment.
  setOomolTeamClientForTests(new OomolTeamClient({ baseUrl: "https://connector.example.test", apiKey: "fixture" }));
  const lines: string[] = [];
  for (const level of ["info", "warn", "error", "log"] as const) t.mock.method(console, level, (...args: unknown[]) => { lines.push(args.map(String).join(" ")); });
  const orgId = await makeTestOrg();
  orgs.push(orgId);
  const person = async (role: string) => {
    const userId = await makeTestUser();
    users.push(userId);
    const memberId = randomUUID();
    await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role });
    return { userId, memberId, role, organizationId: orgId };
  };
  const admin = await person("admin"), member = await person("member");
  const start = async (actor = member, target: Parameters<typeof startCatalogOAuth>[2] = { scope: "personal" }) => {
    const started = await startCatalogOAuth(actor, "plaid", target);
    assert.ok(started.ok, JSON.stringify(started));
    return started;
  };
  const page = async (actor = member) => {
    const found = await listServiceAccounts(actor, "plaid");
    assert.ok(!("ok" in found), JSON.stringify(found));
    return found;
  };
  const row = (id: string) => db.query.connection.findFirst({ where: { id } });
  const connect = async (actor = member, scope: "personal" | "team" = "personal") => {
    const started = await start(actor, { scope });
    plaid.finish(started.connectionRequestId);
    await page(actor);
    return requireRow(await row(started.connectionId));
  };
  const chat = ({ userId, memberId } = member) => {
    const current = memberAuth("waka-web", { orgId, memberId, userId });
    return { session: { id: randomUUID(), auth: { current, initiator: current } }, callId: randomUUID(), abortSignal: AbortSignal.timeout(30_000),
      getToken: async (provider: { getToken(input: unknown): Promise<unknown> }) => provider.getToken({}) } as unknown as ToolContext;
  };
  const run = async (actionId: string, input: Record<string, unknown> = {}, who = member) => {
    const context = chat(who);
    return await connectorTools(process.env, context.session)!.connector_execute_action.execute({ actionId, input } as never, context) as unknown as
      { ok: boolean; error?: string; detail?: string; result: { output: Record<string, unknown> & { rows: Record<string, unknown>[]; accounts: Record<string, unknown>[] } } };
  };
  const stored = () => db.select().from(tables.chatStateCache).where(like(tables.chatStateCache.keyPrefix, "openwaka:plaid-item:%"));
  const queued = () => db.query.connectorRevocation.findMany({ where: { providerConfigId: "plaid-sandbox", userId: { in: [orgId, admin.memberId, member.memberId] } } });
  t.after(() => db.delete(tables.connectorRevocation).where(inArray(tables.connectorRevocation.userId, [orgId, admin.memberId, member.memberId])));
  return { plaid, catalogCalls, lines, orgId, admin, member, start, page, row, connect, chat, run, stored, queued };
}

test("connects a bank for one person, keeps the token sealed and shows it to nobody", async (t) => {
  const { plaid, page, start, row, stored, lines, member, admin, orgId, catalogCalls } = await setup(t);
  const listed = await listConnectorCatalog(member);
  assert.ok(!("ok" in listed) && listed.services.some(({ service }) => service === "plaid"));
  const before = await page(admin);
  assert.deepEqual(before.service.modes, ["oauth"]);
  assert.equal(before.oauthSettings, null, "a team cannot bring its own Plaid app");
  assert.equal(((await saveOAuthApplication(admin, "plaid", { clientId: "a", clientSecret: "b", scopes: [] })) as { error: string }).error, "oauth_fields_unsupported");

  const started = await start();
  assert.match(started.authorizationUrl, /^https:\/\/secure\.plaid\.com\/hl\//);
  const { body } = plaid.calls.find(({ path }) => path === "/link/token/create")!;
  assert.deepEqual(body, {
    client_name: "Setall", language: "en", country_codes: ["US"], user: { client_user_id: member.memberId }, products: ["transactions"],
    transactions: { days_requested: 730 }, hosted_link: { completion_redirect_uri: "http://localhost:3000/connector/callback" },
  });
  assert.deepEqual((await page()).accounts, [], "nothing is listed before the bank's page is finished");
  assert.equal((await row(started.connectionId))?.status, "pending");

  plaid.finish(started.connectionRequestId);
  const [account] = (await page()).accounts;
  assert.deepEqual([account?.status, account?.scope, account?.accessScope], ["active", "personal", "personal"]);
  assert.deepEqual((await page(admin)).accounts, [], "not even an admin sees it");
  const saved = requireRow(await row(started.connectionId));
  assert.deepEqual([saved.providerConfigId, saved.organizationId], ["plaid-sandbox", orgId]);
  const [item] = (await stored()).filter(({ cacheKey }) => cacheKey === saved.connectedAccountId);
  assert.match(item!.value, /^v1:/);
  assert.equal(item!.expiresAt, null);
  assert.equal(JSON.stringify([saved, item, await page(), started, lines]).includes(FAKE_PLAID_TOKEN), false);
  assert.equal(catalogCalls.some((call) => /plaid/i.test(call)), false, "nothing about the bank goes to the app catalog's provider");
  assert.equal(lines.filter((line) => line.includes("waka.billing.plaid_unreconciled") && line.includes("item_connected")).length, 1);
});

test("reads accounts, balances and transactions with only the fields Setall names", async (t) => {
  const { plaid, connect, run, lines } = await setup(t);
  await connect();
  const accounts = await run("plaid.list_accounts");
  assert.deepEqual(accounts.result.output, { bank: "First Platypus Bank", accounts: [
    { accountId: "acc_checking", name: "Plaid Checking", officialName: "Plaid Gold Standard 0% Interest Checking", lastDigits: "0000", type: "depository", subtype: "checking", currency: "USD" },
    { accountId: "acc_card", name: "Plaid Credit Card", officialName: null, lastDigits: "3333", type: "credit", subtype: "credit card", currency: "USD" },
  ] });
  const balances = await run("plaid.get_balances", { accountIds: ["acc_card"] });
  assert.deepEqual(balances.result.output.accounts.map(({ accountId, available, current, limit, currency, asOf }) => ({ accountId, available, current, limit, currency, asOf })),
    [{ accountId: "acc_card", available: null, current: 410, limit: 2000, currency: "USD", asOf: null }]);
  assert.match(String(plaid.calls.at(-1)!.body.options.min_last_updated_datetime), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.equal(lines.filter((line) => line.includes('"call":"balance"')).length, 1);

  const first = await run("plaid.list_transactions", { ...RANGE, limit: 2 });
  assert.equal(first.result.output.total, 3);
  assert.equal(first.result.output.nextOffset, 2);
  assert.deepEqual(first.result.output.rows, [
    { transactionId: "tx_3", accountId: "acc_checking", account: "Plaid Checking (0000)", date: "2026-12-20", authorizedDate: "2026-12-20", name: "COFFEE SHOP 88", merchant: "Coffee Shop",
      amount: 25.5, direction: "out", currency: "USD", pending: true, pendingTransactionId: null, category: "GENERAL_MERCHANDISE" },
    { transactionId: "tx_2", accountId: "acc_checking", account: "Plaid Checking (0000)", date: "2026-12-18", authorizedDate: "2026-12-18", name: "PAYROLL ACME", merchant: null,
      amount: 1500, direction: "in", currency: "USD", pending: false, pendingTransactionId: null, category: "INCOME" },
  ]);
  const rest = await run("plaid.list_transactions", { ...RANGE, limit: 2, offset: 2 });
  assert.deepEqual([rest.result.output.nextOffset, rest.result.output.rows.map(({ transactionId, currency }) => [transactionId, currency])], [null, [["tx_1", "BTC"]]]);
  assert.equal(JSON.stringify([accounts, balances, first, rest]).includes("SECRET"), false);
  assert.equal(JSON.stringify([accounts, balances, first, rest, lines]).includes(FAKE_PLAID_TOKEN), false);
});

test("never passes off the first 30 days as a complete older range", async (t) => {
  const { plaid, connect, run } = await setup(t);
  await connect();
  const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
  const older = { startDate: day(-90), endDate: day(0) }, recent = { startDate: day(-20), endDate: day(0) };
  for (const status of ["INITIAL_UPDATE_COMPLETE", "NOT_READY", "TRANSACTIONS_UPDATE_STATUS_UNKNOWN"]) {
    plaid.history = status;
    const before = plaid.calls.length;
    const result = await run("plaid.list_transactions", older);
    assert.deepEqual([result.ok, result.error], [false, "app_not_ready"], status);
    assert.match(result.detail!, /older transactions are still loading/);
    assert.deepEqual(plaid.calls.slice(before).map(({ path }) => path), ["/transactions/sync"]);
  }
  plaid.history = "INITIAL_UPDATE_COMPLETE";
  const before = plaid.calls.length;
  assert.equal((await run("plaid.list_transactions", recent)).ok, true);
  assert.deepEqual(plaid.calls.slice(before).map(({ path }) => path), ["/transactions/get"], "recent days need no check");
  plaid.history = "HISTORICAL_UPDATE_COMPLETE";
  const whole = await run("plaid.list_transactions", older);
  assert.equal(whole.ok, true);
  assert.deepEqual(plaid.calls.slice(-2).map(({ path, body }) => [path, body.count]), [["/transactions/sync", 1], ["/transactions/get", undefined]]);
  const calls = plaid.calls.length;
  await run("plaid.list_transactions", { ...older, offset: 1 });
  assert.deepEqual(plaid.calls.slice(calls).map(({ path }) => path), ["/transactions/get"], "further pages do not ask again");
});

test("a wrong input never reaches Plaid", async (t) => {
  const { plaid, connect, run } = await setup(t);
  await connect();
  const before = plaid.calls.length;
  for (const input of [{ ...RANGE, limit: 501 }, { ...RANGE, startDate: "2026-13-01" }, { startDate: "2026-12-31", endDate: "2026-12-01" }, { ...RANGE, offset: -1 }]) {
    const result = await run("plaid.list_transactions", input);
    assert.deepEqual([result.ok, result.error], [false, "invalid_input"], JSON.stringify(input));
  }
  assert.equal(plaid.calls.length, before);
});

test("says what to do about a rate limit, a bank that does not answer and transactions still loading, without Plaid's own text", async (t) => {
  const { plaid, connect, run } = await setup(t);
  await connect();
  for (const [failure, error, detail] of [
    [[429, "RATE_LIMIT_EXCEEDED", "BALANCE_LIMIT"], "rate_limited", /Do not retry now/],
    [[400, "INSTITUTION_ERROR", "INSTITUTION_DOWN"], "provider_error", /not answering/],
    [[400, "ITEM_ERROR", "PRODUCT_NOT_READY"], "app_not_ready", /still loading/],
    [[400, "ITEM_ERROR", "ITEM_LOCKED"], "provider_error", /unlock it at the bank/],
  ] as const) {
    plaid.failures.set("/accounts/balance/get", failure);
    const before = plaid.calls.length;
    const result = await run("plaid.get_balances");
    assert.deepEqual([result.ok, result.error], [false, error]);
    assert.match(result.detail!, detail);
    assert.doesNotMatch(JSON.stringify(result), /SECRET/);
    assert.equal(plaid.calls.length, before + 1, "never retried");
  }
});

test("an expired bank sign-in asks to reconnect, keeps the same Item and never exchanges again", async (t) => {
  const { plaid, connect, run, row, start, page, member, queued } = await setup(t);
  const { id, connectedAccountId } = await connect();
  plaid.expireLogin(connectedAccountId);
  await assert.rejects(() => run("plaid.get_balances"), /sign-in expired.*Retry once to send the user a link/);
  assert.equal((await row(id))?.status, "expired");

  // Leaving the bank's page keeps the account expired and the Item in place.
  const left = await start(member, { connectionId: id });
  assert.equal((await page()).accounts[0]?.status, "reconnecting");
  plaid.finish(left.connectionRequestId, { exit: true });
  assert.equal((await page()).accounts[0]?.status, "expired");
  assert.ok(plaid.items.has(connectedAccountId));

  const again = await start(member, { connectionId: id });
  const link = plaid.calls.filter(({ path }) => path === "/link/token/create").at(-1)!.body;
  assert.ok(link.access_token && !link.products, "Plaid's update mode");
  plaid.finish(again.connectionRequestId);
  assert.equal((await page()).accounts[0]?.status, "active");
  assert.equal((await row(id))?.connectedAccountId, connectedAccountId);
  assert.equal(plaid.calls.filter(({ path }) => path === "/item/public_token/exchange").length, 1);
  assert.equal(plaid.calls.some(({ path }) => path === "/item/remove"), false);
  assert.deepEqual(await queued(), []);
  assert.equal((await run("plaid.get_balances")).ok, true);
});

test("reconnecting a bank that was removed at Plaid connects it as new", async (t) => {
  const { plaid, connect, run, row, start, page, member, stored } = await setup(t);
  const { id, connectedAccountId } = await connect();
  plaid.items.delete(connectedAccountId!);
  await assert.rejects(() => run("plaid.list_accounts"), /sign-in expired/);
  const again = await start(member, { connectionId: id });
  assert.deepEqual(plaid.calls.at(-1)!.body.products, ["transactions"]);
  plaid.finish(again.connectionRequestId);
  assert.equal((await page()).accounts[0]?.status, "active");
  const now = (await row(id))!.connectedAccountId;
  assert.notEqual(now, connectedAccountId);
  assert.equal((await stored()).some(({ cacheKey }) => cacheKey === connectedAccountId), false);
  await retryPlaidRemovals();
  assert.ok(plaid.items.has(now), "clearing the old one leaves the new one alone");
});

test("an admin who reconnects a team bank uses their own login, so the first Item is removed", async (t) => {
  const { plaid, connect, start, page, row, admin, member } = await setup(t);
  const { id, connectedAccountId } = await connect(member, "team");
  await markConnectionExpired({ id, connectedAccountId: connectedAccountId! });
  const again = await start(admin, { connectionId: id });
  assert.equal(plaid.items.has(connectedAccountId), false);
  plaid.finish(again.connectionRequestId);
  assert.equal((await page(admin)).accounts[0]?.status, "active");
  assert.notEqual((await row(id))?.connectedAccountId, connectedAccountId);
});

test("disconnecting removes the Item, and a removal Plaid did not answer is tried again", async (t) => {
  const { plaid, connect, member, stored, queued } = await setup(t);
  const first = await connect();
  assert.deepEqual(await disconnectServiceAccount(member, "plaid", first.id), { ok: true });
  assert.equal(plaid.items.size, 0);
  assert.deepEqual(await queued(), []);

  const second = await connect();
  plaid.failures.set("/item/remove", [500, "API_ERROR", "INTERNAL_SERVER_ERROR"]);
  assert.deepEqual(await disconnectServiceAccount(member, "plaid", second.id), { ok: true });
  assert.equal((await queued()).length, 1);
  await retryPlaidRemovals();
  assert.equal(plaid.items.size, 1);
  assert.ok((await stored()).some(({ cacheKey }) => cacheKey === second.connectedAccountId), "the token is kept until Plaid confirms");
  const attempts = plaid.calls.filter(({ path }) => path === "/item/remove").length;
  await retryPlaidRemovals();
  assert.equal(plaid.calls.filter(({ path }) => path === "/item/remove").length, attempts, "not before the next hour");
  plaid.failures.clear();
  await retryPlaidRemovals(new Date(Date.now() + 61 * 60_000));
  assert.equal(plaid.items.size, 0);
  assert.equal((await stored()).some(({ cacheKey }) => cacheKey === second.connectedAccountId), false);
  assert.deepEqual(await queued(), []);
});

test("a member who leaves and a deleted team take their banks with them, also while the flag is off", async (t) => {
  const { plaid, connect, member, admin, orgId, queued, start } = await setup(t);
  await connect();
  await connect(admin, "team");
  const unfinished = await start(admin, { scope: "team" });
  process.env.WAKA_FLAG_BANK_ACCOUNTS = "0";
  await db.delete(tables.member).where(eq(tables.member.id, member.memberId));
  await retryPlaidRemovals();
  assert.equal(plaid.items.size, 1);
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await retryPlaidRemovals();
  assert.equal(plaid.items.size, 0);
  assert.deepEqual(await queued(), [], "a sign-in that never finished leaves nothing behind either");
  assert.ok(unfinished.connectionRequestId);
});

test("a sign-in replaced by a newer one does not remove the bank both are for", async (t) => {
  const { plaid, connect, row } = await setup(t);
  const { id, connectedAccountId, remoteUserId } = await connect();
  const project = withPlaidProject(new OomolProjectClient({ baseUrl: "https://connector.example.test", projectApiKey: "k", teamApiKey: "k", projectId: "fixture" }));
  await project.disconnect({ userId: remoteUserId, providerConfigId: "plaid-sandbox", connectedAccountId: connectedAccountId! });
  assert.ok(plaid.items.has(connectedAccountId));
  // Someone else's subject cannot read it either.
  await assert.rejects(() => project.execute({ actionId: "plaid.list_accounts", userId: "someone", providerConfigId: "plaid-sandbox", connectedAccountId: connectedAccountId!, input: {} }),
    (error) => error instanceof OomolConnectorError && error.errorCode === "connected_account_not_found");
  await deleteConnections(eq(tables.connection.id, id));
  assert.equal(await row(id), undefined);
});

test("without the flag nothing can be connected or read, but an account can still be disconnected", async (t) => {
  const { plaid, connect, run, page, member, admin } = await setup(t);
  const { id } = await connect();
  process.env.WAKA_FLAG_BANK_ACCOUNTS = "0";
  const reads = plaid.calls.length;
  await assert.rejects(() => run("plaid.list_accounts"));
  assert.equal(plaid.calls.length, reads);
  assert.deepEqual((await page()).service.modes, ["unavailable"]);
  assert.equal((await startCatalogOAuth(member, "plaid", { scope: "personal" })).ok, false);
  const [mine, theirs] = await Promise.all([member, admin].map(listConnectorCatalog));
  assert.ok(!("ok" in mine!) && mine.services.some(({ service }) => service === "plaid"), "listed while an account is left");
  assert.ok(!("ok" in theirs!) && !theirs.services.some(({ service }) => service === "plaid"));
  assert.deepEqual(await disconnectServiceAccount(member, "plaid", id), { ok: true });
  assert.equal(plaid.items.size, 0);
});

test("without the Plaid variables the feature is absent", async (t) => {
  const { member, plaid } = await setup(t);
  for (const missing of ["PLAID_CLIENT_ID", "PLAID_SECRET", "PLAID_ENV"]) {
    Object.assign(process.env, ENV, { [missing]: "" });
    const base = new OomolTeamClient({ baseUrl: "https://connector.example.test", apiKey: "k" });
    assert.equal(withPlaidCatalog(base, member.organizationId), base);
    const listed = await listConnectorCatalog(member);
    assert.ok(!("ok" in listed) && !listed.services.some(({ service }) => service === "plaid"));
    assert.equal((await startCatalogOAuth(member, "plaid", { scope: "personal" })).ok, false);
    assert.equal(await retryPlaidRemovals(), 0);
  }
  Object.assign(process.env, ENV, { PLAID_ENV: "development" });
  assert.equal(await retryPlaidRemovals(), 0);
  assert.equal(plaid.calls.length, 0);
});

test("the native app, which shows only the description, says where bank data goes", () => {
  assert.match(plaidService(true).description ?? "", /AI model provider/);
  assert.match(plaidService(true, "zh").description ?? "", /AI 模型提供商/);
});

test("search finds banks by what people call them and leaves other searches alone", async (t) => {
  const { orgId } = await setup(t);
  const catalog = withPlaidCatalog(new OomolTeamClient({ baseUrl: "https://connector.example.test", apiKey: "k" }), orgId);
  const search = async (q: string, service?: string) => ((await catalog.mcp("tools/call", { name: "connector_search_actions", arguments: { q, ...(service && { service }) } })) as
    { structuredContent: { actions: { service: string }[] } }).structuredContent.actions.map((action) => action.service);
  for (const q of ["bank account balance", "我的银行余额", "extrato do banco", "Bankkonto"]) assert.equal((await search(q))[0], "plaid", q);
  assert.deepEqual([(await search("Stripe balance"))[0], (await search("Stripe balance")).at(-1)], ["stripe", "plaid"]);
  assert.deepEqual(await search("send an email"), ["stripe"]);
  assert.deepEqual(await search("balance", "stripe"), ["stripe"]);
  assert.deepEqual(new Set(await search("anything", "plaid")), new Set(["plaid"]));
});

test("every action is a read that needs no card, and members can change that per tool", async () => {
  assert.deepEqual(PLAID_ACTIONS.map(({ actionId, operationType }) => [actionId, operationType]),
    [["plaid.list_accounts", "read"], ["plaid.get_balances", "read"], ["plaid.list_transactions", "read"]]);
  for (const action of PLAID_ACTIONS) assert.equal(defaultConnectorToolPolicy(action, action.actionId), "auto");
  assert.equal((await connectorToolCatalog("plaid", AbortSignal.timeout(5_000))).size, 3);
});

test("bank data cannot become live data in a Doc or Site", async (t) => {
  const { connect, member, orgId } = await setup(t);
  const { id } = await connect();
  assert.equal(await docDataAccess(orgId, { memberId: member.memberId, connectionId: id, customApiId: null, mcpServerId: null, operation: "plaid.get_balances" }), null);
});
