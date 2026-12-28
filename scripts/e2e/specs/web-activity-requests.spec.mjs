// Team requests in Activity: a member asks to open Docs they cannot see, the creator allows or declines in Activity,
// the requester sees only neutral Sent rows until access is live, and third parties / other teams see nothing.
import { once } from "node:events";
import { createServer } from "node:http";

import { seedDocHtml, test, waitFor } from "../harness.mjs";

const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
const MODEL = "anthropic/claude-sonnet-5.5";
const SENT_BANNER = "If the document still exists and belongs to your team, someone who can share it has been asked.";

async function startGateway() {
  const server = createServer((req, res) => {
    req.resume();
    if (req.url === "/v1/models/catalog") {
      return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: MODEL, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }], providerAliases: {},
      }));
    }
    res.writeHead(404).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

test("activity requests: received actions, neutral sent privacy, revoke, and team isolation", async (t) => {
  const gateway = await startGateway();
  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-activity-requests", {
      ...stackEnv,
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: MODEL,
      AI_GATEWAY_API_KEY: "test-gateway-key",
      WAKA_E2E_BASE_SANDBOX: "1",
      WAKA_FLAG_ACTIVITY: "1",
      AISA_API_KEY: "",
    }, { cleanEnv: true });
    await walkthrough(t, web.url);
  } finally {
    await web?.stop();
    gateway.close();
  }
}, { timeout: 600_000 });

async function walkthrough(t, origin) {
  const ada = await t.user("Ada Creator");
  const team = await t.team(ada, "Paper Kite");
  const mia = await t.member(ada, team, "Mia Requester");
  const ben = await t.member(ada, team, "Ben Bystander");

  const omar = await t.user("Omar Outsider");
  const otherTeam = await t.team(omar, "Other Studio");

  for (const path of ["/api/auth/get-session", "/api/me/context", "/activity", "/p/missing-doc-e2e"]) {
    await fetch(origin + path, { headers: { cookie: ada.cookie } });
  }

  const closedDoc = async (orgId, userId, title, body) => {
    const { id } = await seedDocHtml(t, orgId, userId, title, `<h1>${title}</h1><p>${body}</p>`);
    await t.query("UPDATE doc SET visibility = 'specific' WHERE id = $1", [id]);
    return id;
  };
  const forecast = await closedDoc(team.id, ada.userId, "Q3 Forecast", "Private forecast numbers.");
  const hiring = await closedDoc(team.id, ada.userId, "Hiring Plan", "Private hiring targets.");
  const foreign = await closedDoc(otherTeam.id, omar.userId, "Other Team Secret", "Belongs to another team.");
  const missing = "missing-doc-e2e";

  const shot = async (page, name, caption) => {
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), `${name} fits its screen`);
    await t.screenshot(page, name, { caption });
  };
  const nav = (page) => page.locator('[data-sidebar="menu"]').getByRole("link", { name: /^Activity/ });
  const counted = (page, count) => nav(page).filter({ hasText: count ? new RegExp(`${count}$`) : /^Activity$/ }).waitFor({ timeout: 30_000 });

  // 1. Mia asks for two real Docs in her team, one missing Doc, and one Doc in another team.
  const miaPage = await t.page(mia, { locale: "en", viewport: DESKTOP });
  for (const docId of [forecast, hiring, missing, foreign]) {
    await miaPage.goto(`${origin}/p/${docId}`);
    await miaPage.getByRole("button", { name: "Request access" }).click({ timeout: 60_000 });
    await miaPage.getByText(SENT_BANNER, { exact: true }).waitFor({ timeout: 30_000 });
  }

  // 2. Mia checks Activity > Requests > Sent: all 4 rows look identically neutral with zero titles leaked, and no sidebar badge.
  await miaPage.goto(`${origin}/activity?tab=requests`);
  await counted(miaPage, 0);
  await miaPage.getByRole("button", { name: "Sent", exact: true }).click();
  const sentRows = miaPage.locator('[data-slot="activity-request-sent"]');
  await waitFor(async () => (await sentRows.count()) === 4, { timeout: 30_000, message: "all four sent requests" });
  for (const secret of ["Q3 Forecast", "Hiring Plan", "Other Team Secret"]) {
    t.assert.equal(await miaPage.getByText(secret).count(), 0, `no leaked title: ${secret}`);
  }
  t.assert.deepEqual(
    await sentRows.evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-state"))),
    ["sent", "sent", "sent", "sent"],
  );
  await shot(miaPage, "mia-sent-before", "Mia's Sent requests show four identical neutral entries without revealing which documents exist.");

  // 3. Ada sees sidebar count 2 and a cross-hint on empty Approvals & tasks, then switches to Requests > Received.
  const adaPage = await t.page(ada, { locale: "en", viewport: DESKTOP });
  await adaPage.goto(`${origin}/activity`);
  await counted(adaPage, 2);
  await adaPage.getByText("2 waiting in Requests").waitFor({ timeout: 60_000 });
  await shot(adaPage, "ada-empty-hint", "Ada's empty feed points her directly to the 2 open requests.");
  await adaPage.getByRole("button", { name: "View requests" }).click();
  await adaPage.waitForURL((url) => url.pathname === "/activity" && url.searchParams.get("tab") === "requests");
  const openReceived = adaPage.locator('[data-slot="activity-request-received"][data-state="open"]');
  await waitFor(async () => (await openReceived.count()) === 2, { timeout: 30_000, message: "two open received requests" });
  t.assert.equal(await adaPage.getByText("Other Team Secret").count(), 0);
  await shot(adaPage, "ada-received-open", "Ada sees Mia's two open requests with Allow viewing and Don't allow buttons.");

  // 4. Ada allows Q3 Forecast right in Activity -> badge decrements immediately to 1, row moves to Handled.
  const forecastRow = openReceived.filter({ hasText: "Q3 Forecast" });
  await forecastRow.getByRole("button", { name: "Allow viewing" }).click();
  await adaPage.locator('[data-slot="activity-request-received"][data-state="allowed"]').filter({ hasText: "Q3 Forecast" }).waitFor({ timeout: 30_000 });
  await counted(adaPage, 1);

  // 5. Ada declines Hiring Plan -> badge disappears, row moves to Handled as Not shared.
  const hiringRow = openReceived.filter({ hasText: "Hiring Plan" });
  await hiringRow.getByRole("button", { name: "Don't allow" }).click();
  await adaPage.locator('[data-slot="activity-request-received"][data-state="declined"]').filter({ hasText: "Hiring Plan" }).waitFor({ timeout: 30_000 });
  await counted(adaPage, 0);
  await shot(adaPage, "ada-received-handled", "After answering both requests, both appear under Handled and the sidebar count clears.");

  // 6. Mia reloads Sent -> Q3 Forecast shows its real title + Allowed and opens; the other 3 remain neutral Sent.
  await miaPage.goto(`${origin}/activity?tab=requests`);
  await miaPage.getByRole("button", { name: "Sent", exact: true }).click();
  const allowedSent = miaPage.locator('[data-slot="activity-request-sent"][data-state="allowed"]');
  await allowedSent.filter({ hasText: "Q3 Forecast" }).waitFor({ timeout: 30_000 });
  t.assert.equal(await miaPage.locator('[data-slot="activity-request-sent"][data-state="sent"]').count(), 3);
  t.assert.equal(await miaPage.getByText("Hiring Plan").count(), 0, "declined Doc title stays hidden");
  await shot(miaPage, "mia-sent-after", "Mia sees Q3 Forecast as Allowed with its title, while declined, missing, and foreign Docs stay identical.");
  await allowedSent.getByRole("link", { name: "Q3 Forecast" }).click();
  await miaPage.waitForURL((url) => url.pathname === `/p/${forecast}`);
  await miaPage.frameLocator('iframe[title="Q3 Forecast"]').getByText("Private forecast numbers.").waitFor({ timeout: 60_000 });

  // 7. Revoking access hides the title again and reverts Sent back to neutral `sent`.
  await t.query("DELETE FROM doc_member_access WHERE \"docId\" = $1", [forecast]);
  await miaPage.goto(`${origin}/activity?tab=requests`);
  await miaPage.getByRole("button", { name: "Sent", exact: true }).click();
  await waitFor(async () => (await miaPage.locator('[data-slot="activity-request-sent"][data-state="sent"]').count()) === 4, { timeout: 30_000, message: "revoked Doc reverts to neutral sent" });
  t.assert.equal(await miaPage.getByText("Q3 Forecast").count(), 0);
  await miaPage.goto(`${origin}/p/${forecast}`);
  await miaPage.getByRole("button", { name: "Request access" }).waitFor({ timeout: 30_000 });

  // 8. Third-party teammate and outsider in another team see nothing and cannot query Paper Kite's requests.
  const benPage = await t.page(ben, { locale: "en", viewport: DESKTOP });
  await benPage.goto(`${origin}/activity?tab=requests`);
  await benPage.getByText("No received requests").waitFor({ timeout: 60_000 });
  await counted(benPage, 0);
  await benPage.getByRole("button", { name: "Sent", exact: true }).click();
  await benPage.getByText("No sent requests").waitFor({ timeout: 30_000 });

  const outsiderRes = await fetch(`${origin}/api/orgs/${team.id}/activity/requests`, { headers: { cookie: omar.cookie } });
  t.assert.equal(outsiderRes.status, 404, "another team cannot read Paper Kite's requests");

  // 9. Phone 390px + Chinese locale layout check.
  await t.query(`UPDATE "user" SET locale = 'zh' WHERE id = $1`, [ada.userId]);
  const adaPhone = await t.page(ada, { locale: "zh", viewport: PHONE });
  await adaPhone.goto(`${origin}/activity?tab=requests`);
  await adaPhone.getByRole("tab", { name: "协作请求" }).waitFor({ timeout: 60_000 });
  await adaPhone.getByText("Q3 Forecast").waitFor({ timeout: 30_000 });
  await shot(adaPhone, "ada-zh-390", "Chinese layout on a 390px phone screen.");

  for (const page of [miaPage, adaPage, benPage, adaPhone]) {
    t.assert.deepEqual(page.errors.filter((err) => !err.includes("/api/me/context")), []);
  }
}
