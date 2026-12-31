// What web chat says when a message does not become an answer: it was stopped, Waka failed, there is no network, or it is still on its way.
import { visitorPage } from "../analytics-page.mjs";
import { copy } from "../copy.mjs";
import { startGateway } from "../fake-gateway.mjs";
import { test } from "../harness.mjs";

const STEPS = "List every step until the launch", LATE = "Which orders are late?", SHOPS = "Compare the two shops", REGION = "How were sales in the region?";
const ANSWERS = {
  [STEPS]: ["**1.** Confirm the date with the studio.\n\n**2.** Order the samples", " for the photos."],
  [LATE]: ["", "Two orders are late, both with Boxline."],
  [SHOPS]: ["", "The shop in Porto sold more on every day but Sunday."],
};
const asks = (said) => said.includes("region") ? { name: "ask_question", input: {
  question: "Which region do you mean?", options: [{ label: "Europe", description: "European sales." }, { label: "Asia", description: "Asian sales." }],
} } : null;

test("web chat says what became of a message: stopped, failed, offline or still on its way", async (t) => {
  const ada = await t.user("Ada Reed");
  await t.team(ada, "Northshore");
  const gateway = await startGateway(ANSWERS, asks);
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-chat-states", { ...stackEnv, ...gateway.env }, { cleanEnv: true });
    const page = await visitorPage(t, ada, { viewport: { width: 1280, height: 800 }, appearance: "sidebar=wide" });
    const pane = page.locator("[data-chat-pane]:not([hidden])"), box = pane.getByRole("textbox", { name: copy.en.chatPlaceholder });
    const replies = pane.locator(".is-assistant"), own = pane.locator(".is-user"), alert = pane.getByRole("alert");
    const row = (title) => page.locator("a[data-chat]").filter({ hasText: title });
    const start = async (text) => {
      await page.goto(web.url + "/chat?new");
      await pane.getByText("What can I help with?").waitFor({ timeout: 90_000 });
      await box.fill(text);
      await box.press("Enter");
    };

    // Escape stops a reply, but not while the member writes the next message. What was there stays, with a line that says who stopped it.
    gateway.hold(STEPS);
    await start(STEPS);
    await replies.filter({ hasText: "Order the samples" }).waitFor({ timeout: 60_000 });
    const stop = pane.getByRole("button", { name: "Stop", exact: true }), stopped = pane.getByText("You stopped this reply");
    await box.fill("And then");
    await box.press("Escape");
    await new Promise((resolve) => setTimeout(resolve, 500));
    t.assert.ok(await stop.isVisible(), "Escape leaves the reply alone while a draft is in the box");
    await box.fill("");
    await box.press("Escape");
    await stopped.waitFor({ timeout: 20_000 });
    t.assert.ok(await replies.filter({ hasText: "Order the samples" }).isVisible());
    await stop.waitFor({ state: "detached" });
    t.assert.equal(await pane.getByText("Still working…").count(), 0, "nothing is left to wait for");
    await pane.getByRole("button", { name: "Send", exact: true }).waitFor();
    await t.screenshot(page, "stopped", { caption: "Escape stopped the reply. What Setall had written stays, and a quiet line says who ended it." });
    gateway.release(STEPS);
    await page.reload();
    await own.filter({ hasText: STEPS }).waitFor({ timeout: 60_000 });
    await stopped.waitFor();

    // Waka fails: the page says so in its own words, the sidebar has a red dot, and one click asks once more.
    gateway.break(SHOPS);
    const broke = pane.getByText(copy.en.chatFailed);
    // The page reads how a reply ended once it has. Ada leaves before that answer is there.
    const { promise: left, resolve: leave } = Promise.withResolvers();
    const isRead = (url) => url.pathname === "/eve/v1/web" && url.searchParams.has("conversation");
    await page.route(isRead, async (route) => {
      if (route.request().method() === "GET" && await broke.count()) await left;
      await route.continue().catch(() => {});
    });
    await start(SHOPS);
    await broke.waitFor({ timeout: 90_000 });
    t.assert.equal(await pane.getByText("I hit an error while handling").count(), 0);
    await pane.getByText(/^Error ID: \S+$/).waitFor();
    await t.screenshot(page, "failed", { caption: "A reply that failed looks like one: an icon, a short reason, the number for support in small print, and Retry." });
    await page.getByRole("navigation", { name: "Navigation", exact: true }).locator('a[href="/chat"]').click();
    await page.waitForURL(web.url + "/chat");
    leave();
    await row(SHOPS).getByRole("img", { name: copy.en.chatMarkFailed }).waitFor({ timeout: 30_000 });
    await page.unroute(isRead);
    await t.screenshot(page, "failed-row", { caption: "From another conversation, a red dot marks the one that failed." });
    // The narrow sidebar has it on the item that opens the list, and on the row in there.
    const narrow = await visitorPage(t, ada, { viewport: { width: 1280, height: 800 } });
    await narrow.goto(web.url + "/files");
    const recent = narrow.getByRole("button", { name: /^Recent/ });
    await recent.getByRole("img", { name: copy.en.chatMarkFailed }).waitFor({ timeout: 60_000 });
    await recent.click();
    await narrow.getByRole("dialog", { name: "Chats" }).locator("a[data-chat]").filter({ hasText: SHOPS }).getByRole("img", { name: copy.en.chatMarkFailed }).waitFor();
    await t.screenshot(narrow, "failed-row-narrow", { caption: "Recent in the narrow sidebar opens the conversations, where the same red dot marks the one that failed.", fullPage: false });
    t.assert.deepEqual(narrow.errors, []);
    await narrow.close();
    await row(SHOPS).click();
    gateway.mend(SHOPS);
    await pane.getByRole("button", { name: "Retry" }).click();
    await replies.filter({ hasText: "sold more on every day but Sunday" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await own.filter({ hasText: SHOPS }).count(), 2);
    t.assert.equal(await pane.getByRole("button", { name: "Retry" }).count(), 0, "an earlier failure is not offered again");

    // Without a network nothing is sent and nothing is lost.
    await page.goto(web.url + "/chat?new");
    await pane.getByText("What can I help with?").waitFor({ timeout: 60_000 });
    await page.context().setOffline(true);
    await box.fill(LATE);
    await box.press("Enter");
    await alert.filter({ hasText: "You're offline." }).waitFor();
    t.assert.equal(await box.inputValue(), LATE);
    t.assert.equal(await own.count(), 0);
    await t.screenshot(page, "offline", { caption: "Without a network the message stays in the box, and the line above it says why." });
    await page.context().setOffline(false);
    await alert.waitFor({ state: "detached" });

    // A slow line: after a second the message says that it is still on its way.
    const go = Promise.withResolvers();
    const slow = async (route) => { if (route.request().method() === "POST") await go.promise; await route.fallback(); };
    await page.route(/\/eve\/v1\/web$/, slow);
    await box.press("Enter");
    await own.filter({ hasText: LATE }).waitFor();
    await pane.getByText("Sending…").waitFor({ timeout: 5_000 });
    await t.screenshot(page, "sending", { caption: "On a slow line the message says that it is still on its way." });
    go.resolve();
    await replies.filter({ hasText: "both with Boxline" }).waitFor({ timeout: 60_000 });
    t.assert.equal(await pane.getByText("Sending…").count(), 0);
    await page.unroute(/\/eve\/v1\/web$/, slow);

    // A first message that is refused goes back to the box, and the conversation is a new one again.
    const refuse = (route) => route.request().method() === "POST" ? route.fulfill({ status: 500, json: { error: "internal_error" } }) : route.fallback();
    await page.route(/\/eve\/v1\/web$/, refuse);
    await start("What did we sell on Friday?");
    await pane.getByRole("alert").filter({ hasText: "The message wasn't sent." }).waitFor({ timeout: 30_000 });
    t.assert.equal(await box.inputValue(), "What did we sell on Friday?");
    await page.locator("main header").getByText("New chat", { exact: true }).waitFor();
    await t.screenshot(page, "send-failed", { caption: "A message that was not sent is back in the box, with the reason and one Retry right above it." });
    await page.unroute(/\/eve\/v1\/web$/, refuse);
    t.assert.deepEqual(page.errors.splice(0), ["HTTP 500 /eve/v1/web"]);

    // The answer to a card does not arrive: the card says it, and its buttons work again.
    await start(REGION);
    const europe = pane.getByRole("button", { name: /Europe/ });
    await europe.waitFor({ timeout: 60_000 });
    const lost = (route) => route.request().method() === "POST" ? route.abort("connectionreset") : route.fallback();
    await page.route(/\/eve\/v1\/web$/, lost);
    await europe.click();
    await replies.getByRole("alert").filter({ hasText: "Your answer didn't go through. Try again." }).waitFor({ timeout: 30_000 });
    t.assert.equal(await pane.getByText("The message wasn't sent.").count(), 0, "it is said once");
    await t.screenshot(page, "answer-failed", { caption: "An answer that did not arrive: the reason stands under the card, and its buttons work again." });
    await page.unroute(/\/eve\/v1\/web$/, lost);
    await t.waitFor(() => europe.isEnabled(), { message: "the card can be answered again" });
    await europe.click();
    await replies.getByRole("alert").waitFor({ state: "detached" });
    t.assert.deepEqual(page.errors, []);
  } finally {
    await gateway.stop();
    await web?.stop();
  }
}, { timeout: 240_000 });
