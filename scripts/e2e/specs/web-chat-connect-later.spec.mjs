// From a chat link: a service that needs a key, a sign-in that finishes late or fails, and a Slack room's notice.
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { createServer } from "node:http";

import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const finish = (toolCalls) => sse({
  type: "finish", finishReason: { unified: toolCalls ? "tool-calls" : "stop" }, providerMetadata: { gateway: { cost: "0.000080" } },
  usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
});
const reply = (text) => sse({ type: "text-start", id: "text" }) + sse({ type: "text-delta", id: "text", delta: text }) + sse({ type: "text-end", id: "text" }) + finish(false);
const call = (toolCallId, toolName, input) => sse({ type: "tool-call", toolCallId, toolName, input: JSON.stringify(input) }) + finish(true);
const texts = (content) => Array.isArray(content) ? content.filter((part) => part.type === "text").map((part) => part.text).join("\n") : String(content ?? "");

/** What the model answers, from the last thing it was told and the results of its own calls. */
function answer(prompt) {
  const said = texts(prompt.filter((message) => message.role === "user").at(-1)?.content);
  const result = (id) => {
    const part = prompt.filter((message) => message.role === "tool").flatMap((message) => message.content).find((item) => item.toolCallId === id);
    return part && JSON.stringify(part.output ?? part);
  };
  const connect = (id, service) => result(id) ? reply(`Done ${id}: ${/"account":"([^"]+)"/.exec(result(id))?.[1] ?? "no account"}`)
    : call(id, "integration_connect", { action: "connect", source: "oomol", service, language: "en", scope: "personal" });
  if (said.includes("Connect my shop")) return connect("connect-shop", "e2e_shop");
  if (said.includes("Connect my GitHub")) return connect("connect-github", "e2e_github");
  if (said.includes("Add another GitHub")) return result("connect-again") ? reply("That did not work.")
    : call("connect-again", "integration_connect", { action: "connect", source: "oomol", service: "e2e_github", language: "en", scope: "personal", another: true });
  if (said.includes("What time is it")) return reply("It is noon.");
  const connected = /^Note from Setall, not written by the person: (.+?) is connected now\./.exec(said)?.[1];
  if (!connected) return reply("Hi, I'm Setall.");
  const chosen = result("go-on");
  if (chosen) return reply(chosen.includes("Continue") ? "Here are your open issues." : `Unexpected ${chosen}`);
  return call("go-on", "ask_question", { question: `${connected} is connected. Shall I go on with your earlier request?`, options: [
    { label: "Continue", description: "Go on with the earlier request." }, { label: "Leave it", description: "Do nothing more." },
  ] });
}

/** A link as the agent seals it, with this run's keys. */
function connectLink(t, link) {
  const { CHANNEL_SECRET_KEY, BETTER_AUTH_SECRET, DATABASE_URL } = t.stack.env;
  const url = execFileSync(process.execPath, ["--import", "tsx", "-e", `
    const { connectLinkUrl } = require("./lib/connect-link");
    process.stdout.write(connectLinkUrl(JSON.parse(require("node:fs").readFileSync(0, "utf8"))));
  `], {
    cwd: new URL("../../../apps/web/", import.meta.url), encoding: "utf8",
    env: { PATH: process.env.PATH, DATABASE_URL, ...(CHANNEL_SECRET_KEY && { CHANNEL_SECRET_KEY }), ...(BETTER_AUTH_SECRET && { BETTER_AUTH_SECRET }) },
    input: JSON.stringify({ callbackUrl: "http://localhost/none", expiresAt: Date.now() + 600_000, ...link }),
  });
  return new URL(url).pathname;
}

test("web: a chat link shows the credential refusal reason on the form", async (t) => {
  const user = await t.user("Sam");
  const team = await t.team(user, "Sample shop");
  const [{ id: memberId }] = await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, user.userId]);
  const page = await t.page(user, { viewport: { width: 390, height: 844 } });
  await page.goto(connectLink(t, { orgId: team.id, userId: user.userId, memberId, service: "e2e_shop", scope: "personal" }));
  const key = page.getByLabel("Shop API key");
  await key.fill("bad-key");
  await page.getByRole("button", { name: "Connect E2E Shop" }).click();
  const alert = page.getByRole("alert").filter({ hasText: "The service didn't accept these details." });
  await alert.getByText("Invalid API key.", { exact: true }).waitFor();
  t.assert.equal(await key.inputValue(), "bad-key");
  await t.screenshot(page, "chat-key-refused", { caption: "The private form shows why the shop refused the key and lets the person correct it." });
  t.assert.deepEqual(page.errors, []);
});

test("web: a chat link takes an API key, and a sign-in that finishes late or fails is told in the chat", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Mia Silva");
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method === "GET" && req.url === "/v1/models/catalog") {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return void res.writeHead(404).end();
    res.setHeader("content-type", "text/event-stream");
    res.end(answer(JSON.parse(Buffer.concat(chunks).toString()).prompt));
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-chat-connect-later", {
      ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${fake.address().port}`, WAKA_MODEL: modelId,
      AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "",
    }, { cleanEnv: true });
    const page = await t.page(member);
    const phone = { width: 390, height: 844 };
    let refuse = false;
    // The service's approval page returns at once. Playwright does not route redirect hops, so the hop is rewritten here.
    await page.context().route("**/api/connect/start", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const headers = response.headers();
      await route.fulfill({ response, headers: { ...headers, location: headers.location.replace("https://oauth.example.test/", `${t.connector.origin}/oauth/`) + (refuse ? "?refuse" : "") } });
    });
    await page.goto(web.url + "/chat");
    const replies = page.locator(".is-assistant");
    await replies.filter({ hasText: "Hi, I'm Setall." }).waitFor({ timeout: 90_000 });
    const openCard = page.locator('[data-slot="chat-sign-in-card"][data-state="open"]');
    const say = async (text) => {
      const input = page.getByRole("textbox", { name: "Message Setall" });
      await input.fill(text);
      await input.press("Enter");
    };
    const openLink = async (text) => {
      // A card whose sign-in finished after its turn keeps its button, so this one comes after those.
      const card = openCard.nth(await openCard.count());
      await say(text);
      await card.waitFor({ timeout: 60_000 });
      const opened = page.context().waitForEvent("page");
      await card.getByRole("link").click();
      return opened;
    };
    const done = (tab) => tab.waitForURL((url) => url.pathname === "/connect/done", { timeout: 30_000 });

    // A service without a sign-in page of its own: its key goes in on Waka's page, never in the chat.
    const shop = await openLink("Connect my shop");
    const key = shop.getByLabel("Shop API key");
    await key.click({ timeout: 30_000 }); // The field opens once the page's script runs.
    await t.screenshot(shop, "connect-enter-key", { caption: "A service that needs an API key opens the same kind of page from the chat. The key is entered here." });
    const desktop = shop.viewportSize();
    await shop.setViewportSize(phone);
    await t.screenshot(shop, "connect-enter-key-mobile", { caption: "The same page at phone width." });
    await shop.setViewportSize(desktop);
    await key.fill("shop-e2e-value");
    await shop.getByRole("button", { name: "Connect E2E Shop" }).click();
    await done(shop);
    await shop.close();
    await replies.filter({ hasText: "Done connect-shop: Mia Silva's E2E Shop" }).waitFor({ timeout: 60_000 });
    t.assert.equal((await page.content()).includes("shop-e2e-value"), false);

    // They write something else while signing in. The button stays, and the finished sign-in comes back to this chat.
    const github = await openLink("Connect my GitHub");
    await github.getByLabel("Account name").waitFor({ timeout: 30_000 });
    await say("What time is it?");
    await replies.filter({ hasText: "It is noon." }).waitFor({ timeout: 60_000 });
    await openCard.waitFor();
    await github.getByRole("button", { name: "Continue to E2E GitHub" }).click();
    await done(github);
    t.assert.equal(new URL(github.url()).searchParams.get("delivery"), "asked");
    await github.getByText("I sent a message in the chat.").waitFor();
    await t.screenshot(github, "connect-done-asked", { caption: "The chat had moved on, so the page says that a message waits there." });
    await github.close();
    await replies.filter({ hasText: "E2E GitHub is connected. Shall I go on" }).waitFor({ timeout: 60_000 });
    const goOn = page.getByRole("button", { name: /Continue/ }).last();
    const show = (locator) => locator.evaluate((element) => element.scrollIntoView({ block: "center" }));
    await goOn.waitFor();
    await show(goOn);
    await t.screenshot(page, "connect-go-on", { caption: "The chat asks once, and one click goes on with the earlier request.", fullPage: false });
    await page.setViewportSize(phone);
    await show(goOn);
    await t.screenshot(page, "connect-go-on-mobile", { caption: "The same question at phone width.", fullPage: false });
    await page.setViewportSize(desktop);
    await goOn.click();
    await replies.filter({ hasText: "Here are your open issues." }).waitFor({ timeout: 60_000 });

    // The service refuses. The card says how to try again and opens the service's page.
    refuse = true;
    const refused = await openLink("Add another GitHub");
    await refused.getByRole("button", { name: "Continue to E2E GitHub" }).click();
    await done(refused);
    await refused.close();
    const failed = page.locator('[data-slot="chat-sign-in-card"][data-state="failed"]');
    await failed.getByText("Say “try again” and I'll send a new button.").waitFor({ timeout: 60_000 });
    t.assert.equal(await failed.getByRole("link", { name: "Open the E2E GitHub page" }).getAttribute("href"), "/connector/e2e_github");
    await show(failed);
    await t.screenshot(page, "connect-failed", { caption: "A sign-in that failed says how to try again and links to the service's page.", fullPage: false });
    await page.setViewportSize(phone);
    await show(failed);
    await t.screenshot(page, "connect-failed-mobile", { caption: "The same card at phone width.", fullPage: false });
    t.assert.deepEqual(page.errors, []);

    // Asked for in a Slack room, the page says who will read the answers before anything starts.
    const [{ id: memberId }] = await t.query(`SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, member.userId]);
    const room = connectLink(t, { orgId: team.id, userId: member.userId, memberId, service: "gmail", scope: "personal", chooseScope: true, roomSession: "room" });
    for (const [name, viewport] of [["connect-from-room"], ["connect-from-room-mobile", phone]]) {
      const tab = await t.page(member, { viewport });
      await tab.goto(web.url + room);
      await tab.getByLabel("Account name").waitFor({ timeout: 30_000 });
      await t.screenshot(tab, name, { caption: "A sign-in asked for in a Slack channel says that everyone there sees the results." });
      t.assert.deepEqual(tab.errors, []);
    }
  } finally {
    await web?.stop();
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 240_000 });
