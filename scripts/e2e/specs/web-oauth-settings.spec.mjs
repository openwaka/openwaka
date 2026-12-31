import { test } from "../harness.mjs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";

test("team OAuth: administrator saves an application and members authorize private accounts", async (t) => {
  const admin = await t.user("OAuth Admin");
  const team = await t.team(admin, "OAuth configuration");
  const member = await t.user("OAuth Member");
  await t.query(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1,$2,$3,'member',now())`, [t.uid("oauth-member-"), team.id, member.userId]);
  await t.api(member, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
  const memberPage = await t.page(member);
  await memberPage.goto("/connector/attio");
  await memberPage.getByText("Ask a team admin (OAuth Admin) to set up OAuth sign-in.", { exact: true }).waitFor();
  t.assert.equal(await memberPage.getByRole("tab", { name: "Connection settings" }).count(), 0);
  await memberPage.getByRole("button", { name: "Add account", exact: true }).click();
  await memberPage.getByRole("button", { name: "Continue", exact: true }).click();
  await memberPage.getByLabel("Access Token", { exact: true }).waitFor();
  await t.screenshot(memberPage, "member-token-still-available", { caption: "OAuth 尚未配置时，普通成员仍可以使用 Access Token 连接自己的账号。" });
  await memberPage.keyboard.press("Escape");
  await t.screenshot(memberPage, "member-contact-admin-en", { caption: "普通成员看到联系团队管理员的提示，没有应用配置入口。" });

  await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  await memberPage.reload();
  await memberPage.getByText("请团队管理员（OAuth Admin）设置 OAuth 登录。", { exact: true }).waitFor();
  await t.screenshot(memberPage, "member-contact-admin-zh", { caption: "中文普通成员界面明确提示请联系团队管理员，仍保留添加账号入口。" });
  await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale: "en" } });

  const page = await t.page(admin);
  await page.goto("/connector/attio");
  await page.getByRole("button", { name: "Configure OAuth", exact: true }).click();
  await page.getByLabel("Client ID", { exact: true }).waitFor();
  await page.getByText("Configure permissions in the Scopes tab of your Attio app.", { exact: true }).waitFor();
  t.assert.equal(await page.getByRole("link", { name: "Create a provider application", exact: true }).getAttribute("href"), "https://build.attio.com/");
  t.assert.equal(await page.getByRole("checkbox").count(), 0);
  t.assert.equal(await page.getByRole("group", { name: "Requested permissions", exact: true }).count(), 0);
  t.assert.equal(await page.getByLabel("Callback URL", { exact: true }).inputValue(), `${t.stack.webUrl}/api/connector-oauth/callback`);
  t.assert.equal(await page.getByLabel("Client Secret", { exact: true }).getAttribute("type"), "password");
  await t.screenshot(page, "admin-oauth-empty-en", { caption: "管理员复制 Setall 域名下的回调地址到第三方后台；应用凭据由 OOMOL 保存。" });
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Enter Client ID and Client Secret." }).waitFor();
  await t.screenshot(page, "admin-oauth-required-en", { caption: "缺少必填凭据时就地提示，不创建远端配置。" });
  await page.getByLabel("Client ID", { exact: true }).fill("attio-e2e-client");
  await page.getByLabel("Client Secret", { exact: true }).fill("attio-e2e-secret");
  await t.screenshot(page, "admin-oauth-filled-en", { caption: "Attio 不再显示无效的权限勾选；提示在 Attio 应用后台的 Scopes 中配置权限，Secret 始终以密码输入显示。" });
  await page.route("**/oauth-application", (route) => route.abort("failed"), { times: 1 });
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "Can't reach the server. Check your connection and try again." }).waitFor();
  await page.getByRole("button", { name: "Save and connect account", exact: true }).waitFor({ state: "visible" });
  t.assert.equal(await page.getByRole("button", { name: "Save and connect account", exact: true }).isEnabled(), true);
  await t.screenshot(page, "admin-save-network-failure", { caption: "网络失败后就地提示错误，输入保留，保存按钮恢复可用，可再次提交。" });
  await page.route("**/connectors/attio/accounts", (route) => route.abort("failed"), { times: 1 });
  await page.getByRole("button", { name: "Save and connect account", exact: true }).click();
  await page.getByRole("button", { name: "Retry", exact: true }).waitFor();
  t.assert.equal(await page.getByRole("dialog").count(), 0);
  await t.screenshot(page, "saved-but-refresh-failed", { caption: "配置已保存但刷新失败时显示重试入口，不让用户困在旧表单中。" });
  await page.getByRole("button", { name: "Retry", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  await t.screenshot(page, "admin-save-then-scope", { caption: "保存后进入已有的账号连接流程，应用配置与私有或团队账号范围分开。" });
  await page.keyboard.press("Escape");
  await page.getByRole("tab", { name: "Connection settings", exact: true }).click();
  await page.getByText("Configuration saved", { exact: true }).first().waitFor();
  t.assert.equal(await page.getByLabel("Client Secret", { exact: true }).count(), 0);
  await t.screenshot(page, "admin-oauth-saved-en", { caption: "已保存状态明确说明尚未验证 Secret，不显示保存后的凭据，也不提供更换入口。" });

  await memberPage.context().route("https://oauth.example.test/**", (route) => route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } }));
  let forwarded = false;
  memberPage.context().on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/connector-oauth/callback" && response.status() === 302) forwarded = true;
  });
  await memberPage.reload();
  await memberPage.getByRole("button", { name: "Add account", exact: true }).click();
  await memberPage.getByLabel("Account name").fill("Attio sales");
  await memberPage.getByRole("button", { name: "Continue", exact: true }).click();
  const dialog = memberPage.getByRole("dialog");
  await dialog.getByRole("tab", { name: "One-click authorization", exact: true }).click();
  await t.screenshot(memberPage, "member-oauth-ready", { caption: "团队应用保存后，普通成员直接选择 OAuth 授权，无需填写 Client ID 或 Secret。" });
  await dialog.getByRole("button", { name: /Connect|Authorize|Continue/, exact: false }).last().click();
  await memberPage.getByRole("link", { name: "Attio sales", exact: true }).waitFor({ timeout: 45_000 });
  t.assert.equal(forwarded, true, "authorization completes through Setall's 302 forwarder");
  await t.screenshot(memberPage, "member-private-account-connected", { caption: "成员授权成功后得到自己的私有账号；共享应用配置不会共享账号访问权。" });
  const own = await t.api(member, `/api/orgs/${team.id}/connectors/attio/accounts`);
  t.assert.equal(own.accounts[0].scope, "personal");
  t.assert.equal(own.accounts[0].label, "Attio sales", "the name chosen before sign-in is applied after the OAuth connection");
  t.assert.equal(own.oauthSettings, null);
  const adminView = await t.api(admin, `/api/orgs/${team.id}/connectors/attio/accounts`);
  t.assert.equal(adminView.accounts.length, 0);
  t.assert.equal(JSON.stringify(adminView).includes("attio-e2e-secret"), false);
  await t.api(member, `/api/orgs/${team.id}/connectors/attio/accounts/${own.accounts[0].id}`, { method: "DELETE" });
  const retained = await t.api(admin, `/api/orgs/${team.id}/connectors/attio/accounts`);
  t.assert.equal(retained.oauthSettings.configured, true);

  const other = await t.user("Other team admin");
  await t.team(other, "Another OAuth team");
  await t.api(other, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const mobile = await t.page(other, { locale: "zh", viewport: { width: 390, height: 844 } });
  await mobile.goto("/connector/attio");
  await mobile.getByRole("button", { name: "配置 OAuth", exact: true }).click();
  await mobile.getByLabel("Client ID", { exact: true }).waitFor();
  await mobile.getByText("请在 Attio 应用后台的 Scopes 中配置权限。", { exact: true }).waitFor();
  t.assert.equal(await mobile.getByRole("checkbox").count(), 0);
  await t.screenshot(mobile, "other-team-empty-mobile-zh", { caption: "另一个团队仍需独立配置；手机中文界面不会读取其他团队的应用。" });
  await mobile.getByRole("button", { name: "仅保存配置", exact: true }).click();
  await mobile.getByRole("alert").filter({ hasText: "请填写 Client ID 和 Client Secret。" }).waitFor();
  await t.screenshot(mobile, "admin-required-mobile-zh", { caption: "手机中文界面就地显示必填校验，未填写凭据不会创建配置。" });
  await mobile.getByLabel("Client ID", { exact: true }).fill("other-team-client");
  await mobile.getByLabel("Client Secret", { exact: true }).fill("other-team-secret");
  await mobile.getByRole("alert").filter({ hasText: "请填写 Client ID 和 Client Secret。" }).waitFor({ state: "hidden" });
  await t.screenshot(mobile, "admin-filled-mobile-zh", { caption: "窄屏表单和操作按钮正常换行，Secret 保持掩码。" });
  await mobile.getByRole("button", { name: "仅保存配置", exact: true }).click();
  await mobile.getByText("连接账号完成授权。保存配置不会验证 Client Secret。", { exact: true }).waitFor();
  t.assert.equal(await mobile.getByRole("dialog").count(), 0);
  await t.screenshot(mobile, "admin-saved-mobile-zh", { caption: "仅保存配置不自动打开授权窗口，中文状态区分配置保存和实际账号授权。" });
  await mobile.route("**/connectors/attio/accounts", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.service.oauthSetup = { configurable: false, unavailable: true };
    body.service.modes = ["setup_required", "api_key"];
    body.oauthSettings.unavailable = true;
    await route.fulfill({ response, json: body });
  });
  await mobile.reload();
  await mobile.getByText("暂时无法读取 OAuth 配置，请重试。", { exact: true }).waitFor();
  await t.screenshot(mobile, "oauth-discovery-outage-mobile-zh", { caption: "OAuth 配置读取暂时失败时仍显示账号页和 Access Token，提供明确的重试操作。" });
  await mobile.unroute("**/connectors/attio/accounts");
  await mobile.getByRole("button", { name: "重试", exact: true }).click();
  await mobile.getByRole("tab", { name: "连接设置", exact: true }).click();
  await mobile.getByText("连接账号完成授权。保存配置不会验证 Client Secret。", { exact: true }).waitFor();
  t.assert.deepEqual(page.errors.filter((error) => !/ERR_FAILED|Failed to fetch/.test(error)), []);
  t.assert.deepEqual(memberPage.errors, []);
  t.assert.deepEqual(mobile.errors, []);
}, { timeout: 180_000 });

test("team OAuth: an administrator replaces or removes the saved application, and members reconnect", async (t) => {
  const admin = await t.user("OAuth Replace Admin");
  const team = await t.team(admin, "OAuth replacement");
  const member = await t.member(admin, team, "OAuth Replace Member");
  const route = `/api/orgs/${team.id}/connectors/attio/oauth-application`;
  const page = await t.page(admin);
  const writes = [];
  page.on("request", (request) => { if (request.url().endsWith("/oauth-application")) writes.push(request.method()); });
  await page.goto("/connector/attio");
  await page.getByRole("button", { name: "Configure OAuth", exact: true }).click();
  await page.getByLabel("Client ID", { exact: true }).fill("attio-first-client");
  await page.getByLabel("Client Secret", { exact: true }).fill("••••••••••••••••");
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "This Client Secret looks masked. Copy the full secret from the provider's console." }).waitFor();
  t.assert.deepEqual(writes, [], "the form refuses a masked secret before sending it");
  const masked = await t.request(route, { method: "POST", body: { clientId: "attio-first-client", clientSecret: "****************", scopes: [] }, cookie: admin.cookie });
  t.assert.equal(masked.status, 400);
  t.assert.equal(masked.json.error, "oauth_client_secret_masked");
  await t.screenshot(page, "masked-secret-refused", { caption: "粘贴服务商后台遮盖后的 Secret（圆点或星号）会被就地拒绝；服务端同样拒绝，不会保存。" });
  await page.getByLabel("Client Secret", { exact: true }).fill("attio-first-secret");
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  await page.getByRole("button", { name: "Replace application", exact: true }).waitFor();
  await t.screenshot(page, "saved-replace-remove", { caption: "已保存的团队应用提供更换和移除入口。" });

  const memberPage = await t.page(member);
  await memberPage.context().route("https://oauth.example.test/**", (route) => route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } }));
  const authorize = async () => {
    const dialog = memberPage.getByRole("dialog");
    await dialog.getByRole("tab", { name: "One-click authorization", exact: true }).click();
    await dialog.getByRole("button", { name: /Connect|Authorize|Continue/, exact: false }).last().click();
    await dialog.waitFor({ state: "hidden", timeout: 45_000 });
  };
  await memberPage.goto("/connector/attio");
  await memberPage.getByRole("button", { name: "Add account", exact: true }).click();
  await memberPage.getByLabel("Account name").fill("Attio pipeline");
  await memberPage.getByRole("button", { name: "Continue", exact: true }).click();
  await authorize();
  const own = await t.api(member, `/api/orgs/${team.id}/connectors/attio/accounts`);
  t.assert.equal(own.accounts[0].status, "active");
  const accountId = own.accounts[0].id;
  const boundTo = async () => (await t.query(`select "providerConfigId" from connection where id = $1`, [accountId]))[0].providerConfigId;
  const firstApp = await boundTo();
  t.assert.ok(firstApp);

  t.assert.equal((await t.request(route, { method: "PUT", body: { clientId: "member-client", clientSecret: "member-secret", scopes: [] }, cookie: member.cookie })).status, 403);
  t.assert.equal((await t.request(route, { method: "DELETE", cookie: member.cookie })).status, 403);

  await page.getByRole("button", { name: "Replace application", exact: true }).click();
  await page.getByText("Accounts connected with the current application will need to reconnect.", { exact: true }).waitFor();
  await page.getByLabel("Client ID", { exact: true }).fill("attio-second-client");
  await page.getByLabel("Client Secret", { exact: true }).fill("attio-second-secret");
  await t.screenshot(page, "replace-form", { caption: "更换应用沿用原有表单，并提示通过当前应用连接的账号需要重新连接。" });
  const replaced = page.waitForResponse((response) => response.url().endsWith("/oauth-application") && response.request().method() === "PUT");
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  t.assert.equal((await replaced).status(), 200);
  await page.getByRole("button", { name: "Replace application", exact: true }).waitFor();

  await memberPage.reload();
  await memberPage.getByText("Sign-in expired", { exact: true }).waitFor();
  await t.screenshot(memberPage, "member-reconnect-after-replace", { caption: "更换后，成员通过旧应用连接的私有账号显示“登录已过期”，可以直接重新连接。" });
  await memberPage.getByRole("button", { name: "Reconnect", exact: true }).click();
  await authorize();
  t.assert.equal((await t.api(member, `/api/orgs/${team.id}/connectors/attio/accounts`)).accounts[0].status, "active");
  const secondApp = await boundTo();
  t.assert.ok(secondApp);
  t.assert.notEqual(secondApp, firstApp, "the reconnect uses the replacement application");

  // Regression: if replace fails after retiring the old app, retry switches from PUT to POST without losing form inputs.
  await page.getByRole("button", { name: "Replace application", exact: true }).click();
  await page.getByLabel("Client ID", { exact: true }).fill("attio-retry-client");
  await page.getByLabel("Client Secret", { exact: true }).fill("attio-retry-secret");
  await page.route("**/oauth-application", async (intercepted) => {
    if (intercepted.request().method() !== "PUT") { await intercepted.continue(); return; }
    t.assert.equal((await t.request(route, { method: "DELETE", cookie: admin.cookie })).status, 200);
    await intercepted.fulfill({ status: 502, contentType: "application/json", body: JSON.stringify({ error: "connector_runtime_error" }) });
  }, { times: 1 });
  const refreshedAfterFail = page.waitForResponse((response) => response.url().endsWith("/connectors/attio/accounts") && response.request().method() === "GET");
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  await page.getByRole("alert").waitFor();
  await refreshedAfterFail;
  t.assert.deepEqual(page.errors, [`HTTP 502 ${route}`]);
  page.errors.length = 0;
  t.assert.equal(await page.getByLabel("Client ID", { exact: true }).inputValue(), "attio-retry-client");
  t.assert.equal(await page.getByLabel("Client Secret", { exact: true }).inputValue(), "attio-retry-secret");
  const retriedPost = page.waitForResponse((response) => response.url().endsWith("/oauth-application") && response.request().method() === "POST");
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  t.assert.equal((await retriedPost).status(), 200);
  await page.getByRole("button", { name: "Replace application", exact: true }).waitFor();

  await page.getByRole("button", { name: "Remove application", exact: true }).click();
  await page.getByText("Accounts connected with this application, including members' private accounts, will need to reconnect.", { exact: true }).waitFor();
  await t.screenshot(page, "remove-confirm", { caption: "移除前需要确认，并说明成员的私有账号也需要重新连接。" });
  await page.getByRole("button", { name: "Yes, remove", exact: true }).click();
  await page.getByLabel("Client ID", { exact: true }).waitFor();
  await page.getByRole("tab", { name: "Accounts", exact: true }).click();
  await page.getByText("OAuth needs configuration", { exact: true }).waitFor();
  await t.screenshot(page, "removed-needs-setup", { caption: "Attio 没有平台应用，移除团队应用后恢复为“OAuth 尚未配置”。" });
  const removed = await t.api(admin, `/api/orgs/${team.id}/connectors/attio/accounts`);
  t.assert.equal(removed.oauthSettings.configured, false);
  t.assert.equal((await t.api(member, `/api/orgs/${team.id}/connectors/attio/accounts`)).accounts[0].status, "expired");
  t.assert.equal((await t.request(route, { method: "DELETE", cookie: admin.cookie })).status, 404);
  t.assert.deepEqual(page.errors, []);
  t.assert.deepEqual(memberPage.errors, []);
}, { timeout: 180_000 });

test("OAuth callback forwards unauthenticated success and cancellation without changing the raw query", async (t) => {
  for (const query of [
    "?code=callback-log-canary%2Bvalue&state=a+b%20c&realmId=123&hmac=ab%2fcd&repeat=1&repeat=2&empty=",
    "?error=access_denied&state=cancel-state&error_description=User+cancelled",
    "?code=abc&state=def&returnUri=https%3A%2F%2Fattacker.example",
  ]) {
    const response = await fetch(`${t.stack.webUrl}/api/connector-oauth/callback${query}`, { redirect: "manual" });
    t.assert.equal(response.status, 302);
    t.assert.equal(response.headers.get("location"), `${t.connector.origin}/v1/oauth/callback${query}`);
    t.assert.equal(response.headers.get("cache-control"), "no-store");
    t.assert.equal(response.headers.get("referrer-policy"), "no-referrer");
    t.assert.equal(response.headers.has("set-cookie"), false);
  }
  const log = await readFile(join(t.stack.logDir, "web.log"), "utf8");
  t.assert.equal(log.includes("callback-log-canary"), false, "authorization query is absent from Next request logs");
  await t.waitFor(() => t.otel.findSpans((span) => span.service === "waka-web" && JSON.stringify(span.attributes).includes("/api/connector-oauth/callback")).length > 0);
  t.assert.equal(JSON.stringify(t.otel.findSpans(() => true)).includes("callback-log-canary"), false, "authorization query is absent from exported telemetry");
}, {});

test("Reddit requires an app, then connects through the Setall callback", async (t) => {
  const admin = await t.user("Reddit Admin");
  const team = await t.team(admin, "Reddit OAuth test");
  const member = await t.member(admin, team, "Reddit Member");
  const memberPage = await t.page(member);
  await memberPage.goto("/connector/reddit");
  await memberPage.getByText("Ask a team admin (Reddit Admin) to set up OAuth sign-in.", { exact: true }).waitFor();
  const page = await t.page(admin);
  await page.goto("/connector/reddit");
  await page.getByRole("button", { name: "Configure OAuth", exact: true }).click();
  t.assert.equal(await page.getByLabel("Callback URL", { exact: true }).inputValue(), `${t.stack.webUrl}/api/connector-oauth/callback`);
  await page.getByLabel("Client ID", { exact: true }).fill("reddit-e2e-client");
  await page.getByLabel("Client Secret", { exact: true }).fill("reddit-e2e-secret");
  t.assert.equal(await page.getByRole("checkbox").count(), 0);
  t.assert.equal(await page.getByRole("button", { name: "Add custom permission", exact: true }).count(), 0);
  await t.screenshot(page, "reddit-custom-oauth", { caption: "Reddit 未声明可选权限，界面不生成权限勾选或自定义输入；管理员仍可保存应用，沿用 OOMOL 默认授权。" });
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  await page.getByText("Configuration saved", { exact: true }).first().waitFor();

  let forwarded = false;
  await memberPage.context().route("https://oauth.example.test/**", (route) => route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } }));
  memberPage.context().on("response", (response) => {
    if (new URL(response.url()).pathname === "/api/connector-oauth/callback" && response.status() === 302) forwarded = true;
  });
  await memberPage.reload();
  await memberPage.getByRole("button", { name: "Add account", exact: true }).click();
  await memberPage.getByRole("button", { name: "Continue", exact: true }).click();
  await memberPage.getByRole("dialog").getByRole("button", { name: /Connect|Authorize|Continue/, exact: false }).last().click();
  await memberPage.getByRole("link", { name: "Reddit Member's Reddit", exact: true }).waitFor({ timeout: 45_000 });
  t.assert.equal(forwarded, true);
  await t.screenshot(memberPage, "reddit-private-account", { caption: "模拟第三方授权经 Setall 302 回调入口返回 OOMOL，再回到 Setall；成员得到独立的私有 Reddit 账号。" });
  const own = await t.api(member, `/api/orgs/${team.id}/connectors/reddit/accounts`);
  t.assert.equal(own.accounts[0].status, "active");
  t.assert.equal(own.accounts[0].scope, "personal");
  t.assert.equal((await t.api(admin, `/api/orgs/${team.id}/connectors/reddit/accounts`)).accounts.length, 0);
}, { timeout: 120_000 });

test("an OAuth app provided by the deployment lets a new team connect Reddit without registering its own", async (t) => {
  const admin = await t.user("Deployment App Admin");
  const team = await t.team(admin, "Deployment OAuth app");
  const member = await t.member(admin, team, "Deployment App Member");
  const app = { clientId: "reddit-deployment-e2e-client", clientSecret: "reddit-deployment-e2e-secret" };

  const before = await t.page(admin);
  await before.goto("/connector/reddit");
  await before.getByText("OAuth needs configuration", { exact: true }).waitFor();
  await t.screenshot(before, "without-deployment-app", { caption: "未配置 WAKA_CONNECTOR_OAUTH_APPS 时与以前一致：新团队的 Reddit 显示「OAuth needs configuration」，必须自己注册应用。" });

  const web = await t.stack.startWeb("web-deployment-oauth", { WAKA_CONNECTOR_OAUTH_APPS: JSON.stringify({ reddit: app }) });
  try {
    const page = await t.page(admin);
    await page.goto(web.url + "/connector/reddit");
    await page.getByRole("button", { name: "Add account", exact: true }).waitFor({ timeout: 120_000 });
    t.assert.equal(await page.getByText("OAuth needs configuration", { exact: true }).count(), 0);
    await page.getByRole("tab", { name: "Connection settings", exact: true }).click();
    await page.getByText("Using the OAuth application provided by this deployment", { exact: true }).waitFor();
    t.assert.equal(await page.getByLabel("Client ID", { exact: true }).count(), 0);
    await t.screenshot(page, "deployment-app-settings", { caption: "部署配置了 Reddit 的应用后，新团队的连接设置显示「正在使用此部署提供的 OAuth 应用」，不需要填写 Client ID 或 Secret。" });
    await page.getByRole("button", { name: "Use your team application", exact: true }).click();
    await page.getByLabel("Client ID", { exact: true }).waitFor();
    await t.screenshot(page, "team-app-still-possible", { caption: "管理员仍可改用团队自己的应用；表单为空，部署应用的凭据不会出现在页面上。" });
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await page.getByText("Using the OAuth application provided by this deployment", { exact: true }).waitFor();

    const memberPage = await t.page(member);
    let forwarded = false;
    await memberPage.context().route("https://oauth.example.test/**", (route) => route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } }));
    memberPage.context().on("response", (response) => {
      if (response.url().startsWith(`${web.url}/api/connector-oauth/callback`) && response.status() === 302) forwarded = true;
    });
    await memberPage.goto(web.url + "/connector/reddit");
    await memberPage.getByRole("button", { name: "Add account", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await memberPage.getByText(/^Ask a team admin/).count(), 0);
    await memberPage.getByRole("button", { name: "Add account", exact: true }).click();
    await memberPage.getByRole("button", { name: "Continue", exact: true }).click();
    await memberPage.getByRole("dialog").getByRole("button", { name: /Connect|Authorize|Continue/, exact: false }).last().click();
    await memberPage.getByRole("link", { name: "Deployment App Member's Reddit", exact: true }).waitFor({ timeout: 45_000 });
    t.assert.equal(forwarded, true, "authorization returns through this deployment's callback");
    await t.screenshot(memberPage, "member-connected-with-deployment-app", { caption: "普通成员直接一键授权，经部署的回调地址返回后得到自己的私有 Reddit 账号，无需管理员先配置。" });

    const read = async (user, path) => {
      const response = await fetch(web.url + path, { headers: { cookie: user.cookie } });
      const text = await response.text();
      t.assert.equal(response.status, 200, path);
      t.assert.equal(text.includes(app.clientId) || text.includes(app.clientSecret), false, `${path} does not return the deployment's credentials`);
      return JSON.parse(text);
    };
    const own = await read(member, `/api/orgs/${team.id}/connectors/reddit/accounts`);
    t.assert.equal(own.accounts[0].status, "active");
    t.assert.equal(own.accounts[0].scope, "personal");
    const adminView = await read(admin, `/api/orgs/${team.id}/connectors/reddit/accounts`);
    t.assert.deepEqual(adminView.service.modes, ["oauth"]);
    t.assert.deepEqual([adminView.oauthSettings.configured, adminView.oauthSettings.deploymentAvailable], [false, true]);
    await read(admin, `/api/orgs/${team.id}/connectors`);

    await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
    const zh = await t.page(admin, { locale: "zh" });
    await zh.goto(web.url + "/connector/reddit");
    await zh.getByRole("tab", { name: "连接设置", exact: true }).click({ timeout: 60_000 });
    await zh.getByText("正在使用此部署提供的 OAuth 应用", { exact: true }).waitFor();
    await t.screenshot(zh, "deployment-app-settings-zh", { caption: "中文界面同样说明正在使用此部署提供的 OAuth 应用。" });
    t.assert.deepEqual([...page.errors, ...memberPage.errors, ...zh.errors], []);
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });

test("OAuth permission lists follow the user's language without resetting credentials or selected scopes", async (t) => {
  const admin = await t.user("Permission Admin");
  const team = await t.team(admin, "Localized permissions");
  const page = await t.page(admin);
  await page.goto("/connector/e2e_github");
  await page.getByRole("tab", { name: "Connection settings", exact: true }).click();
  await page.getByRole("button", { name: "Use your team application", exact: true }).click();
  const scope = (id) => page.locator(`input[type="checkbox"][value="${id}"]`);
  await page.getByText("Basic account information", { exact: true }).waitFor();
  await page.getByRole("group", { name: "Requested permissions", exact: true }).waitFor();
  t.assert.equal(await page.getByRole("button", { name: "Add custom permission", exact: true }).count(), 0);
  t.assert.equal(await scope("read:user").isChecked(), true);
  t.assert.equal(await scope("read:user").isDisabled(), true);
  t.assert.equal(await scope("repo").isChecked(), true);
  t.assert.equal(await scope("delete_repo").isChecked(), false);
  t.assert.equal(await scope("workflow").isChecked(), false);
  await t.screenshot(page, "permissions-en", { caption: "英文权限名称和说明直接来自 OOMOL；必选项锁定，删除仓库等非默认权限不会被自动勾选。" });

  await scope("repo").uncheck();
  await scope("workflow").check();
  t.assert.equal(await scope("repo").isChecked(), true, "workflow selects its repository dependency");
  await scope("repo").uncheck();
  t.assert.equal(await scope("workflow").isChecked(), false, "removing a dependency clears the dependent option");
  await scope("user:email").check();
  await page.getByLabel("Client ID", { exact: true }).fill("locale-demo-client");
  await page.getByLabel("Client Secret", { exact: true }).fill("locale-demo-secret");
  await t.screenshot(page, "permissions-custom-selection-en", { caption: "取消仓库访问会一并取消依赖它的工作流权限；用户改为只申请账户信息和邮箱。" });

  await page.getByRole("button", { name: "Account menu", exact: true }).click();
  await page.getByRole("menuitem", { name: "简体中文", exact: true }).click();
  await page.getByText("基本账户信息", { exact: true }).waitFor();
  await page.getByText("读取与已连接的 GitHub 账户关联的电子邮件地址。", { exact: true }).waitFor();
  t.assert.equal(await page.getByLabel("Client ID", { exact: true }).inputValue(), "locale-demo-client");
  t.assert.equal(await page.getByLabel("Client Secret", { exact: true }).inputValue(), "locale-demo-secret");
  t.assert.equal(await scope("user:email").isChecked(), true);
  t.assert.equal(await scope("repo").isChecked(), false);
  await t.screenshot(page, "permissions-language-switch-zh", { caption: "在同一配置页切换中文，OOMOL 的权限说明随之切换；尚未保存的凭据和权限选择保持不变。" });

  await page.getByRole("group", { name: "申请的权限", exact: true }).waitFor();
  t.assert.equal(await page.getByRole("button", { name: "添加自定义权限", exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await t.screenshot(page, "permissions-mobile-zh", { caption: "手机中文权限列表展示名称、用途和原始权限代码；危险权限有明确标记，长说明正常换行。" });
  t.assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);

  await page.setViewportSize({ width: 1280, height: 900 });
  await page.getByRole("button", { name: "账号菜单", exact: true }).click();
  await page.getByRole("menuitem", { name: "English", exact: true }).click();
  await page.getByText("Basic account information", { exact: true }).waitFor();
  t.assert.equal(await scope("user:email").isChecked(), true);
  t.assert.equal(await scope("repo").isChecked(), false);
  await page.setViewportSize({ width: 390, height: 844 });
  const submitted = page.waitForRequest((request) => request.url().endsWith("/oauth-application") && request.method() === "POST");
  await page.getByRole("button", { name: "Save configuration only", exact: true }).click();
  t.assert.deepEqual((await submitted).postDataJSON().scopes.sort(), ["read:user", "user:email"]);
  await page.getByText("Configuration saved", { exact: true }).first().waitFor();
  await t.screenshot(page, "permissions-saved-mobile-en", { caption: "切回英文后保存，只提交用户选择的原始权限代码；中文名称和说明不会成为 scope 参数。" });
  const saved = await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_github/accounts`);
  t.assert.equal(saved.oauthSettings.configured, true);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("team OAuth: application fields are validated, submitted and cleared on cancel", async (t) => {
  const admin = await t.user("OAuth Fields Admin");
  await t.team(admin, "OAuth Fields Team");
  const page = await t.page(admin);
  await page.goto("/connector/e2e_app_fields");
  await page.getByRole("button", { name: "Configure OAuth", exact: true }).click();
  const environment = page.getByLabel("Environment (Optional)");
  const partner = page.getByLabel("Partner key (Required)");
  const regions = page.getByLabel("Regions (Optional)");
  const options = page.getByLabel("Options (Optional)");
  t.assert.equal(await environment.inputValue(), "production");
  t.assert.equal(await regions.inputValue(), "us\nca");
  t.assert.equal(await partner.getAttribute("type"), "password");
  await t.screenshot(page, "oauth-field-defaults", { caption: "The provider supplies public defaults. The required partner key starts empty." });

  const writes = [];
  page.on("request", (request) => {
    if (request.url().endsWith("/oauth-application")) writes.push(request.postDataJSON());
  });
  const save = page.getByRole("button", { name: "Save configuration only" });
  await page.getByLabel("Client ID", { exact: true }).fill("fixture-id");
  await page.getByLabel("Client Secret", { exact: true }).fill("fixture-value");
  await save.click();
  await page.getByRole("alert").filter({ hasText: "Partner key" }).waitFor();
  await partner.fill("****");
  await save.click();
  await page.getByRole("alert").filter({ hasText: "looks masked" }).waitFor();
  await partner.fill(" fixture-partner ");
  await options.fill("{");
  await save.click();
  await page.getByRole("alert").filter({ hasText: "Options" }).waitFor();
  t.assert.equal(writes.length, 0);
  await options.fill(" {} ");
  await environment.fill(" sandbox ");
  await regions.fill(" ca \n\nus ");
  await save.click();
  const replace = page.getByRole("button", { name: "Replace application" });
  await replace.waitFor();
  t.assert.equal(writes.length, 1);
  t.assert.deepEqual(writes[0].extra, { environment: "sandbox", options: "{}", regions: ["ca", "us"] });
  t.assert.deepEqual(writes[0].secretExtra, { partnerKey: "fixture-partner" });
  await replace.click();
  t.assert.equal(await partner.inputValue(), "");
  await partner.fill("discard");
  await environment.fill("sandbox");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await replace.click();
  t.assert.equal(await partner.inputValue(), "");
  t.assert.equal(await environment.inputValue(), "production");
});
