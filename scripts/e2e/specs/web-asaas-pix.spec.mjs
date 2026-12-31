import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "../harness.mjs";

const MODEL = "anthropic/claude-sonnet-5.6";
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const BROAD = "$aact_hmlg_fake-key-with-every-permission";
const KEY = "$aact_hmlg_fake-key-for-tests-only";
const CODE = "00020101021226FAKE-PIX-CODE-FOR-TESTS";

const listen = async handler => {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { url: "http://127.0.0.1:" + server.address().port, close: () => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); } };
};
const read = async request => {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
};

/** The documented sandbox endpoints that this flow uses, with obviously fake data. */
async function fakeAsaas() {
  const charges = [];
  const payer = { id: "cus_000000000001", name: "Maria Teste", cpfCnpj: "12345678909", notificationDisabled: true, deleted: false };
  const list = data => ({ object: "list", hasMore: false, data });
  const server = await listen(async (request, response) => {
    const body = await read(request);
    const url = new URL(request.url, "http://fake");
    const path = url.pathname.replace("/v3", "");
    const send = (status, value) => response.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const key = request.headers.access_token;
    if (key !== KEY && key !== BROAD) return send(401, { errors: [{ code: "invalid_access_token", description: "A chave de API fornecida é inválida" }] });
    if (["/transfers", "/pix/transactions", "/bill", "/mobilePhoneRecharges"].includes(path)) {
      return key === BROAD ? send(200, list([])) : send(403, { errors: [{ code: "insufficient_permission", description: "Sem permissão" }] });
    }
    if (path === "/myAccount/commercialInfo/") return send(200, { status: "APPROVED", companyName: "Loja Teste Ltda", cpfCnpj: "11222333000181" });
    if (path === "/customers") return send(200, list([payer]));
    if (path === "/customers/" + payer.id) return send(200, payer);
    if (path === "/payments" && request.method === "POST") {
      charges.push({ id: "pay_00000000000" + (charges.length + 1), status: "PENDING", deleted: false, ...body });
      return send(200, charges.at(-1));
    }
    if (path === "/payments") {
      const reference = url.searchParams.get("externalReference");
      return send(200, list(charges.filter(item => !reference || item.externalReference === reference)));
    }
    if (path.endsWith("/pixQrCode")) return send(200, { encodedImage: PNG, payload: CODE, expirationDate: "2099-01-15 23:59:59" });
    const charge = charges.find(item => path === "/payments/" + item.id);
    return charge ? send(200, charge) : send(404, {});
  });
  return { ...server, charges };
}

/** Asks for one charge, twice when told to, and then repeats what the tool returned. */
const fakeModel = () => listen(async (request, response) => {
  if (request.url === "/v1/models/catalog") return response.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    models: [{ slug: MODEL, providers: [{ provider: "anthropic", providerModelId: MODEL.split("/")[1], contextWindowTokens: 200000 }] }], providerAliases: {},
  }));
  if (!request.url.endsWith("/language-model")) return response.writeHead(404).end();
  const conversation = JSON.stringify((await read(request)).prompt);
  const id = conversation.includes("#e2e again") ? "charge-again" : "charge-first";
  const call = conversation.includes("#e2e charge") && !conversation.includes(id);
  response.setHeader("content-type", "text/event-stream");
  const send = part => response.write("data: " + JSON.stringify(part) + "\n\n");
  if (call) send({ type: "tool-call", toolCallId: id, toolName: "integration_execute", input: JSON.stringify({
    actionId: "asaas:create_charge", language: "en", input: { payerId: "cus_000000000001", amount: "350.00", dueDate: "2099-01-15", purpose: "Order 1042" },
  }) });
  else {
    const text = !conversation.includes("#e2e charge") ? "Ready to help."
      : id === "charge-again" ? "That charge already exists." : conversation.includes(CODE) ? "Pix code: " + CODE : "No charge was created.";
    send({ type: "text-start", id: "answer" });
    send({ type: "text-delta", id: "answer", delta: text });
    send({ type: "text-end", id: "answer" });
  }
  send({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" }, providerMetadata: { gateway: { cost: "0.000080" } },
    usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
  response.end();
});

test("web: connect Asaas, approve a Pix charge in chat, repeat it safely and disconnect", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const [asaas, model] = await Promise.all([fakeAsaas(), fakeModel()]);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-asaas", {
      ...env, WAKA_MODEL: MODEL, WAKA_E2E_GATEWAY_ORIGIN: model.url, WAKA_E2E_ASAAS_ORIGIN: asaas.url, WAKA_FLAG_ASAAS_PIX: "1",
      AI_GATEWAY_API_KEY: "local-fixture", WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
    const dialog = page.getByRole("dialog");
    const button = (name, root = page) => root.getByRole("button", { name, exact: true });

    await page.goto(web.url + "/connector");
    await page.getByRole("link", { name: /^Asaas/ }).click();
    await page.getByRole("heading", { name: "Asaas", exact: true }).waitFor();
    await button("Connect Asaas").click();
    await dialog.getByRole("combobox").click();
    await page.getByRole("option", { name: /Sandbox/ }).click();
    await dialog.getByLabel("API key", { exact: true }).fill(BROAD);
    await button("Save", dialog).click();
    await dialog.getByText(/can also move money out/).waitFor();
    await t.screenshot(page, "refused", { caption: "A key that can also move money out is refused and not saved." });
    await dialog.getByLabel("API key", { exact: true }).fill(KEY);
    await button("Save", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("Loja Teste Ltda").waitFor();
    await page.getByText("R$5,000.00").waitFor();
    await page.getByText("Default", { exact: true }).waitFor();
    await t.screenshot(page, "connected", { caption: "The account, environment and maximum per charge. The key is never shown again." });
    await button("Change maximum").click();
    await dialog.getByText(/default of R\$5,000\.00/).waitFor();
    await dialog.getByLabel("Maximum per charge (R$)").fill("500,00");
    await button("Save", dialog).click();
    await dialog.waitFor({ state: "hidden" });
    await page.getByText("R$500.00").waitFor();
    t.assert.equal(await page.getByText("Default", { exact: true }).count(), 0);
    const [row] = await t.query('SELECT row_to_json(a)::text AS text FROM custom_api a WHERE "organizationId"=$1', [team.id]);
    t.assert.ok(!row.text.includes("fake-key"));

    const chat = await t.page(admin, { viewport: { width: 1280, height: 900 } });
    await chat.goto(web.url + "/chat");
    await chat.getByText("Ready to help.").waitFor({ timeout: 60000 });
    const say = async text => {
      const input = chat.getByRole("textbox", { name: "Message Setall" });
      await input.fill(text);
      await input.press("Enter");
    };
    await say("#e2e charge Maria for order 1042");
    await button("Approve", chat).waitFor({ timeout: 40000 });
    for (const text of [/Loja Teste Ltda/, /Maria Teste/, /R\$350\.00/, /January 15, 2099/, /Order 1042/]) await chat.getByText(text).first().waitFor();
    t.assert.equal(await chat.getByRole("button", { name: /always/i }).count(), 0);
    t.assert.ok(!(await chat.locator("body").innerText()).includes("123.456.789"));
    t.assert.equal(asaas.charges.length, 0);
    await t.screenshot(chat, "card", { caption: "The card names the receiving account, payer, amount, due date and purpose. It has no way to always approve." });
    await button("Approve", chat).click();
    await chat.getByText("Pix code: " + CODE).waitFor({ timeout: 40000 });
    t.assert.equal(asaas.charges.length, 1);
    await say("#e2e again");
    await chat.getByText("That charge already exists.").waitFor({ timeout: 40000 });
    t.assert.equal(asaas.charges.length, 1);
    await t.screenshot(chat, "repeat", { caption: "Asking for the same charge again returns the first one." });

    const other = await t.page(member, { locale: "pt-BR", viewport: { width: 375, height: 812 } });
    await other.goto(web.url + "/connector/asaas");
    await other.getByText("Loja Teste Ltda").waitFor();
    t.assert.equal(await other.getByRole("button", { name: /chave|valor|Desconectar/ }).count(), 0);
    t.assert.ok(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await t.screenshot(other, "member-mobile", { caption: "A member sees which account receives the money and cannot change it." });

    await button("Disconnect Asaas").click();
    await button("Disconnect Asaas", dialog).click();
    await button("Connect Asaas").waitFor();
    t.assert.equal((await t.query('SELECT id FROM custom_api WHERE "organizationId"=$1', [team.id])).length, 0);
    for (const screen of [page, chat, other]) t.assert.deepEqual(screen.errors, []);
    await Promise.all([page.close(), chat.close(), other.close()]);
  } finally {
    await web?.stop();
    await Promise.all([asaas.close(), model.close()]);
  }
}, { timeout: 240000 });
