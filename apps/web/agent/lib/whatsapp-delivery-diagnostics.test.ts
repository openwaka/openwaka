import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";

import { setEventSink, type EventSink } from "../../lib/event-log";
import { recordWindowClosedStatuses } from "./scheduled-delivery";
import {
  formatWhatsappFailureDetail,
  inspectWhatsappSendResponse,
  logWhatsappFailedStatus,
  whatsappRecipientTraits,
  wrapWhatsappFetch,
} from "./whatsapp-delivery-diagnostics";

type EventRecord = Parameters<EventSink["emit"]>[0];

let records: EventRecord[];
let warnings: unknown[][];
const savedEnv = { ...process.env };
const originalWarn = console.warn;

beforeEach(() => {
  records = [];
  warnings = [];
  setEventSink({ emit: (record) => records.push(record), flush: async () => {} });
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT = "http://collector.test";
  delete process.env.VERCEL;
  console.warn = (...args: unknown[]) => {
    warnings.push(args);
  };
});

afterEach(() => {
  setEventSink(undefined);
  process.env = { ...savedEnv };
  console.warn = originalWarn;
});

const settle = () => new Promise((resolve) => setImmediate(resolve));

test("whatsappRecipientTraits classifies BR 13/12-digit, non-BR, BSUID, and empty values without returning digits", () => {
  assert.deepEqual(whatsappRecipientTraits("5511987654321"), {
    country: "BR", len: 13, has9: true, formatted: "country=BR len=13 has9=true",
  });
  assert.deepEqual(whatsappRecipientTraits("+551187654321"), {
    country: "BR", len: 12, has9: false, formatted: "country=BR len=12 has9=false",
  });
  assert.deepEqual(whatsappRecipientTraits("14155550134"), {
    country: "US", len: 11, has9: false, formatted: "country=US len=11 has9=false",
  });
  assert.deepEqual(whatsappRecipientTraits("BR.ENT.abc123"), {
    country: "BR", len: 0, has9: false, formatted: "country=BR len=0 has9=false",
  });
  assert.deepEqual(whatsappRecipientTraits(undefined), {
    country: "unknown", len: 0, has9: false, formatted: "country=unknown len=0 has9=false",
  });
});

test("logWhatsappFailedStatus logs 131026, 131049, 131047, and unknown codes without leaking phone or email PII", async () => {
  const phone12 = "551187654321";
  const phone13 = "5511987654321";
  const email = "client@example.test";

  logWhatsappFailedStatus({
    id: "wamid.1",
    status: "failed",
    recipient_id: phone12,
    errors: [{
      code: 131026,
      title: "Message undeliverable",
      error_data: { details: `Recipient +${phone12} (${email}) cannot receive message because of an extra long diagnostic tail that should be truncated cleanly` },
    }],
  });
  logWhatsappFailedStatus({
    id: "wamid.2",
    status: "failed",
    recipient_id: phone13,
    errors: [{ code: 131049, title: "This message was not delivered to maintain healthy ecosystem engagement." }],
  });
  logWhatsappFailedStatus({
    id: "wamid.3",
    status: "failed",
    recipient_id: phone13,
    errors: [{ code: 131047, title: "Re-engagement message" }],
  });
  logWhatsappFailedStatus({
    id: "wamid.4",
    status: "failed",
    recipient_id: "14155550134",
    errors: [{}],
  });

  await settle();
  assert.equal(records.length, 4);

  const [r1, r2, r3, r4] = records.map((r) => r.attributes);
  assert.equal(r1?.platform, "whatsapp");
  assert.equal(r1?.reason, "meta_131026");
  assert.match(String(r1?.detail), /\| country=BR len=12 has9=false$/);
  assert.ok(String(r1?.detail).length <= 100);

  assert.equal(r2?.reason, "meta_131049");
  assert.match(String(r2?.detail), /\| country=BR len=13 has9=true$/);
  assert.ok(String(r2?.detail).length <= 100);

  assert.equal(r3?.reason, "meta_131047");
  assert.match(String(r3?.detail), /Re-engagement message \| country=BR len=13 has9=true$/);

  assert.equal(r4?.reason, "meta_unknown");
  assert.equal(r4?.detail, "country=US len=11 has9=false");

  const serialized = JSON.stringify({ records, warnings });
  for (const sensitive of [phone12, phone13, "87654321", "987654321", "5550134", email]) {
    assert.ok(!serialized.includes(sensitive), `Sensitive token leaked in logs: ${sensitive}`);
  }
});

test("recordWindowClosedStatuses emits channel.send_failed for non-scheduled Meta failures too", async () => {
  const phoneNumberId = "10000099";
  const payload = {
    entry: [{
      changes: [{
        value: {
          metadata: { phone_number_id: phoneNumberId },
          statuses: [
            { id: "wamid.delivered", status: "delivered", recipient_id: "551187654321" },
            {
              id: "wamid.failed",
              status: "failed",
              recipient_id: "551187654321",
              errors: [{ code: 131026, title: "Message undeliverable" }],
            },
          ],
        },
      }],
    }],
  };
  await recordWindowClosedStatuses(payload, {
    phoneNumberId,
    state: { async get() { return null; }, async set() {} },
    sendTemplate: async () => ({ id: "unused" }),
  });
  await settle();
  assert.equal(records.length, 1);
  assert.deepEqual(records[0]?.attributes, {
    event: "channel.send_failed",
    platform: "whatsapp",
    reason: "meta_131026",
    detail: "Message undeliverable | country=BR len=12 has9=false",
  });
});

test("wrapWhatsappFetch logs a PII-free diagnostic only when contacts[0].wa_id differs from requested to", async () => {
  const phone12 = "551187654321";
  const phone13 = "5511987654321";
  const fakeFetch: typeof fetch = async (_input, init) => {
    const req = JSON.parse(String(init?.body ?? "{}")) as { to?: string };
    const waId = req.to === phone12 ? phone13 : req.to;
    return new Response(JSON.stringify({
      messaging_product: "whatsapp",
      contacts: [{ input: req.to, wa_id: waId }],
      messages: [{ id: "wamid.out" }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  };

  const wrapped = wrapWhatsappFetch(fakeFetch);
  const resMismatch = await wrapped("https://graph.facebook.com/v23.0/10000099/messages", {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to: phone12, type: "text", text: { body: "hi" } }),
  });
  assert.equal(resMismatch.status, 200);
  // Response body must remain readable by the caller after cloning for inspection.
  const body = await resMismatch.json() as { messages?: { id: string }[] };
  assert.equal(body.messages?.[0]?.id, "wamid.out");
  assert.equal(warnings.length, 1);
  const serialized = JSON.stringify(warnings);
  assert.match(serialized, /to\(country=BR len=12 has9=false\) != wa_id\(country=BR len=13 has9=true\)/);
  assert.ok(!serialized.includes(phone12));
  assert.ok(!serialized.includes(phone13));
  assert.ok(!serialized.includes("87654321"));

  warnings = [];
  await wrapped("https://graph.facebook.com/v23.0/10000099/messages", {
    method: "POST",
    body: JSON.stringify({ messaging_product: "whatsapp", to: phone13, type: "text", text: { body: "hi" } }),
  });
  assert.equal(warnings.length, 0);

  // Direct helper edge-case check
  inspectWhatsappSendResponse("not-json", { contacts: [{ wa_id: phone13 }] });
  assert.equal(warnings.length, 0);
  assert.equal(formatWhatsappFailureDetail(null, "").reason, "meta_unknown");
});
