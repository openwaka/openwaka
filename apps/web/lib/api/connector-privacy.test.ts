import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import type { EmailMessage } from "../email";
import { connectorPrivacyResponse } from "./connector-privacy";

const secret = "store-app-secret";
const env = {
  WAKA_CONNECTOR_OAUTH_APPS: JSON.stringify({ nuvemshop: { clientId: "1", clientSecret: secret }, bling: { clientId: "2", clientSecret: "other" } }),
  WAKA_PRIVACY_CONTACT: " privacy@example.com ",
};
const customer = { id: 77, name: "Ana Souza", email: "ana@example.com", phone: "+5511999990000", identification: "12345678909" };

function harness(options: { env?: Record<string, string | undefined>; fail?: boolean; sender?: null } = {}) {
  const sent: EmailMessage[] = [];
  const sender = async (message: EmailMessage) => {
    if (options.fail) throw new Error("email_send_failed");
    sent.push(message);
  };
  const post = (kind: string, payload: unknown, change: { service?: string; signature?: string | null } = {}) => {
    const body = typeof payload === "string" ? payload : JSON.stringify(payload);
    const signature = change.signature === undefined ? createHmac("sha256", secret).update(body).digest("hex") : change.signature;
    return connectorPrivacyResponse(
      new Request("https://waka.example/x", { method: "POST", body, headers: signature === null ? {} : { "x-linkedstore-hmac-sha256": signature } }),
      change.service ?? "nuvemshop", kind, { env: options.env ?? env, sender: options.sender === null ? null : sender },
    );
  };
  return { sent, post };
}

test("each request reaches the privacy contact with identifiers only", async () => {
  const { sent, post } = harness();
  assert.equal((await post("store-redact", { store_id: 123 })).status, 200);
  assert.equal((await post("customer-redact", { store_id: 123, customer, orders_to_redact: [213, 3415] })).status, 200);
  assert.equal((await post("customer-data-request", { store_id: "123", customer, orders_requested: [9], checkouts_requested: [214],
    drafts_orders_requested: [10], data_request: { id: 456 } })).status, 200);
  assert.deepEqual(sent.map((message) => message.to), Array(3).fill("privacy@example.com"));
  assert.match(sent[0].text, /Delete the data held for this store\.\n\nService: nuvemshop\nStore ID: 123\nReference: [a-f0-9]{12}$/);
  assert.match(sent[1].text, /Customer ID: 77\nOrders: 213, 3415\n/);
  assert.match(sent[2].text, /Customer ID: 77\nRequest ID: 456\nOrders: 9\nCheckouts: 214\nDraft orders: 10\n/);
  for (const message of sent) {
    for (const value of ["Ana", "ana@example.com", "99999", "12345678909", secret]) assert.ok(!(message.subject + message.text + message.html).includes(value), value);
  }
});

test("a repeated request keeps one key, and different requests never share one", async () => {
  const { sent, post } = harness();
  for (const [kind, id] of [["store-redact", 1], ["store-redact", 1], ["store-redact", 2], ["customer-redact", 1]] as const) await post(kind, { store_id: id });
  const [first, again, ...others] = sent.map((message) => message.idempotencyKey);
  assert.equal(first, again);
  assert.deepEqual(sent[0], sent[1]);
  assert.equal(new Set([first, ...others]).size, 3);
});

test("a request without a customer ID still reaches a person", async () => {
  const { sent, post } = harness();
  for (const payload of [{ store_id: 1 }, { store_id: 1, customer: null, orders_to_redact: null }, { store_id: 1, customer: { id: null, email: customer.email } }]) {
    assert.equal((await post("customer-redact", payload)).status, 200);
    assert.match(sent.at(-1)!.text, /Customer ID: not given/);
  }
});

test("only the app's signature over the exact body is accepted", async () => {
  const { sent, post } = harness();
  const body = JSON.stringify({ store_id: 123 });
  const signed = (value: string, key = secret) => createHmac("sha256", key).update(value).digest("hex");
  for (const signature of [null, "", "abc", signed(body, "other"), signed(body + " "), signed(body).slice(2), "z".repeat(64)]) {
    assert.equal((await post("store-redact", body, { signature })).status, 401, String(signature));
  }
  assert.equal((await post("store-redact", body, { signature: signed(body).toUpperCase() })).status, 200);
  assert.equal(sent.length, 1);
});

test("unknown addresses and unconfigured deployments answer 404", async () => {
  const { sent, post } = harness();
  for (const [kind, service] of [["other", "nuvemshop"], ["constructor", "nuvemshop"], ["store-redact", "bling"], ["store-redact", "toString"]]) {
    assert.equal((await post(kind, { store_id: 1 }, { service })).status, 404, `${service}/${kind}`);
  }
  for (const missing of [{ ...env, WAKA_PRIVACY_CONTACT: " " }, { ...env, WAKA_CONNECTOR_OAUTH_APPS: "" }, { WAKA_PRIVACY_CONTACT: "a@b.c" }]) {
    assert.equal((await harness({ env: missing }).post("store-redact", { store_id: 1 })).status, 404);
  }
  assert.equal(sent.length, 0);
});

test("a signed body that is too large or unusable is refused", async () => {
  const { sent, post } = harness();
  assert.equal((await post("store-redact", { store_id: 1, pad: "x".repeat(64 * 1024) })).status, 413);
  for (const payload of ["", "not json", "[]", "{}", { store_id: null }, { store_id: 1.5 }, { store_id: "1\nBcc: x@example.com" }, { store_id: 1, orders_to_redact: ["<b>"] }]) {
    assert.equal((await post("store-redact", payload)).status, 400, JSON.stringify(payload));
  }
  assert.equal(sent.length, 0);
});

test("the service is asked to repeat a request whose email was not accepted", async () => {
  for (const options of [{ fail: true }, { sender: null }] as const) {
    const response = await harness(options).post("store-redact", { store_id: 1 });
    assert.equal(response.status, 503);
    assert.equal(await response.text(), "");
  }
});
