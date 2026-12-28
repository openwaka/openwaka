import assert from "node:assert/strict";
import { test } from "node:test";
import { AsaasError } from "./client";
import { maskDocument, maskNumbers, parseDocument } from "./document";
import { FAKE_CNPJ, FAKE_CPF, FAKE_KEY, fakeAsaas } from "./asaas-fixture";
import { brlCents, brlDecimal, brlNumber, formatBrl, parseBrl, brlInput } from "./money";
import { canCancel, chargeReference, createCharge, createPayer, findPayers, getCharge, isPaid, listCharges, pixCode, statusMeaning } from "./payments";

test("amounts stay exact between text, cents and the JSON number", () => {
  for (const [text, cents] of [["0.01", 1], ["1", 100], ["19.9", 1990], ["1.10", 110], ["350.00", 35000], ["999999999.99", 99999999999]] as const) {
    assert.equal(parseBrl(text), cents);
    assert.equal(JSON.stringify(brlNumber(cents)), String(Number(text)));
    assert.equal(brlCents(brlNumber(cents)), cents);
  }
  for (const cents of [29, 57, 58, 113, 114, 115, 1005, 100000001]) assert.equal(brlCents(Number(brlDecimal(cents))), cents);
  for (const bad of ["", "0", "0.00", "-1", "1,50", "1.500", "1.500,00", "1e3", " 1", "1.", ".5", "R$ 1", "1000000000", "Infinity"]) assert.equal(parseBrl(bad), null, bad);
  assert.equal(brlCents(1.005), null);
  assert.equal(brlCents(-1), null);
  assert.match(formatBrl(123450, "pt-BR"), /^R\$\s1\.234,50$/);
  assert.match(formatBrl(123450, "en"), /^R\$1,234\.50$/);
});

test("payer documents need valid check digits and are masked", () => {
  assert.deepEqual(parseDocument(FAKE_CPF), { kind: "cpf", value: "12345678909" });
  assert.deepEqual(parseDocument("11.222.333/0001-81"), { kind: "cnpj", value: FAKE_CNPJ });
  // The worked example of the Receita Federal for the format with letters.
  assert.deepEqual(parseDocument("12.ABC.345/01DE-35"), { kind: "cnpj", value: "12ABC34501DE35" });
  for (const bad of ["123.456.789-00", "111.111.111-11", "11222333000182", "12ABC34501DE36", "123", "", "12345678909x"]) assert.equal(parseDocument(bad), null, bad);
  assert.equal(maskDocument("12345678909"), "CPF ***.***.789-09");
  assert.equal(maskDocument(FAKE_CNPJ), "CNPJ **.***.***/0001-81");
  assert.equal(maskDocument("odd"), "***");
  assert.equal(maskDocument(null), null);
  assert.equal(maskNumbers(`CPF ${FAKE_CPF} / ${FAKE_CNPJ} em 2026-12-28`), "CPF *** / *** em 2026-12-28");
});

test("only RECEIVED counts as paid", () => {
  for (const status of ["PENDING", "OVERDUE", "CONFIRMED", "RECEIVED_IN_CASH", "REFUNDED", "AWAITING_RISK_ANALYSIS", "SOMETHING_NEW"]) assert.equal(isPaid({ status }), false, status);
  assert.equal(isPaid({ status: "RECEIVED" }), true);
  assert.equal(isPaid({ status: "RECEIVED", deleted: true }), false);
  assert.match(statusMeaning({ status: "SOMETHING_NEW" }), /Do not call it paid/);
});

test("a charge reference ignores the wording and separates orders", () => {
  const charge = { organizationId: "org", payerId: "cus_1", cents: 100, dueDate: "2027-01-10" };
  assert.match(chargeReference(charge), /^waka-[0-9a-f]{32}$/);
  assert.equal(chargeReference({ ...charge, reference: " Pedido 1 " }), chargeReference({ ...charge, reference: "pedido 1" }));
  const others = [{ cents: 101 }, { dueDate: "2027-01-11" }, { payerId: "cus_2" }, { organizationId: "other" }, { reference: "1" }];
  assert.equal(new Set([charge, ...others.map(other => ({ ...charge, ...other }))].map(chargeReference)).size, 6);
});

test("the client sends documented requests and reads documented answers", async t => {
  const fake = await fakeAsaas();
  t.after(() => fake.close());
  const access = { environment: "sandbox", key: FAKE_KEY } as const;
  const payer = await createPayer(access, { name: "Maria Teste", document: parseDocument(FAKE_CPF)! });
  assert.deepEqual(fake.sent("POST", "/customers")[0].body, { name: "Maria Teste", cpfCnpj: "12345678909", notificationDisabled: true });
  assert.equal((await findPayers(access, { document: parseDocument(FAKE_CPF)! })).payers[0].id, payer.id);
  const charge = await createCharge(access, { payerId: payer.id, cents: 1990, dueDate: "2027-01-10", description: "Pedido 1", externalReference: "waka-1" });
  assert.deepEqual(fake.sent("POST", "/payments")[0].body, {
    customer: payer.id, billingType: "PIX", value: 19.9, dueDate: "2027-01-10", description: "Pedido 1", externalReference: "waka-1",
  });
  assert.equal(canCancel(charge), true);
  assert.equal((await listCharges(access, { externalReference: "waka-1" })).charges.length, 1);
  assert.match((await pixCode(access, charge.id)).payload, /^000201/);
});

test("failures say whether a change may have happened and never repeat a key or document", async t => {
  const fake = await fakeAsaas();
  t.after(() => fake.close());
  const access = { environment: "sandbox", key: FAKE_KEY } as const;
  const create = () => createPayer(access, { name: "Maria Teste", document: parseDocument(FAKE_CPF)! });
  const failed = async (run: () => Promise<unknown>) => {
    const error = await run().then(() => assert.fail("expected a failure"), error => error);
    assert.ok(error instanceof AsaasError);
    assert.doesNotMatch(JSON.stringify([error.message, error.cause, error.code]), /aact|123\.?456|78909/);
    return error;
  };
  for (const [fault, outcome] of [["reject", "failed"], ["drop_before", "unknown"], ["drop_after", "unknown"], ["error_after", "unknown"]] as const) {
    fake.fail("POST /customers", fault);
    assert.equal((await failed(create)).outcome, outcome, fault);
  }
  fake.fail("GET /customers", "drop_before");
  assert.equal((await failed(() => findPayers(access, { document: parseDocument(FAKE_CPF)! }))).outcome, "failed");
  const missing = await failed(() => getCharge(access, "pay_none"));
  assert.deepEqual([missing.httpStatus, missing.outcome], [404, "failed"]);
  const denied = await failed(() => findPayers({ ...access, key: "$aact_hmlg_other" }, {}));
  assert.deepEqual([denied.httpStatus, denied.code], [401, "invalid_access_token"]);
});

test("a typed maximum takes a comma or a point and never guesses a thousands separator", () => {
  assert.deepEqual(["1500", "1500,00", "R$ 1500.5"].map(brlInput), ["1500", "1500.00", "1500.5"]);
  assert.deepEqual(["1.500", "1,500", "1.500,00", "1,500.00", "0", "-1", "abc"].map(brlInput), Array(7).fill(null));
});
