// Level 3: the real Plaid sandbox, through the same functions the web and the agent use. Set WAKA_REAL_PLAID=1 and the
// PLAID_* variables. Only the bank's page is not opened: a sandbox public token stands in for the one its session returns.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { OomolTeamClient } from "@waka/connector-client";
import { db, requireRow, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq, like } from "drizzle-orm";
import type { ToolContext } from "eve/tools";

import { connectorTools } from "../../agent/integrations/connectors";
import { memberAuth } from "../../agent/lib/whatsapp-auth";
import { disconnectServiceAccount, listServiceAccounts, setOomolTeamClientForTests, startCatalogOAuth } from "../api/catalog-connection";
import { plaidConfigFromEnv, plaidRequest } from "./client";
import { readItem } from "./tokens";

const enabled = process.env.WAKA_REAL_PLAID === "1";
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

after(() => db.$client.end());

test("connects, reads and disconnects a sandbox bank", { skip: enabled ? false : "set WAKA_REAL_PLAID=1", timeout: 240_000 }, async (t) => {
  const config = plaidConfigFromEnv();
  assert.ok(config, "set PLAID_CLIENT_ID, PLAID_SECRET and PLAID_ENV");
  assert.equal(config.environment, "sandbox", "this test never runs against real banks");
  Object.assign(process.env, {
    WAKA_FLAG_BANK_ACCOUNTS: "1", CHANNEL_SECRET_KEY: "test-channel-secret-key-32chars!!", BETTER_AUTH_URL: "http://localhost:3000",
    OOMOL_PERSONAL_API_KEY: "unused", OOMOL_PROJECT_API_KEY: "unused", OOMOL_PROJECT_ID: "unused", OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test",
  });
  const call = (path: string, body: Record<string, unknown>) => plaidRequest(config, path, body);
  const realFetch = globalThis.fetch;
  let finished: string | null = null, sent = 0;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.hostname === "connector.example.test") return Response.json({ success: true, data: [], meta: { totalCount: 0 } });
    if (url.hostname === "sandbox.plaid.com") sent += 1;
    const response = await realFetch(input, init);
    if (url.pathname !== "/link/token/get" || !finished) return response;
    const now = new Date().toISOString();
    return Response.json({ ...await response.json() as object, link_sessions: [{ link_session_id: "stand-in", started_at: now, finished_at: now, results: { item_add_results: [{ public_token: finished }] } }] });
  });
  setOomolTeamClientForTests(new OomolTeamClient({ baseUrl: "https://connector.example.test", apiKey: "unused" }));

  const orgId = await makeTestOrg(), userId = await makeTestUser(), memberId = randomUUID();
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  let accessToken: string | null = null;
  t.after(async () => {
    if (accessToken) await call("/item/remove", { access_token: accessToken }).catch(() => {});
    setOomolTeamClientForTests(undefined);
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });
  const actor = { organizationId: orgId, userId, memberId, role: "member" };
  const accounts = async () => {
    const page = await listServiceAccounts(actor, "plaid");
    assert.ok(!("ok" in page), JSON.stringify(page));
    return page.accounts;
  };
  const current = memberAuth("waka-web", { orgId, memberId, userId });
  const run = async (actionId: string, input: Record<string, unknown> = {}) => {
    const context = { session: { id: randomUUID(), auth: { current, initiator: current } }, callId: randomUUID(), abortSignal: AbortSignal.timeout(90_000),
      getToken: async (provider: { getToken(input: unknown): Promise<unknown> }) => provider.getToken({}) } as unknown as ToolContext;
    return await connectorTools(process.env, context.session)!.connector_execute_action.execute({ actionId, input } as never, context) as unknown as
      { ok: boolean; error?: string; detail?: string; result: { output: { bank: string; total: number; nextOffset: number | null; accounts: Record<string, unknown>[]; rows: Record<string, unknown>[] } } };
  };

  // Connect.
  const started = await startCatalogOAuth(actor, "plaid", { scope: "personal" });
  assert.ok(started.ok, JSON.stringify(started));
  assert.equal(new URL(started.authorizationUrl).hostname, "secure.plaid.com");
  assert.deepEqual(await accounts(), [], "Plaid reports no finished session yet");
  finished = String((await call("/sandbox/public_token/create", {
    institution_id: "ins_109508", initial_products: ["transactions"],
    options: { override_username: "user_transactions_dynamic", override_password: "pass_good", transactions: { days_requested: 730 } },
  })).public_token);
  assert.equal((await accounts())[0]?.status, "active");
  const row = requireRow(await db.query.connection.findFirst({ where: { id: started.connectionId } }));
  const itemId = row.connectedAccountId;
  assert.ok(itemId);
  const token = (await readItem(config, itemId))!.accessToken;
  accessToken = token;
  const [sealed] = await db.select().from(tables.chatStateCache).where(and(like(tables.chatStateCache.keyPrefix, "openwaka:plaid-item:%"), eq(tables.chatStateCache.cacheKey, itemId)));
  assert.equal(sealed!.value.includes(token), false);
  console.log("connected:", started.authorizationUrl.replace(/hl\/.*/, "hl/…"));

  // Accounts and balances.
  const listed = (await run("plaid.list_accounts")).result.output;
  assert.ok(listed.accounts.length > 0);
  for (const account of listed.accounts) assert.match(String(account.lastDigits), /^\w{2,4}$/);
  const balances = (await run("plaid.get_balances")).result.output;
  assert.equal(balances.accounts.length, listed.accounts.length);
  console.log(`bank: ${listed.bank}, ${listed.accounts.length} accounts; first balance:`, JSON.stringify({ ...balances.accounts[0], accountId: "…" }));

  // Transactions: they load for a moment after connecting, then every page once. Plaid limits reads per bank and minute, so the pages are not too small.
  const range = { startDate: day(-90), endDate: day(0) };
  let first = await run("plaid.list_transactions", { ...range, limit: 25 }), waits = 0;
  while (!first.ok && first.error === "app_not_ready" && waits < 20) {
    waits += 1;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
    first = await run("plaid.list_transactions", { ...range, limit: 25 });
  }
  assert.ok(first.ok, JSON.stringify(first));
  const seen = new Map<unknown, Record<string, unknown>>();
  let page = first.result.output, pages = 0, rows = 0;
  for (;;) {
    pages += 1;
    rows += page.rows.length;
    for (const item of page.rows) seen.set(item.transactionId, item);
    if (page.nextOffset === null) break;
    const following = await run("plaid.list_transactions", { ...range, limit: 25, offset: page.nextOffset });
    assert.ok(following.ok, JSON.stringify(following));
    page = following.result.output;
  }
  assert.equal(rows, page.total);
  assert.equal(seen.size, page.total, "no page repeats a transaction");
  const all = [...seen.values()];
  for (const item of all) assert.ok(Number(item.amount) >= 0 && ["in", "out"].includes(String(item.direction)) && item.currency, JSON.stringify(item));
  console.log(`transactions: ${page.total} in ${pages} pages, ${all.filter((item) => item.pending).length} pending, ${all.filter((item) => item.direction === "in").length} in; not ready ${waits} times`);

  const everything = JSON.stringify([started, row, listed, balances, all, await accounts()]);
  assert.equal(everything.includes(token) || everything.includes(config.secret), false);

  // An expired bank sign-in, and Plaid's update mode for it.
  await call("/sandbox/item/reset_login", { access_token: accessToken });
  await assert.rejects(() => run("plaid.get_balances"), /sign-in expired/);
  assert.equal((await accounts())[0]?.status, "expired");
  const again = await startCatalogOAuth(actor, "plaid", { connectionId: row.id });
  assert.ok(again.ok, JSON.stringify(again));
  console.log("expired sign-in: reported, and Plaid opened a reconnect session");

  // Disconnect.
  assert.deepEqual(await disconnectServiceAccount(actor, "plaid", row.id), { ok: true });
  await assert.rejects(() => call("/item/get", { access_token: accessToken }), (error: { errorCode?: string }) => error.errorCode === "connected_account_not_found");
  assert.equal(await readItem(config, itemId), null);
  assert.deepEqual(await accounts(), []);
  accessToken = null;
  console.log(`disconnected: Plaid no longer knows the Item. ${sent} requests in all`);
});
