import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { zipFiles } from "../fake-github.mjs";
import { test } from "../harness.mjs";

test("skills: connect the right account after import and show only accounts the viewer can use", async t => {
  const admin = await t.user("Shop Admin"), team = await t.team(admin, "Market"), member = await t.member(admin, team, "Marketer");
  const remove = t.connector.addServices([["gmail", "Gmail"]]);
  const profile = { id: "prf_team", name: "waka-org-" + team.id, isDefault: false, createdAt: "2026-01-01T00:00:00Z" };
  const ads = [{ id: "adc_META1", platform: "meta", profileId: profile.id, displayName: "Shop Ads", status: "active" }];
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    const data = {
      "/apis/v1/social/profiles": [profile],
      "/apis/v1/social/accounts": [{ id: "acc_TT1", platform: "tiktok", profileId: profile.id, displayName: "Shop", status: "active" }],
      "/apis/v1/ads/connections": ads,
    }[path];
    res.writeHead(data ? 200 : 404, { "content-type": "application/json" }).end(JSON.stringify({ data, nextCursor: null }));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const row = (page, label) => page.getByRole("listitem").filter({ has: page.getByText(label, { exact: true }) });
  const connected = (page, label) => row(page, label).getByText("Connected", { exact: true }).waitFor();
  const link = page => row(page, "Gmail").getByRole("link", { name: "Connect" });
  const button = (page, label) => row(page, label).getByRole("button", { name: "Connect" });
  let web;
  try {
    web = await t.stack.startWeb("web-skill-accounts", { AISA_API_KEY: "e2e-fake-aisa-key", AISA_API_URL: origin, AISA_MCP_URL: origin });
    const page = await visitorPage(t, admin, { viewport: { width: 1280, height: 900 } });
    await page.goto(web.url + "/skills");
    await page.getByRole("button", { name: "Upload skill", exact: true }).first().click({ timeout: 60_000 });
    const dialog = page.getByRole("dialog");
    const providers = "gmail google_ads meta_ads tiktok tiktok_ads twitter unlisted_app";
    const data = "---\nname: shop-report\ndescription: Summarize the shop's performance.\nmetadata:\n  waka-connectors: " + providers + "\n---\n\n## Prepare the report\n\nCompare campaign performance with the previous week.\n";
    await dialog.getByTestId("skill-zip-input").setInputFiles({ name: "shop-report.zip", mimeType: "application/zip", buffer: zipFiles([{ path: "SKILL.md", data }]) });
    await dialog.getByText("Required connectors: " + providers.replaceAll(" ", ", ")).waitFor();
    await dialog.getByRole("button", { name: "Upload skill" }).click();
    await page.getByRole("heading", { name: "Prepare the report" }).waitFor();
    await link(page).waitFor();
    await connected(page, "Meta Ads");
    await connected(page, "TikTok");
    await button(page, "TikTok Ads").waitFor();
    t.assert.equal(await row(page, "unlisted_app").locator("button,a").count(), 0);
    await row(page, "unlisted_app").waitFor();
    await t.screenshot(page, "after-import", { caption: "Import finishes without signing in. Gmail and Google Ads can be connected here. The unlisted name has no link." });
    await button(page, "TikTok Ads").click();
    await dialog.getByRole("radio", { checked: true }).waitFor();
    t.assert.equal(await dialog.getByRole("radio", { checked: true }).getAttribute("value"), "ads");
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });
    await button(page, "Google Ads").click();
    await dialog.getByRole("button", { name: "Continue to Google Ads" }).waitFor();
    await t.screenshot(page, "ad-sign-in", { caption: "The admin can continue in the existing ad account dialog or close it without affecting the skill." });
    ads.push({ id: "adc_G1", platform: "google", profileId: profile.id, displayName: "Search", status: "active" });
    await page.keyboard.press("Escape");
    await connected(page, "Google Ads");

    await button(page, "X / Twitter").click();
    await dialog.getByRole("button", { name: "Continue to X / Twitter" }).waitFor();
    await t.screenshot(page, "social-sign-in", { caption: "The social account uses its existing sign-in and explains the permissions before leaving the site." });
    await page.keyboard.press("Escape");
    await dialog.waitFor({ state: "hidden" });

    const opened = page.context().waitForEvent("page");
    await link(page).click();
    const gmail = await opened;
    await gmail.waitForURL("**/connector/gmail*");
    await gmail.getByRole("dialog").waitFor();
    const account = randomUUID();
    const memberId = async user => (await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, user.userId]))[0].id;
    await t.query(
      `INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
        "remoteProjectId", "providerConfigId", "remoteUserId", "ownerMemberId", "updatedAt")
       VALUES ($1, $2, 'gmail', 'Private inbox', 'active', $3, 'ca_mail', 'proj-e2e', 'pc_mail', $4, $4, now())`,
      [account, team.id, admin.userId, await memberId(admin)],
    );
    await gmail.close();
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await connected(page, "Gmail");
    await t.screenshot(page, "returned", { caption: "Back on the same skill, Gmail reflects the personal account and Google Ads reflects the team account." });
    const clicks = () => t.posthog.events.filter(e => e.event === "waka_catalog_item_opened" && e.properties.entry_point === "skill_detail" && e.properties.org_id === team.id);
    await t.waitFor(() => clicks().length === 4, { message: "three service dialogs and one app link" });
    for (const e of clicks()) {
      t.assert.equal(e.properties.$groups.team, team.id);
      t.assert.doesNotMatch(JSON.stringify(e), /shop-report|unlisted_app|Private inbox|google_ads|gmail/);
    }

    const other = await visitorPage(t, member, { viewport: { width: 390, height: 844 } });
    await other.addInitScript(() => localStorage.setItem("__ph_opt_in_out_phc_e2e", "0"));
    await other.goto(page.url());
    await link(other).waitFor();
    await connected(other, "Google Ads");
    await row(other, "TikTok Ads").getByText("Ask an admin").waitFor();
    t.assert.equal(await button(other, "TikTok Ads").count(), 0);
    t.assert.ok(await other.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await t.screenshot(other, "member", { caption: "Members can connect their own mail, cannot see another person's private account and need an admin for team ads." });
    await t.query('INSERT INTO connection_member_access ("connectionId","organizationId","memberId") VALUES ($1,$2,$3)', [account, team.id, await memberId(member)]);
    await other.reload();
    await connected(other, "Gmail");

    const snapshot = await (await other.request.get(web.url + "/api/orgs/" + team.id + "/integrations")).json();
    await other.route("**/integrations", route => route.fulfill({ json: { ...snapshot, accounts: snapshot.accounts.filter(a => a.source !== "ads"), unavailable: ["ads"] } }), { times: 1 });
    await other.reload();
    await row(other, "Google Ads").getByText("Status unavailable").waitFor();
    await connected(other, "TikTok");
    await row(other, "Google Ads").getByRole("button", { name: "Retry" }).click();
    await connected(other, "Google Ads");
    await other.goto(web.url + "/skills/client-report?source=managed");
    await connected(other, "Google Ads");
    await connected(other, "Meta Ads");
    await t.screenshot(other, "built-in", { caption: "Built-in skills use the same team account checks." });
    for (const [locale, connectedText, permission] of [["zh", "已连接", "请联系管理员"], ["pt-BR", "Conectada", "Peça a um administrador"], ["de", "Verbunden", "Admin fragen"]]) {
      await t.api(member, "/api/auth/update-user", { method: "POST", body: { locale } });
      const mobile = await t.page(member, { locale, viewport: { width: 390, height: 844 } });
      await mobile.goto(page.url());
      await row(mobile, "Gmail").getByText(connectedText, { exact: true }).waitFor();
      await mobile.getByText(permission, { exact: true }).first().waitFor();
      t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
      await t.screenshot(mobile, "member-" + locale, { caption: "Shared and team accounts on mobile (" + locale + ")." });
      t.assert.deepEqual(mobile.errors, []);
    }
    t.assert.equal(clicks().length, 4);
    t.assert.deepEqual(page.errors, []);
    t.assert.deepEqual(other.errors, []);
  } finally {
    remove();
    await web?.stop();
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}, { timeout: 240_000 });
