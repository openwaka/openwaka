// What a member does with their conversations in the web console: rename, pin, archive, search and delete, on a computer, a phone and in a narrow window.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { visitorPage } from "../analytics-page.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";

const BLANKET = "Compare our blanket prices with Fernhill and Loomworks", EMAIL = "Three versions of the welcome email", VISA = "Visa rules for São Paulo";
const DECK = "Q3 board deck", SALES = "Store sales", LAUNCH = "Launch week plan", ASKS = "Sales by region", SAMPLES = "Remind me on Thursday to send the blanket samples to Mia";
const ANSWERS = {
  [BLANKET]: ["", "Fernhill is cheaper by $4 once shipping is added. Our wool blanket is $129 with free shipping, and theirs is $125."],
  [EMAIL]: ["", "Here are three, from short to warm. The second one mentions the free returns."],
  [VISA]: ["", "Mia needs no visa for a stay of up to 90 days. Her passport has to be valid until June."],
  [DECK]: ["", "The deck has nine slides. Slide 4 still needs the returns by region."],
  [SALES]: ["", "Yesterday the shop sold 214 orders, 9% more than the Tuesday before."],
  [LAUNCH]: ["", "Monday is for the photos, Wednesday for the email and Friday for the launch itself."],
  [SAMPLES]: ["", "I will remind you on Thursday morning."],
};
const asks = (said) => said.includes(ASKS) ? { name: "ask_question", input: { question: "Which region do you mean?", options: [{ label: "Europe", description: "European sales." }, { label: "Asia", description: "Asian sales." }] } } : null;

test("web chat: a member renames, pins, archives and finds their conversations", async (t) => {
  const ada = await t.user("Ada Reed"), team = await t.team(ada, "Northshore");
  const gateway = await startGateway(ANSWERS, asks);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-conversation-management", { ...stackEnv, ...gateway.env }, { cleanEnv: true });
    const jobs = `${web.url}/api/orgs/${team.id}/jobs`;
    const api = async (path = "", method = "GET", body) => {
      const response = await fetch(jobs + path, { method, headers: { cookie: ada.cookie, "content-type": "application/json" }, body: body && JSON.stringify(body) });
      t.assert.equal(response.status, 200, `${method} ${path}`);
      return response.json();
    };
    const ids = Object.fromEntries([DECK, VISA, ASKS, BLANKET, EMAIL, LAUNCH, SALES].map((title, index) => [title, String.fromCharCode(97 + index).repeat(32)]));
    const say = async (text, id, who = ada) => {
      const response = await fetch(`${web.url}/eve/v1/web`, { method: "POST", headers: { cookie: who.cookie, "content-type": "application/json" },
        body: JSON.stringify({ id: id ?? "chat", messages: [{ id: `m-${text.length}-${id?.[0] ?? "main"}`, role: "user", parts: [{ type: "text", text }], ...(id && { metadata: { job: {} } }) }] }) });
      t.assert.equal(response.status, 200, await response.text());
    };
    for (const [title, id] of Object.entries(ids)) await say(title, id);
    await say(SAMPLES);
    await t.waitFor(async () => (await api()).mine.every(({ state }) => state !== "working"), { message: "all replies to be there", timeout: 90_000 });

    const parts = (page) => {
      const nav = page.getByRole("navigation", { name: "Navigation", exact: true }), group = (name) => nav.getByRole("list", { name, exact: true }).locator("a[data-chat]");
      const row = (title) => nav.locator("a[data-chat]").filter({ hasText: title });
      return {
        nav, group, row, menu: page.getByRole("menu"), item: (name) => page.getByRole("menuitem", { name, exact: true }), dialog: page.getByRole("dialog"), aside: nav.getByRole("button", { name: "Archived", exact: true }),
        note: page.locator("[data-sonner-toast]"), undo: nav.getByRole("button", { name: "Undo", exact: true }), box: page.locator("[data-chat-pane]:not([hidden])").getByRole("textbox", { name: "Message Setall" }), field: page.getByRole("combobox", { name: "Search chats and pages" }), option: page.getByRole("option"),
        names: async () => Object.fromEntries(await Promise.all(["Pinned", "Recent", "Archived"].map(async (name) => [name, await group(name).allInnerTexts()]))),
        choices: async () => { await page.getByRole("menuitem").first().waitFor(); return page.getByRole("menuitem").allInnerTexts(); },
        options: async (title) => { await page.getByRole("menu").waitFor({ state: "detached" }); await row(title).hover(); await nav.getByRole("button", { name: `Options for ${title}`, exact: true }).click(); },
      };
    };
    const query = (page) => new URL(page.url()).search;
    const page = await visitorPage(t, ada, { viewport: { width: 1440, height: 900 }, appearance: "sidebar=wide" });
    const { nav, group, row, menu, item, dialog, aside, note, undo, box, field, option, names, options, choices } = parts(page);
    const listed = (expected, message) => t.waitFor(async () => { const now = await names(); return Object.entries(expected).every(([name, titles]) => now[name].join() === titles.join()); }, { message });
    await page.goto(`${web.url}/chat?job=${ids[BLANKET]}`);
    await page.getByText("Our wool blanket is $129").waitFor({ timeout: 90_000 });
    await listed({ Pinned: [], Recent: [SALES, LAUNCH, EMAIL, BLANKET, ASKS, VISA, DECK] }, "all conversations in the list");
    t.assert.equal(await aside.count(), 0, "nothing is archived yet");

    // Pinning: at once, on top, the last one first.
    await options(LAUNCH);
    t.assert.deepEqual(await choices(), ["Rename", "Pin", "Archive", "Delete"]);
    await t.screenshot(page, "menu", { caption: "The menu of a conversation: Rename, Pin, Archive and Delete." });
    await item("Pin").click();
    await listed({ Pinned: [LAUNCH] }, "the pinned one on top");
    await options(SALES);
    await item("Pin").click();
    await listed({ Pinned: [SALES, LAUNCH], Recent: [EMAIL, BLANKET, ASKS, VISA, DECK] }, "the last pinned one first");
    await options(SALES);
    t.assert.deepEqual(await choices(), ["Rename", "Unpin", "Archive", "Delete"]);
    await page.keyboard.press("Escape");
    // What waits for an answer stays in the list, so it cannot be put away.
    await options(ASKS);
    t.assert.deepEqual(await choices(), ["Rename", "Pin", "Delete"]);
    await page.keyboard.press("Escape");

    // A change the server refuses goes back and says so.
    await t.waitFor(async () => (await api()).mine.filter(({ pinnedAt }) => pinnedAt).length === 2, { message: "the server to have both pins" });
    const refuse = (route) => route.request().method() === "PATCH" ? route.fulfill({ status: 500, json: { error: "internal_error" } }) : route.continue();
    await page.route("**/api/orgs/*/jobs/*", refuse);
    await options(VISA);
    await item("Pin").click();
    await note.filter({ hasText: "Couldn't save the change. Try again." }).waitFor();
    await listed({ Pinned: [SALES, LAUNCH] }, "the refused pin to go back");
    await options(BLANKET);
    await item("Archive").click();
    await note.filter({ hasText: "Couldn't save the change. Try again." }).nth(1).waitFor();
    await listed({ Pinned: [SALES, LAUNCH], Recent: [EMAIL, BLANKET, ASKS, VISA, DECK] }, "the refused one to come back");
    await t.waitFor(() => query(page) === `?job=${ids[BLANKET]}`, { message: "what was open to be open again" });
    await t.screenshot(page, "refused", { caption: "The server refused a change: the list is as it was, and a note says that it was not saved." });
    // The other mouse button opens the same menu. A name that was not saved stays in the box, with the reason under it.
    await row(VISA).click({ button: "right" });
    t.assert.deepEqual(await choices(), ["Rename", "Pin", "Archive", "Delete"]);
    await item("Rename").click();
    await dialog.getByRole("textbox", { name: "Name" }).fill("Visa for Mia");
    await page.keyboard.press("Enter");
    await dialog.getByRole("alert").filter({ hasText: "Couldn't save the change. Try again." }).waitFor();
    t.assert.equal(await dialog.getByRole("textbox", { name: "Name" }).inputValue(), "Visa for Mia");
    await t.screenshot(page, "rename-refused", { caption: "The server refused a new name: the dialog stays open, with the name in it and the reason under it." });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await page.unroute("**/api/orgs/*/jobs/*", refuse);

    // Renaming with the keyboard alone. Only the title changes, and the focus is back in the list.
    await row(VISA).focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await menu.locator("[role=menuitem]:focus").filter({ hasText: "Rename" }).waitFor();
    await page.keyboard.press("Enter");
    const name = dialog.getByRole("textbox", { name: "Name" });
    await name.waitFor();
    t.assert.equal(await name.inputValue(), VISA);
    await t.waitFor(() => name.evaluate((input) => input === document.activeElement && input.selectionStart === 0 && input.selectionEnd === input.value.length), { message: "the whole name to be selected" });
    await t.screenshot(page, "rename", { caption: "Renaming: the old name is selected, so typing replaces it. Enter saves." });
    await page.keyboard.type("  Visa for Mia  ");
    await page.keyboard.press("Enter");
    await row("Visa for Mia").waitFor();
    await dialog.waitFor({ state: "detached" });
    t.assert.ok(await row("Visa for Mia").evaluate((element) => element === document.activeElement), "the focus is on the renamed conversation");
    await t.waitFor(async () => (await api()).mine.find(({ id }) => id === ids[VISA]).title === "Visa for Mia", { message: "the server to have the title" });

    // Archiving puts it away at once, with a way back where it stood and nothing over the chat.
    await options(DECK);
    await item("Archive").click();
    await undo.waitFor();
    t.assert.equal(await undo.evaluate((button) => button.closest("ul").querySelectorAll("li").length - 1 === [...button.closest("ul").children].indexOf(button.closest("li"))), true, "it offers Undo in the place of the row, here the last");
    t.assert.equal(await page.getByText(`Archived “${DECK}”`).count(), 1, "said once, for a screen reader");
    t.assert.equal(await note.filter({ hasText: "Archived" }).count(), 0);
    await listed({ Recent: [EMAIL, BLANKET, ASKS, "Visa for Mia"], Archived: [] }, "the archived one to leave the list");
    await page.mouse.move(720, 500);
    await t.screenshot(page, "archived", { caption: "Archived: the row turns into Undo where it stood, and Archived stands closed at the end." });
    await undo.click();
    await listed({ Recent: [EMAIL, BLANKET, ASKS, "Visa for Mia", DECK] }, "the conversation to be back");
    await t.waitFor(async () => (await api("?archived=1")).mine.length === 0, { message: "the server to have it back" });
    // Of the open one, the main chat takes the place, and Undo opens it again.
    await options(BLANKET);
    await item("Archive").click();
    await t.waitFor(() => query(page) === "", { message: "the main chat instead of the archived conversation" });
    await undo.click();
    await t.waitFor(() => query(page) === `?job=${ids[BLANKET]}`, { message: "the conversation to be open again" });
    await listed({ Recent: [EMAIL, BLANKET, ASKS, "Visa for Mia", DECK] }, "the conversation to be back");

    // The archive opens on request. From there it comes back with Unarchive.
    await options(DECK);
    await item("Archive").click();
    await options(EMAIL);
    await item("Archive").click();
    await aside.click();
    await listed({ Archived: [EMAIL, DECK] }, "the archive to open");
    t.assert.equal(await aside.getAttribute("aria-expanded"), "true");
    await options(DECK);
    t.assert.deepEqual(await choices(), ["Rename", "Unarchive", "Delete"]);
    await t.screenshot(page, "archive-open", { caption: "Archived, open, with the menu of a conversation in it." });
    await page.keyboard.press("Escape");
    await options(EMAIL);
    await item("Unarchive").click();
    await listed({ Recent: [EMAIL, BLANKET, ASKS, "Visa for Mia"], Archived: [DECK] }, "one of them to be back");
    await aside.click();
    await listed({ Archived: [] }, "the archive to close");

    // From a link, an archived conversation has its title, and the list shows where it is.
    await page.goto(`${web.url}/chat?job=${ids[DECK]}`);
    await page.getByText("The deck has nine slides.").waitFor({ timeout: 60_000 });
    await t.waitFor(async () => await page.title() === `${DECK} · Setall`, { message: "the title of an archived conversation" });
    await listed({ Archived: [DECK] }, "the archive to be open");
    t.assert.equal(await group("Archived").getAttribute("aria-current"), "page");
    await t.screenshot(page, "archived-link", { caption: "An archived conversation opened from a link: Archived is open and shows it." });

    // Waka writes there again, so it comes back. What changed meanwhile, as when the member asks Waka for it, shows after the turn.
    const more = "Add the returns by region to slide 4";
    gateway.hold(more);
    // Over a row, the menu takes the place of its mark.
    await page.mouse.move(720, 500);
    await box.fill(more);
    await box.press("Enter");
    await group("Archived").getByRole("img", { name: "Setall is working" }).waitFor({ timeout: 30_000 });
    await api(`/${ids[DECK]}`, "PATCH", { title: "Board deck for October", pinned: true });
    gateway.release(more);
    await page.getByText(`You said: ${more}`).waitFor({ timeout: 60_000 });
    await listed({ Pinned: ["Board deck for October", SALES, LAUNCH], Archived: [] }, "the new title and place without a reload");
    t.assert.equal(await page.title(), "Board deck for October · Setall");
    t.assert.equal(await aside.count(), 0);
    // Archived elsewhere, it moves when this page reads the list again.
    await api(`/${ids[DECK]}`, "PATCH", { archived: true });
    await t.waitFor(async () => {
      await page.evaluate(() => window.dispatchEvent(new Event("focus")));
      return (await names()).Archived.join() === "Board deck for October";
    }, { message: "the archive of another device to show here", timeout: 20_000 });

    // Search: everything at hand first, titles while typing, then what was said.
    const asked = [], addresses = [];
    page.on("request", (request) => { addresses.push(decodeURIComponent(request.url())); if (request.url() === `${jobs}/search`) asked.push(request.postDataJSON().q); });
    await box.focus();
    await page.keyboard.press("ControlOrMeta+k");
    await field.waitFor();
    t.assert.ok(await field.evaluate((input) => input === document.activeElement));
    await dialog.getByRole("group", { name: "Pages" }).waitFor();
    t.assert.deepEqual((await option.allInnerTexts()).slice(0, 3), [SALES, LAUNCH, EMAIL]);
    await t.screenshot(page, "search-open", { caption: "Search opens with the pinned and recent conversations and the pages." });
    let answer;
    const late = async (route) => { await answer?.promise; await route.continue().catch(() => {}); };
    await page.route("**/jobs/search", late);
    answer = Promise.withResolvers();
    await field.pressSequentially("blanket");
    await option.filter({ hasText: BLANKET }).waitFor();
    t.assert.equal(await option.count(), 1, "titles do not wait for the server");
    const tall = () => option.first().evaluate((row) => row.offsetHeight), before = await tall();
    answer.resolve();
    await option.filter({ hasText: "send the blanket samples" }).waitFor();
    await option.first().locator("mark").waitFor();
    t.assert.equal(await tall(), before, "what the server adds does not move the rows");
    t.assert.deepEqual(asked, ["blanket"], "the server is asked once, after the typing");
    t.assert.equal(await option.first().locator("mark").innerText(), "blanket");
    t.assert.match(await option.nth(1).innerText(), /^Main chat\n/);
    await dialog.getByRole("status").filter({ hasText: "2 chats found" }).waitFor();
    await t.screenshot(page, "search", { caption: "Titles and messages with the text. The words around the match say where it stands, also in the main chat." });
    await field.fill("board");
    await option.filter({ hasText: "Board deck for October" }).filter({ hasText: "Archived" }).waitFor();
    await dialog.getByRole("status").filter({ hasText: "1 chat found" }).waitFor();
    await t.screenshot(page, "search-archived", { caption: "An archived conversation is found too, and marked." });
    await field.fill("zeppelin");
    await dialog.getByText("Nothing found").first().waitFor();
    await t.screenshot(page, "search-nothing", { caption: "Nothing found." });
    // What someone looks for can be private. Only the body of the request has it: no address, not the history, and nothing this browser keeps.
    t.assert.equal(asked.at(-1), "zeppelin");
    const place = page.url();
    const traces = async () => JSON.stringify([await page.context().cookies(), await page.evaluate(() => [
      location.href, document.referrer, document.title, history.state, window.navigation?.entries().map(({ url }) => url), { ...localStorage }, { ...sessionStorage },
    ])]);
    t.assert.doesNotMatch(await traces(), /zeppelin/i);
    await page.unroute("**/jobs/search", late);
    const broken = (route) => route.fulfill({ status: 500, json: { error: "internal_error" } });
    await page.route("**/jobs/search", broken);
    await field.fill("wool blanket");
    await dialog.getByRole("alert").getByText("Couldn't search your messages.").waitFor();
    await field.fill("blanket");
    await option.filter({ hasText: BLANKET }).waitFor();
    await dialog.getByRole("alert").waitFor();
    await t.screenshot(page, "search-failed", { caption: "The search in messages failed. Matching titles still show, and Retry asks again." });
    await page.unroute("**/jobs/search", broken);
    await dialog.getByRole("button", { name: "Retry" }).click();
    await option.filter({ hasText: "send the blanket samples" }).waitFor();
    t.assert.equal(await dialog.getByRole("alert").count(), 0);
    // The keyboard opens what it found, and the cursor goes to the message box there.
    await page.keyboard.press("Enter");
    await dialog.waitFor({ state: "detached" });
    await t.waitFor(() => query(page) === `?job=${ids[BLANKET]}`, { message: "Enter to open the first result" });
    await t.waitFor(() => box.evaluate((input) => input === document.activeElement), { message: "the cursor in the message box" });
    await page.goBack();
    t.assert.equal(page.url(), place, "Back leads to where the search was opened");
    t.assert.doesNotMatch(await traces(), /zeppelin|wool/i);
    await page.goForward();
    await t.waitFor(() => query(page) === `?job=${ids[BLANKET]}`, { message: "Forward to lead to the result again" });
    await page.keyboard.press("ControlOrMeta+k");
    await field.fill("samples");
    await option.filter({ hasText: "Main chat" }).waitFor();
    await page.keyboard.press("Enter");
    await t.waitFor(() => query(page) === "", { message: "the main chat to open" });
    t.assert.deepEqual([asked.includes("blanket"), asked.includes("wool blanket"), asked.at(-1)], [true, true, "samples"]);
    t.assert.deepEqual(addresses.filter((address) => /blanket|board deck|zeppelin|wool|samples/i.test(address) || new URL(address).searchParams.has("q")), [], "no request has the words in its address");
    // It also leads to a page, from any page, and Escape gives the focus back.
    await nav.getByRole("button", { name: "Search chats and pages" }).click();
    await field.waitFor();
    await field.fill("doc");
    await option.filter({ hasText: "Docs" }).waitFor();
    await page.keyboard.press("Enter");
    await page.waitForURL("**/pages");
    await nav.getByRole("button", { name: "Search chats and pages" }).focus();
    await page.keyboard.press("Enter");
    await field.waitFor();
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    t.assert.equal(await page.evaluate(() => document.activeElement.getAttribute("aria-label")), "Search chats and pages");

    // Deleting an archived one.
    await aside.click();
    await options("Board deck for October");
    await item("Delete").click();
    await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
    await page.getByRole("alertdialog").waitFor({ state: "detached" });
    await t.waitFor(async () => await aside.count() === 0, { message: "the empty archive to go" });
    t.assert.equal((await api("?archived=1")).mine.length, 0);

    // The bar over the open conversation has its title, its menu and a new chat. The sidebar has the list, so the way back from the archive stands there.
    const top = page.locator("main header");
    await row("Visa for Mia").click();
    await top.getByText("Visa for Mia", { exact: true }).waitFor();
    t.assert.equal(await top.getByRole("button", { name: "Chats" }).count(), 0, "no button for a list that shows");
    await top.getByRole("link", { name: "New chat" }).waitFor();
    await top.getByRole("button", { name: "Options for Visa for Mia" }).click();
    t.assert.deepEqual(await choices(), ["Rename", "Pin", "Archive", "Delete"]);
    await t.screenshot(page, "bar", { caption: "The bar over a conversation: its title, its menu and a new chat.", fullPage: false });
    await item("Archive").press("Enter");
    await undo.waitFor();
    t.assert.equal(await note.filter({ hasText: "Archived" }).count(), 0);
    await top.getByText("Chat", { exact: true }).waitFor();
    await t.waitFor(() => undo.evaluate((button) => button === document.activeElement), { message: "the keyboard to go on at Undo" });
    t.assert.equal(await page.locator("[data-chat-list]").evaluate((list) => list.scrollTop), 0, "the list stays where it was");
    await page.keyboard.press("Enter");
    await top.getByText("Visa for Mia", { exact: true }).waitFor();
    await t.waitFor(async () => (await api("?archived=1")).mine.length === 0, { message: "it to be back in the list" });

    // A phone: the same menu in the drawer and in the bar, and the search from the drawer.
    await api(`/${ids[EMAIL]}`, "PATCH", { archived: true });
    const phone = await visitorPage(t, ada, { viewport: { width: 375, height: 812 }, touch: true }), small = parts(phone);
    await phone.goto(`${web.url}/chat?job=${ids[EMAIL]}`);
    await phone.getByText("Here are three, from short to warm.").waitFor({ timeout: 60_000 });
    const bar = phone.locator("main header");
    await bar.getByText(EMAIL).waitFor();
    await bar.getByRole("button", { name: `Options for ${EMAIL}` }).tap();
    t.assert.deepEqual(await small.choices(), ["Rename", "Unarchive", "Delete"]);
    await t.screenshot(phone, "phone-bar", { caption: "On a phone the bar has the title, also of an archived conversation from a link, and its menu.", fullPage: false });
    await small.item("Unarchive").tap();
    await t.waitFor(async () => (await api("?archived=1")).mine.length === 0, { message: "it to be back" });
    await phone.getByRole("button", { name: "Open navigation" }).tap();
    await small.row(EMAIL).waitFor();
    await phone.getByRole("button", { name: "Options for Visa for Mia" }).tap();
    t.assert.deepEqual(await small.choices(), ["Rename", "Pin", "Archive", "Delete"]);
    await t.screenshot(phone, "phone-menu", { caption: "The menu of a conversation in the drawer.", fullPage: false });
    await small.item("Archive").tap();
    await small.undo.waitFor();
    await small.aside.waitFor();
    t.assert.equal(await small.note.filter({ hasText: "Archived" }).count(), 0);
    await t.screenshot(phone, "phone-archived", { caption: "Archived in the drawer: the row turns into Undo where it stood.", fullPage: false });
    await small.undo.tap();
    await t.waitFor(async () => (await api("?archived=1")).mine.length === 0, { message: "Undo on a phone" });
    // From the bar the list is out of sight, so a note above the message box has Undo.
    await small.row(EMAIL).tap();
    await small.nav.waitFor({ state: "detached" });
    await bar.getByRole("button", { name: `Options for ${EMAIL}` }).tap();
    await small.item("Archive").tap();
    await small.note.filter({ hasText: `Archived “${EMAIL}”` }).waitFor();
    await t.screenshot(phone, "phone-archived-bar", { caption: "Archived from the bar: the note with Undo stands above the message box.", fullPage: false });
    await small.note.getByRole("button", { name: "Undo" }).tap();
    await t.waitFor(async () => (await api("?archived=1")).mine.length === 0, { message: "Undo in the note" });
    if (!await small.nav.isVisible()) await phone.getByRole("button", { name: "Open navigation" }).tap();
    await phone.getByRole("button", { name: "Search chats and pages" }).tap();
    await small.field.waitFor();
    await t.waitFor(() => small.field.evaluate((input) => input === document.activeElement), { message: "the keyboard to open for the search" });
    await small.field.fill("blanket");
    await small.option.filter({ hasText: "send the blanket samples" }).waitFor();
    await t.screenshot(phone, "phone-search", { caption: "Search on a phone.", fullPage: false });
    const inside = await small.dialog.evaluate((element) => [...element.querySelectorAll("svg, [role=option], button")].every((part) => {
      const outer = element.getBoundingClientRect(), inner = part.getBoundingClientRect();
      return inner.left >= outer.left && inner.right <= outer.right;
    }));
    t.assert.ok(inside, "everything in the search fits its width");
    t.assert.ok(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "nothing scrolls sideways");
    await small.option.filter({ hasText: BLANKET }).tap();
    await t.waitFor(() => query(phone) === `?job=${ids[BLANKET]}`, { message: "a tap to open what was found" });
    await bar.getByText(BLANKET).waitFor();

    // A narrower window has the menu in the bar over the chat.
    await page.setViewportSize({ width: 900, height: 800 });
    await page.goto(`${web.url}/chat?job=${ids[BLANKET]}`);
    await page.locator("main header").getByRole("button", { name: `Options for ${BLANKET}` }).click();
    await item("Rename").click();
    await name.fill("Blanket prices");
    await dialog.getByRole("button", { name: "Save" }).click();
    await page.locator("main header").getByText("Blanket prices").waitFor();
    await dialog.waitFor({ state: "detached" });
    await t.screenshot(page, "narrow", { caption: "In a narrower window the bar has the title and the menu.", fullPage: false });
    // The note about an archived one never covers what the member has just opened.
    await page.locator("main header").getByRole("button", { name: "Options for Blanket prices" }).click();
    await item("Archive").click();
    const said = note.filter({ hasText: "Archived “Blanket prices”" });
    await said.waitFor();
    await said.hover();
    await box.fill("/");
    const commands = page.getByRole("listbox", { name: "Skills" });
    await commands.waitFor();
    await t.waitFor(async () => {
      const above = await said.boundingBox(), list = await commands.boundingBox();
      return above.y + above.height <= list.y;
    }, { message: "the note to stand above the list of commands" });
    await box.fill("");
    await commands.waitFor({ state: "detached" });
    await nav.getByRole("button", { name: /^Recent/ }).click();
    await dialog.locator("a[data-chat]").first().hover();
    await dialog.getByRole("button", { name: /^Options for / }).first().click();
    await item("Rename").waitFor();
    t.assert.ok(await page.locator("[data-sonner-toaster]").evaluate((toaster) => Number(getComputedStyle(toaster).zIndex) < 50), "a menu is in front of the note");
    await page.keyboard.press("Escape");
    await item("Rename").waitFor({ state: "detached" });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "detached" });
    await said.getByRole("button", { name: "Undo" }).click();
    await t.waitFor(async () => (await api("?archived=1")).mine.length === 0, { message: "Undo in a narrow window" });

    // In German, with its longer words, and in the dark.
    const jonas = await t.member(ada, team, "Jonas Weber");
    const theirs = ["Angebote für Bürostühle im Frühjahr vergleichen", "Reiseplan für die Messe in Köln", "Rücksendungen im November"];
    for (const [index, text] of theirs.entries()) await say(text, String(index + 1).repeat(32), jonas);
    const german = await t.page(jonas, { locale: "de", viewport: { width: 1440, height: 900 } });
    await german.context().addCookies([{ name: "waka_appearance", value: "theme=dark&sidebar=wide", url: web.url }]);
    await german.goto(`${web.url}/chat?job=${"2".repeat(32)}`);
    await german.getByText(`You said: ${theirs[1]}`).waitFor({ timeout: 60_000 });
    const pick = async (title, choice) => {
      await german.getByRole("menu").waitFor({ state: "detached" });
      await german.locator("a[data-chat]").filter({ hasText: title }).hover();
      await german.getByRole("button", { name: `Optionen für ${title}`, exact: true }).click();
      await german.getByRole("menuitem", { name: choice, exact: true }).waitFor();
    };
    await pick(theirs[0], "Anheften");
    await german.getByRole("menuitem", { name: "Anheften", exact: true }).click();
    await pick(theirs[2], "Archivieren");
    await german.getByRole("menuitem", { name: "Archivieren", exact: true }).click();
    await german.getByRole("navigation").getByRole("button", { name: "Rückgängig", exact: true }).waitFor();
    await german.getByRole("button", { name: "Archiviert", exact: true }).click();
    await pick(theirs[2], "Aus dem Archiv holen");
    await t.screenshot(german, "de-dark", { caption: "The same in German and in the dark." });
    await german.keyboard.press("Escape");
    await german.getByRole("menu").waitFor({ state: "detached" });
    await german.keyboard.press("ControlOrMeta+k");
    await german.getByRole("combobox", { name: "Chats und Seiten suchen" }).fill("für");
    await german.getByRole("status").filter({ hasText: "2 Chats gefunden" }).waitFor();
    await t.screenshot(german, "de-dark-search", { caption: "Search in German and in the dark." });
    t.assert.deepEqual(german.errors, []);

    // Counted by where and how, never with a title or what was searched for. The changes themselves are the server's to count.
    const events = () => t.posthog.events.filter(({ event, properties }) => event === "waka_chat_list_used" && properties.distinct_id === ada.userId).map(({ properties }) => properties);
    await t.waitFor(() => events().some(({ surface, action }) => surface === "search" && action === "open") && events().some(({ action }) => action === "delete"), { message: "the use of the list to be counted", timeout: 20_000 });
    t.assert.deepEqual(events().filter(({ action }) => action === "delete").map(({ group: from, target }) => [from, target]), [["archived", "other"]]);
    t.assert.ok(events().some(({ surface, action }) => action === "search" && surface === "keyboard") && events().some(({ surface, action }) => action === "search" && surface === "sidebar"));
    t.assert.ok(events().every(({ action }) => ["new", "open", "delete", "search"].includes(action)));
    // No event of any kind has them, such as the page's title or address in a page view.
    t.assert.doesNotMatch(JSON.stringify(t.posthog.events), /blanket|zeppelin|deck|visa|welcome email|samples|Bürostühle/i);
    // Neither does the server write them down: not in its output, where `next dev` prints the address of each request, nor in the traces.
    t.assert.doesNotMatch(await readFile(join(t.stack.logDir, "web-conversation-management.log"), "utf8"), /zeppelin|wool.blanket/i);
    await t.waitFor(() => t.otel.spans.some(({ name }) => /POST .*\/jobs\/search/.test(name)), { message: "the traces of the search" });
    t.assert.doesNotMatch(JSON.stringify(t.otel.spans), /zeppelin|wool.blanket/i);
    // Only the refusals above.
    t.assert.deepEqual([page.errors.filter((error) => !/^HTTP 500 .*\/jobs/.test(error)), phone.errors], [[], []]);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 240_000 });

const CHAIRS = "Compare office chairs for the new studio", MORE = "Add one with armrests";
const TELLS = { "Rename this chat to Office chairs": { title: "Office chairs" }, "Pin this chat": { pinned: true }, "Archive this chat": { archived: true } };
const TOLD = {
  [CHAIRS]: ["", "The Alder costs $219 and the Birch $249. Both ship within a week."],
  "Rename this chat to Office chairs": ["", "This chat is now called Office chairs."],
  "Pin this chat": ["", "It is pinned."],
  "Archive this chat": ["", "It is in your archive now."],
  [MORE]: ["", "The Birch also comes with armrests, for $30 more."],
};
const keeps = (said) => {
  const [, conversation] = Object.entries(TELLS).find(([words]) => said.includes(words)) ?? [];
  return conversation ? { name: "user_settings", input: { action: "change_conversation", conversation } } : null;
};

test("web chat: a member asks Setall to rename, pin and archive the open conversation", async (t) => {
  const mia = await t.user("Mia Costa"), team = await t.team(mia, "Harbor");
  const gateway = await startGateway(TOLD, keeps);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-conversation-asked", { ...stackEnv, ...gateway.env }, { cleanEnv: true });
    const id = "a".repeat(32), page = await visitorPage(t, mia, { viewport: { width: 1440, height: 900 }, appearance: "sidebar=wide" });
    const begun = await fetch(`${web.url}/eve/v1/web`, { method: "POST", headers: { cookie: mia.cookie, "content-type": "application/json" },
      body: JSON.stringify({ id, messages: [{ id: "m-chairs", role: "user", parts: [{ type: "text", text: CHAIRS }], metadata: { job: {} } }] }) });
    t.assert.equal(begun.status, 200, await begun.text());
    await page.goto(`${web.url}/chat?job=${id}`);
    await page.getByText(TOLD[CHAIRS][1]).waitFor({ timeout: 90_000 });
    const nav = page.getByRole("navigation", { name: "Navigation", exact: true }), group = (name) => nav.getByRole("list", { name, exact: true }).locator("a[data-chat]");
    const box = page.locator("[data-chat-pane]:not([hidden])").getByRole("textbox", { name: "Message Setall" });
    const say = async (text) => {
      await box.fill(text);
      await box.press("Enter");
      await page.getByText(TOLD[text][1]).waitFor({ timeout: 90_000 });
    };
    // Nothing here reloads the page: what Setall changed shows once it has answered.
    const shows = (name, title) => t.waitFor(async () => (await group(name).allInnerTexts()).join() === title, { message: `${title} under ${name}` });
    await shows("Recent", CHAIRS);
    await say("Rename this chat to Office chairs");
    await shows("Recent", "Office chairs");
    await page.locator("main header").getByText("Office chairs", { exact: true }).waitFor();
    await say("Pin this chat");
    await shows("Pinned", "Office chairs");
    // The answer that confirms it leaves it archived, and the conversation stays open.
    await say("Archive this chat");
    await nav.getByRole("button", { name: "Archived", exact: true }).waitFor();
    await shows("Archived", "Office chairs");
    t.assert.equal(await group("Pinned").count() + await group("Recent").count(), 0);
    t.assert.equal(new URL(page.url()).search, `?job=${id}`);
    await t.screenshot(page, "asked", { caption: "Renamed and archived by asking: the title, the list and the answer agree, and the chat stays open." });
    await say(MORE);
    await shows("Pinned", "Office chairs");

    const events = () => t.posthog.events.filter(({ event, distinct_id }) => event === "waka_job_changed" && distinct_id === mia.userId).map(({ properties }) => [properties.change, properties.source, properties.org_id]);
    await t.waitFor(() => events().length === 3, { message: "the changes to be counted", timeout: 20_000 });
    t.assert.deepEqual(events().sort(), [["archive", "agent", team.id], ["pin", "agent", team.id], ["rename", "agent", team.id]]);
    t.assert.doesNotMatch(JSON.stringify(t.posthog.events), /office chairs|armrests/i);
    t.assert.deepEqual(page.errors, []);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 240_000 });
