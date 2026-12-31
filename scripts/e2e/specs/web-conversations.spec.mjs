// Several conversations in the web console: a new one, switching while Waka works, reload and Back, deleting, a phone and a narrow window.
import { createServer } from "node:http";
import { once } from "node:events";

import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const modelId = "anthropic/claude-sonnet-5.5";
const INTRO = "Hi Ada, I'm Waka, your team's AI coworker. Ask me anything, or give me something to do.";
const SUPPLIERS = "Compare our two packaging suppliers for next quarter", LAUNCH = "Draft the plan for the March launch", WEEKLY = "Which orders are still open?";
const STEPS = "List every step until the launch";
const SUPPLIERS_ZH = "对比我们的两家包装供应商，看下个季度选哪家";
const ANSWERS = {
  [SUPPLIERS_ZH]: ["", "建议继续用**诺德包装**：每箱贵 10%，但早到五天，退货也更少。易碎品尤其值得多花这笔钱。\n\n需要我把对比表发给采购群吗？"],
  [SUPPLIERS]: ["Here is how they compare.\n\n", "| | Nordpack | Boxline |\n| --- | --- | --- |\n| Price per box | $0.42 | $0.38 |\n| Delivery | 3 days | 8 days |\n| Returns last quarter | 1.1% | 2.9% |\n\n**Nordpack** costs 10% more, but it delivers five days sooner and fewer boxes come back. I would stay with them for the fragile items."],
  [LAUNCH]: ["", "Three things decide the date:\n\n1. The new labels, ready on February 20\n2. Photos for the shop, one day in the studio\n3. The email to 4,200 customers\n\nShall I put these on the team's calendar?"],
  [STEPS]: ["", ["Confirm the date with the studio", "Order the samples for the photos", "Take the photos", "Choose the six best photos", "Write the product text", "Translate the text into German", "Check the prices", "Print the new labels", "Update the shop page", "Prepare the email", "Test the order form", "Brief the support team"].map((step, index) => `**${step}.** This takes about ${["a day", "two days", "three days"][index % 3]}, and one person can do it alone. It has to be done before the next step begins.`).join("\n\n")],
  [WEEKLY]: ["", "Four orders are open. Two of them wait for the grey throw, which arrives on Thursday."],
};

const sse = (part) => `data: ${JSON.stringify(part)}\n\n`;
const usage = { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } };
const finish = (unified = "stop") => sse({ type: "finish", finishReason: { unified }, providerMetadata: { gateway: { cost: "0.00008" } }, usage });
const words = (text) => sse({ type: "text-delta", id: "r", delta: text });
const reply = (text) => sse({ type: "text-start", id: "r" }) + words(text) + sse({ type: "text-end", id: "r" }) + finish();

/** A fake AI Gateway. What the test holds gets its first words at once and the rest when the test releases it. */
async function startGateway() {
  const holds = new Map();
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: modelId, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    if (req.method !== "POST" || !req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const said = (prompt.filter((message) => message.role === "user").at(-1)?.content ?? []).filter((part) => part.type === "text").map((part) => part.text).join("\n");
    res.writeHead(200, { "content-type": "text/event-stream" });
    if (said.includes("opened web chat")) return res.end(reply(INTRO));
    if (said.includes("region") && !JSON.stringify(prompt).includes("tool-result")) {
      return res.end(sse({ type: "tool-call", toolCallId: "ask", toolName: "ask_question", input: JSON.stringify({
        question: "Which region do you mean?", options: [{ label: "Europe", description: "European sales." }, { label: "Asia", description: "Asian sales." }],
      }) }) + finish("tool-calls"));
    }
    const [key, [first, rest]] = Object.entries(ANSWERS).find(([question]) => said.includes(question)) ?? [said, ["", `You said: ${said}`]];
    const held = holds.get(key);
    if (!held) return res.end(reply(first + rest));
    res.write(sse({ type: "text-start", id: "r" }) + (first ? words(first) : ""));
    await held.promise;
    res.end(words(rest) + sse({ type: "text-end", id: "r" }) + finish());
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    origin: `http://127.0.0.1:${server.address().port}`,
    hold: (key) => { holds.set(key, Promise.withResolvers()); },
    release: (key) => { holds.get(key).resolve(); holds.delete(key); },
    async stop() {
      for (const { resolve } of holds.values()) resolve();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

test("web chat keeps several conversations apart, on a wide screen, a narrow one and a phone", async (t) => {
  const ada = await t.user("Ada Reed");
  const team = await t.team(ada, "Northshore");
  const gateway = await startGateway();
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-conversations", {
      ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: gateway.origin, WAKA_MODEL: modelId, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1",
    }, { cleanEnv: true });
    const parts = (page, { box = "Message Waka", nav = "Navigation" } = {}) => {
      const pane = page.locator("[data-chat-pane]:not([hidden])");
      return {
        pane, box: pane.getByRole("textbox", { name: box }), replies: pane.locator(".is-assistant"), own: pane.locator(".is-user"),
        nav: page.getByRole("navigation", { name: nav, exact: true }), rows: page.locator("a[data-chat]"),
        row: (title) => page.locator("a[data-chat]").filter({ hasText: title }),
      };
    };
    const query = (page) => new URL(page.url()).search;
    /** The address names this conversation, and it is the one that shows. */
    const at = async (page, search) => {
      await t.waitFor(() => query(page) === search, { message: `the address to be ${search || "/chat"}, not ${query(page)}` });
      await page.locator(`[data-chat-pane="${search.split("=")[1] ?? "main"}"]:not([hidden])`).waitFor();
    };
    const focused = (page, why) => page.waitForFunction(() => document.activeElement?.matches("[data-chat-pane]:not([hidden]) textarea"), null, { timeout: 10_000 }).catch(() => t.assert.fail(why));
    const jobs = () => fetch(`${web.url}/api/orgs/${team.id}/jobs`, { headers: { cookie: ada.cookie } }).then((response) => response.json());
    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 } });
    const { pane, box, replies, own, nav, rows, row } = parts(page);
    const chat = nav.locator('a[href="/chat"]'), add = nav.getByRole("link", { name: "New chat" });

    // The main chat is as it was, with its introduction.
    await page.goto(web.url + "/chat");
    await replies.filter({ hasText: "AI coworker" }).waitFor({ timeout: 90_000 });
    await nav.getByText("No other chats yet").waitFor();
    t.assert.equal(await chat.getAttribute("aria-current"), "page");
    await pane.getByRole("button", { name: "Send", exact: true }).waitFor();
    await t.screenshot(page, "main", { caption: "The main chat with its introduction. The sidebar has the pages, a plus beside Chat, and the other conversations below." });

    // A new conversation begins with its first message. Until then nothing is listed or sent, and its draft stays with it.
    const requests = [];
    page.on("request", (request) => { if (request.url().includes("/eve/v1/web")) requests.push(`${request.method()} ${new URL(request.url()).search}`); });
    await add.click();
    await focused(page, "the cursor is in the message box of the new conversation");
    const first = /^\?new=([a-z0-9]{32})$/.exec(query(page))?.[1];
    t.assert.ok(first, `the new conversation has an address of its own: ${page.url()}`);
    await pane.getByText("What can I help with?").waitFor();
    t.assert.equal(await rows.count(), 0, "an empty conversation is not in the list");
    t.assert.equal(await chat.getAttribute("aria-current"), null);
    await page.mouse.move(720, 300);
    await t.screenshot(page, "new", { caption: "New chat: an empty conversation with the cursor in the message box. Nothing is saved or listed yet." });
    await box.fill(SUPPLIERS);
    await chat.click();
    await at(page, "");
    t.assert.equal(await box.inputValue(), "", "the draft is not in the main chat");
    await add.click();
    await at(page, `?new=${first}`);
    t.assert.equal(await box.inputValue(), SUPPLIERS, "the draft is where it was written");
    t.assert.deepEqual(requests.filter((request) => request.includes(first)), [], "the server heard nothing of it");

    gateway.hold(SUPPLIERS);
    await box.press("Enter");
    await at(page, `?job=${first}`);
    await row(SUPPLIERS).getByRole("img", { name: "Waka is working" }).waitFor();
    await replies.filter({ hasText: "Here is how they compare." }).waitFor({ timeout: 60_000 });
    t.assert.equal(await row(SUPPLIERS).getAttribute("aria-current"), "page");
    t.assert.equal(await page.title(), `${SUPPLIERS} · Waka`);
    await t.screenshot(page, "working", { caption: "The first message starts it: the conversation is in the list with its first line as the title, and a spinner while Waka works." });

    // Waka goes on there while another conversation gets its answer.
    await add.click();
    await pane.getByText("What can I help with?").waitFor();
    await box.fill(LAUNCH);
    await box.press("Enter");
    await replies.filter({ hasText: "Three things decide the date" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual([await replies.count(), await own.count()], [1, 1], "only its own message and reply");
    t.assert.equal(await pane.getByText("Here is how they compare.").count(), 0);
    t.assert.deepEqual(await rows.allInnerTexts(), [LAUNCH, SUPPLIERS], "the latest one is on top");
    const second = query(page).slice("?job=".length);
    gateway.release(SUPPLIERS);
    await row(SUPPLIERS).getByRole("img", { name: "New reply" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await pane.getByText("Nordpack").count(), 0, "a reply never shows in another conversation");
    await t.screenshot(page, "unread", { caption: "The other conversation finished meanwhile. Its row has a dot until it is opened." });
    await row(SUPPLIERS).click();
    await replies.filter({ hasText: "it delivers five days sooner" }).waitFor();
    t.assert.equal(await row(SUPPLIERS).getByRole("img").count(), 0, "open means read");
    await focused(page, "a click on a conversation goes on in its message box");
    await own.hover();
    await t.screenshot(page, "opened", { caption: "Opened, the dot is gone. Copy and the time show under a message while the pointer is on it." });

    // The address says which one is open: Back, Forward and a reload keep to it.
    await page.goBack();
    await at(page, `?job=${second}`);
    await replies.filter({ hasText: "Three things decide the date" }).waitFor();
    await page.goForward();
    await at(page, `?job=${first}`);
    await page.reload();
    await replies.filter({ hasText: "it delivers five days sooner" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual([await replies.count(), await own.count()], [1, 1]);
    await row(SUPPLIERS).waitFor();
    t.assert.equal(await row(SUPPLIERS).getAttribute("aria-current"), "page");
    t.assert.equal(await row(SUPPLIERS).getByRole("img").count(), 0);
    await page.goto(web.url + "/activity");
    await page.getByRole("heading", { name: "Activity", level: 1 }).waitFor();
    await row(LAUNCH).click();
    await page.waitForURL(`**/chat?job=${second}`);
    await replies.filter({ hasText: "Three things decide the date" }).waitFor({ timeout: 60_000 });

    // A question waits in the main chat while another conversation is open.
    await chat.click();
    await at(page, "");
    await box.fill("How were sales in the region?");
    await box.press("Enter");
    await pane.getByRole("button", { name: /Europe/ }).waitFor({ timeout: 60_000 });
    await row(LAUNCH).click();
    await at(page, `?job=${second}`);
    await chat.getByRole("img", { name: "Waiting for you" }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "asks", { caption: "Waka asks something in the main chat: Chat has an amber dot while another conversation is open." });

    // What was not sent goes out again with one click.
    const lost = (route) => route.request().method() === "POST" ? route.abort("internetdisconnected") : route.continue();
    await page.route(/\/eve\/v1\/web$/, lost);
    await box.fill("Yes, add them for the whole team");
    await box.press("Enter");
    const alert = pane.getByRole("alert").filter({ hasText: "The message wasn't sent." });
    await alert.waitFor();
    await t.screenshot(page, "not-sent", { caption: "A message that was not sent is back in the box, with Retry beside the reason." });
    await page.unroute(/\/eve\/v1\/web$/, lost);
    await alert.getByRole("button", { name: "Retry" }).click();
    await replies.filter({ hasText: "You said: Yes, add them for the whole team" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await own.filter({ hasText: "Yes, add them" }).count(), 1);
    t.assert.equal(await alert.count(), 0);

    // Who reads further up finds the same place again, and one click leads back to the end.
    await box.fill(STEPS);
    await box.press("Enter");
    await replies.filter({ hasText: "Brief the support team" }).waitFor({ timeout: 60_000 });
    const log = pane.locator("[role=log] > div").first(), place = () => log.evaluate((element) => Math.round(element.scrollTop));
    await t.waitFor(() => log.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop < 3), { message: "the page follows the reply" });
    const end = await place();
    await log.hover();
    await page.mouse.wheel(0, -500);
    await t.waitFor(async () => await place() < end - 300, { message: "the member scrolls up" });
    const read = await place();
    await row(SUPPLIERS).click();
    await at(page, `?job=${first}`);
    await row(LAUNCH).click();
    await at(page, `?job=${second}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    t.assert.equal(await place(), read, "the place in the conversation is kept");
    await t.screenshot(page, "further-up", { caption: "Further up in a long reply, a button leads back to the latest message." });
    await pane.getByRole("button", { name: "Scroll to latest message" }).click();
    await t.waitFor(async () => await place() >= end - 1, { message: "the end shows again" });
    await row(SUPPLIERS).click();
    await at(page, `?job=${first}`);
    await row(LAUNCH).click();
    await at(page, `?job=${second}`);
    await t.waitFor(async () => await place() >= end - 1, { message: "a conversation left at its end shows its end" });

    // Text that needs more than one line gets the whole width.
    await box.fill("Please also write to the studio and ask which day they have free.\nWe need six photos.");
    await t.screenshot(page, "long-draft", { caption: "A longer text stands above the buttons over the whole width." });
    await box.fill("");

    // The keyboard: the list is one stop for Tab, and the arrows move in it.
    await row(LAUNCH).focus();
    await page.keyboard.press("ArrowDown");
    t.assert.ok(await row(SUPPLIERS).evaluate((element) => element === document.activeElement));
    await page.keyboard.press("Enter");
    await at(page, `?job=${first}`);
    t.assert.ok(await row(SUPPLIERS).evaluate((element) => element === document.activeElement), "with the keyboard the focus stays in the list");
    await page.keyboard.press("Tab");
    t.assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), `Options for ${SUPPLIERS}`);

    // Deleting asks first and says what ends with it.
    await page.keyboard.press("Enter");
    await replies.filter({ hasText: "it delivers five days sooner" }).waitFor();
    await t.screenshot(page, "menu", { caption: "The menu of a row, opened with the keyboard." });
    await page.getByRole("menuitem", { name: "Delete" }).click();
    const dialog = page.getByRole("alertdialog");
    await dialog.getByText("Its messages are deleted. This can't be undone.").waitFor();
    await t.screenshot(page, "delete", { caption: "Deleting asks first." });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "detached" });
    t.assert.equal(await rows.count(), 2);
    await row(SUPPLIERS).hover();
    await page.getByRole("button", { name: `Options for ${SUPPLIERS}` }).click();
    await page.getByRole("menuitem", { name: "Delete" }).click();
    await dialog.getByRole("button", { name: "Delete" }).click();
    await at(page, "");
    await t.waitFor(async () => await rows.count() === 1, { message: "the deleted one leaves the list" });
    t.assert.deepEqual((await jobs()).mine.map((job) => job.id), [second]);
    await page.goto(web.url + `/chat?job=${first}`);
    await pane.getByText("This chat is no longer available.").waitFor({ timeout: 60_000 });
    await t.screenshot(page, "gone", { caption: "An old link to a deleted conversation says so and leads to the main chat." });
    await pane.getByRole("button", { name: "Main chat" }).click();
    await at(page, "");

    // On a phone the drawer has the conversations, and New chat is in the bar.
    const phone = await visitorPage(t, ada, { viewport: { width: 375, height: 812 }, touch: true });
    const small = parts(phone);
    await phone.goto(web.url + `/chat?job=${second}`);
    await small.replies.filter({ hasText: "Three things decide the date" }).waitFor({ timeout: 60_000 });
    await t.screenshot(phone, "phone", { caption: "On a phone the bar has the conversation's title, the menu and New chat.", fullPage: false });
    await phone.getByRole("button", { name: "Open navigation" }).tap();
    await small.row(LAUNCH).waitFor();
    await t.screenshot(phone, "phone-drawer", { caption: "The drawer has the pages and the conversations.", fullPage: false });
    await small.nav.getByRole("link", { name: "New chat" }).tap();
    await small.pane.getByText("What can I help with?").waitFor();
    await focused(phone, "the cursor is in the message box after the drawer closed");
    await small.box.fill(WEEKLY);
    await small.pane.getByRole("button", { name: "Send", exact: true }).tap();
    await small.replies.filter({ hasText: "Four orders are open" }).waitFor({ timeout: 60_000 });
    await t.screenshot(phone, "phone-reply", { caption: "A conversation started on the phone.", fullPage: false });
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");
    // The computer learns of it when its tab gets the focus again.
    await t.waitFor(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      return await row(WEEKLY).count() === 1;
    }, { message: "the list to be read again on focus", timeout: 20_000 });

    // The same in Chinese and in the dark, for a member whose conversations nobody else sees.
    const lin = await t.member(ada, team, "林悦");
    const lins = "1".repeat(32), response = await fetch(`${web.url}/eve/v1/web`, { method: "POST", headers: { cookie: lin.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id: lins, messages: [{ id: "lin-1", role: "user", parts: [{ type: "text", text: SUPPLIERS_ZH }], metadata: { job: {} } }] }) });
    t.assert.equal(response.status, 200, await response.text());
    for (const [name, viewport] of [["zh-dark", { width: 1440, height: 900 }], ["zh-dark-phone", { width: 375, height: 812 }]]) {
      const zh = await t.page(lin, { locale: "zh", viewport, touch: viewport.width < 768 });
      await zh.context().addCookies([{ name: "waka_appearance", value: "theme=dark", url: web.url }]);
      const words = parts(zh, { box: "给 Waka 发消息", nav: "导航" });
      await zh.goto(web.url + `/chat?job=${lins}`);
      await words.replies.filter({ hasText: "早到五天" }).waitFor({ timeout: 60_000 });
      if (viewport.width < 768) {
        await t.screenshot(zh, "zh-dark-phone-chat", { caption: "Chinese and dark on a phone.", fullPage: false });
        await zh.getByRole("button", { name: "打开导航" }).tap();
      }
      await words.nav.getByText("最近").waitFor();
      await words.rows.first().waitFor();
      t.assert.deepEqual(await words.rows.allInnerTexts(), [SUPPLIERS_ZH], "only the member's own conversations");
      await t.screenshot(zh, name, { caption: "The same in Chinese and in the dark.", fullPage: false });
      t.assert.deepEqual(zh.errors, []);
    }

    // In a short window the navigation and the list scroll together, down to the conversation that is open.
    await page.setViewportSize({ width: 1280, height: 480 });
    await page.goto(web.url + await row(WEEKLY).getAttribute("href"));
    await nav.locator("a[data-chat][aria-current=page]").waitFor();
    await page.getByRole("link", { name: /^Set up Waka/ }).waitFor();
    await t.waitFor(async () => {
      const [open, card] = await Promise.all([nav.locator("a[data-chat][aria-current=page]"), page.getByRole("link", { name: /^Set up Waka/ })].map((part) => part.boundingBox()));
      return open.y > 0 && open.y + open.height <= card.y;
    }, { message: "the open conversation to be above the setup card" });
    await chat.click();
    await at(page, "");

    // Beside the narrow sidebar a button in the bar opens the list.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.getByRole("button", { name: "Chats" }).click();
    const sheet = page.getByRole("dialog", { name: "Chats" });
    await sheet.locator("a[data-chat]").filter({ hasText: WEEKLY }).waitFor();
    await sheet.and(page.locator(":not([data-starting-style])")).waitFor();
    await t.screenshot(page, "narrow", { caption: "In a narrower window the sidebar keeps its icons, and the conversations open from the bar.", fullPage: false });
    await sheet.locator("a[data-chat]").filter({ hasText: WEEKLY }).click();
    await sheet.waitFor({ state: "detached" });
    await replies.filter({ hasText: "Four orders are open" }).waitFor();
    await focused(page, "the focus goes to the message box, not back to the button");

    // Usage is counted without titles or text.
    const events = () => t.posthog.events.filter((event) => event.event === "waka_chat_list_used" && event.properties.distinct_id === ada.userId);
    await t.waitFor(() => events().some(({ properties }) => properties.action === "delete"), { message: "the deletion to be counted", timeout: 20_000 });
    const known = new Set(["new", "open", "delete", "main", "other", "none", "working", "asks", "unread", "sidebar", "sheet", "header"]);
    for (const { properties } of events()) {
      for (const key of ["action", "target", "indicator", "surface"]) t.assert.ok(properties[key] === undefined || known.has(properties[key]), `${key}: ${properties[key]}`);
      t.assert.doesNotMatch(JSON.stringify(properties), /supplier|launch|orders are/i);
    }
    t.assert.deepEqual([page.errors, phone.errors], [[], []]);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 150_000 });
