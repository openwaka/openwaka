// US bank accounts through Plaid: the person connects their own bank from chat, asks about it, signs in again when the
// bank wants that, and disconnects it on the Integrations page. Plaid is fake-plaid.mjs.
import { once } from "node:events";
import { createServer } from "node:http";

import { FAKE_PLAID_TOKEN, startFakePlaid } from "../fake-plaid.mjs";
import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => sse({
  type: "finish",
  finishReason: { unified: toolCalls ? "tool-calls" : "stop" },
  providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
const reply = (id, text) => sse({ type: "text-start", id }) + sse({ type: "text-delta", id, delta: text }) + sse({ type: "text-end", id }) + finish(false);
const toolCall = (id, toolName, input) => sse({ type: "tool-call", toolCallId: id, toolName, input: JSON.stringify(input) }) + finish(true);

function lastUserText(prompt) {
  const content = prompt.filter((message) => message.role === "user").at(-1)?.content;
  return Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(content ?? "");
}

function toolResult(prompt, toolCallId) {
  const part = prompt.filter((message) => message.role === "tool").flatMap((message) => message.content).find((item) => item.toolCallId === toolCallId);
  return part ? JSON.stringify(part.output ?? part) : null;
}

const NOTICE = /that data goes to the AI model provider/;
/** What the person asks, the call the model makes, and what it says about the result. */
const TURNS = [
  { said: "Connect my bank", id: "bank-connect", tool: "integration_connect", input: { action: "connect", source: "oomol", service: "plaid", language: "en" }, answer: () => "Your bank is connected." },
  { said: "What is my balance", id: "bank-balance", tool: "integration_execute", input: { actionId: "plaid.get_balances", language: "en" },
    answer: (out) => /First Platypus Bank/.test(out) && /110/.test(out) ? "Plaid Checking (0000) at First Platypus Bank holds $110.00, of which $100.00 is available." : `Unexpected: ${out}` },
  { said: "What did I spend in December", id: "bank-spend", tool: "integration_execute",
    input: { actionId: "plaid.list_transactions", input: { startDate: "2026-12-01", endDate: "2026-12-31" }, language: "en" },
    answer: (out) => /COFFEE SHOP 88/.test(out) && /pending/.test(out) ? "One card payment is still pending: $25.50 at Coffee Shop on December 20." : `Unexpected: ${out}` },
  { said: "Check my balance again", id: "bank-again", tool: "integration_execute", input: { actionId: "plaid.get_balances", language: "en" },
    answer: (out) => /First Platypus Bank/.test(out) ? "Still $110.00 after you signed in again." : `Unexpected: ${out}` },
];

test("web: a member connects their own bank, reads it in chat, signs in again and disconnects it", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Mia Silva");
  const plaid = await startFakePlaid();
  const prompts = [];
  const model = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return void res.writeHead(404).end();
    const body = Buffer.concat(chunks).toString();
    prompts.push(body);
    const { prompt } = JSON.parse(body);
    const said = lastUserText(prompt);
    res.setHeader("content-type", "text/event-stream");
    const turn = TURNS.find((item) => said.includes(item.said));
    if (!turn) return void res.end(reply("intro", "Hi, I'm Setall."));
    const first = toolResult(prompt, turn.id), retried = `${turn.id}-retry`;
    // An expired sign-in is an error that asks for one more call, which sends the link.
    if (first?.includes("Retry once") && !toolResult(prompt, retried)) return void res.end(toolCall(retried, turn.tool, turn.input));
    const result = toolResult(prompt, retried) ?? first;
    res.end(result ? reply(`${turn.id}-done`, turn.answer(result)) : toolCall(turn.id, turn.tool, turn.input));
  }).listen(0, "127.0.0.1");
  await once(model, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-plaid", {
      ...stackEnv, ...plaid.env,
      WAKA_FLAG_BANK_ACCOUNTS: "1",
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${model.address().port}`,
      WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      AISA_API_KEY: "",
    }, { cleanEnv: true });
    const page = await t.page(member);
    // Playwright does not route redirect hops, so the hop to Plaid's page is rewritten on Waka's own response.
    await page.context().route("**/api/connect/start", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const headers = response.headers();
      t.assert.match(headers.location, /^https:\/\/secure\.plaid\.com\/hl\//);
      await route.fulfill({ response, headers: { ...headers, location: headers.location.replace("https://secure.plaid.com", plaid.origin) } });
    });
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: "Hi, I'm Setall." }).waitFor({ timeout: 90_000 });
    const ask = async (text) => {
      const input = page.getByRole("textbox", { name: "Message Setall" });
      await input.fill(text);
      await input.press("Enter");
    };
    const openSignIn = async () => {
      const card = page.locator('[data-slot="chat-sign-in-card"][data-state="open"]');
      await card.waitFor({ timeout: 150_000 });
      const opened = page.context().waitForEvent("page");
      await card.getByRole("link").click();
      return opened;
    };
    const connections = () => t.query(`SELECT "accountLabel", status, "ownerMemberId" IS NOT NULL AS personal FROM connection WHERE "organizationId" = $1`, [team.id]);

    // 1. Connect: the page says what Waka reads and where it goes before the bank's page opens.
    await ask("Connect my bank");
    const connect = await openSignIn();
    await connect.getByLabel("Account name").waitFor({ timeout: 30_000 });
    await connect.getByText(NOTICE).waitFor();
    t.assert.equal(plaid.calls.length, 0, "nothing reaches Plaid before the person continues");
    await t.screenshot(connect, "bank-connect", { caption: "Before the bank's page opens, Setall says that it only reads, and that bank data goes to the AI model provider when someone asks." });
    await connect.getByLabel("Account name").fill("My bank");
    await connect.getByRole("button", { name: "Continue to Plaid" }).click();
    await connect.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    t.assert.equal(new URL(connect.url()).searchParams.get("state"), "connected");
    await connect.close();
    await replies.filter({ hasText: "Your bank is connected." }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await connections(), [{ accountLabel: "My bank", status: "active", personal: true }]);

    // 2. Balances and transactions are reads: no card.
    await ask("What is my balance?");
    await replies.filter({ hasText: "holds $110.00" }).waitFor({ timeout: 60_000 });
    await ask("What did I spend in December?");
    await replies.filter({ hasText: "still pending: $25.50" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await page.locator('[data-slot="chat-approval-choices"]').count(), 0);
    await t.screenshot(page, "bank-answers", { caption: "Setall answers from the connected bank: a balance, and a payment that is still pending." });

    // 3. The bank wants the person to sign in again: the same page and notice, and the same connection afterwards.
    const [itemId] = plaid.items.keys();
    plaid.expireLogin(itemId);
    await ask("Check my balance again");
    const again = await openSignIn();
    await again.getByText(NOTICE).waitFor({ timeout: 30_000 });
    await t.screenshot(again, "bank-reconnect", { caption: "When the bank asks for a new sign-in, the chat link reconnects the same account." });
    await again.getByRole("button", { name: "Continue to Plaid" }).click();
    await again.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });
    await again.close();
    await replies.filter({ hasText: "Still $110.00 after you signed in again." }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual([...plaid.items.keys()], [itemId]);

    // 4. The Integrations page: an admin sees the service but not the account, and gets the same notice. The person disconnects.
    const other = await t.page(admin);
    await other.goto(web.url + "/connector/plaid");
    await other.getByRole("heading", { name: "Plaid" }).first().waitFor({ timeout: 60_000 });
    t.assert.equal(await other.getByText("My bank").count(), 0);
    await other.getByRole("button", { name: /^(Connect|Add account)/ }).first().click();
    const dialog = other.getByRole("dialog");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await dialog.getByText(NOTICE).waitFor();
    await t.screenshot(other, "bank-console-connect", { caption: "The Integrations page shows the same notice before the bank's page opens." });

    await page.goto(web.url + "/connector/plaid");
    await page.getByRole("link", { name: "My bank" }).click();
    await page.getByRole("tab", { name: "Tools" }).click();
    await page.getByRole("group", { name: "Read bank balances", exact: true }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "bank-tools", { caption: "The account has three tools and all of them only read." });
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("button", { name: "Yes, disconnect" }).click();
    await page.waitForURL((url) => url.pathname === "/connector/plaid", { timeout: 30_000 });
    t.assert.equal(plaid.items.size, 0, "disconnecting removes the bank at Plaid, which ends its monthly fee");
    t.assert.deepEqual(await connections(), []);

    // Nothing the model or the browser received holds the access token or a field Waka does not name.
    for (const text of [...prompts, await page.content()]) t.assert.equal(text.includes(FAKE_PLAID_TOKEN) || /SECRET (street|payee|owner|upstream)/.test(text), false);
    t.assert.deepEqual([...page.errors, ...other.errors], []);
  } finally {
    await web?.stop();
    model.closeAllConnections();
    await new Promise((resolve) => model.close(resolve));
    await plaid.close();
  }
}, { timeout: 300_000 });
