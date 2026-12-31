// The Integrations page: AIsa first, one card per platform whichever provider holds its accounts, tool permissions of
// social and ad accounts and MCP servers, and connecting and disconnecting accounts.
import { once } from "node:events";
import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

import { test } from "../harness.mjs";

const AISA_KEY = "e2e-fake-aisa-key";
const CATALOG = [["aisa", "AIsa"], ["instagram", "Instagram"], ["meta", "Meta Marketing"], ["googleads", "Google Ads"], ["tiktok_business", "TikTok Business"],
  ["tiktok_business_mcp", "TikTok Business MCP"], ["tiktok_shop", "TikTok Shop"], ["linkedin", "LinkedIn"], ["twitter", "Twitter"], ["youtube", "YouTube"]];
const PLATFORMS = ["Instagram", "Facebook / Meta", "Google Ads", "TikTok", "LinkedIn", "X / Twitter", "YouTube", "Pinterest", "Threads", "Google Business Profile", "Microsoft Ads", "Reddit Ads"];

const operation = (name, operationId, scope, parameter) => ({
  operationId, summary: name, description: `${name}.`, parameters: [{ name: parameter, in: "query", required: true, schema: { type: "string" } }],
  "x-aisa-capabilities": { required_scope: scope }, "x-aisa-pricing": { kind: "no_customer_charge" },
});
const openapi = {
  social: { openapi: "3.1.0", paths: { "/apis/v1/social/posts": {
    get: operation("List posts", "listPosts", "social:read", "profileId"), post: operation("Create a post", "createPost", "social:publish", "profileId"),
  } } },
  ads: { openapi: "3.1.0", paths: { "/apis/v1/ads/campaigns": {
    get: operation("List campaigns", "listCampaigns", "ads:read", "connectionId"), post: operation("Create a campaign", "createCampaign", "ads:spend", "connectionId"),
  } } },
};

test("web: one Integrations page for AIsa, platforms and custom integrations", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Maya Silva");
  const appAccount = randomUUID();
  await t.query(
    `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId",
      "connectedAccountId", "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
     VALUES ($1, $2, 'tiktok_business', 'Launch reports', 'active', $3, 'ca_tiktok_' || $1, 'proj-e2e', 'pc_tiktok_business', $2, now())`,
    [appAccount, team.id, admin.userId],
  );
  await t.api(admin, `/api/orgs/${team.id}/custom-apis`, {
    method: "POST", body: { name: "Order desk", baseUrl: "https://example.com/orders", allowedMethods: ["GET"], authType: "bearer", credentials: { secret: "fixture" } },
  });
  const takeOut = t.connector.addServices(CATALOG);

  const profile = { id: "prf_team", name: `waka-org-${team.id}`, isDefault: false, createdAt: "2026-01-01T00:00:00Z" };
  const accounts = [
    { id: "acc_TT1", platform: "tiktok", profileId: "prf_team", displayName: "Northwind TikTok", username: "northwind", status: "active" },
    { id: "acc_IG1", platform: "instagram", profileId: "prf_team", displayName: "Northwind Studio", username: "northwind", status: "active" },
    { id: "acc_OTHER", platform: "youtube", profileId: "prf_other", displayName: "Rival channel", username: "rival", status: "active" },
  ];
  const connections = [{ id: "adc_META1", platform: "meta", profileId: "prf_team", displayName: "Northwind Ads", username: null, status: "active" }];
  let signIn = { id: "cs_e2e", state: "pending" };
  const calls = [];
  const fake = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const json = (status, value) => void res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const spec = /^\/info\/openapi\/aisa-(social|ads)\.json$/.exec(url.pathname)?.[1];
    if (spec) return json(200, openapi[spec]);
    calls.push(`${req.method} ${url.pathname}`);
    if (req.headers.authorization !== `Bearer ${AISA_KEY}`) return json(401, { error: { code: "unauthorized", message: "Invalid key." } });
    if (url.pathname === "/apis/v1/social/profiles") return json(200, { data: [profile], nextCursor: null });
    if (url.pathname === "/apis/v1/social/accounts") return json(200, { data: accounts, nextCursor: null });
    if (url.pathname === "/apis/v1/ads/connections") return json(200, { data: connections, nextCursor: null });
    if (url.pathname === "/apis/v1/social/connect/youtube") {
      return json(200, { authUrl: "https://connect.example.test/s/cs_e2e", connectSessionId: "cs_e2e", expiresAt: new Date(Date.now() + 30 * 60_000).toISOString() });
    }
    if (url.pathname === "/apis/v1/social/connect/sessions/cs_e2e") return json(200, signIn);
    const removed = req.method === "DELETE" && accounts.findIndex(({ id }) => url.pathname === `/apis/v1/social/accounts/${id}`);
    if (removed !== false && removed >= 0) return json(200, accounts.splice(removed, 1)[0]);
    json(404, { error: { code: "not_found", message: "No route." } });
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const fakeOrigin = `http://127.0.0.1:${fake.address().port}`;

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...env } = t.stack.env;
    web = await t.stack.startWeb("web-unified", {
      ...env, AISA_API_KEY: AISA_KEY, AISA_API_URL: fakeOrigin, AISA_MCP_URL: fakeOrigin, RESEND_API_KEY: "",
    }, { cleanEnv: true });
    const desktop = { viewport: { width: 1280, height: 900 } }, phone = { viewport: { width: 390, height: 844 } };
    const fits = async (page) => t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "no sideways scrolling");
    const cards = (page) => page.getByRole("tabpanel").getByRole("link");
    const card = (page, name) => cards(page).filter({ has: page.getByText(name, { exact: true }) });

    // AIsa first, one card per platform, and no second card for AIsa or for a platform's other services.
    const page = await t.page(admin, desktop);
    await page.goto(web.url + "/connector");
    await card(page, "TikTok").waitFor({ timeout: 90_000 });
    t.assert.match(await cards(page).first().innerText(), /^AIsa\s+Built-in · Ready/);
    t.assert.equal(await card(page, "AIsa").count(), 1);
    for (const name of [...PLATFORMS, "TikTok Shop", "Reddit"]) t.assert.equal(await card(page, name).count(), 1, name);
    for (const name of ["TikTok Business", "TikTok Business MCP", "Meta Marketing", "Twitter"]) t.assert.equal(await card(page, name).count(), 0, name);
    t.assert.equal(await page.getByText("Rival channel").count(), 0);
    await fits(page);
    await t.screenshot(page, "desktop", { caption: "AIsa is built in and comes first, and every platform has one card.", fullPage: false });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await t.screenshot(page, "desktop-dark", { caption: "The same page in dark mode.", fullPage: false });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    const search = page.getByPlaceholder("Search integrations");
    for (const [term, name] of [["aisa", "AIsa"], ["pinterest", "Pinterest"], ["tiktok business", "TikTok"], ["order desk", "Order desk"]]) {
      await search.fill(term);
      await card(page, name).waitFor();
      t.assert.equal(await cards(page).count(), 1, term);
    }
    await search.fill("");

    // Connected counts what is ready whoever provides it: AIsa, three platforms and the custom API.
    const connected = page.getByRole("tab", { name: /^Connected/ });
    t.assert.equal((await connected.innerText()).replace(/\s/g, ""), "Connected5");
    await connected.click();
    await page.getByRole("tabpanel", { name: "All" }).waitFor({ state: "hidden" });
    await card(page, "Order desk").waitFor();
    t.assert.deepEqual(await cards(page).evaluateAll((links) => links.map((link) => link.getAttribute("href").replace(/api\/.*/, "api"))),
      ["/connector/aisa", "/connector/meta", "/connector/instagram", "/connector/api", "/connector/tiktok"]);
    await card(page, "TikTok").getByText("2 Team").waitFor();
    await t.screenshot(page, "connected", { caption: "Connected lists AIsa, the platforms with accounts and the custom API.", fullPage: false });

    // A platform page has the accounts of every provider, and the older app account keeps its own page.
    await card(page, "TikTok").click();
    await page.getByRole("heading", { name: "TikTok", level: 1 }).waitFor();
    await page.getByRole("link", { name: "Launch reports" }).waitFor();
    t.assert.equal(await page.getByRole("button", { name: "Add account" }).count(), 1);
    await fits(page);
    await t.screenshot(page, "platform", { caption: "TikTok: the social account and the older app account are on one page." });
    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByRole("radio", { name: /Social account/ }).waitFor();
    t.assert.ok(await page.getByRole("radio", { name: /Social account/ }).isChecked());
    await t.screenshot(page, "connect", { caption: "Connecting asks only for the kind of account, never for the provider.", fullPage: false });
    await page.keyboard.press("Escape");
    await page.getByRole("link", { name: "Launch reports" }).click();
    await page.waitForURL(`**/connector/tiktok_business/${appAccount}`);
    await page.getByRole("heading", { name: "Launch reports", level: 1 }).waitFor();

    // Tool permissions of an ad and a social account.
    const row = (name, screen = page) => screen.getByRole("group", { name, exact: true });
    const selected = (name, mode, screen = page) => row(name, screen).getByRole("button", { name: mode, pressed: true }).waitFor();
    const click = async (button) => {
      const saved = page.waitForResponse((r) => r.url().endsWith("/tools") && r.request().method() === "PATCH");
      await button.click();
      t.assert.equal((await saved).status(), 200);
      await page.locator('section[aria-busy="false"]').first().waitFor();
    };
    const policies = async () => (await t.query('SELECT source, "targetId", "actionId", mode FROM service_tool_policy WHERE "organizationId" = $1 ORDER BY "actionId"', [team.id])).map(({ source, targetId, actionId, mode }) => [source, targetId, actionId, mode].join(" "));
    await page.goto(web.url + "/connector/meta");
    await page.getByRole("link", { name: "Northwind Ads" }).click();
    await page.getByRole("tab", { name: "Tools" }).click();
    await selected("List campaigns", "Auto");
    await selected("Create a campaign", "Ask");
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Facebook / Meta" }).waitFor();
    await page.goto(web.url + "/connector/instagram");
    await page.getByRole("link", { name: "Northwind Studio" }).click();
    await page.getByRole("tab", { name: "Tools" }).click();
    await selected("List posts", "Auto");
    await selected("Create a post", "Ask");
    await click(row("Create a post").getByRole("button", { name: "Off" }));
    t.assert.deepEqual(await policies(), ["social acc_IG1 createPost off"]);
    await page.reload();
    await selected("Create a post", "Off");
    await page.getByText("Customized").waitFor();
    await fits(page);
    await t.screenshot(page, "tools", { caption: "A social account has the same tool permissions as any other account." });

    const self = await t.page(member, desktop);
    await self.goto(web.url + "/connector/social/acc_IG1?tab=tools");
    await self.getByText("Only team admins can change these permissions.").waitFor({ timeout: 90_000 });
    t.assert.ok(await row("Create a post", self).getByRole("button", { name: "Off", pressed: true }).isDisabled());
    t.assert.equal(await self.getByRole("button", { name: "All auto" }).count(), 0);
    t.assert.equal(await self.getByRole("tab", { name: "Settings" }).count(), 0);
    await t.screenshot(self, "member-tools", { caption: "A member sees the permissions without changing them." });
    await self.goto(web.url + "/connector/instagram");
    await self.getByRole("button", { name: "Add account" }).waitFor();

    await click(page.getByRole("button", { name: "All off" }));
    await selected("List posts", "Off");
    await click(page.getByRole("button", { name: "Reset to defaults" }));
    await page.reload();
    await selected("List posts", "Auto");
    await selected("Create a post", "Ask");
    t.assert.deepEqual(await policies(), []);

    // A custom MCP server's tools have the same settings. One that stops answering keeps what was saved.
    const { server } = await t.api(admin, `/api/orgs/${team.id}/mcp-servers`, {
      method: "POST", body: { name: "Order server", url: t.mcp.url, auth: { type: "bearer", token: "e2e-mcp-token" } },
    });
    await page.goto(`${web.url}/connector/mcp/${server.id}`);
    await selected("lookup_order", "Auto");
    await selected("cancel_order", "Ask");
    await click(row("lookup_order").getByRole("button", { name: "Off" }));
    t.assert.deepEqual(await policies(), [`mcp ${server.id} lookup_order off`]);
    await page.reload();
    await selected("lookup_order", "Off");
    await fits(page);
    await t.screenshot(page, "mcp-tools", { caption: "Every tool of a custom MCP server can be set to Off, Auto or Ask." });
    await page.evaluate(() => document.documentElement.classList.add("dark"));
    await t.screenshot(page, "mcp-tools-dark", { caption: "The same tools in dark mode." });
    await page.evaluate(() => document.documentElement.classList.remove("dark"));
    await self.goto(`${web.url}/connector/mcp/${server.id}`);
    await self.getByText("Only team admins can change these permissions.").waitFor();
    t.assert.ok(await row("lookup_order", self).getByRole("button", { name: "Off", pressed: true }).isDisabled());
    await t.query('UPDATE mcp_server SET url = $1 WHERE id = $2', ["http://127.0.0.1:1/mcp", server.id]);
    await page.getByRole("button", { name: "Test again" }).click();
    await page.getByText("The server did not answer, so this tool cannot be shown").waitFor();
    t.assert.equal(await row("cancel_order").count(), 0);
    await t.screenshot(page, "mcp-unreachable", { caption: "While the server does not answer, the page shows the error and the saved settings." });
    // Nothing is left to list, so the table goes away.
    await page.getByRole("button", { name: "Reset to defaults" }).click();
    await row("lookup_order").waitFor({ state: "detached" });
    await page.getByText("Saved", { exact: false }).first().waitFor();
    t.assert.deepEqual(await policies(), []);
    await t.query('UPDATE mcp_server SET url = $1 WHERE id = $2', [t.mcp.url, server.id]);

    // X asks for more than posting, so its dialog says what else before the person goes there.
    const xAccess = /direct messages, liking and bookmarking posts, following accounts and hiding replies/;
    await page.goto(web.url + "/connector/twitter");
    await page.getByRole("button", { name: "Add account" }).click();
    await page.getByRole("dialog").getByText(xAccess).waitFor();
    await t.screenshot(page, "connect-x", { caption: "Connecting X names the access beyond posting.", fullPage: false });

    // A member connects a YouTube account. The sign-in page never comes back, so the page asks how it went.
    await self.context().route("https://connect.example.test/**", (route) => route.fulfill({ contentType: "text/html", body: "<h1>Allow access?</h1>" }));
    await self.goto(web.url + "/connector/youtube");
    await self.getByText("No accounts connected yet").waitFor();
    await self.getByRole("button", { name: "Add account" }).click();
    await self.getByRole("button", { name: "Continue to YouTube" }).waitFor();
    t.assert.equal(await self.getByText(xAccess).count(), 0);
    await t.screenshot(self, "member-connect", { caption: "A member can add an account for the team.", fullPage: false });
    const opened = self.context().waitForEvent("page");
    await self.getByRole("button", { name: "Continue to YouTube" }).click();
    const platform = await opened;
    await platform.getByRole("heading", { name: "Allow access?" }).waitFor();
    await self.getByText("Finish signing in in the new window.", { exact: false }).waitFor();
    await platform.close();
    accounts.push({ id: "acc_YT1", platform: "youtube", profileId: "prf_team", displayName: "Northwind Films", username: "northwindfilms", status: "active" });
    signIn = { id: "cs_e2e", state: "completed", accountId: "acc_YT1", profileId: "prf_team" };
    await self.getByRole("link", { name: "Northwind Films" }).waitFor();
    await t.screenshot(self, "member-connected", { caption: "The account is ready for the whole team.", fullPage: false });

    // The next run of the schedule tells the admin in web chat, where one click disconnects the account.
    const tick = await fetch(web.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
    // This stack has no model, so Setall has introduced itself before.
    await t.query(`INSERT INTO chat_state_cache (key_prefix, cache_key, value)
      SELECT 'web', 'intro:web:' || id || ':chat', 'true' FROM member WHERE "organizationId" = $1 AND "userId" = $2`, [team.id, admin.userId]);
    await page.goto(web.url + "/chat");
    const notice = page.locator('[data-slot="connected-account"]');
    await page.getByText("Maya Silva connected the YouTube account Northwind Films for the team").waitFor({ timeout: 90_000 });
    await notice.getByRole("button", { name: "Disconnect" }).waitFor();
    await t.screenshot(page, "admin-notice", { caption: "The admin reads who connected the account and can undo it.", fullPage: false });
    await notice.getByRole("button", { name: "Disconnect" }).click();
    await notice.getByText("Disconnected. Setall can no longer use this account.").waitFor();
    await t.screenshot(page, "admin-disconnected", { caption: "One click disconnects it.", fullPage: false });
    t.assert.equal(calls.filter((call) => call === "DELETE /apis/v1/social/accounts/acc_YT1").length, 1);

    // The account's page disconnects too.
    await page.goto(web.url + "/connector/instagram");
    await page.getByRole("link", { name: "Northwind Studio" }).click();
    await page.getByRole("tab", { name: "Settings" }).click();
    await page.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Yes, disconnect" }).click();
    await page.getByText("No accounts connected yet").waitFor();
    t.assert.ok(calls.includes("DELETE /apis/v1/social/accounts/acc_IG1"));

    await page.goto(web.url + "/connector/aisa");
    await page.getByRole("heading", { name: "AIsa", level: 1 }).waitFor();
    await page.getByText("US$0.30").waitFor();
    await t.screenshot(page, "aisa", { caption: "AIsa says what it can do and how much it may spend by itself." });

    // The same pages in Chinese on a phone.
    await t.query('UPDATE "user" SET locale=$1 WHERE id=$2', ["zh", admin.userId]);
    const mobile = await t.page(admin, { ...phone, locale: "zh" });
    await mobile.goto(web.url + "/connector");
    await mobile.getByText("已开启 · 不用连接").waitFor({ timeout: 90_000 });
    await fits(mobile);
    await t.screenshot(mobile, "mobile", { caption: "On a phone in Chinese.", fullPage: false });
    for (const [path, ready, shot] of [["/connector/tiktok", "社媒账号", "mobile-platform"], ["/connector/social/acc_TT1?tab=tools", "全部自动", "mobile-tools"], ["/connector/aisa", "自动花费上限", "mobile-aisa"], [`/connector/mcp/${server.id}`, "全部自动", "mobile-mcp-tools"]]) {
      await mobile.goto(web.url + path);
      await mobile.getByText(ready, { exact: true }).first().waitFor();
      await fits(mobile);
      await t.screenshot(mobile, shot, { caption: "Fits a 390-pixel screen." });
    }
    await mobile.goto(web.url + "/connector/twitter");
    await mobile.getByRole("button", { name: "添加账号" }).click();
    await mobile.getByText("还包括读取和发送私信", { exact: false }).waitFor();
    await fits(mobile);
    await t.screenshot(mobile, "mobile-connect-x", { caption: "The same note in Chinese on a phone.", fullPage: false });
    for (const screen of [page, self, mobile]) t.assert.deepEqual(screen.errors, []);
  } finally {
    takeOut();
    await web?.stop();
    fake.closeAllConnections();
    await new Promise((resolve) => fake.close(resolve));
  }
}, { timeout: 300_000 });
