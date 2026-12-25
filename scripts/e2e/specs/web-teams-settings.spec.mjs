import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, waitFor } from "../harness.mjs";

const model = ["Claude Opus 5.6", "anthropic/claude-opus-5.6"];

test("Teams access lists and channel models: limits, blocks, saved models and members", async t => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Alex Chen");
  const path = `/api/orgs/${team.id}/channels/teams/settings`;
  const origin = "https://localhost";
  const tenant = randomUUID(), appId = randomUUID(), connectionId = randomUUID();
  const teams = [
    { id: "19:sales@thread.tacv2", name: "Sales", channels: [{ id: "19:sales@thread.tacv2" }, { id: "19:deals@thread.tacv2", name: "Deals" }] },
    { id: "19:ops@thread.tacv2", name: "Operations", channels: [{ id: "19:ops@thread.tacv2" }, { id: "19:incidents@thread.tacv2", name: "Incidents" }] },
  ];
  let available = true;
  const connector = createServer((req, res) => {
    const json = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url.endsWith("/oauth2/v2.0/token")) return json({ access_token: "local-token", expires_in: 3600 });
    const [, id, list] = decodeURIComponent(req.url).match(/\/v3\/teams\/([^/]+)(\/conversations)?$/) ?? [];
    const found = teams.find(item => item.id === id);
    if (!found) return json({}, 404);
    if (!available) return json({}, 503);
    return json(list ? { conversations: found.channels } : { id, name: found.name });
  }).listen(0, "127.0.0.1");
  await once(connector, "listening");
  let web;
  try {
    web = await t.stack.startWeb("teams-settings", {
      BETTER_AUTH_URL: origin, TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: team.id,
      WAKA_E2E_TEAMS_ORIGIN: `http://127.0.0.1:${connector.address().port}`,
      WAKA_MODEL: "anthropic/claude-sonnet-5.6", WAKA_MODEL_BASE_URL: "", AI_GATEWAY_API_KEY: "test-gateway-key",
    });
    // This local server models an HTTPS deployment behind a TLS terminator.
    const signedIn = async (user, locale, width) => {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
      const page = await t.page(user, { locale, viewport: { width, height: 880 } });
      page.setDefaultTimeout(60_000);
      for (const pattern of ["**/api/auth/update-user", "**" + path]) {
        await page.route(pattern, async route => {
          if (route.request().method() === "GET") return route.continue();
          await route.fulfill({ response: await route.fetch({ timeout: 180_000, headers: { ...route.request().headers(), origin } }) });
        });
      }
      for (const pair of user.cookies) {
        const index = pair.indexOf("=");
        await page.context().addCookies([{ name: "__Secure-" + pair.slice(0, index), value: pair.slice(index + 1), secure: true, domain: "localhost", path: "/" }]);
      }
      return page;
    };
    const page = await signedIn(admin, "en", 1280);
    // The first request compiles each route. Do that outside the page's own timeouts.
    const [settings] = await Promise.all([path, path.replace("/settings", ""), "/channels/teams", "/channels", "/api/me/context", "/api/auth/get-session"]
      .map(route => page.request.get(web.url + route, { timeout: 180_000 })));
    t.assert.equal(settings.status(), 404, "nothing to manage before Teams is connected");
    await page.goto(web.url + "/channels/teams");
    await page.getByText("Microsoft Teams is not connected", { exact: true }).waitFor({ timeout: 60_000 });

    await t.query('INSERT INTO teams_connection (id,"organizationId","teamsTenantId","createdById","botId","serviceUrl") VALUES ($1,$2,$3,$4,$5,$6)',
      [connectionId, team.id, tenant, admin.userId, "28:" + appId, "https://smba.trafficmanager.net/emea/"]);
    for (const { id } of teams) await t.query("INSERT INTO teams_room (connection_id, conversation_id, team_id) VALUES ($1,$2,$2)", [connectionId, id]);
    await page.goto(web.url + "/channels");
    const card = page.getByRole("region", { name: "Microsoft Teams", exact: true });
    const open = card.getByRole("link", { name: "Manage", exact: true });
    await open.waitFor();
    await card.getByText("Connected", { exact: true }).waitFor();
    await t.screenshot(page, "card", { locator: card, caption: "The Teams row says it is connected, and Manage opens its settings." });
    await open.click();
    await page.waitForURL("**/channels/teams");
    const allow = page.getByLabel("Only these people", { exact: true }).and(page.getByRole("textbox"));
    const block = page.getByLabel("Blocked people", { exact: true }).and(page.getByRole("textbox"));
    const allowed = page.getByRole("list", { name: "Only these people" }), blocked = page.getByRole("list", { name: "Blocked people" });
    await page.getByText("No limit", { exact: true }).waitFor();
    await page.getByText("Admins can always use Waka in Teams, whatever these lists say.").waitFor();
    await page.getByRole("combobox").nth(3).waitFor();
    t.assert.equal(await page.getByRole("combobox").count(), 4);
    await t.screenshot(page, "start", { caption: "By default nobody is limited or blocked. Neither list affects admins. Each channel in both Teams teams inherits the default model." });

    // Starting a limit affects everyone else, so it asks first. Cancelling keeps the typed addresses.
    const list = "morgan@northwind.example, alex@northwind.example";
    await allow.fill("not an address");
    await allow.press("Enter");
    await page.getByRole("alert").filter({ hasText: "work email addresses" }).waitFor();
    await allow.fill(list);
    await allow.press("Enter");
    const dialog = page.getByRole("alertdialog");
    await dialog.waitFor();
    await t.screenshot(page, "limit", { fullPage: false, caption: "Adding the first people limits Teams use, so the admin confirms it." });
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await dialog.waitFor({ state: "hidden" });
    t.assert.equal(await allow.inputValue(), list);
    t.assert.equal((await t.query("SELECT 1 FROM teams_access_entry WHERE connection_id = $1", [connectionId])).length, 0);
    await allow.press("Enter");
    await dialog.getByRole("button", { name: "Limit access" }).click();
    await allowed.getByText("alex@northwind.example").waitFor();
    t.assert.equal(await allow.inputValue(), "");
    // Blocking someone moves them between the lists. The limit stays, so nothing asks.
    await block.fill("Alex@Northwind.example");
    await block.press("Enter");
    await blocked.getByText("alex@northwind.example").waitFor();
    t.assert.equal(await allowed.getByRole("listitem").count(), 1);

    const deals = page.getByRole("combobox", { name: /Sales › Deals$/ });
    await deals.click();
    await page.getByRole("option", { name: model[0] }).click();
    await deals.filter({ hasText: model[0] }).waitFor();
    await page.locator("[data-sonner-toast]").filter({ hasText: "Saved" }).first().waitFor();
    await waitFor(async () => (await t.query("SELECT default_model FROM teams_room WHERE conversation_id = $1", ["19:deals@thread.tacv2"]))[0]?.default_model === model[1],
      { message: "saved channel model" });
    await page.reload();
    await deals.filter({ hasText: model[0] }).waitFor();
    await allowed.getByText("morgan@northwind.example").waitFor();
    await t.screenshot(page, "saved", { caption: "After reload: one allowed person, one blocked person and a model for Sales › Deals." });

    // Teams being unavailable leaves the access lists usable.
    available = false;
    await page.reload();
    await page.getByText("Teams did not return its channels. Try again shortly.").waitFor();
    await block.fill("sam@northwind.example");
    await block.press("Enter");
    await blocked.getByText("sam@northwind.example").waitFor();
    await t.screenshot(page, "unavailable", { caption: "When Teams does not return its channels, access can still be changed." });
    available = true;
    await page.getByRole("button", { name: "Retry" }).click();
    await deals.filter({ hasText: model[0] }).waitFor();

    await allowed.getByRole("button", { name: "Remove morgan@northwind.example" }).click();
    await dialog.getByRole("button", { name: "Remove limit" }).waitFor();
    await t.screenshot(page, "open", { fullPage: false, caption: "Removing the last allowed person opens Teams to the team again, so the admin confirms it." });
    await dialog.getByRole("button", { name: "Remove limit" }).click();
    await page.getByText("No limit", { exact: true }).waitFor();
    t.assert.deepEqual((await t.query("SELECT email, access FROM teams_access_entry WHERE connection_id = $1 ORDER BY email", [connectionId])).map(row => [row.email, row.access]),
      [["alex@northwind.example", "block"], ["sam@northwind.example", "block"]]);

    const patch = (user, data, from = origin) => user.request.patch(web.url + path, { headers: { origin: from }, data });
    const change = { connectionId, emails: ["x@northwind.example"], access: "block" };
    t.assert.equal((await patch(page, change, "https://foreign.example")).status(), 403);
    t.assert.equal((await patch(page, { ...change, connectionId: randomUUID() })).status(), 409);
    t.assert.equal((await patch(page, { ...change, emails: ["x"] })).status(), 400);
    t.assert.equal((await patch(page, { connectionId, channelId: "19:elsewhere@thread.tacv2", defaultModel: model[1] })).status(), 400);
    const viewer = await signedIn(member, "en", 1280);
    await viewer.goto(web.url + "/channels");
    await viewer.getByRole("region", { name: "Microsoft Teams", exact: true }).waitFor();
    t.assert.equal(await viewer.getByRole("link", { name: "Manage", exact: true }).count(), 0);
    await viewer.goto(web.url + "/channels/teams");
    await viewer.getByText("Admin access required", { exact: true }).waitFor();
    t.assert.equal(await viewer.getByRole("combobox").count(), 0);
    // The server may have just closed the idle connection this request reuses.
    t.assert.equal((await viewer.request.get(web.url + path, { maxRetries: 2 })).status(), 403);
    t.assert.equal((await patch(viewer, change)).status(), 403);
    const mobile = await signedIn(admin, "zh", 390);
    for (const [locale, title] of [["zh", "访问权限"], ["pt-BR", "Acesso"], ["de", "Zugriff"]]) {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, admin.userId]);
      await mobile.goto(web.url + "/channels/teams");
      await mobile.getByRole("heading", { level: 2, name: title, exact: true }).waitFor({ timeout: 120_000 });
      await mobile.getByRole("combobox").nth(3).waitFor({ timeout: 120_000 });
      t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await t.screenshot(mobile, "mobile-" + locale, { caption: "The settings at 390 px (" + locale + ")." });
    }
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    connector.closeAllConnections();
    await new Promise(resolve => connector.close(resolve));
  }
}, { timeout: 600_000 });
