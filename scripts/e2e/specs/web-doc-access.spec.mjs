import { visitorPage } from "../analytics-page.mjs";
import { seedDocHtml, test } from "../harness.mjs";

const SENT = "If the document still exists and belongs to your team, someone who can share it has been asked.";
const SENT_ZH = "如果文档还在，并且属于你的团队，已经向能分享它的人发出申请。";
const ENDED = "This request is no longer open. You can change who sees a document under Share on its page.";

test("a member asks to see a Doc they cannot open, and its creator answers in web chat", async (t) => {
  const ada = await t.user("Ada Admin");
  const team = await t.team(ada, "Access Team");
  const mia = await t.member(ada, team, "Mia Member");
  const closedDoc = async (title) => {
    const { id } = await seedDocHtml(t, team.id, ada.userId, title, `<h1>${title}</h1><p>For the board only.</p>`);
    await t.query("UPDATE doc SET visibility = 'specific' WHERE id = $1", [id]);
    return id;
  };
  const [plan, salaries, forecast] = [await closedDoc("Q3 plan"), await closedDoc("Salaries"), await closedDoc("Forecast")];
  const captured = (name) => t.posthog.events.filter((event) => event.event === name && event.properties.org_id === team.id).map(({ properties }) => properties);

  // 1. Mia asks. The page reads the same for a Doc that does not exist.
  const page = await visitorPage(t, mia);
  /** Asks on the reader page and returns what the page says afterwards. */
  async function ask(docId, shot, caption) {
    await page.goto(`/p/${docId}`);
    await page.getByRole("heading", { name: "This doc can't be opened" }).waitFor();
    const button = page.getByRole("button", { name: "Request access" });
    await button.waitFor();
    if (shot) await t.screenshot(page, `${shot}-before`, { caption: "Mia is signed in but cannot open this Doc. Request access is the main button." });
    await button.click();
    await page.getByText(SENT, { exact: true }).waitFor();
    t.assert.equal(await button.count(), 0);
    if (shot) await t.screenshot(page, `${shot}-asked`, { caption });
    return page.locator("main").innerText();
  }
  const asked = await ask(plan, "1-reader", "After the click. The sentence does not say whether the Doc exists.");
  t.assert.equal(await ask("no-such-doc", "2-missing", "The same page for an address without a Doc."), asked);
  const mail = await t.mail.waitFor((message) => message.to === ada.email && message.subject === "Mia Member wants to see “Q3 plan”", { message: "the request by email" });
  t.assert.match(mail.text, new RegExp(`/chat\\?org=${team.id}`));

  // 2. Ada finds the card in her chat and allows it.
  const chat = await t.page(ada);
  await chat.goto("/chat");
  const cards = chat.locator('[data-slot="doc-access-request"]');
  await chat.getByText("Mia Member wants to see your document “Q3 plan”").waitFor({ timeout: 60_000 });
  await cards.first().getByText(mia.email).waitFor();
  t.assert.equal(await cards.count(), 1, "nothing was sent for the address without a Doc");
  t.assert.equal(await cards.first().getByRole("link", { name: "Open document" }).getAttribute("href"), `/p/${plan}`);
  // The card is all her first visit holds, so Waka still introduces itself.
  await chat.locator(".is-assistant").nth(1).waitFor({ timeout: 60_000 });
  await t.screenshot(chat, "3-card", { caption: "Ada decides in her private chat with Waka." });
  await cards.first().getByRole("button", { name: "Allow viewing" }).click();
  await cards.first().getByText("Mia Member can see “Q3 plan”. You can change this under Share on its page.").waitFor();
  t.assert.equal(await cards.first().getByRole("button").count(), 0);
  await t.screenshot(chat, "4-allowed", { caption: "The card says what happened and where to change it." });

  // 3. Mia hears about it and opens the Doc.
  await page.goto("/chat");
  await page.getByText("“Q3 plan” is now shared with you.").waitFor({ timeout: 60_000 });
  await t.screenshot(page, "5-told", { caption: "Mia gets the link in her own chat." });
  t.assert.equal(await page.getByRole("link", { name: "Q3 plan" }).first().getAttribute("href"), `/p/${plan}`);
  await page.goto(`/p/${plan}`);
  await page.frameLocator('iframe[title="Q3 plan"]').getByText("For the board only.").waitFor({ timeout: 60_000 });
  await t.screenshot(page, "6-opened", { caption: "The Doc opens for Mia." });

  // 4. A refusal reaches nobody but Ada. Asking again reads the same and sends nothing.
  t.assert.equal(await ask(salaries), asked);
  await chat.reload();
  await chat.getByText("Mia Member wants to see your document “Salaries”").waitFor({ timeout: 60_000 });
  await cards.last().getByRole("button", { name: "Don't allow" }).click();
  await cards.last().getByText("“Salaries” was not shared. Mia Member is not told.").waitFor();
  await t.screenshot(chat, "7-declined", { caption: "After Don't allow, only Ada knows." });
  t.assert.equal(await ask(salaries), asked);
  await page.goto("/chat");
  await page.getByText("“Q3 plan” is now shared with you.").waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByText("Salaries").count(), 0);
  await chat.reload();
  await cards.nth(1).waitFor({ timeout: 60_000 });
  t.assert.equal(await cards.count(), 2);

  // 5. On a phone, in Chinese for Mia. A failed request can be sent again, and a deleted Doc ends the request.
  const phone = await t.page(mia, { locale: "zh", viewport: { width: 390, height: 844 } });
  let fail = true;
  await phone.route("**/eve/v1/doc-access/request", (route) => fail ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : route.continue());
  await phone.goto(`/p/${forecast}`);
  await phone.getByRole("button", { name: "申请查看" }).click();
  await phone.getByText("申请没有发出，请重试。").waitFor();
  await t.screenshot(phone, "8-phone-failed", { caption: "手机上：申请没有发出时，按钮还在，可以重试。" });
  fail = false;
  await phone.getByRole("button", { name: "申请查看" }).click();
  await phone.getByText(SENT_ZH, { exact: true }).waitFor();
  await t.screenshot(phone, "9-phone-asked", { caption: "手机上：发出后按钮换成一句说明。" });
  const adaPhone = await t.page(ada, { viewport: { width: 390, height: 844 } });
  await adaPhone.goto("/chat");
  const last = adaPhone.locator('[data-slot="doc-access-request"]').last();
  await last.getByRole("button", { name: "Allow viewing" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await adaPhone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "the card stays inside the screen");
  await t.screenshot(adaPhone, "10-phone-card", { caption: "The card on a phone." });
  await t.query("DELETE FROM doc WHERE id = $1", [forecast]);
  await last.getByRole("button", { name: "Allow viewing" }).click();
  await last.getByText(ENDED).waitFor();
  t.assert.equal(await last.getByRole("link", { name: "Open document" }).count(), 0);
  await t.screenshot(adaPhone, "11-phone-ended", { caption: "The Doc was deleted in the meantime, so the request has ended." });

  // 6. The events have categories only.
  await t.waitFor(() => captured("waka_doc_access_request_changed").length === 5, { message: "five changes" });
  t.assert.deepEqual(captured("waka_doc_access_request_changed").map(({ action, surface, recipient }) => [action, surface, recipient]).sort(), [
    ["allowed", "web", "creator"], ["asked", "reader", "creator"], ["asked", "reader", "creator"], ["asked", "reader", "creator"], ["declined", "web", "creator"],
  ]);
  const presses = () => t.posthog.events.filter((event) => event.event === "waka_doc_access_requested" && (event.distinct_id ?? event.properties.distinct_id) === mia.userId);
  await t.waitFor(() => presses().length === 4, { message: "every press on the page, also for the address without a Doc" });
  const pressed = presses();
  t.assert.deepEqual(pressed.map(({ properties }) => properties.surface), ["reader", "reader", "reader", "reader"]);
  t.assert.doesNotMatch(JSON.stringify([...pressed.map(({ properties }) => ({ ...properties, $current_url: undefined })), ...captured("waka_doc_access_request_changed")]), /Q3 plan|Salaries|Forecast/);
  t.assert.deepEqual([...chat.errors, ...adaPhone.errors].filter((error) => !error.includes("/api/me/context")), []);
}, { timeout: 240_000 });
