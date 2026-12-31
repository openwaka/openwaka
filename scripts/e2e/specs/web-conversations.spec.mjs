// Several conversations in the web console: a new one, switching while Setall works, reload and Back, deleting, a phone, a narrow window and the narrow sidebar.
import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";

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

/** A question of Waka's, which waits for a click. */
const asks = (said) => said.includes("region") ? { name: "ask_question", input: {
  question: "Which region do you mean?", options: [{ label: "Europe", description: "European sales." }, { label: "Asia", description: "Asian sales." }],
} } : null;

/** What the navigation holds from top to bottom: the pages, the lines between them (—) and the items that open the conversations. */
const sidebarParts = (page) => page.locator('[data-sidebar="content"]').locator('[data-sidebar="separator"], [data-sidebar="menu"] :is(a, button)').evaluateAll((all) =>
  all.filter((part) => !part.getAttribute("href")?.includes("?new")).map((part) => part.dataset.sidebar === "separator" ? "—" : part.getAttribute("href") ?? part.textContent));

test("web chat keeps several conversations apart, on a wide screen, a narrow one and a phone", async (t) => {
  const ada = await t.user("Ada Reed");
  const team = await t.team(ada, "Northshore");
  const gateway = await startGateway(ANSWERS, asks);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-conversations", { ...stackEnv, ...gateway.env }, { cleanEnv: true });
    const parts = (page, { box = "Message Setall", nav = "Navigation" } = {}) => {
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
    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, appearance: "sidebar=wide" });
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
    await row(SUPPLIERS).getByRole("img", { name: "Setall is working" }).waitFor();
    await replies.filter({ hasText: "Here is how they compare." }).waitFor({ timeout: 60_000 });
    t.assert.equal(await row(SUPPLIERS).getAttribute("aria-current"), "page");
    t.assert.equal(await page.title(), `${SUPPLIERS} · Setall`);
    await t.screenshot(page, "working", { caption: "The first message starts it: the conversation is in the list with its first line as the title, and a spinner while Setall works." });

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
    await t.screenshot(page, "asks", { caption: "Setall asks something in the main chat: Chat has an amber dot while another conversation is open." });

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
    await nav.getByRole("button", { name: `Options for ${SUPPLIERS}` }).click();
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
      await zh.context().addCookies([{ name: "waka_appearance", value: "theme=dark&sidebar=wide", url: web.url }]);
      const words = parts(zh, { box: "给 Setall 发消息", nav: "导航" });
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
    await page.getByRole("link", { name: /^Set up Setall/ }).waitFor();
    await t.waitFor(async () => {
      const [open, card] = await Promise.all([nav.locator("a[data-chat][aria-current=page]"), page.getByRole("link", { name: /^Set up Setall/ })].map((part) => part.boundingBox()));
      return open.y > 0 && open.y + open.height <= card.y;
    }, { message: "the open conversation to be above the setup card" });
    await chat.click();
    await at(page, "");

    // The narrow sidebar, which is the default, has the pages in the same order and an item that opens the list.
    const pages = () => nav.locator("a").evaluateAll((links) => links.map((link) => link.getAttribute("href")).filter((href) => /^\/(?:chat|activity|goals|channels|reminders|connector|pages|files|skills)$/.test(href)));
    const order = await pages();
    t.assert.deepEqual(order.filter((href) => !/activity|goals/.test(href)), ["/chat", "/channels", "/reminders", "/connector", "/pages", "/files", "/skills"]);
    await page.context().clearCookies({ name: "waka_appearance" });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.reload();
    const recent = nav.getByRole("button", { name: /^Recent/ });
    await recent.waitFor();
    await replies.last().waitFor();
    await t.screenshot(page, "default", { caption: "By default the sidebar is narrow, with the names under the icons.", fullPage: false });
    t.assert.deepEqual(await pages(), order);
    await recent.click();
    const sheet = page.getByRole("dialog", { name: "Chats" });
    await sheet.locator("a[data-chat]").filter({ hasText: WEEKLY }).waitFor();
    await sheet.and(page.locator(":not([data-starting-style])")).waitFor();
    await t.screenshot(page, "narrow", { caption: "The narrow sidebar stays the same, and the conversations open from Recent.", fullPage: false });
    await sheet.locator("a[data-chat]").filter({ hasText: WEEKLY }).click();
    await sheet.waitFor({ state: "detached" });
    await replies.filter({ hasText: "Four orders are open" }).waitFor();
    await focused(page, "the focus goes to the message box, not back to the button");

    // Usage is counted without titles or text.
    const events = () => t.posthog.events.filter((event) => event.event === "waka_chat_list_used" && event.properties.distinct_id === ada.userId);
    await t.waitFor(() => events().some(({ properties }) => properties.action === "delete"), { message: "the deletion to be counted", timeout: 20_000 });
    const known = new Set(["new", "open", "delete", "pinned", "recent", "archived", "main", "other", "none", "working", "asks", "failed", "unread", "sidebar", "sheet", "header"]);
    for (const { properties } of events()) {
      for (const key of ["action", "target", "indicator", "group", "surface"]) t.assert.ok(properties[key] === undefined || known.has(properties[key]), `${key}: ${properties[key]}`);
      t.assert.doesNotMatch(JSON.stringify(properties), /supplier|launch|orders are/i);
    }
    t.assert.deepEqual([page.errors, phone.errors], [[], []]);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 150_000 });

test("web chat: the narrow sidebar opens the conversations over every page", async (t) => {
  const ada = await t.user("Ada Reed"), team = await t.team(ada, "Northshore");
  const gateway = await startGateway(ANSWERS, asks);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-conversations", { ...stackEnv, ...gateway.env, WAKA_FLAG_WEB_GOALS: "1", WAKA_FLAG_ACTIVITY: "1" }, { cleanEnv: true });
    const api = async (path, method = "GET", body) => {
      const response = await fetch(web.url + path, { method, headers: { cookie: ada.cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) });
      t.assert.equal(response.status, 200, `${method} ${path}`);
      return response.text();
    };
    const REGION = "How were sales in the region?", OLD = "Notes from the trade fair";
    // More than a short window has room for, so that the archived ones begin below the fold.
    const titles = [OLD, REGION, ...Array.from({ length: 9 }, (_, index) => `Question ${index + 1} about the catalog`), LAUNCH];
    const ids = Object.fromEntries(titles.map((title, index) => [title, String.fromCharCode(97 + index).repeat(32)]));
    for (const [title, id] of Object.entries(ids)) await api("/eve/v1/web", "POST", { id, messages: [{ id: `m-${id}`, role: "user", parts: [{ type: "text", text: title }], metadata: { job: {} } }] });
    await t.waitFor(async () => JSON.parse(await api(`/api/orgs/${team.id}/jobs`)).mine.every(({ state }) => state !== "working"), { message: "all replies to be there", timeout: 90_000 });

    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 } });
    // Behind an open dialog the sidebar is hidden from roles, so its items are found by what they are.
    const item = (name) => page.locator('[data-slot="sidebar-container"] button[aria-haspopup="dialog"]').filter({ hasText: name });
    const recent = item("Recent"), archived = item("Archived"), sheet = page.getByRole("dialog", { name: "Chats" });
    const dot = (name) => recent.locator(`[role=img][aria-label="${name}"]`), row = (title) => sheet.locator("a[data-chat]").filter({ hasText: title });
    const has = (locator, why) => t.waitFor(() => locator.evaluate((element) => element === document.activeElement), { message: why });
    const close = async () => { await page.keyboard.press("Escape"); await sheet.waitFor({ state: "detached" }); };

    // The same order and lines as in the wide sidebar, with two items at the end.
    await page.goto(web.url + "/files");
    await dot("Waiting for you").waitFor({ timeout: 90_000 });
    const pages = ["/chat", "/activity", "/goals", "—", "/channels", "/reminders", "/connector", "/pages", "/files", "/skills"];
    t.assert.deepEqual(await sidebarParts(page), [...pages, "—", "Recent"], "nothing is archived yet");
    t.assert.deepEqual(await recent.evaluate((button) => ["aria-expanded", "aria-current", "href"].map((name) => button.getAttribute(name))), ["false", null, null], "a button that opens something, not a page");
    await t.screenshot(page, "narrow-recent", { caption: "Below the pages, the narrow sidebar has Recent, here on Files. The dot tells that a conversation waits for an answer.", fullPage: false });

    // With the mouse and with the keyboard. The focus goes back to the item.
    await recent.click();
    await row(LAUNCH).waitFor();
    t.assert.equal(await recent.getAttribute("aria-expanded"), "true");
    t.assert.equal(await sheet.getByRole("button", { name: "Archived", exact: true }).count(), 0);
    await close();
    await has(recent, "the focus to go back to Recent");
    t.assert.equal(await recent.getAttribute("aria-expanded"), "false");
    await page.keyboard.press("Enter");
    await row(LAUNCH).waitFor();
    await row(LAUNCH).click();
    await page.waitForURL(`**/chat?job=${ids[LAUNCH]}`);
    await sheet.waitFor({ state: "detached" });
    await has(page.locator("[data-chat-pane]:not([hidden]) textarea[name=message]"), "a conversation opened from another page to be ready to write in");
    t.assert.equal(await page.getByRole("button", { name: "Chats", exact: true }).count(), 0, "one way to the list, not two beside each other");

    // The question in the conversation that is open is in front of the member. The others have unread replies.
    await dot("Waiting for you").waitFor();
    await recent.click();
    await row(REGION).click();
    await page.locator(`[data-chat-pane="${ids[REGION]}"]:not([hidden])`).getByRole("button", { name: /Europe/ }).waitFor({ timeout: 60_000 });
    await dot("New reply").waitFor();
    t.assert.equal(await dot("Waiting for you").count(), 0, "the open conversation does not count");

    // Archived comes with the first archived conversation, and opens the list there, also where that is below the fold.
    await page.goto(web.url + "/connector");
    await dot("Waiting for you").waitFor({ timeout: 60_000 });
    t.assert.equal(await archived.count(), 0);
    await recent.click();
    await row(OLD).hover();
    await sheet.getByRole("button", { name: `Options for ${OLD}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Archive", exact: true }).click();
    await sheet.getByRole("button", { name: "Undo", exact: true }).waitFor();
    await page.getByRole("menu").waitFor({ state: "detached" });
    await close();
    await archived.waitFor();
    await page.setViewportSize({ width: 1280, height: 480 });
    const account = page.getByRole("button", { name: "Account menu" }), foot = await account.boundingBox();
    await archived.scrollIntoViewIfNeeded();
    const last = await archived.boundingBox(), settings = await page.locator('[data-slot="sidebar-container"] [data-sidebar="footer"]').boundingBox();
    t.assert.ok(last.y + last.height <= settings.y, "in a short window the items scroll above the footer");
    t.assert.deepEqual(await account.boundingBox(), foot, "the footer stays in place");
    await t.screenshot(page, "narrow-short", { caption: "In a short window Recent and Archived scroll with the pages. The settings and the account stay in place.", fullPage: false });
    await archived.click();
    const heading = sheet.getByRole("button", { name: "Archived", exact: true });
    await heading.waitFor();
    t.assert.equal(await heading.getAttribute("aria-expanded"), "true");
    await t.waitFor(() => row(OLD).evaluate((link) => {
      const { top, bottom } = link.getBoundingClientRect(), list = link.closest("[data-chat-list]").getBoundingClientRect();
      return top >= list.top && bottom <= list.bottom;
    }), { message: "the archived conversation to be in view" });
    await has(heading, "the focus to be at the archived ones");
    t.assert.deepEqual([await recent.getAttribute("aria-expanded"), await archived.getAttribute("aria-expanded")], ["false", "true"]);
    await t.screenshot(page, "archived-sheet", { caption: "Archived opens the same list with that part open and in view.", fullPage: false });
    await close();
    await has(archived, "the focus to go back to Archived");
    // From Recent the list opens as always.
    await recent.click();
    await row(LAUNCH).waitFor();
    t.assert.equal(await heading.getAttribute("aria-expanded"), "false");
    await close();

    // An archived one opens from there. With the last one back in the list, Archived goes, and the focus has Recent to go to.
    await archived.click();
    await row(OLD).click();
    await page.waitForURL(`**/chat?job=${ids[OLD]}`);
    await page.locator(`[data-chat-pane="${ids[OLD]}"]:not([hidden])`).waitFor({ timeout: 60_000 });
    await archived.click();
    await row(OLD).hover();
    await sheet.getByRole("button", { name: `Options for ${OLD}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Unarchive", exact: true }).click();
    await heading.waitFor({ state: "detached" });
    t.assert.equal(await sheet.count(), 1, "the list stays open");
    await page.getByRole("menu").waitFor({ state: "detached" });
    await close();
    t.assert.equal(await archived.count(), 0);
    await has(recent, "the focus to go to Recent, because Archived is gone");

    // While the sidebar is closed, the bar over the chat has the way to the list.
    const chats = page.getByRole("button", { name: "Chats", exact: true });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.keyboard.press("Control+b");
    await chats.waitFor();
    await chats.locator('[role=img][aria-label="Waiting for you"]').waitFor();
    await t.screenshot(page, "sidebar-closed", { caption: "With the sidebar closed, a button in the bar over the chat opens the list.", fullPage: false });
    await chats.click();
    await row(LAUNCH).waitFor();
    await close();
    await has(chats, "the focus to go back to the button in the bar");
    await page.keyboard.press("Control+b");
    await chats.waitFor({ state: "detached" });

    // With icons only the names are in tooltips.
    await api(`/api/orgs/${team.id}/jobs/${ids[OLD]}`, "PATCH", { archived: true });
    await page.context().addCookies([{ name: "waka_appearance", value: "sidebar=icons", url: web.url }]);
    await page.goto(web.url + "/files");
    for (const [button, name] of [[recent, "Recent"], [archived, "Archived"]]) {
      await button.hover();
      await page.locator('[data-slot="tooltip-content"]').filter({ hasText: new RegExp(`^${name}$`) }).waitFor();
      t.assert.equal((await button.boundingBox()).height, 40);
    }
    await t.screenshot(page, "icons-only", { caption: "Icons only: the same two items, with their names in tooltips.", fullPage: false });
    await page.context().clearCookies({ name: "waka_appearance" });

    // Every name fits on one line, in all languages.
    for (const [locale, names] of [["zh", ["最近", "已归档"]], ["pt-BR", ["Recentes", "Arquivados"]], ["de", ["Zuletzt", "Archiviert"]], ["en", ["Recent", "Archived"]]]) {
      await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', [locale, ada.userId]);
      await page.context().addCookies([{ name: "waka_locale", value: locale, url: web.url }]);
      await page.goto(web.url + "/files");
      await item(names[1]).waitFor();
      t.assert.deepEqual((await sidebarParts(page)).slice(-3), ["—", ...names]);
      for (const name of names) {
        const [text, box] = await item(name).evaluate((button) => {
          const range = document.createRange();
          range.selectNodeContents(button.querySelector("span"));
          return [range.getBoundingClientRect(), button.getBoundingClientRect()].map(({ left, right, height }) => ({ left, right, height }));
        });
        t.assert.ok(text.left >= box.left && text.right <= box.right && text.height < 24, `${name} fits: ${JSON.stringify([text, box])}`);
      }
    }

    // What the member does in the list is counted as before, under the same names.
    const events = () => t.posthog.events.filter(({ event, properties }) => event === "waka_chat_list_used" && properties.distinct_id === ada.userId).map(({ properties }) => properties);
    await t.waitFor(() => events().some(({ group }) => group === "archived"), { message: "the opened conversations to be counted", timeout: 20_000 });
    t.assert.deepEqual(events().map(({ action, surface, group }) => [action, surface, group]), [["open", "sheet", "recent"], ["open", "sheet", "recent"], ["open", "sheet", "archived"]], "opening the list alone is not counted");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 240_000 });
