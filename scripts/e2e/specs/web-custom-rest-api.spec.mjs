import { createServer } from "node:http";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("web: create and manage team REST APIs, redeem a private link and check mobile permissions", async t => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const page = await t.page(admin, { viewport: { width: 1280, height: 900 } });
  const button = (name, root = page) => root.getByRole("button", { name, exact: true });
  const tab = name => page.getByRole("tab", { name, exact: true });
  const dialog = page.getByRole("dialog");
  const field = name => dialog.getByLabel(name, { exact: true });
  const secret = randomUUID();
  await page.goto("/connector");
  await button("Add custom").click();
  await page.getByRole("menuitem", { name: "MCP server" }).click();
  await dialog.getByText("Add custom MCP server", { exact: true }).first().waitFor();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await button("Add custom").click();
  await page.getByRole("menuitem", { name: /^API/ }).click();
  t.assert.equal(await button("Save", dialog).isDisabled(), true, "an empty form cannot be saved");
  await field("Name").fill("Order desk");
  await field("Base URL").fill("https://example.com/orders/v1");
  for (const name of ["POST", "PATCH", "DELETE"]) await field(name).check();
  await field("API token").fill(secret);
  await t.screenshot(page, "create", { caption: "An admin chooses the order service and the four methods Setall can use." });
  await button("Save", dialog).click();
  await page.waitForURL("**/connector/api/*", { timeout: 45000 });
  const detail = new URL(page.url()).pathname;
  const group = (name, screen = page) => screen.getByRole("group", { name, exact: true });
  const selected = (name, mode) => group(name).getByRole("button", { name: mode, pressed: true }).waitFor();
  const persist = async control => {
    const request = page.waitForResponse(r => r.url().endsWith("/tools") && r.request().method() === "PATCH");
    await control.click();
    t.assert.equal((await request).status(), 200);
    await page.locator('section[aria-busy="false"]').first().waitFor();
  };
  await selected("GET", "Auto");
  await selected("POST", "Auto");
  await selected("DELETE", "Ask");
  await page.getByText("Automations can use GET. Other methods need Auto set here.", { exact: false }).waitFor();
  for (const [method, mode] of [["DELETE", "Off"], ["POST", "Ask"], ["GET", "Ask"]]) {
    await persist(button(mode, group(method)));
  }
  await page.reload();
  await selected("DELETE", "Off");
  await selected("POST", "Ask");
  await selected("GET", "Ask");
  await t.screenshot(page, "policies", { caption: "The saved permissions ask before every read and creation, and block deletion." });
  await persist(button("Reset to defaults"));
  await selected("GET", "Auto");
  await selected("POST", "Auto");
  await selected("DELETE", "Ask");
  await tab("Settings").click();
  await button("Edit API").click();
  t.assert.equal(await field("API token").inputValue(), "");
  await field("Name").fill("Order desk EU");
  await button("Save", dialog).click();
  await page.getByRole("heading", { name: "Order desk EU" }).waitFor();
  await button("Edit API").click();
  await dialog.getByRole("combobox").click();
  await page.getByRole("option", { name: "API key" }).click();
  await dialog.getByText(/replaces the stored credential/).waitFor();
  t.assert.ok(await field("API key").evaluate(el => el.required));
  await t.screenshot(page, "replace", { caption: "Switching to a header key requires a new credential." });
  await field("API key").fill(randomUUID());
  await button("Save", dialog).click();
  await dialog.waitFor({ state: "hidden" });
  const toggle = page.getByRole("switch", { name: "Enabled" });
  await toggle.click();
  await t.waitFor(async () => await toggle.getAttribute("aria-checked") === "false");
  await page.goto("/connector?tab=mcp");
  await page.getByRole("link", { name: /Order desk EU/ }).click();
  await selected("POST", "Auto");
  await selected("DELETE", "Ask");

  const other = await t.page(member);
  await other.goto(detail);
  await other.getByText("Only team admins can change these permissions.").waitFor();
  t.assert.ok(await button("Off", group("GET", other)).isDisabled());

  await createFromChat(t, admin, team, page, other);

  await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
  const mobile = await t.page(admin, { locale: "zh", viewport: { width: 375, height: 812 } });
  await mobile.goto(detail);
  await group("POST", mobile).getByRole("button", { name: "自动", pressed: true }).waitFor();
  await group("DELETE", mobile).getByRole("button", { name: "询问", pressed: true }).waitFor();
  t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth &&
    [...document.querySelectorAll('[role="group"]')].every(el => el.getBoundingClientRect().right <= window.innerWidth)));
  await t.screenshot(mobile, "mobile-zh", { caption: "The method controls stack under each endpoint on a 375-pixel screen." });
  await mobile.getByRole("tab", { name: "设置" }).click();
  await button("删除自定义 API", mobile).click();
  await button("删除", mobile.getByRole("dialog")).click();
  await mobile.waitForURL("**/connector?tab=mcp");
  for (const screen of [page, other, mobile]) t.assert.deepEqual(screen.errors, []);
}, { timeout: 240000 });

// Drive the real Eve tool registration and approval UI without contacting the API.
async function createFromChat(t, admin, team, page, other) {
  const model = "anthropic/claude-sonnet-5.6";
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: model.split("/")[1], contextWindowTokens: 200000 }] }],
      providerAliases: {},
    }));
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const conversation = JSON.stringify(prompt);
    const config = { name: "Warehouse", baseUrl: "https://example.com/warehouse", allowedMethods: ["GET", "PUT"], authType: "basic" };
    const update = conversation.includes("#e2e review rest");
    const resumed = conversation.includes("the setup of Warehouse is finished");
    const id = update ? "review-method" : "new-api-draft";
    const call = (update || conversation.includes("#e2e add rest")) && !conversation.includes(id);
    res.setHeader("content-type", "text/event-stream");
    const send = part => res.write("data: " + JSON.stringify(part) + "\n\n");
    if (call) {
      const [row] = await t.query('SELECT id FROM custom_api WHERE "organizationId"=$1 AND name=$2', [team.id, config.name]);
      send({ type: "tool-call", toolCallId: id, toolName: update ? "integration_execute" : "integration_connect",
        input: JSON.stringify(update ? { actionId: `api:${row.id}:PUT`, input: { path: "/items/42", body: { quantity: 5 } } } : { action: "connect", source: "custom_api", draft: config }) });
    } else {
      const link = conversation.match(/https?:\/\/[^"\\\s]+\/connect-api\/[\w-]+/)?.[0];
      send({ type: "text-start", id: "answer" });
      send({ type: "text-delta", id: "answer", delta: update ? "Update stopped." : resumed ? "Warehouse is connected. Going on with your stock check." : link ? "[Connect Warehouse](" + link + ")" : "Ready to help." });
      send({ type: "text-end", id: "answer" });
    }
    send({ type: "finish", finishReason: { unified: call ? "tool-calls" : "stop" },
      providerMetadata: { gateway: { cost: "0.000080" } },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } });
    res.end();
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-custom-api", {
      ...env, WAKA_MODEL: model, WAKA_E2E_GATEWAY_ORIGIN: "http://127.0.0.1:" + gateway.address().port,
      AI_GATEWAY_API_KEY: "local-fixture", WAKA_E2E_BASE_SANDBOX: "1", RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const chat = await t.page(admin);
    await chat.goto(web.url + "/chat");
    await chat.getByText("Ready to help.").waitFor({ timeout: 60000 });
    const send = async text => {
      const input = chat.getByRole("textbox", { name: "Message Setall" });
      await input.fill(text);
      await input.press("Enter");
    };
    await send("#e2e add rest");
    const anchor = chat.getByRole("link", { name: "Connect Warehouse" });
    await anchor.waitFor({ timeout: 40000 });
    const link = await anchor.getAttribute("href");
    t.assert.ok(link && new URL(link, web.url).pathname.startsWith("/connect-api/"));
    await other.goto(link);
    await other.getByText(/Only the creator/).waitFor();
    await page.goto(link);
    await page.getByRole("heading", { name: "Connect Warehouse" }).waitFor();
    await t.screenshot(page, "setup", { caption: "The private setup page shows the exact destination, methods and expiration." });
    await page.getByLabel("Username").fill("warehouse");
    await page.getByLabel("Password").fill(randomUUID());
    await page.getByRole("button", { name: "Save", exact: true }).click();
    await page.getByText("Connected: Credentials saved for Warehouse").waitFor();
    await page.getByText("I'm going on with your request in the chat.").waitFor();
    await t.screenshot(page, "goes-on", { caption: "The page says that the chat goes on by itself." });
    await page.setViewportSize({ width: 375, height: 812 });
    await t.screenshot(page, "goes-on-mobile", { caption: "The same page on a phone." });
    await page.setViewportSize({ width: 1280, height: 900 });
    await chat.getByText("Warehouse is connected. Going on with your stock check.").waitFor({ timeout: 40000 });
    await t.screenshot(chat, "chat-goes-on", { caption: "Nobody wrote anything: the chat went on once the credentials were saved." });
    await page.reload();
    await page.getByText(/expired or has already been used/).waitFor();
    await t.screenshot(page, "consumed", { caption: "A second visit cannot replace the saved credentials." });
    await send("#e2e review rest");
    const deny = chat.getByRole("button", { name: "Deny", exact: true });
    await deny.waitFor({ timeout: 40000 });
    await chat.getByText(/PUT https:\/\/example.com\/warehouse\/items\/42/).first().waitFor();
    await deny.click();
    await chat.getByText("Update stopped.").waitFor();
    t.assert.deepEqual(chat.errors, []);
    // Disconnect the three development clients before stopping their Next server.
    await Promise.all([page.close(), other.close(), chat.close()]);
  } finally {
    await web?.stop();
    gateway.closeAllConnections();
    await new Promise(resolve => gateway.close(resolve));
  }
}
