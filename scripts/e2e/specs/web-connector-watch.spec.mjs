// After an account is added, the service page offers requests Waka can watch for, once. The fake provider completes the sign-in.
import { test } from "../harness.mjs";

const MOBILE = { width: 375, height: 812 };
const EN = "When a customer emails my Gmail, summarize it and tell me if it needs a reply.";
const ZH = "有客户给我的 Gmail 发邮件时，帮我总结内容，并告诉我要不要回复。";
const authorizes = (t, page) => page.context().route("https://oauth.example.test/**", (route) =>
  route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } }));
const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

async function shot(t, page, name, caption) {
  // Toasts cover the card on a phone.
  await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 }).catch(() => {});
  await page.evaluate(() => document.fonts.ready.then(() => true));
  await t.screenshot(page, name, { caption });
}

/** Adds a private account through the dialog and waits until the page lists it. */
async function addAccount(page, label) {
  const dialog = page.getByRole("dialog");
  // On a phone the notice about the last account covers the dialog's button, and it stays while the mouse is over it.
  await page.mouse.move(0, 0);
  await page.locator("[data-sonner-toast]").first().waitFor({ state: "detached", timeout: 15_000 });
  await page.getByRole("button", { name: "Add account", exact: true }).click({ timeout: 60_000 });
  await dialog.getByRole("radio", { name: /^Private/ }).check();
  await dialog.getByLabel("Account name").fill(label);
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByRole("button", { name: /^Continue to/ }).click();
  await page.getByRole("link", { name: label, exact: true }).waitFor({ timeout: 45_000 });
}

test("connect in a popup: the page offers what Setall can watch once, and a request opens in chat", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Northwind");
  const page = await t.page(ada);
  await authorizes(t, page);
  const card = page.getByRole("region", { name: "Let Setall watch Gmail for you" });

  await page.goto("/connector/gmail");
  await page.getByRole("button", { name: "Add account", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "nothing is offered before an account is added");
  await addAccount(page, "Support inbox");
  await card.waitFor();
  t.assert.equal(await card.getByRole("link").count(), 3);
  t.assert.ok((await card.boundingBox()).y < (await page.getByRole("link", { name: "Support inbox", exact: true }).boundingBox()).y);
  await shot(t, page, "watch-desktop-en", "弹窗授权成功后，账号列表上方出现一次性的建议卡片。");

  await card.getByRole("button", { name: "Dismiss", exact: true }).click();
  await card.waitFor({ state: "detached" });
  await addAccount(page, "Sales inbox");
  t.assert.equal(await card.count(), 0, "a dismissed card stays away for the rest of the visit");
  await shot(t, page, "watch-dismissed", "关掉后，本次访问里再加账号也不再出现。");

  await page.reload();
  await page.getByRole("link", { name: "Sales inbox", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "a later visit shows no card");

  await t.query(`update connection set status = 'expired' where "organizationId" = $1 and "accountLabel" = 'Sales inbox'`, [team.id]);
  await page.reload();
  await page.getByRole("button", { name: "Reconnect", exact: true }).click({ timeout: 60_000 });
  await page.getByRole("dialog").getByRole("button", { name: /^Continue to/ }).click();
  await page.getByText("Sign-in expired", { exact: true }).waitFor({ state: "detached", timeout: 45_000 });
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  t.assert.equal(await card.count(), 0, "a reconnect shows no card");

  await addAccount(page, "Billing inbox");
  await card.getByRole("link", { name: EN, exact: true }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/chat"), { timeout: 60_000 });
  const composer = page.locator("textarea").first();
  await t.waitFor(async () => (await composer.inputValue()) === EN, { message: "the request is in the composer", timeout: 60_000 });
  await shot(t, page, "watch-chat-desktop-en", "点一条建议：聊天输入框里填好这句话，由用户自己修改和发送。");
  t.assert.deepEqual(await t.query(`select id from message where "organizationId" = $1 and parts::text like '%emails my Gmail%'`, [team.id]), [], "nothing is sent for the user");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("connect in the whole page: the offer appears on return, in Chinese, on a phone", async (t) => {
  const li = await t.user("Li");
  const team = await t.team(li, "北风贸易");
  await t.api(li, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const page = await t.page(li, { locale: "zh", viewport: MOBILE });
  await authorizes(t, page);
  // A blocked popup sends the whole page to the provider.
  await page.addInitScript(() => { window.open = () => null; });
  const card = page.getByRole("region", { name: "让 Setall 帮你留意 Gmail" });
  const dialog = page.getByRole("dialog");
  const add = async (label) => {
    await page.getByRole("button", { name: "添加账号", exact: true }).click({ timeout: 60_000 });
    await dialog.getByLabel("账号名").fill(label);
    await dialog.getByRole("button", { name: "继续连接", exact: true }).click();
    const left = page.waitForRequest(/oauth\.example\.test/);
    await dialog.getByRole("button", { name: /Gmail/ }).click();
    await left;
    await page.getByRole("link", { name: label, exact: true }).waitFor({ timeout: 45_000 });
  };

  await page.goto("/connector/gmail");
  await add("客服邮箱");
  await card.waitFor();
  t.assert.equal(await fits(page), true);
  await shot(t, page, "watch-mobile-zh", "手机上整页跳转授权，回到服务页后出现中文建议，长句换行不溢出。");
  await page.setViewportSize({ width: 1280, height: 720 });
  await shot(t, page, "watch-desktop-zh", "同一张卡片在桌面宽度下的中文版。");
  await page.setViewportSize(MOBILE);
  await card.getByRole("link", { name: ZH, exact: true }).click();
  await page.waitForURL((url) => url.pathname.startsWith("/chat"), { timeout: 60_000 });
  const composer = page.locator("textarea").first();
  await t.waitFor(async () => (await composer.inputValue()) === ZH, { message: "the request is in the composer", timeout: 60_000 });
  await shot(t, page, "watch-chat-mobile-zh", "手机上点一条中文建议，输入框里是同一句中文。");

  await page.goto("/connector/gmail");
  await page.getByRole("link", { name: "客服邮箱", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await card.count(), 0, "a later visit shows no card");
  await t.query(`update connection set status = 'expired' where "organizationId" = $1`, [team.id]);
  await page.reload();
  await page.getByRole("button", { name: "重新连接", exact: true }).click({ timeout: 60_000 });
  const left = page.waitForRequest(/oauth\.example\.test/);
  await dialog.getByRole("button", { name: /Gmail/ }).click();
  await left;
  await t.waitFor(async () => (await t.query(`select status from connection where "organizationId" = $1`, [team.id]))[0].status === "active", { message: "the account is active again" });
  await page.getByRole("link", { name: "客服邮箱", exact: true }).waitFor();
  t.assert.equal(await card.count(), 0, "a reconnect shows no card");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("nothing is offered for a service Setall cannot watch, or where events are unavailable", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Northwind");
  const page = await t.page(ada, { viewport: MOBILE });
  await authorizes(t, page);
  const offer = page.getByText(/^Let Setall watch/);

  await page.goto("/connector/linear");
  await addAccount(page, "Roadmap");
  t.assert.equal(await offer.count(), 0, "Linear has no suggestions");

  await page.route(`**/api/orgs/${team.id}/connectors/gmail/accounts`, async (route) => {
    if (route.request().method() !== "GET") return route.continue();
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), appEventsAvailable: false } });
  });
  await page.goto("/connector/gmail");
  await addAccount(page, "Support inbox");
  t.assert.equal(await offer.count(), 0, "this deployment cannot watch apps");
  await page.unroute(`**/api/orgs/${team.id}/connectors/gmail/accounts`);

  // The control: the same page and the same steps show the card once events are available.
  await addAccount(page, "Sales inbox");
  await offer.waitFor();
  t.assert.equal(await fits(page), true);
  await shot(t, page, "watch-mobile-en", "手机宽度下的英文卡片。");
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });
