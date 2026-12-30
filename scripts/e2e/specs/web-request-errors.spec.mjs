// A request that gets no response must end in an error the user can recover from, never in a busy or loading state
// that stays set: sendJson returns NETWORK_ERROR instead of throwing. Failures are injected in the browser by aborting
// the request (offline); everything else, including the fake connector's OAuth service, stays real.
import { test } from "../harness.mjs";

const offline = (route) => route.abort("internetdisconnected");
/** Aborts writes only, so the page can still read the account it is changing. */
const writesOffline = (route) => (route.request().method() === "GET" ? route.continue() : route.abort("internetdisconnected"));
/** Lets a dialog or toast finish its transition so the screenshot is not caught mid-fade. */
const settle = (page) => page.waitForTimeout(400);
const NETWORK = "Can't reach the server. Check your connection and try again.";
const NETWORK_ZH = "连不上服务器，请检查网络后再试。";
const pageErrors = (page) => page.errors.filter((e) => !/\/api\/me\/context/.test(e));

test("integrations: the catalog's first load offline shows Retry, and searching afterwards needs no request", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const page = await t.page(ada);
  const catalog = new RegExp(`/api/orgs/${team.id}/connectors(\\?|$)`);

  await page.route(catalog, offline);
  await page.goto("/connector");
  await page.getByRole("alert").filter({ hasText: `Could not load integrations. ${NETWORK}` }).waitFor({ timeout: 60_000 });
  await t.screenshot(page, "catalog-offline", { caption: "集成页第一次读取时断网：显示读取失败和「Retry」。之前一直停在骨架上。" });
  await page.unroute(catalog, offline);
  await page.getByRole("button", { name: "Retry" }).click();
  const shop = page.getByRole("link", { name: /E2E Shop/ });
  const github = page.getByRole("link", { name: /E2E GitHub/ });
  await shop.first().waitFor({ timeout: 30_000 });
  await t.screenshot(page, "catalog-retried", { caption: "恢复网络后点「Retry」，集成目录正常显示。" });

  // The catalog is read once: searching filters it in the browser without asking the server again.
  const reads = [];
  const countRead = (request) => {
    if (catalog.test(request.url())) reads.push(request.url());
  };
  page.on("request", countRead);
  const search = page.getByPlaceholder("Search integrations");
  await search.fill("github");
  await t.waitFor(async () => (await github.count()) === 1 && (await shop.count()) === 0, { message: "results for github" });
  await search.fill("e2e_shop");
  await t.waitFor(async () => (await shop.count()) === 1 && (await github.count()) === 0, { message: "results for e2e_shop" });
  await page.waitForURL(/q=e2e_shop/);
  t.assert.deepEqual(reads, [], "searching does not read the catalog again");
  page.off("request", countRead);
  await t.screenshot(page, "catalog-search-local", {
    caption: "先搜「github」再搜「e2e_shop」：结果立即按搜索框更新，不再请求服务器，地址带上 q=e2e_shop。",
  });
  t.assert.deepEqual(pageErrors(page), []);
}, { timeout: 150_000 });

test("integrations: connecting an account offline ends in an error, and the dialog can still close", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const page = await t.page(ada);
  const dialog = page.getByRole("dialog");
  const accounts = new RegExp(`/api/orgs/${team.id}/connectors/e2e_github/accounts$`);

  // The service page's first load.
  await page.route(accounts, offline);
  await page.goto("/connector/e2e_github");
  await page.getByRole("alert").filter({ hasText: `Could not load integrations. ${NETWORK}` }).waitFor({ timeout: 60_000 });
  await t.screenshot(page, "service-offline", { caption: "服务页第一次读取账号时断网：显示读取失败和「Retry」。之前一直停在骨架上。" });
  await page.unroute(accounts, offline);
  await page.getByRole("button", { name: "Retry" }).click();

  // OAuth in a popup. The provider's page is a stub; closing the popup makes the dialog read the accounts to see whether
  // this attempt connected, and that read gets no response.
  await page.context().route("https://oauth.example.test/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>E2E GitHub</title><p>Authorize Waka?</p>" }),
  );
  await page.getByRole("button", { name: "Add account" }).click({ timeout: 30_000 });
  await dialog.getByRole("radio", { name: /^Private/ }).check();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  const authorize = dialog.getByRole("button", { name: "Continue to E2E GitHub" });
  const popupOpened = page.waitForEvent("popup");
  await authorize.click();
  const popup = await popupOpened;
  await popup.waitForURL(/oauth\.example\.test/, { timeout: 30_000 });
  await dialog.getByText("Connecting E2E GitHub…").waitFor();
  await page.route(accounts, offline);
  await popup.close();
  await dialog.getByRole("alert").filter({ hasText: "Could not connect E2E GitHub" }).waitFor({ timeout: 30_000 });
  await authorize.waitFor();
  await settle(page);
  await t.screenshot(page, "oauth-check-offline", {
    caption: "授权窗口关上后，确认这次授权的请求没有回应：对话框回到授权按钮，提示没能连接。之前一直停在「Connecting…」，「Dismiss」和 Esc 都关不掉。",
  });
  await page.unroute(accounts, offline);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await t.screenshot(page, "oauth-dialog-closed", { caption: "按 Esc 对话框就关上了，回到服务页。" });

  // A blocked popup sends the whole page to the provider instead; its start request gets no response.
  const start = new RegExp(`/api/orgs/${team.id}/connectors/e2e_github/oauth$`);
  await page.evaluate(() => {
    window.open = () => null;
  });
  await page.route(start, offline);
  await page.getByRole("button", { name: "Add account" }).click();
  await dialog.getByRole("radio", { name: /^Private/ }).check();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  const startFailed = page.waitForEvent("requestfailed", (request) => start.test(request.url()));
  await authorize.click();
  await startFailed;
  await page.getByText(NETWORK).first().waitFor();
  await t.waitFor(() => authorize.isEnabled(), { message: "the authorize button is enabled again" });
  await settle(page);
  await t.screenshot(page, "oauth-full-page-offline", {
    caption: "弹窗被拦截时改为整页跳转授权，开始授权的请求没有回应：提示连不上服务器，按钮恢复可点。之前按钮一直是灰的。",
  });
  await page.unroute(start, offline);
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });

  // An API key whose save gets no response.
  await page.goto("/connector/e2e_shop");
  await page.getByRole("button", { name: "Add account" }).click({ timeout: 60_000 });
  await dialog.getByRole("radio", { name: /^Private/ }).check();
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  const key = dialog.getByLabel("Shop API key");
  const save = dialog.getByRole("button", { name: "Save" });
  await key.fill("shop-key");
  const apiKey = new RegExp(`/api/orgs/${team.id}/connectors/e2e_shop/api-key$`);
  await page.route(apiKey, offline);
  const saveFailed = page.waitForEvent("requestfailed", (request) => apiKey.test(request.url()));
  await save.click();
  await saveFailed;
  await dialog.getByRole("alert").filter({ hasText: "Could not connect E2E Shop" }).waitFor();
  t.assert.equal(await key.inputValue(), "shop-key", "the key is still there to save again");
  await t.waitFor(() => save.isEnabled(), { message: "Save is enabled again" });
  await settle(page);
  await t.screenshot(page, "api-key-offline", { caption: "用 API key 添加账号时保存请求没有回应：原因写在弹窗里，填好的 key 还在，「Save」能再点。" });
  await page.unroute(apiKey, offline);
  await save.click();
  await page.getByRole("link", { name: "Ada's E2E Shop", exact: true }).waitFor({ timeout: 30_000 });
  await t.screenshot(page, "api-key-saved", { caption: "恢复网络后再点「Save」，账号连上了，出现在列表里。" });
  t.assert.deepEqual(pageErrors(page), []);
}, { timeout: 150_000 });

test("integrations: an account's settings saved or disconnected offline show the error, and both work after", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const { connectionId } = await t.api(ada, `/api/orgs/${team.id}/connectors/e2e_shop/api-key`, {
    method: "POST",
    body: { apiKey: "shop-key", scope: "personal" },
  });
  const account = new RegExp(`/api/orgs/${team.id}/connectors/e2e_shop/accounts/${connectionId}$`);
  const writeFailed = (page) => page.waitForEvent("requestfailed", (request) => account.test(request.url()));
  const page = await t.page(ada);
  await page.goto(`/connector/e2e_shop/${connectionId}`);

  // Access: who can use the account.
  const access = page.getByRole("tabpanel", { name: "Access" });
  const teamScope = access.getByRole("radio", { name: "Whole team" });
  const saveScope = access.getByRole("button", { name: "Share with whole team" });
  await teamScope.check({ timeout: 60_000 });
  await page.route(account, writesOffline);
  let failed = writeFailed(page);
  await saveScope.click();
  await failed;
  await access.getByRole("alert").filter({ hasText: "Not saved. " + NETWORK }).waitFor();
  await t.waitFor(async () => (await teamScope.isEnabled()) && (await saveScope.isEnabled()), { message: "the scope form is enabled again" });
  await settle(page);
  await t.screenshot(page, "scope-offline", { caption: "访问页保存范围时请求没有回应：按钮旁写明没存上、连不上服务器，并有「Retry」；选项还在。" });
  await page.unroute(account, writesOffline);
  await saveScope.click();
  await page.getByText("Saved", { exact: true }).first().waitFor({ timeout: 30_000 });
  const [row] = await t.query(`select "ownerMemberId" from connection where id = $1`, [connectionId]);
  t.assert.equal(row.ownerMemberId, null, "the account is a team account after the retry");

  // Settings: rename, then disconnect.
  await page.getByRole("tab", { name: "Settings" }).click();
  const settings = page.getByRole("tabpanel", { name: "Settings" });
  const name = settings.getByLabel("Account name");
  const saveName = settings.getByRole("button", { name: "Save", exact: true });
  await name.fill("Shop main");
  await page.route(account, writesOffline);
  failed = writeFailed(page);
  await saveName.click();
  await failed;
  await t.waitFor(async () => (await name.isEnabled()) && (await saveName.isEnabled()), { message: "the name field is enabled again" });
  await settle(page);
  await t.screenshot(page, "rename-offline", { caption: "设置页改名时请求没有回应：提示没能保存，输入框和「Save」恢复可用。之前一直是灰的。" });
  await page.unroute(account, writesOffline);
  await saveName.click();
  await page.getByRole("heading", { level: 1, name: "Shop main" }).waitFor({ timeout: 30_000 });

  await page.route(account, writesOffline);
  await settings.getByRole("button", { name: "Disconnect" }).click();
  const confirm = settings.getByRole("button", { name: "Yes, disconnect" });
  failed = writeFailed(page);
  await confirm.click();
  await failed;
  await settings.getByRole("alert").filter({ hasText: "Could not disconnect Shop main" }).waitFor();
  await t.waitFor(() => confirm.isEnabled(), { message: "the confirmation is enabled again" });
  await settle(page);
  await t.screenshot(page, "disconnect-offline", { caption: "断开时请求没有回应：确认的那一行写明没能断开、连不上服务器，「Cancel」和「Yes, disconnect」可以再点。" });
  await page.unroute(account, writesOffline);
  await confirm.click();
  await page.getByText("Disconnected Shop main").first().waitFor({ timeout: 30_000 });
  await page.waitForURL(/\/connector\/e2e_shop$/);
  t.assert.equal((await t.query(`select id from connection where id = $1`, [connectionId])).length, 0);
  await t.screenshot(page, "disconnected", { caption: "恢复网络后再确认，账号断开，回到服务页。" });

  // Chinese: the same failure's toast. The account's saved language wins over the page's, so this is a user who starts
  // in Chinese.
  const lin = await t.user("Lin");
  const linTeam = await t.team(lin, "Lin Team");
  const linAccount = await t.api(lin, `/api/orgs/${linTeam.id}/connectors/e2e_shop/api-key`, {
    method: "POST",
    body: { apiKey: "shop-key", scope: "personal" },
  });
  const zh = await t.page(lin, { locale: "zh" });
  await zh.goto(`/connector/e2e_shop/${linAccount.connectionId}`);
  await zh.getByRole("tab", { name: "设置" }).click({ timeout: 60_000 });
  const zhSettings = zh.getByRole("tabpanel", { name: "设置" });
  await zhSettings.getByLabel("账号名称").fill("店铺主账号");
  const zhAccount = new RegExp(`/api/orgs/${linTeam.id}/connectors/e2e_shop/accounts/${linAccount.connectionId}$`);
  await zh.route(zhAccount, writesOffline);
  await zhSettings.getByRole("button", { name: "保存", exact: true }).click();
  await zh.getByText(NETWORK_ZH).first().waitFor({ timeout: 30_000 });
  await settle(zh);
  await t.screenshot(zh, "rename-offline-zh", { caption: "中文：提示「没能保存」和「连不上服务器，请检查网络后再试。」。" });
  for (const each of [page, zh]) t.assert.deepEqual(pageErrors(each), []);
}, { timeout: 150_000 });

test("workbench: a session-context 200 that is not JSON shows the account error, not team creation", async (t) => {
  const ada = await t.user("Ada");
  await t.team(ada, "Ada Team");
  const page = await t.page(ada);
  // A proxy or captive portal can answer with an HTML 200; sendJson reads that body as {}.
  await page.route("**/api/me/context*", (route) => route.fulfill({ status: 200, contentType: "text/html", body: "<html><body>Sign in to the network</body></html>" }));
  await page.goto("/channels");
  await page.getByRole("heading", { name: "Could not load your account" }).waitFor({ timeout: 60_000 });
  t.assert.ok(!new URL(page.url()).pathname.startsWith("/onboarding"), "a member with a team is not sent to team creation");
  await t.screenshot(page, "context-not-json", { caption: "会话上下文返回 200 但不是 JSON（比如代理插进来的网页）：显示「暂时读不到账号」，不会把已有团队的成员送去建团队。" });
}, { timeout: 90_000 });
