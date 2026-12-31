// The cursor goes into the message box when a conversation has loaded, but not away from where the member types or chooses by then.
import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";

const SUPPLIERS = "Compare our packaging suppliers", LAUNCH = "Draft the March launch", ORDERS = "Which orders are open?", RETURNS = "Returns by region", PRICES = "Prices for spring";
const TITLES = [SUPPLIERS, LAUNCH, ORDERS, RETURNS, PRICES], answer = (title) => `Noted about “${title}”.`;

test("web chat: a conversation that loads late leaves the cursor where the member types", async (t) => {
  const ada = await t.user("Ada Reed"), team = await t.team(ada, "Northshore");
  const gateway = await startGateway(Object.fromEntries(TITLES.map((title) => [title, ["", answer(title)]])));
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-chat-cursor", { ...stackEnv, ...gateway.env }, { cleanEnv: true });
    const headers = { cookie: ada.cookie, "content-type": "application/json" }, ids = Object.fromEntries(TITLES.map((title, index) => [title, String.fromCharCode(97 + index).repeat(32)]));
    for (const [title, id] of Object.entries(ids)) {
      const response = await fetch(`${web.url}/eve/v1/web`, { method: "POST", headers, body: JSON.stringify({ id, messages: [{ id: `m-${id[0]}`, role: "user", parts: [{ type: "text", text: title }], metadata: { job: {} } }] }) });
      t.assert.equal(response.status, 200, await response.text());
    }
    await t.waitFor(async () => {
      const { mine } = await (await fetch(`${web.url}/api/orgs/${team.id}/jobs`, { headers })).json();
      return mine.length === TITLES.length && mine.every(({ state }) => state !== "working");
    }, { message: "all replies to be there", timeout: 90_000 });

    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, appearance: "sidebar=wide" });
    const pane = page.locator("[data-chat-pane]:not([hidden])"), row = (title) => page.locator("a[data-chat]").filter({ hasText: title });
    // By its name, because a dialog hides the page behind it from the roles.
    const box = pane.locator("textarea[name=message]"), field = page.getByRole("combobox", { name: "Search chats and pages" });
    const holds = new Map(), sent = [];
    await page.route(/\/eve\/v1\/web(\?|$)/, async (route) => {
      if (route.request().method() === "POST") sent.push(route.request().postData());
      else await holds.get(new URL(route.request().url()).searchParams.get("conversation"));
      await route.continue().catch(() => {});
    });
    await page.goto(web.url + "/chat");
    await pane.getByText("AI coworker").waitFor({ timeout: 90_000 });
    await row(SUPPLIERS).waitFor();
    sent.length = 0;

    const has = (place) => place.evaluate((element) => element === document.activeElement), cursor = (place, message) => t.waitFor(() => has(place), { message });
    /** Holds the messages of a conversation back. What it returns lets them come and waits until they show. */
    const hold = (id, words) => {
      const gate = Promise.withResolvers();
      holds.set(id, gate.promise);
      return async () => { gate.resolve(); await pane.getByText(words).waitFor(); };
    };
    /** The address changes before the conversation shows, and what it does then comes a moment later. */
    const showing = async (title) => {
      await t.waitFor(() => new URL(page.url()).search === `?job=${ids[title]}`, { message: `the address of “${title}”` });
      await page.locator(`[data-chat-pane="${ids[title]}"]:not([hidden])`).waitFor();
      await page.evaluate(() => new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); }));
    };
    const open = async (title) => {
      const arrive = hold(ids[title], answer(title));
      await row(title).click();
      await showing(title);
      return arrive;
    };
    const search = async () => { await page.keyboard.press("ControlOrMeta+k"); await cursor(field, "the cursor in the search"); };
    const closed = () => page.getByRole("dialog").waitFor({ state: "detached" });

    // The search is open when the messages come. All words stay in it, and the message box has the cursor once it closes.
    let arrive = await open(SUPPLIERS);
    await search();
    await page.keyboard.type("grey ");
    await arrive();
    await page.keyboard.type("blanket");
    // In the message box this would send the words. Here nothing fits them, so it does nothing.
    await page.keyboard.press("Enter");
    t.assert.deepEqual([await field.inputValue(), await box.inputValue(), sent.length], ["grey blanket", "", 0]);
    await t.screenshot(page, "search", { caption: "The conversation loaded while the member was typing in the search. All words are in the search." });
    await page.keyboard.press("Escape");
    await closed();
    await cursor(box, "the cursor in the message box after the search");

    // The search was open and closed before they came.
    arrive = await open(LAUNCH);
    await search();
    await page.keyboard.press("Escape");
    await closed();
    await arrive();
    await cursor(box, "the cursor in the message box once the conversation has loaded");

    // Another dialog gives the focus back to its row. The message box does not ask for the cursor again later.
    arrive = await open(ORDERS);
    await row(LAUNCH).hover();
    await page.getByRole("button", { name: `Options for ${LAUNCH}`, exact: true }).click();
    await page.getByRole("menuitem", { name: "Rename", exact: true }).click();
    const name = page.getByRole("dialog").getByRole("textbox");
    await cursor(name, "the cursor in the name");
    await page.keyboard.type("April ");
    await arrive();
    await page.keyboard.type("launch");
    t.assert.deepEqual([await name.inputValue(), await box.inputValue()], ["April launch", ""]);
    await page.keyboard.press("Escape");
    await closed();
    await cursor(row(LAUNCH), "the focus on the row again");
    await page.keyboard.press("Enter");
    await showing(LAUNCH);
    await row(ORDERS).focus();
    await page.keyboard.press("Enter");
    await showing(ORDERS);
    t.assert.ok(await has(row(ORDERS)), "with the keyboard the focus stays in the list");

    // A menu stays open.
    arrive = await open(RETURNS);
    await page.getByRole("button", { name: "Account menu", exact: true }).click();
    const menu = page.getByRole("menu", { name: "Account menu" });
    await menu.waitFor();
    await arrive();
    await page.keyboard.press("ArrowDown");
    t.assert.ok(await menu.evaluate((element) => element.contains(document.activeElement)), "the keyboard is still in the menu");
    await page.keyboard.press("Escape");
    await menu.waitFor({ state: "detached" });

    // No field of the console stands beside the chat today, so this one stands for it.
    arrive = await open(PRICES);
    await page.evaluate(() => { const other = document.createElement("input"); other.id = "other"; document.body.append(other); other.focus(); });
    await page.keyboard.type("grey ");
    await arrive();
    await page.keyboard.type("blanket");
    t.assert.deepEqual([await page.locator("#other").inputValue(), await box.inputValue()], ["grey blanket", ""]);

    // A link that brings words for the message box asks for the cursor by itself.
    arrive = hold(null, "AI coworker");
    await page.goto(web.url + "/chat?prompt=Compare%20our%20blankets");
    await row(SUPPLIERS).waitFor({ timeout: 60_000 });
    await search();
    await page.keyboard.type("grey ");
    await arrive();
    await page.keyboard.type("blanket");
    t.assert.deepEqual([await field.inputValue(), await box.inputValue()], ["grey blanket", "Compare our blankets"]);

    t.assert.deepEqual(sent, [], "nothing was sent to Waka");
    t.assert.deepEqual(page.errors, []);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 240_000 });
