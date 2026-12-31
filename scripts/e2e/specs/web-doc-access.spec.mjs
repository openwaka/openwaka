import { once } from "node:events";
import { createServer } from "node:http";

import { visitorPage } from "../analytics-page.mjs";
import { seedDocHtml, test } from "../harness.mjs";

const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
const PLAN = "三季度计划", SALARIES = "薪资表", FORECAST = "收入预测";
const SENT = "如果文档还在，并且属于你的团队，已经向能分享它的人发出申请。";
const ENDED = "这个申请已经失效。你可以在文档页的「分享」里修改谁能查看，或在这里告诉我。";
const INTRO = "你好，我是 Setall，你们团队的 AI 同事。";
const wants = (title) => `Mia Member想查看你的文档「${title}」`;

const MODEL = "anthropic/claude-sonnet-5.5";
const INTRO_STREAM = [
  { type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta: INTRO }, { type: "text-end", id: "r" },
  { type: "finish", finishReason: { unified: "stop" }, usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } } },
].map((part) => `data: ${JSON.stringify(part)}\n\n`).join("");

/** A model that only introduces itself, which is all a first visit asks of it. */
async function startGateway() {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/v1/models/catalog") {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: MODEL, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    if (req.method !== "POST" || !req.url?.endsWith("/language-model")) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "text/event-stream" }).end(INTRO_STREAM);
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

test("a member asks to see a Doc they cannot open, and its creator answers in web chat", async (t) => {
  const gateway = await startGateway();
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-doc-access", {
      ...stackEnv, WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`, WAKA_MODEL: MODEL, AI_GATEWAY_API_KEY: "test-gateway-key", WAKA_E2E_BASE_SANDBOX: "1", AISA_API_KEY: "",
    }, { cleanEnv: true });
    await walkthrough(t, web.url);
  } finally {
    await web?.stop();
    gateway.close();
  }
}, { timeout: 600_000 });

async function walkthrough(t, origin) {
  const ada = await t.user("Ada Admin");
  const team = await t.team(ada, "Access Team");
  const mia = await t.member(ada, team, "Mia Member");
  // This server compiles each route on its first request, which can take longer than the pages wait for their data.
  for (const path of ["/api/auth/get-session", "/api/me/context", "/chat", "/p/no-such-doc"]) await fetch(origin + path, { headers: { cookie: ada.cookie } });
  // Cards and emails use the saved language, also before the first visit.
  await t.query(`UPDATE "user" SET locale = 'zh' WHERE id = ANY($1)`, [[ada.userId, mia.userId]]);
  const closedDoc = async (title) => {
    const { id } = await seedDocHtml(t, team.id, ada.userId, title, `<h1>${title}</h1><p>仅供管理层查看。</p>`);
    await t.query("UPDATE doc SET visibility = 'specific' WHERE id = $1", [id]);
    return id;
  };
  const [plan, salaries, forecast] = [await closedDoc(PLAN), await closedDoc(SALARIES), await closedDoc(FORECAST)];
  const captured = (name) => t.posthog.events.filter((event) => event.event === name && event.properties.org_id === team.id).map(({ properties }) => properties);
  const presses = () => t.posthog.events.filter((event) => event.event === "waka_doc_access_requested" && (event.distinct_id ?? event.properties.distinct_id) === mia.userId);
  /** Waits until keyboard focus is on the element with exactly this text. */
  const focusOn = (page, text, role = null) => t.waitFor(() => page.evaluate(([text, role]) => {
    const { activeElement } = document;
    return activeElement.textContent === text && activeElement.getAttribute("role") === role;
  }, [text, role]), { timeout: 5_000, message: `focus on ${text}` });
  const pressEnter = async (button) => {
    await button.focus();
    await button.press("Enter");
  };

  // 1. Mia asks, with the keyboard. The page reads the same for a Doc that does not exist.
  const page = await visitorPage(t, mia, { locale: "zh", viewport: DESKTOP });
  /** Asks on the reader page and returns what the page says afterwards. Every press is counted, also for an address without a Doc. */
  async function ask(docId, shot, caption) {
    const before = presses().length;
    await page.goto(`${origin}/p/${docId}`);
    await page.getByRole("heading", { name: "无法打开这份文档" }).waitFor();
    const button = page.getByRole("button", { name: "申请查看" });
    await button.waitFor();
    if (shot) await t.screenshot(page, `${shot}-button`, { caption: "Mia 已登录，但没有这份文档的权限。「申请查看」是主按钮。" });
    await pressEnter(button);
    await page.getByText(SENT, { exact: true }).waitFor();
    t.assert.equal(await button.count(), 0);
    await focusOn(page, SENT, "status");
    if (shot) await t.screenshot(page, `${shot}-asked`, { caption });
    await t.waitFor(() => presses().length === before + 1, { message: "the event of this press" });
    return page.locator("main").innerText();
  }
  const asked = await ask(plan, "ask-1", "点完后换成这句话。它不透露文档是否存在。");
  t.assert.equal(await ask("no-such-doc", "ask-2-missing", "换成一个不存在的文档地址，页面一模一样。"), asked);
  const mail = await t.mail.waitFor((message) => message.to === ada.email && message.subject === `Mia Member想查看「${PLAN}」`, { message: "the request by email" });
  t.assert.match(mail.text, new RegExp(`/chat\\?org=${team.id}`));

  // 2. Ada finds the card in her chat and allows it.
  const chat = await t.page(ada, { locale: "zh", viewport: DESKTOP });
  await chat.goto(origin + "/chat");
  const cards = chat.locator('[data-slot="doc-access-request"]');
  await chat.getByText(wants(PLAN)).waitFor({ timeout: 60_000 });
  await cards.first().getByText(mia.email).waitFor();
  t.assert.equal(await cards.count(), 1, "nothing was sent for the address without a Doc");
  t.assert.equal(await cards.first().getByRole("link", { name: "打开文档" }).getAttribute("href"), `/p/${plan}`);
  // The card is all her first visit holds, so Waka still introduces itself.
  await chat.getByText(INTRO).waitFor({ timeout: 60_000 });
  await t.screenshot(chat, "allow-1-card", { caption: "创建者 Ada 在自己和 Setall 的私聊里收到卡片。" });
  // While the answer is being saved, the request already reads as ended. Ada comes back to the tab at that moment.
  let save, saved = false, reads = 0;
  const saving = new Promise((resolve) => { save = resolve; });
  await chat.route("**/eve/v1/doc-access/decision*", async (route) => {
    if (route.request().method() === "POST") await saving;
    else if (!saved) {
      reads += 1;
      return route.fulfill({ json: { state: "ended", title: PLAN, name: mia.name, email: mia.email } });
    }
    return route.continue();
  });
  const allow = cards.first().getByRole("button", { name: "允许查看" });
  await pressEnter(allow);
  await t.waitFor(async () => {
    await chat.evaluate(() => window.dispatchEvent(new Event("focus")));
    return reads > 0;
  }, { message: "the card to read its state again" });
  await chat.waitForTimeout(500);
  t.assert.equal(await cards.first().getAttribute("data-state"), "open", "the buttons stay until there is an answer");
  await focusOn(chat, "允许查看");
  saved = true;
  save();
  const allowed = `Mia Member可以查看「${PLAN}」。你可以在文档页的「分享」里修改，或在这里告诉我。`;
  await cards.first().getByText(allowed).waitFor();
  t.assert.equal(await cards.first().getByRole("button").count(), 0);
  await focusOn(chat, allowed, "status");
  await t.screenshot(chat, "allow-2-done", { caption: "点「允许查看」后，卡片写明结果和以后在哪里改。" });

  // 3. Mia hears about it and opens the Doc.
  await page.goto(origin + "/chat");
  await page.getByText(`「${PLAN}」现在可以查看了。`).waitFor({ timeout: 60_000 });
  await t.screenshot(page, "allow-3-told", { caption: "Mia 在自己的聊天里收到链接。" });
  t.assert.equal(await page.getByRole("link", { name: PLAN }).first().getAttribute("href"), `/p/${plan}`);
  await page.goto(`${origin}/p/${plan}`);
  await page.frameLocator(`iframe[title="${PLAN}"]`).getByText("仅供管理层查看。").waitFor({ timeout: 60_000 });
  await t.screenshot(page, "allow-4-opened", { caption: "Mia 打开了文档。" });

  // 4. A refusal reaches nobody but Ada. Asking again reads the same and sends nothing.
  t.assert.equal(await ask(salaries), asked);
  await chat.reload();
  await chat.getByText(wants(SALARIES)).waitFor({ timeout: 60_000 });
  await cards.first().getByText(allowed).waitFor();
  t.assert.equal(await cards.first().evaluate((card) => card.contains(document.activeElement)), false, "a card that was answered before takes no focus");
  await t.screenshot(chat, "decline-1-card", { caption: "Mia 又申请查看「薪资表」。上一张卡片保留结果。" });
  await cards.last().getByRole("button", { name: "不允许" }).click();
  await cards.last().getByText(`没有分享「${SALARIES}」，也不会通知Mia Member。`).waitFor();
  await t.screenshot(chat, "decline-2-done", { caption: "点「不允许」后，只有 Ada 看得到结果。" });
  t.assert.equal(await ask(salaries), asked);
  await t.screenshot(page, "decline-3-again", { caption: "Mia 再申请一次，看到的还是同一句话，Ada 不会再收到卡片。" });
  await page.goto(origin + "/chat");
  await page.getByText(`「${PLAN}」现在可以查看了。`).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByText(SALARIES).count(), 0);
  await chat.reload();
  await cards.nth(1).waitFor({ timeout: 60_000 });
  t.assert.equal(await cards.count(), 2);

  // 5. On a phone. A failed request can be sent again, and a deleted Doc ends the request.
  const phone = await t.page(mia, { locale: "zh", viewport: PHONE });
  let fail = true;
  await phone.route("**/eve/v1/doc-access/request", (route) => fail ? route.fulfill({ status: 503, contentType: "application/json", body: "{}" }) : route.continue());
  await phone.goto(`${origin}/p/${forecast}`);
  const again = phone.getByRole("button", { name: "申请查看" });
  await pressEnter(again);
  await phone.getByText("申请没有发出，请重试。").waitFor();
  await focusOn(phone, "申请查看");
  await t.screenshot(phone, "phone-1-failed", { caption: "手机上：申请没有发出时，按钮还在，可以重试。" });
  fail = false;
  await again.click();
  await phone.getByText(SENT, { exact: true }).waitFor();
  await t.screenshot(phone, "phone-2-asked", { caption: "手机上：发出后按钮换成一句说明。" });
  const adaPhone = await t.page(ada, { locale: "zh", viewport: PHONE });
  await adaPhone.goto(origin + "/chat");
  const last = adaPhone.locator('[data-slot="doc-access-request"]').last();
  await last.getByRole("button", { name: "允许查看" }).waitFor({ timeout: 60_000 });
  t.assert.equal(await adaPhone.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, "the card stays inside the screen");
  await t.screenshot(adaPhone, "phone-3-card", { caption: "手机上的卡片。" });
  await t.query("DELETE FROM doc WHERE id = $1", [forecast]);
  await last.getByRole("button", { name: "允许查看" }).click();
  await last.getByText(ENDED).waitFor();
  // The link goes when the card has read the request again, right after the words change.
  await last.getByRole("link", { name: "打开文档" }).waitFor({ state: "detached" });
  await t.screenshot(adaPhone, "phone-4-ended", { caption: "文档已被删除，申请随之失效。" });

  // 6. The events have categories only.
  await t.waitFor(() => captured("waka_doc_access_request_changed").length === 5, { message: "five changes" });
  t.assert.deepEqual(captured("waka_doc_access_request_changed").map(({ action, surface, recipient }) => [action, surface, recipient]).sort(), [
    ["allowed", "web", "creator"], ["asked", "reader", "creator"], ["asked", "reader", "creator"], ["asked", "reader", "creator"], ["declined", "web", "creator"],
  ]);
  const pressed = presses();
  t.assert.deepEqual(pressed.map(({ properties }) => properties.surface), ["reader", "reader", "reader", "reader"]);
  t.assert.doesNotMatch(JSON.stringify([...pressed.map(({ properties }) => ({ ...properties, $current_url: undefined })), ...captured("waka_doc_access_request_changed")]), new RegExp([PLAN, SALARIES, FORECAST].join("|")));
  t.assert.deepEqual([...chat.errors, ...adaPhone.errors].filter((error) => !error.includes("/api/me/context")), []);
}
