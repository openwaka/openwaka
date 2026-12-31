import { randomUUID } from "node:crypto";
import { test } from "../harness.mjs";

test("Teams setup shows the connection, restricts package access and disconnects", async t => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Alex Chen");
  const path = `/api/orgs/${team.id}/channels/teams`;
  const origin = "https://localhost";
  const graphAppId = randomUUID();
  const consentPath = "/api/teams/files/consent";
  const web = await t.stack.startWeb("teams-install", {
    BETTER_AUTH_URL: origin, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    WAKA_FLAG_TEAMS_CHANNEL: team.id, WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS: team.id,
    TEAMS_GRAPH_APP_ID: graphAppId, TEAMS_GRAPH_CERTIFICATE: "local-test-certificate",
    TEAMS_GRAPH_PRIVATE_KEY: "local-test-private-key",
  });
  const pages = [];
  try {
    // Compile the routes first: a cold compile can outlast the waits below.
    for (const route of ["/login", "/channels", "/channels/teams", "/api/auth/get-session", path, `${path}/manifest`, `/api/orgs/${team.id}/channels`]) {
      await (await fetch(web.url + route, { redirect: "manual" })).arrayBuffer();
    }
    // This local server models an HTTPS deployment behind a TLS terminator.
    const signedIn = async (user, locale, width) => {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
      const page = await t.page(user, { locale, viewport: { width, height: 880 } });
      pages.push(page);
      // Better Auth checks the public origin when persisting the browser time zone.
      await page.route("**/api/auth/update-user", async route => {
        const response = await route.fetch({ headers: { ...route.request().headers(), origin } });
        await route.fulfill({ response });
      });
      for (const pair of user.cookies) {
        const index = pair.indexOf("=");
        await page.context().addCookies([{
          name: "__Secure-" + pair.slice(0, index), value: pair.slice(index + 1), secure: true,
          domain: "localhost", path: "/",
        }]);
      }
      return page;
    };
    const card = page => page.getByRole("region", { name: "Microsoft Teams", exact: true });
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["en", admin.userId]);
    const disabled = await t.page(admin);
    await disabled.goto("/channels?teams=invalid_state");
    await disabled.waitForURL(t.base + "/channels");
    await disabled.getByRole("region", { name: "Slack", exact: true }).waitFor();
    await disabled.getByText(/Microsoft sign-in could not be verified/).waitFor();
    t.assert.equal(await card(disabled).count(), 0);
    await t.screenshot(disabled, "teams-error", { caption: "The sign-in error stays visible even when setup is disabled." });
    const page = await signedIn(admin, "en", 1280);
    // The sections of the page Manage opens.
    const connection = page.getByRole("region", { name: "Connection", exact: true }), access = page.getByRole("region", { name: "Access", exact: true });
    await page.goto(web.url + "/channels");
    await card(page).getByRole("button", { name: "Connect", exact: true }).waitFor({ timeout: 60_000 });
    await page.getByText(/sign in as a Microsoft Teams Administrator or Global Administrator/).waitFor();
    await page.getByText("WhatsApp", { exact: true }).first().waitFor();
    await t.screenshot(page, "teams-start", { caption: "A team admin sees the sign-in requirement before connecting." });
    const start = await page.request.post(web.url + path + "/install", { headers: { origin }, maxRedirects: 0 });
    t.assert.equal(start.status(), 303);
    t.assert.equal(new URL(start.headers().location).hostname, "login.microsoftonline.com");
    const tenant = randomUUID();
    const connectionId = randomUUID();
    await t.query('INSERT INTO teams_connection (id,"organizationId","teamsTenantId","createdById") VALUES ($1,$2,$3,$4)',
      [connectionId, team.id, tenant, admin.userId]);
    await page.reload();
    await card(page).getByText("· Not installed in Teams yet", { exact: true }).waitFor();
    t.assert.match(await card(page).getByRole("link", { name: "Open chat", exact: true }).getAttribute("href"), /^https:\/\/teams\.microsoft\.com\//);
    t.assert.equal((await card(page).innerText()).includes(tenant), false, "details are behind Manage");
    await t.screenshot(page, "teams-row", { caption: "The connected row has Open chat and Manage, and says the app is not installed yet." });
    await card(page).getByRole("link", { name: "Manage", exact: true }).click();
    await page.waitForURL(web.url + "/channels/teams");
    await connection.getByText(tenant, { exact: false }).waitFor();
    await connection.getByText(/· by Morgan Lee$/).waitFor();
    await connection.getByText(/Teams asks for consent to new messages there/).waitFor();
    await connection.getByRole("link", { name: "Download package (ZIP)" }).waitFor();
    t.assert.ok(await page.getByText(/AI.*Check important information.*report.*@/).isVisible());
    const zip = await page.request.get(web.url + path + "/manifest");
    t.assert.equal(zip.status(), 200);
    t.assert.equal((await zip.body()).subarray(0, 2).toString(), "PK");
    await t.screenshot(page, "teams-connected", { caption: "The settings page shows the organization ID, who connected it and the three steps to install the app." });
    // Other settings can still show "Saved" when this switch finishes saving.
    const rows = access.locator(":scope > div > div");
    const joinRow = rows.filter({ has: page.getByRole("switch", { name: "Let people join Setall from Teams" }) });
    const autoJoin = joinRow.getByRole("switch");
    const onHint = access.getByText(/when they first use Setall in Teams/);
    const offHint = access.getByText(/Only existing members of this Setall team/);
    await onHint.waitFor();
    t.assert.equal(await autoJoin.isChecked(), true);
    await page.route("**" + path, route => route.abort("failed"), { times: 1 });
    await autoJoin.click();
    await joinRow.getByRole("alert").filter({ hasText: "Not saved." }).waitFor();
    await onHint.waitFor();
    t.assert.equal(await autoJoin.isChecked(), true);
    await t.screenshot(page, "teams-auto-join-error", { fullPage: false, caption: "A failed save leaves automatic joining on and shows an error." });
    await page.route("**" + path, async route => {
      if (route.request().method() !== "PATCH") return route.continue();
      const response = await route.fetch({ headers: { ...route.request().headers(), origin } });
      await route.fulfill({ response });
    });
    async function setAutoJoin(allowed) {
      const saved = page.waitForResponse(res => res.url() === web.url + path && res.request().method() === "PATCH");
      await autoJoin.click();
      t.assert.equal((await saved).status(), 200);
      await (allowed ? onHint : offHint).waitFor();
      await joinRow.getByRole("status").filter({ hasText: "Saved" }).waitFor();
      t.assert.equal(await autoJoin.isChecked(), allowed);
      const state = await page.request.get(web.url + path);
      t.assert.equal((await state.json()).allowAutoJoin, allowed);
    }
    await setAutoJoin(false);
    await page.reload();
    await offHint.waitFor();
    t.assert.equal(await autoJoin.isChecked(), false);
    await t.screenshot(page, "teams-existing-members-only", { locator: access, caption: "After reload, the connection still allows only existing Setall team members." });
    const external = access.getByRole("switch", { name: "Allow connected apps in external Teams chats" });
    t.assert.equal(await external.isChecked(), false);
    const opened = page.waitForResponse(res => res.url() === web.url + path && res.request().method() === "PATCH");
    await external.click();
    t.assert.equal((await opened).status(), 200);
    await page.reload();
    await external.waitFor();
    t.assert.equal(await external.isChecked(), true);
    // The other setting is saved on its own.
    t.assert.equal(await autoJoin.isChecked(), false);
    await t.screenshot(page, "teams-external-connections", { locator: access, caption: "An admin opened connected apps for external Teams conversations; the choice survives a reload." });
    const consentButton = access.getByRole("button", { name: "Review Microsoft permission" });
    await consentButton.waitFor();
    await access.getByText(/all files in your Microsoft 365 tenant/).waitFor();
    await access.getByText(/web upload link/).waitFor();
    await t.screenshot(page, "teams-files-off", { locator: access, caption: "Before consent, the administrator sees the tenant-wide permission and the web upload alternative." });
    // Inspect the real consent redirect locally. The simulated refusal returns to the same page.
    let consentRedirect;
    await page.route("**" + consentPath, async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), origin }, maxRedirects: 0 });
      consentRedirect = response.headers().location;
      await route.fulfill({ status: 303, headers: { location: web.url + "/channels/teams?teams=files_denied" } });
    }, { times: 1 });
    await consentButton.click();
    await page.getByRole("alert").filter({ hasText: "Microsoft file permission was declined." }).waitFor();
    await page.waitForURL(web.url + "/channels/teams");
    const consentUrl = new URL(consentRedirect);
    t.assert.equal(consentUrl.hostname, "login.microsoftonline.com");
    t.assert.ok(consentUrl.pathname.includes(tenant));
    t.assert.equal(consentUrl.searchParams.get("client_id"), graphAppId);
    await consentButton.waitFor();
    await t.query('UPDATE teams_connection SET "graphFilesAppId" = $1 WHERE "organizationId" = $2', [graphAppId, team.id]);
    await page.goto(web.url + "/channels/teams?teams=files_enabled");
    const filesRow = rows.filter({ has: page.getByRole("button", { name: "Turn off in Setall" }) });
    const disableReading = filesRow.getByRole("button", { name: "Turn off in Setall" });
    await disableReading.waitFor();
    await access.getByText(/remove the grant in Microsoft Entra/).waitFor();
    await t.screenshot(page, "teams-files-on", { locator: access, caption: "With a seeded grant, the administrator can stop direct reading in Setall and see where to revoke Microsoft's permission." });
    await page.route("**" + consentPath, route => route.abort("failed"), { times: 1 });
    await disableReading.click();
    await filesRow.getByRole("alert").filter({ hasText: "Not saved." }).waitFor();
    await disableReading.waitFor();
    await page.route("**" + consentPath, async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), origin } });
      await route.fulfill({ response });
    }, { times: 1 });
    await disableReading.click();
    await consentButton.waitFor();
    t.assert.equal((await t.query('SELECT "graphFilesAppId" FROM teams_connection WHERE "organizationId" = $1', [team.id]))[0].graphFilesAppId, null);
    for (const [locale, download, autoJoinLabel] of [
      ["zh", "下载安装包（ZIP）", "允许通过 Teams 加入 Setall"],
      ["pt-BR", "Baixar pacote (ZIP)", "Permitir a entrada na Setall pelo Teams"],
      ["de", "Paket herunterladen (ZIP)", "Beitritt zu Setall über Teams erlauben"],
    ]) {
      const mobile = await signedIn(admin, locale, 390);
      await mobile.goto(web.url + "/channels/teams");
      await mobile.getByRole("link", { name: download }).waitFor({ timeout: 10000 });
      t.assert.ok(await mobile.getByText(/(?:AI|KI|IA).*@/).isVisible());
      await mobile.getByText(/Files\.Read\.All/).waitFor();
      t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      t.assert.equal(await mobile.getByRole("switch", { name: autoJoinLabel }).isChecked(), false);
      await t.screenshot(mobile, "teams-mobile-" + locale, { caption: "The settings page at 390 px (" + locale + "): connection, download and existing-member access." });
    }
    await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', ["en", admin.userId]);
    const viewer = await signedIn(member, "en", 1280);
    await viewer.goto(web.url + "/channels");
    await card(viewer).getByText("Connected", { exact: true }).waitFor();
    await card(viewer).getByRole("link", { name: "Open chat", exact: true }).waitFor();
    t.assert.equal(await card(viewer).getByRole("link").count(), 1);
    t.assert.ok(await viewer.getByText(/AI.*Check important information.*report.*@/).isVisible());
    t.assert.equal(await card(viewer).getByRole("button").count(), 0);
    t.assert.equal((await card(viewer).innerText()).includes(tenant), false);
    t.assert.equal((await viewer.request.get(web.url + path + "/manifest")).status(), 403);
    t.assert.equal(await card(viewer).getByRole("switch").count(), 0);
    const forbidden = await viewer.request.patch(web.url + path, {
      headers: { origin }, data: { connectionId, allowAutoJoin: true },
    });
    t.assert.equal(forbidden.status(), 403);
    t.assert.equal((await (await page.request.get(web.url + path)).json()).allowAutoJoin, false);
    await t.screenshot(viewer, "teams-member", { caption: "Members get Open chat and the AI notice, without Manage or installation details." });
    for (const [locale, open] of [["zh", "打开聊天"], ["pt-BR", "Abrir conversa"], ["de", "Chat öffnen"]]) {
      const mobile = await signedIn(member, locale, 390);
      await mobile.goto(web.url + "/channels");
      await card(mobile).getByRole("link", { name: open, exact: true }).waitFor();
      t.assert.ok(await mobile.getByText(/(?:AI|KI|IA).*@/).isVisible());
      await mobile.getByText("WhatsApp", { exact: true }).first().waitFor();
      t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await t.screenshot(mobile, "teams-member-" + locale, { caption: "The member's Chat apps page at 390 px (" + locale + ")." });
    }
    await setAutoJoin(true);
    await t.screenshot(page, "teams-auto-join-restored", { locator: access, caption: "The administrator can allow eligible Microsoft organization members to join again." });
    await connection.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("alertdialog").waitFor();
    await t.screenshot(page, "teams-confirm", { caption: "Disconnect warns that uninstalling the Teams app is a separate step." });
    await page.getByRole("alertdialog").getByRole("button", { name: "Disconnect" }).click();
    await page.waitForURL(web.url + "/channels");
    await card(page).getByRole("button", { name: "Connect", exact: true }).waitFor();
    t.assert.equal((await t.query('SELECT id FROM teams_connection WHERE "organizationId" = $1', [team.id])).length, 0);
  } finally {
    await Promise.all(pages.map(page => page.close()));
    await web.stop();
  }
}, { timeout: 360_000 }); // Two web servers compile their routes in this test.
