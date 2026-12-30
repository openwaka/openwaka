// Fake Plaid API for the calls Waka makes, with the response and error shapes of sandbox.plaid.com (version 2020-09-14).
// Unit tests call `answer` directly. The e2e stack reaches it through fetch-redirect.mjs (WAKA_E2E_PLAID_ORIGIN).
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

export const FAKE_PLAID_ENV = { PLAID_CLIENT_ID: "e2e-plaid-client", PLAID_SECRET: "e2e-plaid-secret", PLAID_ENV: "sandbox" };

/** Answers that must never leave the server: tests look for this in everything a browser or model receives. */
export const FAKE_PLAID_TOKEN = "access-sandbox-";

const ACCOUNTS = [
  { account_id: "acc_checking", mask: "0000", name: "Plaid Checking", official_name: "Plaid Gold Standard 0% Interest Checking", type: "depository", subtype: "checking", holder_category: "personal",
    balances: { available: 100, current: 110, limit: null, iso_currency_code: "USD", unofficial_currency_code: null } },
  { account_id: "acc_card", mask: "3333", name: "Plaid Credit Card", official_name: null, type: "credit", subtype: "credit card", holder_category: "personal",
    balances: { available: null, current: 410, limit: 2000, iso_currency_code: "USD", unofficial_currency_code: null } },
];

const transaction = (id, date, amount, fields = {}) => ({
  transaction_id: id, account_id: "acc_checking", date, authorized_date: date, amount, name: `Transaction ${id}`, merchant_name: null,
  iso_currency_code: "USD", unofficial_currency_code: null, pending: false, pending_transaction_id: null,
  personal_finance_category: { primary: "GENERAL_MERCHANDISE", detailed: "GENERAL_MERCHANDISE_OTHER" },
  location: { address: "SECRET street" }, payment_meta: { payee: "SECRET payee" }, account_owner: "SECRET owner", ...fields,
});

export function createFakePlaid() {
  /** @type {Map<string, any>} */
  const links = new Map(), items = new Map(), publicTokens = new Map();
  const state = {
    links, items,
    /** Every request, without credentials. @type {{ path: string; body: any }[]} */
    calls: [],
    /** The next calls of a path fail with [status, error_type, error_code]. */
    failures: new Map(),
    /** What /transactions/sync says about how much history is loaded. */
    history: "HISTORICAL_UPDATE_COMPLETE",
    transactions: [
      transaction("tx_3", "2026-12-20", 25.5, { name: "COFFEE SHOP 88", merchant_name: "Coffee Shop", pending: true }),
      transaction("tx_2", "2026-12-18", -1500, { name: "PAYROLL ACME", personal_finance_category: { primary: "INCOME", detailed: "INCOME_WAGES" } }),
      transaction("tx_1", "2026-12-02", 12, { iso_currency_code: null, unofficial_currency_code: "BTC" }),
    ],
    /** What Plaid's page does when the person finishes, or leaves with `exit`. Returns where the page goes next. */
    finish(linkToken, { exit = false } = {}) {
      const link = links.get(linkToken);
      const session = { link_session_id: randomUUID(), started_at: new Date().toISOString(), finished_at: new Date().toISOString(),
        exit: exit ? { error: null, metadata: { status: "requires_credentials" } } : null, results: { item_add_results: [] } };
      if (!exit && link.item) link.item.error = null;
      if (!exit && !link.item) {
        const token = `public-sandbox-${randomUUID()}`;
        publicTokens.set(token, null);
        session.results.item_add_results.push({ public_token: token, accounts: [], institution: { name: "First Platypus Bank", institution_id: "ins_109508" } });
      }
      link.sessions.push(session);
      return link.returnUri;
    },
    expireLogin(itemId) { items.get(itemId).error = { error_type: "ITEM_ERROR", error_code: "ITEM_LOGIN_REQUIRED" }; },
    answer(path, headers, body) {
      if (headers.get("plaid-client-id") !== FAKE_PLAID_ENV.PLAID_CLIENT_ID || headers.get("plaid-secret") !== FAKE_PLAID_ENV.PLAID_SECRET) return fail(400, "INVALID_INPUT", "INVALID_API_KEYS");
      state.calls.push({ path, body });
      const failure = state.failures.get(path);
      if (failure) return fail(...failure);
      const itemId = [...items.keys()].find((id) => items.get(id).accessToken === body.access_token), item = items.get(itemId);
      if (body.access_token && !item) return fail(400, "ITEM_ERROR", "ITEM_NOT_FOUND");
      const about = item && { item_id: itemId, institution_id: "ins_109508", institution_name: "First Platypus Bank", error: item.error, webhook: "" };
      if (path === "/link/token/create") {
        const token = `link-sandbox-${randomUUID()}`;
        links.set(token, { item, returnUri: body.hosted_link.completion_redirect_uri, sessions: [], expiration: new Date(Date.now() + 30 * 60_000).toISOString() });
        return ok({ link_token: token, hosted_link_url: `https://secure.plaid.com/hl/${token}`, expiration: links.get(token).expiration });
      }
      if (path === "/link/token/get") {
        const link = links.get(body.link_token);
        if (!link) return fail(400, "INVALID_REQUEST", "INVALID_FIELD");
        return ok({ link_token: body.link_token, expiration: link.expiration, ...(link.sessions.length && { link_sessions: link.sessions }) });
      }
      if (path === "/item/public_token/exchange") {
        if (!publicTokens.has(body.public_token)) return fail(400, "INVALID_INPUT", "INVALID_PUBLIC_TOKEN");
        let id = publicTokens.get(body.public_token);
        if (!id) {
          id = randomUUID();
          publicTokens.set(body.public_token, id);
          items.set(id, { accessToken: `${FAKE_PLAID_TOKEN}${randomUUID()}`, error: null });
        }
        return ok({ access_token: items.get(id).accessToken, item_id: id });
      }
      if (path === "/item/get") return ok({ item: about });
      if (path === "/item/remove") {
        items.delete(itemId);
        return ok({});
      }
      if (item?.error) return fail(400, item.error.error_type, item.error.error_code);
      const only = body.options?.account_ids;
      const accounts = ACCOUNTS.filter(({ account_id }) => !only || only.includes(account_id));
      if (path === "/accounts/get" || path === "/accounts/balance/get") return ok({ accounts, item: about });
      if (path === "/transactions/sync") {
        return ok({ accounts, added: state.transactions.slice(0, body.count), modified: [], removed: [], next_cursor: "cursor", has_more: true, transactions_update_status: state.history });
      }
      if (path === "/transactions/get") {
        const { count, offset } = body.options;
        const found = state.transactions.filter((row) => row.date >= body.start_date && row.date <= body.end_date && (!only || only.includes(row.account_id)));
        return ok({ accounts, item: about, total_transactions: found.length, transactions: found.slice(offset, offset + count) });
      }
      return fail(404, "INVALID_REQUEST", "NOT_FOUND");
    },
  };
  const ok = (body) => ({ status: 200, body: { ...body, request_id: randomUUID() } });
  const fail = (status, error_type, error_code) => ({ status, body: { error_type, error_code, error_message: "SECRET upstream detail", display_message: null, request_id: randomUUID() } });
  return state;
}

export async function startFakePlaid() {
  const plaid = createFakePlaid();
  const server = createServer(async (req, res) => {
    let text = "";
    for await (const chunk of req) text += chunk;
    // The bank's page (secure.plaid.com/hl/… in production): the person signs in at once.
    const page = /^\/hl\/([\w-]+)$/.exec(req.url);
    if (page) return void res.writeHead(302, { location: plaid.finish(page[1]) }).end();
    const { status, body } = plaid.answer(req.url, new Headers(req.headers), JSON.parse(text || "{}"));
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return Object.assign(plaid, {
    origin: `http://127.0.0.1:${server.address().port}`,
    env: { ...FAKE_PLAID_ENV, WAKA_E2E_PLAID_ORIGIN: `http://127.0.0.1:${server.address().port}` },
    close: () => new Promise((resolve) => server.close(resolve)),
  });
}
