import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("Teams setup, private binding, shared status and admin controls", async t => {
  const admin = await t.user("Teams admin");
  const team = await t.team(admin, "Sales");
  const member = await t.member(admin, team, "Teams member");
  const page = await t.page(admin);
  await page.goto("/channels");
  const card = page.getByRole("region", { name: "Microsoft Teams", exact: true });
  const guide = await card.getByRole("link", { name: "Setup guide" }).getAttribute("href");
  t.assert.ok(guide.endsWith("self-host-on-vercel.md#microsoft-teams"));
  const appId = randomUUID();
  const tenant = randomUUID();
  const web = await t.stack.startWeb("teams-configured", {
    MICROSOFT_APP_ID: appId, MICROSOFT_TENANT_ID: tenant, MICROSOFT_APP_PASSWORD: randomUUID(),
  });
  try {
    // Shorten just the first countdown. Both codes still come from the real admin route.
    let issued = 0;
    await page.route("**/channels/teams", async route => {
      if (route.request().method() !== "POST" || ++issued > 1) return route.continue();
      const response = await route.fetch();
      await route.fulfill({ response, json: { ...await response.json(), expiresAt: new Date(Date.now() + 2000).toISOString() } });
    });
    await page.goto(web.url + "/channels?connect=teams");
    const dialog = page.getByRole("dialog", { name: "Connect Microsoft Teams" });
    await dialog.getByRole("button", { name: "Copy code" }).waitFor();
    const first = await dialog.locator("code").innerText();
    t.assert.match(first, /^TEAMS(?:-[A-Z0-9]{4}){4}$/);
    const poll = page.waitForResponse(response => response.url().endsWith("/channels/teams") && response.request().method() === "GET");
    await poll;
    t.assert.equal(issued, 1, "polling does not replace the active code");
    await dialog.getByRole("button", { name: "Refresh code" }).click();
    t.assert.notEqual(await dialog.locator("code").innerText(), first);
    t.assert.equal(issued, 2);
    const link = await dialog.getByRole("link", { name: /Download app package/ }).getAttribute("href");
    t.assert.equal(link, `/api/orgs/${team.id}/channels/teams/manifest`);
    await t.screenshot(page, "teams-connect", { caption: "Admins download the Teams app and send a ten-minute code privately." });
    // Simulate the verified bot completing the binding while the admin has the console open.
    await t.query(`INSERT INTO teams_connection (id, "organizationId", "teamsTenantId", "tenantName", "serviceUrl", "botId")
      VALUES ($1, $2, $3, 'Sales North', 'https://smba.trafficmanager.net/emea/', $4)`, [randomUUID(), team.id, tenant, "28:" + appId]);
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await card.getByText("Connected to Sales North").waitFor();
    t.assert.equal(await dialog.count(), 0);
    const toggle = card.getByRole("switch", { name: "Allow external channels" });
    await toggle.click();
    await t.waitFor(async () => (await toggle.getAttribute("aria-checked")) === "false");
    await t.screenshot(page, "teams-admin", { caption: "The connected team can open chat. Admins also control account access and external channels." });
    const mobile = await t.page(member, { viewport: { width: 390, height: 844 } });
    await mobile.goto(web.url + "/channels?connect=teams");
    const shared = mobile.getByRole("region", { name: "Microsoft Teams", exact: true });
    const chat = await shared.getByRole("link", { name: "Open chat" }).getAttribute("href");
    t.assert.equal(chat, "https://teams.microsoft.com/l/chat/0/0?users=28:" + appId);
    t.assert.equal(await shared.getByRole("switch").count(), 0);
    t.assert.equal(await shared.getByRole("button").count(), 0);
    t.assert.equal(await mobile.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    await t.screenshot(mobile, "teams-member", { caption: "Members can open the chat on mobile without installation or management controls." });
    await card.getByRole("button", { name: "Disconnect" }).click();
    await t.screenshot(page, "teams-disconnect", { caption: "Disconnecting clears settings and pending reviews. The app stays installed in Teams." });
    await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
    await card.getByRole("button", { name: "Connect Microsoft Teams" }).waitFor();
    t.assert.deepEqual([...page.errors, ...mobile.errors], []);
    // Close both live reload sockets before stopping the isolated Next server.
    await Promise.all([page.close(), mobile.close()]);
  } finally {
    await web.stop();
  }
}, { timeout: 150_000 });
