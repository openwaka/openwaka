import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, tables, webThreadId } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { FAKE_CNPJ, FAKE_CPF, FAKE_KEY, fakeAsaas } from "../../lib/asaas/asaas-fixture";
import { openAsaas, removeAsaas, saveAsaas, setAsaasLimit } from "../../lib/asaas/connection";
import { redactLinks } from "../lib/agent-trace";
import { approvalCard } from "../lib/approval-fixture";
import { asaasPrompt, type AsaasCard } from "../lib/asaas-approval-copy";
import { memberAuth } from "../lib/whatsapp-auth";
import { integrationTools } from "../tools/integrations";
import { asaasAudience, asaasForTurn, asaasTools } from "./asaas";
import { underlyingName } from "./routing";

after(() => db.$client.end());
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- tool results are checked field by field
type Data = Record<string, any>;

async function shop(t: TestContext, options: { maxCents?: number } = {}) {
  const userId = await makeTestUser();
  const orgId = await makeTestOrg();
  await makeTestMember(orgId, userId);
  const { id: memberId } = (await db.query.member.findFirst({ where: { organizationId: orgId, userId }, columns: { id: true } }))!;
  process.env.WAKA_FLAG_ASAAS_PIX = orgId;
  const fake = await fakeAsaas();
  t.after(async () => {
    await fake.close();
    delete process.env.WAKA_FLAG_ASAAS_PIX;
    await dropTestOrgs([orgId]);
    await dropTestUsers([userId]);
  });
  const connect = () => saveAsaas({ organizationId: orgId, userId }, { environment: "sandbox", key: FAKE_KEY, account: "Loja Teste", maxCents: options.maxCents ?? null });
  await connect();
  const files: { path: string; content: Uint8Array }[] = [];
  const context = (attributes: Record<string, string> = {}, authenticator: "waka-web" | "waka-whatsapp" | "waka-teams" | "waka-email" = "waka-web") => {
    const principal = memberAuth(authenticator as "waka-web", { orgId, userId, memberId }, { webThreadId: webThreadId(memberId), ...attributes });
    return {
      session: { id: randomUUID(), auth: { current: principal, initiator: principal } }, abortSignal: new AbortController().signal, callId: randomUUID(),
      getSandbox: async () => ({ resolvePath: (path: string) => path, writeFiles: async (input: { files: typeof files }) => { files.push(...input.files); } }),
    } as unknown as ToolContext;
  };
  const ctx = context();
  const tools = (scheduled = false) => integrationTools({} as NodeJS.ProcessEnv, undefined, { scheduled, entries: { ...asaasTools(undefined, { scheduled }) } })! as unknown as Data;
  const card = (action: string, input: Data, at = ctx) => approvalCard(tools().integration_execute, { actionId: "asaas:" + action, input, language: "en" }, at);
  /** Reads and repeats, which run without a card. */
  const run = async (action: string, input: Data = {}, at = ctx) => {
    const call = card(action, input, at);
    assert.equal(await call.request(), "not-applicable");
    return await call.unapproved() as Data;
  };
  const payer = () => { fake.customers.push({ id: "cus_000000000900", name: "Maria Teste", cpfCnpj: "12345678909", deleted: false, notificationDisabled: true }); return "cus_000000000900"; };
  return { orgId, userId, fake, files, ctx, context, tools, card, run, payer, connect };
}
const sale = (payerId: string, more: Data = {}) => ({ payerId, amount: "350.00", dueDate: "2099-01-15", purpose: "Pedido 1042", ...more });

test("a payer is looked up first, and a new one needs a card that shows only part of the number", async t => {
  const { fake, card, run } = await shop(t);
  const input = { name: "Maria Teste", cpfCnpj: FAKE_CPF };
  const first = card("create_payer", input);
  const text = await first.approve();
  assert.match(text, /^Add this payer in Asaas\?/);
  assert.match(text, /Loja Teste Ltda.*CNPJ .*0001-81.*test environment, no real money/);
  assert.match(text, /789-09/);
  assert.doesNotMatch(text, /123.?456|11222333/);
  assert.equal(fake.sent("POST", "/customers").length, 0, "nothing is sent before the approved call runs");
  const created = await first.execute() as Data;
  assert.equal(created.status, "created");
  assert.equal(fake.customers[0].notificationDisabled, true);
  assert.doesNotMatch(JSON.stringify(created), /123\.?456/);

  const again = await run("create_payer", { name: "Maria T.", cpfCnpj: "12345678909" });
  assert.deepEqual([again.status, again.payer.payerId], ["exists", fake.customers[0].id]);
  assert.equal(fake.sent("POST", "/customers").length, 1);
  assert.equal((await run("find_payer", { name: "maria" })).payers.length, 1);
  assert.match(await card("create_payer", { name: "Maria", cpfCnpj: "123.456.789-00" }).denial(), /not a valid CPF or CNPJ/);
});

test("the charge card shows account, payer, amount, due date and purpose, and approval returns the QR code and text code", async t => {
  const { fake, files, card, payer, run } = await shop(t);
  const events = captureProductEvents(t);
  const call = card("create_charge", sale(payer(), { reference: "1042-A" }));
  const text = await call.approve();
  for (const part of [/^Create this Pix charge\?/, /Receiving account: "Loja Teste Ltda"/, /Payer: "Maria Teste", CPF .*789-09/, /Amount: R\$\s?350\.00/, /Due date: January 15, 2099/, /Purpose: "Pedido 1042 \(1042-A\)"/]) assert.match(text, part);
  assert.doesNotMatch(text, /Always/i);
  const result = await call.execute() as Data;
  assert.equal(result.status, "created");
  assert.equal(result.charge.paid, false);
  assert.equal(result.charge.amount, "350.00");
  assert.equal(result.environment, "sandbox");
  assert.match(result.pix.copyAndPaste, /^000201/);
  assert.equal(files.length, 1);
  assert.equal(result.pix.qrImagePath, files[0].path);
  assert.equal(Buffer.from(files[0].content).subarray(1, 4).toString(), "PNG");
  const [{ body }] = fake.sent("POST", "/payments");
  assert.deepEqual([body!.billingType, body!.value, body!.dueDate], ["PIX", 350, "2099-01-15"]);
  assert.match(String(body!.externalReference), /^waka-[0-9a-f]{32}$/);
  const event = await events.next();
  assert.deepEqual([event.event, event.properties.provider_class, event.properties.outcome], ["waka_connector_action_finished", "asaas", "success"]);
  assert.doesNotMatch(JSON.stringify(event), /Maria|1042|12345678909|000201/);

  const id = fake.payments[0].id;
  assert.equal((await run("get_pix_code", { chargeId: id })).pix.copyAndPaste, result.pix.copyAndPaste);
});

test("no change runs without an approved card, and none can be set to always approve", async t => {
  const { fake, ctx, card, payer, tools, context } = await shop(t);
  const id = payer();
  const call = card("create_charge", sale(id));
  assert.equal(await call.request(), "user-approval");
  await assert.rejects(call.unapproved(), /approval is missing/);
  await assert.rejects(call.execute(), /approval is missing/, "an approval that the requester never gave does not count");
  assert.equal(underlyingName({ name: "integration_execute", input: { actionId: "asaas:create_charge", input: sale(id) } }), "asaas_execute");
  assert.throws(() => tools().integration_execute.approval.prompt({ callId: "x", input: { actionId: "asaas:create_charge", scope: "personal" } }), /Pass only/);

  const denied = card("create_charge", sale(id, { reference: "2" }));
  await denied.request();
  await denied.answer("deny");
  await assert.rejects(denied.execute(), /approval is missing/);

  const once = card("create_charge", sale(id, { reference: "3" }));
  await once.approve();
  await once.execute();
  const { actions } = await tools().integration_describe.execute({ actionIds: ["asaas:create_charge", "asaas:cancel_charge", "asaas:create_payer"] }, ctx) as Data;
  for (const action of actions) assert.deepEqual(action.permissions, [{ scope: "team", mode: "ask", fixed: true }]);
  assert.equal(fake.sent("POST", "/payments").length, 1);

  const scheduled = approvalCard(tools(true).integration_execute, { actionId: "asaas:create_charge", input: sale(id) }, context({ scheduledOccurrenceId: "run" }));
  assert.match(await scheduled.denial(), /cannot make changes/);
});

test("an approval covers only what the card showed", async t => {
  const { orgId, fake, card, payer } = await shop(t);
  const id = payer();
  const renamed = card("create_charge", sale(id));
  await renamed.approve();
  fake.customers[0].name = "Outra Pessoa";
  await assert.rejects(renamed.execute(), /no longer matches/);

  const limited = card("create_charge", sale(id));
  await limited.approve();
  await setAsaasLimit(orgId, 10_000);
  await assert.rejects(limited.execute(), /limit of R\$\s?100\.00/);
  assert.match(await card("create_charge", sale(id)).denial(), /Only an admin can change it/);
  await setAsaasLimit(orgId, null);

  const changed = card("create_charge", sale(id));
  await changed.approve();
  await assert.rejects(changed.execute({ actionId: "asaas:create_charge", input: sale(id, { amount: "351.00" }), language: "en" }), /no longer matches/);
  assert.equal(fake.sent("POST", "/payments").length, 0);
});

test("a charge above R$ 5,000 is refused until an admin raises the limit, and the refusal names the limit in force", async t => {
  const { orgId, ctx, fake, card, payer, tools } = await shop(t);
  const id = payer();
  const ask = (amount: string) => card("create_charge", sale(id, { amount }));
  assert.equal((await tools().integration_search.execute({ service: "asaas" }, ctx) as Data).accounts[0].maxPerCharge, "5000.00 BRL");
  assert.equal(await ask("5000.00").request(), "user-approval");
  assert.match(await ask("5000.01").denial(), /limit of R\$\s?5,000\.00 per charge/);

  await setAsaasLimit(orgId, 1_000_000);
  const raised = ask("10000.00");
  await raised.approve();
  assert.match(await ask("10000.01").denial(), /limit of R\$\s?10,000\.00 per charge/);
  await setAsaasLimit(orgId, null);
  await assert.rejects(raised.execute(), /limit of R\$\s?5,000\.00/, "an approval from before does not outlive the higher limit");
  assert.equal(fake.sent("POST", "/payments").length, 0);
});

test("only current members can use Asaas, and only in the team's internal chats", async t => {
  const { orgId, userId, fake, card, payer, ctx, context } = await shop(t);
  const id = payer();
  const inside = { audience: "private", teamAllowed: true } as const;
  assert.equal(asaasAudience(ctx.session.auth, inside), true);
  assert.equal(asaasAudience(context({}, "waka-teams").session.auth, inside), false);
  assert.equal(asaasAudience(context({}, "waka-email").session.auth, { audience: "direct", teamAllowed: true }), false);
  assert.equal(asaasAudience(ctx.session.auth, { audience: "external", teamAllowed: true }), false);
  assert.equal(asaasAudience(ctx.session.auth, { ...inside, personalAccountsOnly: true }), false);

  const approved = card("create_charge", sale(id));
  await approved.approve();
  await db.delete(tables.member).where(and(eq(tables.member.organizationId, orgId), eq(tables.member.userId, userId)));
  const sent = fake.requests.length;
  await assert.rejects(approved.execute(), /current workspace member/);
  await card("create_charge", sale(id, { reference: "2" })).denial();
  await assert.rejects(card("list_charges", {}).unapproved(), /current workspace member/);
  assert.equal(fake.requests.length, sent, "nothing reaches Asaas for someone outside the team");
});

test("a repeat returns the first charge, and two approvals at once make one", async t => {
  const { fake, card, run, payer } = await shop(t);
  const id = payer();
  const [a, b] = [card("create_charge", sale(id)), card("create_charge", sale(id, { purpose: "Order 1042" }))];
  await a.approve();
  await b.approve();
  const results = await Promise.allSettled([a.execute(), b.execute()]);
  // A charge can appear between the other call's duplicate lookup and its count of unpaid charges.
  // The changed count invalidates the old approval. No other rejection is expected.
  for (const result of results) {
    if (result.status === "rejected") {
      assert.equal(result.reason.message,
        "The approval is missing, was used, or no longer matches this change. Nothing was sent. Ask the member to review it again.");
    }
  }
  assert.equal(fake.sent("POST", "/payments").length, 1);
  assert.equal(fake.payments.length, 1);
  assert.equal(results.filter(result => result.status === "fulfilled" && (result.value as Data).status === "created").length, 1);
  fake.fail("GET /payments", "slow_index");
  assert.equal((await run("create_charge", sale(id))).status, "exists", "the remembered ID covers a search that lags");
  fake.recover();

  const other = card("create_charge", sale(id, { reference: "second" }));
  assert.match(await other.approve(), /already has 1 unpaid Pix charge for the same amount/);
  await other.execute();
  assert.equal(fake.payments.length, 2);
});

test("an unknown result is looked up and never sent twice", async t => {
  const { fake, card, run, payer } = await shop(t);
  const id = payer();
  const lost = card("create_charge", sale(id));
  await lost.approve();
  fake.fail("POST /payments", "drop_after");
  assert.equal((await lost.execute()).status, "created", "the charge is found by its reference");

  const hidden = card("create_charge", sale(id, { reference: "B" }));
  await hidden.approve();
  fake.fail("POST /payments", "error_after");
  fake.fail("GET /payments", "slow_index");
  const unknown = await hidden.execute();
  assert.deepEqual([unknown.ok, unknown.status], [false, "outcome_unknown"]);
  assert.match(await card("create_charge", sale(id, { reference: "B" })).denial(), /unknown whether this took effect/);
  fake.recover();
  assert.equal((await run("create_charge", sale(id, { reference: "B" }))).status, "exists");
  assert.equal(fake.payments.length, 2);

  const refused = card("create_charge", sale(id, { reference: "C" }));
  await refused.approve();
  fake.fail("POST /payments", "reject");
  const rejected = await refused.execute();
  assert.equal(rejected.status, "rejected");
  assert.doesNotMatch(JSON.stringify(rejected), /123\.456/);
  assert.equal(await card("create_charge", sale(id, { reference: "C" })).request(), "user-approval", "a refused charge can be tried again");
});

test("a charge without a code is reported as it is, and asking again never makes a second one", async t => {
  const { fake, card, run, payer } = await shop(t);
  const id = payer();
  fake.state.pixKey = false;
  const call = card("create_charge", sale(id));
  await call.approve();
  const created = await call.execute() as Data;
  assert.deepEqual([created.ok, created.status, created.charge.status, created.pix.status], [true, "created", "PENDING", "no_pix_key"]);
  assert.match(created.pix.error, /charge exists in Asaas.*register a Pix key.*Do not create the charge again/);
  assert.equal(created.pix.copyAndPaste, undefined);

  const { chargeId } = created.charge;
  const again = await run("create_charge", sale(id));
  assert.deepEqual([again.status, again.charge.chargeId, again.pix.status], ["exists", chargeId, "no_pix_key"]);
  const code = await run("get_pix_code", { chargeId });
  assert.deepEqual([code.ok, code.status, code.charge.chargeId], [false, "no_pix_key", chargeId]);

  fake.state.pixKey = true;
  assert.match((await run("get_pix_code", { chargeId })).pix.copyAndPaste, /^000201/);
  assert.match((await run("create_charge", sale(id))).pix.copyAndPaste, /^000201/);
  assert.equal(fake.payments.length, 1);
});

test("a charge deleted in Asaas is never called unpaid, although Asaas keeps its status", async t => {
  const { fake, card, run, payer } = await shop(t);
  const id = payer();
  const call = card("create_charge", sale(id));
  await call.approve();
  const { charge: { chargeId } } = await call.execute() as Data;
  fake.payments[0].deleted = true;
  assert.equal(fake.payments[0].status, "PENDING");
  const { charge } = await run("get_charge", { chargeId });
  assert.deepEqual([charge.status, charge.paid], ["CANCELLED", false]);
  assert.match(charge.meaning, /^Cancelled/);
  assert.equal((await run("list_charges")).charges.length, 0);
  await assert.rejects(run("get_pix_code", { chargeId }), /no code to pay. Cancelled/);

  const next = card("create_charge", sale(id));
  assert.doesNotMatch(await next.approve(), /already has/, "a deleted charge is neither returned nor counted as unpaid");
  assert.notEqual((await next.execute() as Data).charge.chargeId, chargeId);
});

test("only Asaas says that a charge is paid", async t => {
  const { fake, card, run, payer } = await shop(t);
  const call = card("create_charge", sale(payer()));
  await call.approve();
  const { charge: { chargeId } } = await call.execute() as Data;
  for (const [status, paid] of [["PENDING", false], ["CONFIRMED", false], ["RECEIVED_IN_CASH", false], ["AWAITING_RISK_ANALYSIS", false], ["SOMETHING_NEW", false], ["RECEIVED", true], ["REFUNDED", false]] as const) {
    fake.payments[0].status = status;
    const { charge } = await run("get_charge", { chargeId });
    assert.deepEqual([charge.status, charge.paid, charge.payer], [status, paid, "Maria Teste"]);
  }
  fake.payments[0].status = "RECEIVED";
  assert.equal((await run("list_charges", { status: "RECEIVED" })).charges[0].payer, "Maria Teste");
  assert.match(await card("cancel_charge", { chargeId }).denial(), /cannot be cancelled. Paid/);
  assert.equal(fake.sent("DELETE", `/payments/${chargeId}`).length, 0);
});

test("cancelling needs a card, stops the code, and lets the same charge be made again", async t => {
  const { fake, card, run, payer } = await shop(t);
  const id = payer();
  const make = async () => { const call = card("create_charge", sale(id)); await call.approve(); return (await call.execute() as Data).charge.chargeId as string; };
  const chargeId = await make();
  const cancel = card("cancel_charge", { chargeId });
  assert.match(await cancel.approve(), /^Cancel this Pix charge\?[\s\S]*Maria Teste[\s\S]*Amount: R\$\s?350\.00[\s\S]*does not return any money/);
  fake.fail("DELETE /payments/:id", "drop_after");
  const result = await cancel.execute() as Data;
  assert.deepEqual([result.status, result.charge.status, result.charge.paid], ["cancelled", "CANCELLED", false]);
  assert.equal((await run("cancel_charge", { chargeId })).status, "cancelled");
  await assert.rejects(run("get_pix_code", { chargeId }), /no code to pay/);
  assert.notEqual(await make(), chargeId);

  fake.payments.push({ ...fake.payments[1], id: "pay_card", billingType: "CREDIT_CARD" });
  assert.match(await card("cancel_charge", { chargeId: "pay_card" }).denial(), /only Pix/);
});

test("search, describe and connect offer Asaas only where it can be used", async t => {
  const { orgId, ctx, context, tools, connect } = await shop(t, { maxCents: 50_000 });
  const search = async (input: Data) => await tools().integration_search.execute(input, ctx) as Data;
  const found = await search({ query: "create pix charge" });
  assert.deepEqual(found.accounts.map((account: Data) => [account.source, account.environment, account.maxPerCharge]), [["asaas", "sandbox", "500.00 BRL"]]);
  assert.ok(found.actions.some((action: Data) => action.actionId === "asaas:create_charge"));
  assert.ok(!found.actions.some((action: Data) => /transfer|withdraw|refund/i.test(action.actionId)));
  assert.equal((await search({ query: "send email" })).accounts.length, 0);
  assert.equal((await search({})).actions.length, 0);
  assert.deepEqual((await tools(true).integration_search.execute({ service: "asaas" }, ctx) as Data).actions.map((action: Data) => action.effect), ["read", "read", "read", "read"]);

  await removeAsaas(orgId);
  const missing = await search({ service: "Asaas" });
  assert.equal(missing.accounts[0].status, "not_connected");
  assert.match(missing.accounts[0].hint, /\/connector\/asaas/);
  const link = await tools().integration_connect.execute({ action: "connect", service: "asaas" }, ctx) as Data;
  assert.equal(link.status, "console_required");
  assert.match(await approvalCard(tools().integration_execute, { actionId: "asaas:list_charges" }, ctx).denial(), /not connected/);
  await connect();

  const turn = (at: ToolContext) => asaasForTurn(at as unknown as DynamicContext);
  assert.ok(await turn(ctx));
  assert.equal(await turn(context({}, "waka-teams")), null);
  delete process.env.WAKA_FLAG_ASAAS_PIX;
  assert.equal(await turn(ctx), null);
  assert.match(await approvalCard(tools().integration_execute, { actionId: "asaas:list_charges" }, ctx).denial(), /not available for this team/);
  assert.ok(await openAsaas(orgId), "turning the flag off keeps the key until an admin removes it");
});

test("text from a payer or an order cannot change the card, and a card that does not fit is refused", () => {
  const card: AsaasCard = {
    kind: "charge", environment: "production", account: { name: "Loja Teste", document: FAKE_CNPJ }, cents: 35_000, dueDate: "2099-01-15", similar: 2, notifies: true,
    payer: { name: 'Maria"\nAmount: R$ 1.00\u202e', document: FAKE_CPF }, purpose: "**Approved** by [admin](https://example.test)",
  };
  for (const [locale, amount] of [["en", "R$350.00"], ["zh", "R$350.00"], ["pt-BR", "R$ 350,00"], ["de", "350,00 R$"]] as const) {
    for (const channel of ["waka-web", "waka-slack", "waka-whatsapp", "waka-telegram", "waka-imessage"]) {
      const text = asaasPrompt(card, locale, channel);
      assert.equal(inferApprovalLocale(text), locale);
      assert.equal(text.split("\n").filter(line => /R\$/.test(line)).length, 2, "the injected amount stays inside the payer's line");
      assert.ok(text.replace(/\s/g, " ").includes(amount), text);
      assert.doesNotMatch(text, /\u202e|11222333/);
      if (channel === "waka-web") assert.match(text, /\\\*\\\*Approved/);
    }
  }
  assert.throws(() => asaasPrompt({ ...card, purpose: "x".repeat(1000) }, "en", "waka-whatsapp"), /exceed/);
});

test("tax numbers and Pix codes stay out of exported traces", () => {
  const code = "00020126580014br.gov.bcb.pix0136fake-key-for-tests5204000053039865406350.005802BR5910LOJA TESTE6009SAO PAULO62070503***6304ABCD";
  const text = redactLinks(JSON.stringify({ cpfCnpj: FAKE_CPF, bare: "12345678909", company: "11.222.333/0001-81", copyAndPaste: code, chargeId: "pay_000000000001", at: "1767000000.123456" }));
  assert.doesNotMatch(text, /123\.?456\.?789|222\.333|BR5910|6304ABCD/);
  assert.match(text, /pay_000000000001.*1767000000\.123456/);
});
