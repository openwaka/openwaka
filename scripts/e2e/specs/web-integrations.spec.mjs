// Cover scope selection, isolation of private and team accounts, multiple accounts per service and execution with an explicit account.
// run.mjs supplies the fake OOMOL connector (fake-connector.mjs). Its e2e_shop service supports only API key connections.
import { test } from "../harness.mjs";

async function settlePanel(page) {
  await page.getByRole("tabpanel", { name: /^(Access|访问)$/ }).evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).filter((animation) => animation.effect?.getTiming().iterations !== Infinity).map((animation) => animation.finished.catch(() => {})));
  });
}

async function settleDialog(page) {
  await page.getByRole("dialog").evaluate(async (element) => {
    await Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished.catch(() => {})));
  });
}

/** On the service page, add an account with an API key under the name `label` and wait for it in the list. */
async function addAccount(page, apiKey, label, scope = "Team") {
  await page.getByRole("button", { name: "Add account" }).click();
  const dialog = page.getByRole("dialog");
  // Scope first: the proposed name follows the scope until the field is edited.
  await dialog.getByRole("radio", { name: new RegExp(`^${scope}`) }).check();
  await dialog.getByLabel("Account name").fill(label);
  await dialog.getByRole("button", { name: "Continue", exact: true }).click();
  await dialog.getByLabel("Shop API key").fill(apiKey);
  await dialog.getByRole("button", { name: "Save" }).click();
  await page.getByRole("link", { name: label, exact: true }).waitFor({ timeout: 30_000 });
}

for (const width of [1280, 390]) {
  test(`integrations: credential refusal reason at ${width}px`, async (t) => {
    const admin = await t.user("Sam");
    await t.team(admin, "Sample shop");
    const page = await t.page(admin, { viewport: { width, height: 844 } });
    await page.goto("/connector/e2e_shop");
    await page.getByRole("button", { name: "Add account" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.getByRole("button", { name: "Continue", exact: true }).click();
    await dialog.getByLabel("Shop API key").fill("bad-scope");
    await dialog.getByRole("button", { name: "Save" }).click();
    await page.getByText("The service didn't accept these details.", { exact: false }).waitFor();
    await t.screenshot(page, `credential-refused-${width}`, { caption: `The shop refuses the key because it lacks a permission (${width}px).` });
    const reason = page.getByText("Missing permission: <orders.read_customer_shipping_addresses_and_delivery_instructions>. Enable it in the shop settings.", { exact: true });
    t.assert.ok(await reason.isVisible(), "show the service message as plain text");
    t.assert.ok(await reason.evaluate((element) => {
      const rect = element.getBoundingClientRect();
      return rect.left >= 0 && rect.right <= innerWidth && element.scrollWidth <= element.clientWidth &&
        rect.height > parseFloat(getComputedStyle(element).lineHeight);
    }), "the reason wraps within the viewport");
    t.assert.deepEqual(page.errors, []);
  });
}

test("integrations: scope selection requires Save and keeps existing authorization", async (t) => {
  const admin = await t.user("Sam");
  const team = await t.team(admin, "Scope changes");
  const member = await t.user("Lee");
  await t.query(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1, $2, $3, 'member', now())`, [t.uid("member-"), team.id, member.userId]);
  const page = await t.page(admin);
  await page.goto("/connector/e2e_shop");
  await page.getByText("No accounts connected yet", { exact: true }).waitFor();
  await addAccount(page, "original", "Sam's E2E Shop", "Private");
  const original = (await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_shop/accounts`)).accounts[0];
  const [binding] = await t.query(`select "remoteUserId", "connectedAccountId", "accountLabel", status from connection where id=$1`, [original.id]);
  await page.getByRole("link", { name: original.label, exact: true }).click();
  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.waitFor();
  t.assert.equal(await save.isDisabled(), true);
  await t.screenshot(page, "access-saved-en", { caption: "访问页展示当前私有范围；没有更改时保存按钮禁用。" });
  await page.getByRole("radio", { name: "Whole team" }).check();
  const share = page.getByRole("button", { name: "Share with whole team" });
  await t.waitFor(() => share.isEnabled());
  await settlePanel(page);
  await t.screenshot(page, "access-unsaved-en", { caption: "选择团队后只是待保存状态，说明保存后团队所有成员可用；可以保存或取消。" });
  t.assert.equal((await t.api(member, `/api/orgs/${team.id}/connectors/e2e_shop/accounts`)).accounts.length, 0, "selection alone grants no access");
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  t.assert.equal(await page.getByRole("radio", { name: "Only me" }).isChecked(), true);
  t.assert.equal(await save.isDisabled(), true);
  await page.getByRole("radio", { name: "Whole team" }).check();
  await page.reload();
  await page.getByRole("radio", { name: "Only me" }).waitFor();
  t.assert.equal(await page.getByRole("radio", { name: "Only me" }).isChecked(), true, "leaving without Save discards the choice");
  await page.getByRole("radio", { name: "Whole team" }).check();
  await share.click();
  await t.waitFor(async () => (await t.api(member, `/api/orgs/${team.id}/connectors/e2e_shop/accounts`)).accounts.length === 1);
  await t.waitFor(() => save.isDisabled());
  t.assert.equal(await page.getByRole("dialog").count(), 0, "scope save does not request credentials");
  const [shared] = await t.query(`select "remoteUserId", "connectedAccountId", "accountLabel", status from connection where id=$1`, [original.id]);
  t.assert.deepEqual(shared, binding);
  await t.screenshot(page, "access-team-saved-en", { caption: "保存后团队范围生效，凭据、连接标识与账号名保持不变，不需要重新授权。" });

  await page.getByRole("radio", { name: "Only me" }).check();
  const accountUrl = `**/api/orgs/${team.id}/connectors/e2e_shop/accounts/${original.id}`;
  await page.route(accountUrl, (route) => route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "request_failed" }) }));
  await save.click();
  await page.getByRole("tabpanel", { name: "Access" }).getByRole("alert").filter({ hasText: "Not saved." }).waitFor();
  t.assert.equal((await t.api(member, `/api/orgs/${team.id}/connectors/e2e_shop/accounts`)).accounts.length, 1, "failed save leaves team access intact");
  await t.screenshot(page, "access-save-failed-en", { caption: "保存失败保留原团队权限和待保存的私有选项，用户可以重试。" });
  await page.unroute(accountUrl);
  await save.click();
  await t.waitFor(async () => (await t.api(member, `/api/orgs/${team.id}/connectors/e2e_shop/accounts`)).accounts.length === 0);
  await t.waitFor(() => save.isDisabled());
  const [personal] = await t.query(`select "remoteUserId", "connectedAccountId", "accountLabel", status from connection where id=$1`, [original.id]);
  t.assert.deepEqual(personal, binding);
  await page.goto("/connector/e2e_shop");
  await page.getByRole("region", { name: "Private", exact: true }).getByRole("link", { name: original.label, exact: true }).waitFor();
  t.assert.equal(await page.getByRole("region", { name: "Team", exact: true }).count(), 0);
  await t.screenshot(page, "private-accounts", { caption: "Returning to the service after saving shows the account in the only visible section, Private." });

  await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "zh" } });
  const chinese = await t.page(admin, { locale: "zh", viewport: { width: 390, height: 844 } });
  await chinese.goto(`/connector/e2e_shop/${original.id}`);
  await chinese.getByRole("radio", { name: "全团队" }).check();
  await t.waitFor(() => chinese.getByRole("button", { name: "共享给全团队" }).isEnabled());
  await settlePanel(chinese);
  await t.screenshot(chinese, "access-unsaved-mobile-zh", { caption: "手机访问页采用同样的范围选项和保存按钮；选中团队但未保存，权限仍为私有。" });
  await chinese.getByRole("button", { name: "取消", exact: true }).click();
  t.assert.deepEqual(page.errors.filter((error) => !/503/.test(error)), []);
  t.assert.deepEqual(chinese.errors, []);
}, { timeout: 150_000 });

test("integrations: a member adds a team account but cannot rename or disconnect someone else's", async (t) => {
  const admin = await t.user("Ann");
  const team = await t.team(admin, "Read Team");
  const theirs = await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_shop/api-key`, { method: "POST", body: { scope: "team", apiKey: "key-1" } });
  const member = await t.user("Mo");
  await t.query(`insert into member (id, "organizationId", "userId", role, "createdAt") values ($1, $2, $3, 'member', now())`, [
    t.uid("m-"),
    team.id,
    member.userId,
  ]);
  await t.api(member, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
  const page = await t.page(member);
  await page.goto("/connector/e2e_shop");
  await page.getByRole("link", { name: "Ann's E2E Shop", exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await page.getByRole("button", { name: "Add account" }).count(), 1);
  await page.getByRole("link", { name: "Ann's E2E Shop", exact: true }).click();
  t.assert.equal(await page.getByRole("radio", { name: "Only me" }).isDisabled(), true);
  t.assert.equal(await page.getByRole("radio", { name: "Whole team" }).isDisabled(), true);
  t.assert.deepEqual(await page.getByRole("main").getByRole("tab").allTextContents(), ["Access", "Tools"], "members have no Settings tab");
  t.assert.equal(await page.getByRole("button", { name: "Disconnect" }).count(), 0);
  await t.screenshot(page, "member-access");
  const denied = await t.request(`/api/orgs/${team.id}/connectors/e2e_shop/accounts/${theirs.connectionId}`, { method: "DELETE", cookie: member.cookie });
  t.assert.equal(denied.status, 403);

  // Their own team account: everyone on the team sees it, and they manage it.
  await page.goto("/connector/e2e_shop");
  await page.getByRole("button", { name: "Add account" }).click();
  await page.getByRole("dialog").getByRole("radio", { name: /^Team/ }).check();
  await settleDialog(page);
  await t.screenshot(page, "member-adds-team-account", { caption: "A regular member can add an account for the whole team." });
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await addAccount(page, "key-2", "Mo's shop");
  await page.getByRole("link", { name: "Mo's shop", exact: true }).click();
  await page.getByRole("tab", { name: "Settings" }).waitFor();
  t.assert.equal(await page.getByRole("radio", { name: "Whole team" }).isChecked(), true);
  const seen = (await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_shop/accounts`)).accounts;
  t.assert.deepEqual(seen.map((account) => [account.label, account.canManage]).sort(), [["Ann's E2E Shop", true], ["Mo's shop", true]]);
  t.assert.deepEqual(page.errors, []);
}, { timeout: 150_000 });

test("integrations: External switch and badge for team connectors and custom MCP servers follow slack-external-permissions", async (t) => {
  const admin = await t.user("Nora");
  const team = await t.team(admin, "External Integrations");
  const created = await t.api(admin, `/api/orgs/${team.id}/connectors/e2e_shop/api-key`, {
    method: "POST",
    body: { scope: "team", apiKey: "ext-shop-key", label: "Partner Shop" },
  });
  const mcp = await t.api(admin, `/api/orgs/${team.id}/mcp-servers`, {
    method: "POST",
    body: { name: "Partner MCP", url: "https://partner-mcp.example.com/mcp", auth: { type: "none" } },
  });

  // 1. Flag off (explicit override): External switch is hidden on both connector and MCP pages.
  const { PORT: _p, BETTER_AUTH_URL: _u, WAKA_NEXT_DIST_DIR: _d, ...base } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("external-integrations-off", {
      ...base,
      WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "false",
    });
    const offPage = await t.page(admin, { origin: web.url });
    await offPage.goto(`${web.url}/connector/e2e_shop/${created.connectionId}`);
    await offPage.getByRole("heading", { name: "Partner Shop" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await offPage.getByRole("switch", { name: "Allow in external channels" }).count(), 0);
    await offPage.goto(`${web.url}/connector/mcp/${mcp.server.id}`);
    await offPage.getByRole("heading", { name: "Partner MCP" }).waitFor({ timeout: 30_000 });
    t.assert.equal(await offPage.getByRole("switch", { name: "Allow in external channels" }).count(), 0);
    t.assert.deepEqual(offPage.errors, []);
  } finally {
    await web?.stop();
  }

  // 2. Flag on (default stack): admin sees and toggles External switch, sees External badge, and scope->personal resets it.
  const page = await t.page(admin);
  await page.goto(`/connector/e2e_shop/${created.connectionId}`);
  const connectorSwitch = page.getByRole("switch", { name: "Allow in external channels" });
  await connectorSwitch.waitFor({ timeout: 30_000 });
  t.assert.equal(await connectorSwitch.getAttribute("aria-checked"), "false");
  await connectorSwitch.click();
  await t.waitFor(async () => (await connectorSwitch.getAttribute("aria-checked")) === "true");
  await page.getByText("External", { exact: true }).first().waitFor();
  await t.screenshot(page, "connector-external-enabled", { caption: "Team connector Access tab with Allow in external channels enabled and External badge shown." });

  await page.goto("/connector/e2e_shop");
  await page.getByRole("region", { name: "Team", exact: true }).getByText("External", { exact: true }).waitFor();
  await t.screenshot(page, "connector-list-external-badge", { caption: "The Team section shows the External badge on the shared account." });

  await page.goto(`/connector/e2e_shop/${created.connectionId}`);
  await page.getByRole("radio", { name: "Only me" }).check();
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await t.waitFor(async () => (await page.getByRole("switch", { name: "Allow in external channels" }).count()) === 0);
  const [afterPersonal] = await t.query(`select "allowExternalChannels" from connection where id=$1`, [created.connectionId]);
  t.assert.equal(afterPersonal.allowExternalChannels, false);

  await page.goto(`/connector/mcp/${mcp.server.id}`);
  const mcpSwitch = page.getByRole("switch", { name: "Allow in external channels" });
  await mcpSwitch.waitFor({ timeout: 30_000 });
  t.assert.equal(await mcpSwitch.getAttribute("aria-checked"), "false");
  await mcpSwitch.click();
  await t.waitFor(async () => (await mcpSwitch.getAttribute("aria-checked")) === "true");
  await page.getByText("External", { exact: true }).first().waitFor();
  await t.screenshot(page, "mcp-external-enabled", { caption: "Custom MCP settings with Allow in external channels enabled and External badge shown." });

  await page.goto("/connector?tab=mcp");
  await page.getByText("External", { exact: true }).first().waitFor();
  await t.screenshot(page, "mcp-list-external-badge", { caption: "Custom MCP card list shows External badge." });
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

