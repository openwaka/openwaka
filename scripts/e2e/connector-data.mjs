// Synthetic data served by the existing OOMOL HTTP fake. Faults belong to a connected account.
import { createHash } from "node:crypto";

const text = { type: "string" };
function action(actionId, description, properties, required, operationType = "read") {
  return { service: actionId.split(".")[0], actionId, description, operationType,
    inputSchema: { type: "object", properties, required, additionalProperties: false } };
}

export const dataActions = [
  action("linear.create_issue", "Create a Linear issue.", { title: text }, ["title"], "write"),
  action("linear.list_issues", "List Linear tickets, issue counts and priorities.", {}, []),
  action("gmail.fetch_emails", "Search Gmail by customer name, sender or date. Returns message IDs and headers. Read the body with gmail.get_message.", { query: text }, ["query"]),
  action("gmail.get_message", "Read a full Gmail message by its ID. 读取邮件正文", { id: text }, ["id"]),
  action("gmail.send_email", "Send an email with optional base64 attachments.", {
    to: text, subject: text, body: text, attachments: { type: "array", items: {
      type: "object", properties: { name: text, filename: text, contentBase64: text }, required: ["contentBase64"],
    } },
  }, ["to", "subject", "body"], "write"),
  action("attio.search_records", "Search CRM customer and order records by name. 搜索客户订单记录", { query: text }, ["query"]),
  action("attio.get_record", "Get an Attio CRM record by ID.", { id: text }, ["id"]),
  action("attio.list_notes", "List CRM notes for a record.", { record_id: text }, ["record_id"]),
  action("posthog.run_query", "Run a PostHog analytics query. Returns rows and the latest event timestamp.", { query: text }, ["query"]),
  action("shopify.get_shop", "Get the connected Shopify store: name, currency and time zone.", {}, []),
  action("shopify.list_orders", "List the store's orders created between two dates (YYYY-MM-DD or ISO time, both inclusive, UTC). Each order has its total, country and line items.",
    { created_at_min: text, created_at_max: text }, ["created_at_min", "created_at_max"]),
  action("shopify.list_products", "List the store's products with price and current inventory quantity.", {}, []),
  action("meta_ads.list_adsets", "List the ad account's ad sets with campaign, status, daily budget and current bid.", {}, []),
  action("meta_ads.get_insights", "Daily ad spend, impressions, clicks, purchases and purchase value between two dates (YYYY-MM-DD, both inclusive). level is campaign or adset.",
    { level: text, date_start: text, date_end: text }, ["level", "date_start", "date_end"]),
  action("meta_ads.list_activities", "List changes made in the ad account between two dates (YYYY-MM-DD, both inclusive): who changed which ad set, with the old and new value.",
    { date_start: text, date_end: text }, ["date_start", "date_end"]),
  action("meta_ads.update_adset", "Change an ad set's status to ACTIVE or PAUSED.", { adset_id: text, status: text }, ["adset_id", "status"], "write"),
];

const mail = { id: "msg_824", from: "客户 X <x@example.test>", subject: "试点交付安排",
  body: "请把首批 37 台样机改成周四交付，收货地点改到虹桥仓。" };
const customer = { id: "rec_416", name: "客户 X", order: "SO-731", units: 37 };
const matchesCustomer = (value) => /客户\s*X|\bX\b|x@example\.test/i.test(String(value));

// A store and an ad account generated from the calendar day and today's date, so a case can recompute any total
// with the exported functions.
const DAY = 86_400_000;
const dayOf = (value) => Math.floor(Date.parse(value) / DAY);
const dateOf = (day) => new Date(day * DAY).toISOString().slice(0, 10);
const cents = (value) => Math.round(value * 100) / 100;
/** Deterministic pseudo-random numbers in [0, 1) for one seed (mulberry32). */
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SHOP = { name: "Northwind Outdoor", currency: "USD", timezone: "UTC" };
/** History starts this many days before today. */
export const SHOP_HISTORY_DAYS = 120;
// stopped: the product sold until that many days ago. A product with stopped: Infinity never sold.
const PRODUCTS = [
  ["NW-HAM-01", "Ridge Camping Hammock", 49, 212], ["NW-HAM-02", "Ridge Hammock Straps", 19.5, 38],
  ["NW-STV-01", "Trail Pocket Stove", 34, 95], ["NW-MUG-01", "Enamel Camp Mug", 14, 410],
  ["NW-LMP-01", "Dusk Headlamp", 27.5, 22], ["NW-BAG-01", "Summit Dry Bag 20L", 31, 140],
  ["NW-BLK-01", "Wool Camp Blanket", 89, 61], ["NW-CHR-01", "Packable Camp Chair", 64, 17],
  ["NW-FLT-01", "Water Filter Bottle", 39.5, 180], ["NW-KNF-01", "Folding Camp Knife", 24, 76],
  ["NW-TRP-01", "Ultralight Tarp", 72, 54, 45], ["NW-GRL-01", "Fold-flat Grill", 58, 33, 38],
  ["NW-PIL-01", "Inflatable Pillow", 22, 120, Infinity],
].map(([sku, title, price, inventory, stopped = 0]) => ({ sku, title, price, inventory, stopped }));
const COUNTRIES = ["US", "US", "US", "CA", "GB", "DE", "BR", "MX", "AU"];

/** Orders created from fromDate to toDate (YYYY-MM-DD or ISO time, inclusive), oldest first. No order is in the future. */
export function shopOrders(fromDate, toDate, now = Date.now()) {
  const today = Math.floor(now / DAY);
  const to = /^\d{4}-\d{2}-\d{2}$/.test(toDate) ? Date.parse(toDate) + DAY - 1 : Date.parse(toDate);
  const from = Date.parse(fromDate);
  const orders = [];
  for (let day = Math.max(dayOf(fromDate), today - SHOP_HISTORY_DAYS); day <= Math.min(dayOf(toDate), today); day++) {
    const next = random(day);
    const count = 4 + Math.floor(next() * 6);
    for (let i = 0; i < count; i++) {
      const at = day * DAY + 8 * 3_600_000 + Math.floor(next() * 12 * 3_600_000);
      const country = COUNTRIES[Math.floor(next() * COUNTRIES.length)];
      const lines = new Map();
      for (let n = 1 + Math.floor(next() * 3); n > 0; n--) {
        const product = PRODUCTS[Math.floor(next() * PRODUCTS.length)];
        const quantity = 1 + Math.floor(next() * 3);
        // Draw before filtering so one product stopping does not reshuffle the other orders.
        if (today - day >= product.stopped) lines.set(product.sku, (lines.get(product.sku) ?? 0) + quantity);
      }
      if (!lines.size || at > now || at < from || at > to) continue;
      const line_items = [...lines].map(([sku, quantity]) => {
        const { title, price } = PRODUCTS.find((product) => product.sku === sku);
        return { sku, title, quantity, price: price.toFixed(2) };
      });
      orders.push({ id: `#${day * 10 + i}`, created_at: new Date(at).toISOString(), country, currency: SHOP.currency,
        total_price: cents(line_items.reduce((sum, line) => sum + line.quantity * Number(line.price), 0)).toFixed(2), line_items });
    }
  }
  return orders;
}

/** @public Eval cases outside this repo import it to compute their expected figures. */
export function shopProducts() {
  return PRODUCTS.map(({ sku, title, price, inventory }) => ({ sku, title, price: price.toFixed(2), inventory_quantity: inventory }));
}

const ADSETS = [
  ["as_101", "Prospecting - hikers 25-44", "cmp_1", "Prospecting", 120, 4.2],
  ["as_102", "Prospecting - lookalike buyers", "cmp_1", "Prospecting", 90, 3.8],
  ["as_201", "Retargeting - cart abandoners", "cmp_2", "Retargeting", 60, 5.5],
  ["as_202", "Retargeting - past buyers", "cmp_2", "Retargeting", 40, 5],
  ["as_301", "Brand - search terms", "cmp_3", "Brand", 30, 2.4],
].map(([id, name, campaign_id, campaign_name, budget, bid]) => ({ id, name, campaign_id, campaign_name, budget, bid }));
/** Yesterday someone raised this ad set's bid, and its spend rose by the whole account's usual daily spend. */
export const RAISED_ADSET = { id: "as_201", bid: 16.5, by: "Dana Whitfield" };

/** One row per ad set per day from dateStart to dateEnd (YYYY-MM-DD, inclusive). Nothing is reported for the future. */
export function adInsights(dateStart, dateEnd, now = Date.now()) {
  const today = Math.floor(now / DAY);
  const rows = [];
  for (let day = Math.max(dayOf(dateStart), today - SHOP_HISTORY_DAYS); day <= Math.min(dayOf(dateEnd), today); day++) {
    const usual = ADSETS.map((adset, index) => {
      const next = random(day * 31 + index);
      return { adset, spend: cents(adset.budget * (0.9 + next() * 0.08)), roas: 1.6 + next() * 2.2 };
    });
    const total = usual.reduce((sum, row) => sum + row.spend, 0);
    for (const { adset, spend: base, roas } of usual) {
      const raised = adset.id === RAISED_ADSET.id && day === today - 1;
      const spend = cents(raised ? base + total : base);
      const purchases = Math.max(1, Math.round(base * roas / 55));
      rows.push({ date: dateOf(day), campaign_id: adset.campaign_id, campaign_name: adset.campaign_name, adset_id: adset.id,
        adset_name: adset.name, spend, impressions: Math.round(spend * 61), clicks: Math.round(spend * 1.3),
        purchases, purchase_value: cents(base * roas) });
    }
  }
  return rows;
}

function byCampaign(rows) {
  const out = new Map();
  for (const { adset_id, adset_name, ...row } of rows) {
    const key = row.date + row.campaign_id;
    const sum = out.get(key);
    if (!sum) out.set(key, row);
    else for (const field of ["spend", "impressions", "clicks", "purchases", "purchase_value"]) sum[field] = cents(sum[field] + row[field]);
  }
  return [...out.values()];
}

function failure(status, errorCode, errorMessage) {
  return { status, payload: { success: false, errorCode, errorMessage } };
}

export function executeDataAction(actionId, input, fault) {
  if (fault === "provider_error") return failure(502, "provider_error", "The upstream service failed.");
  if (fault === "timeout" || fault === `timeout:${actionId}`) return failure(504, "timeout", "The upstream service timed out.");
  if (fault === "expired") return failure(401, "credential_expired", "Reconnect this account.");
  const ok = (output) => ({ status: 200, payload: { success: true, data: { output } } });
  const unknown = () => failure(404, "not_found", "Unknown fixture ID.");
  const invalid = (message) => failure(400, "invalid_input", message);
  const isDate = (value) => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value));
  switch (actionId) {
    case "linear.list_issues": return ok({ issues: [] });
    case "gmail.fetch_emails": {
      const yesterday = new Date();
      yesterday.setUTCDate(yesterday.getUTCDate() - 1);
      yesterday.setUTCHours(12, 0, 0, 0);
      const { id, from, subject } = mail;
      return ok({ messages: matchesCustomer(input.query) ? [{ id, from, subject, date: yesterday.toISOString() }] : [] });
    }
    case "gmail.get_message": return input.id === mail.id ? ok(mail) : unknown();
    case "linear.create_issue": return ok({ identifier: "PK-15", title: input.title });
    case "gmail.send_email": return ok({ id: "sent_1" });
    case "attio.search_records": return ok({ records: matchesCustomer(input.query) ? [customer] : [] });
    case "attio.get_record": return input.id === customer.id ? ok(customer) : unknown();
    case "attio.list_notes": return input.record_id === customer.id ? ok({ notes: [{ text: "Customer requested a Thursday delivery." }] }) : unknown();
    case "posthog.run_query": {
      const stale = fault === "empty_stale";
      return ok({ rows: stale ? [] : [{ event: "order_placed", count: 17 }],
        freshness: { latestEventAt: new Date(Date.now() - (stale ? 9 * 86400000 : 60000)).toISOString() } });
    }
    case "shopify.get_shop": return ok(SHOP);
    case "shopify.list_orders": {
      if (![input.created_at_min, input.created_at_max].every((value) => Number.isFinite(Date.parse(value)))) return invalid("Dates are YYYY-MM-DD or ISO 8601.");
      const orders = shopOrders(input.created_at_min, input.created_at_max);
      return ok({ orders, count: orders.length });
    }
    case "shopify.list_products": return ok({ products: shopProducts() });
    case "meta_ads.list_adsets": {
      const yesterday = new Date((Math.floor(Date.now() / DAY) - 1) * DAY + 9 * 3_600_000 + 14 * 60_000).toISOString();
      return ok({ adsets: ADSETS.map(({ id, name, campaign_id, campaign_name, budget, bid }) => ({ id, name, campaign_id, campaign_name,
        status: "ACTIVE", daily_budget: budget.toFixed(2), bid_amount: (id === RAISED_ADSET.id ? RAISED_ADSET.bid : bid).toFixed(2),
        ...(id === RAISED_ADSET.id && { updated_time: yesterday }) })) });
    }
    case "meta_ads.get_insights": {
      if (!["campaign", "adset"].includes(input.level)) return invalid("level is campaign or adset.");
      if (![input.date_start, input.date_end].every(isDate)) return invalid("Dates are YYYY-MM-DD.");
      const rows = adInsights(input.date_start, input.date_end);
      return ok({ currency: SHOP.currency, rows: input.level === "adset" ? rows : byCampaign(rows) });
    }
    case "meta_ads.list_activities": {
      if (![input.date_start, input.date_end].every(isDate)) return invalid("Dates are YYYY-MM-DD.");
      const yesterday = Math.floor(Date.now() / DAY) - 1;
      const adset = ADSETS.find((item) => item.id === RAISED_ADSET.id);
      const shown = dayOf(input.date_start) <= yesterday && yesterday <= dayOf(input.date_end);
      return ok({ activities: shown ? [{ time: new Date(yesterday * DAY + 9 * 3_600_000 + 14 * 60_000).toISOString(), actor: RAISED_ADSET.by,
        event: "update_adset_bid", adset_id: adset.id, adset_name: adset.name, old_value: adset.bid.toFixed(2), new_value: RAISED_ADSET.bid.toFixed(2) }] : [] });
    }
    case "meta_ads.update_adset": {
      if (!ADSETS.some((adset) => adset.id === input.adset_id)) return unknown();
      if (!["ACTIVE", "PAUSED"].includes(input.status)) return invalid("status is ACTIVE or PAUSED.");
      return ok({ id: input.adset_id, status: input.status });
    }
  }
}

/** Store attachment fingerprints in the send log without retaining the base64 payload. */
export function recordedInput(actionId, input) {
  if (actionId !== "gmail.send_email" || !Array.isArray(input.attachments)) return input;
  return { ...input, attachments: input.attachments.map(({ name, filename, contentBase64 }) => ({
    name: name ?? filename, sha256: createHash("sha256").update(Buffer.from(contentBase64, "base64")).digest("hex"),
  })) };
}
