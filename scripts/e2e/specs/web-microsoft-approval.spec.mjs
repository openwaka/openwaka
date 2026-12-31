// A Microsoft organization that lets only administrators approve apps: the member copies a link, the administrator approves once.
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

const app = { clientId: "e2e-microsoft-app", clientSecret: "e2e-microsoft-value" };
const stopped = "<title>Need admin approval</title><h1>Need admin approval</h1><p>Test page in place of Microsoft's.</p>";

test("web: a Microsoft administrator approves Setall from a link, then members connect", async (t) => {
  const admin = await t.user("Alex Chen");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Mia Silva");
  const start = async (page) => {
    await page.getByRole("button", { name: "Add account", exact: true }).click({ timeout: 120_000 });
    await page.getByRole("button", { name: "Continue", exact: true }).click();
  };
  const authorize = async (page) => {
    const opened = page.context().waitForEvent("page");
    await page.getByRole("dialog").getByRole("button", { name: /Connect OneDrive|Authorize|Continue/ }).last().click();
    return opened;
  };
  let approved = false;
  const microsoft = async (page) => page.context().route("https://oauth.example.test/**", (route) => approved
    ? route.fulfill({ status: 302, headers: { location: `${t.connector.origin}/oauth/${new URL(route.request().url()).pathname.slice(1)}` } })
    : route.fulfill({ contentType: "text/html", body: stopped }));

  // Without the deployment's own app there is no link, only what the administrator can do.
  const hosted = await t.page(member);
  await microsoft(hosted);
  await hosted.goto("/connector/one_drive");
  await start(hosted);
  t.assert.equal(await hosted.getByText("If Microsoft asks for administrator approval").count(), 0, "nothing before Microsoft was opened");
  const first = await authorize(hosted);
  await first.getByRole("heading", { name: "Need admin approval" }).waitFor();
  await first.close();
  await hosted.getByText("ask your organization's Microsoft administrator to connect their own account in Setall first").waitFor();
  t.assert.equal(await hosted.getByRole("button", { name: "Copy approval link" }).count(), 0);
  await t.screenshot(hosted, "hosted-client", { caption: "With the hosted sign-in app: after the Microsoft window closes, the dialog says what the administrator can do." });

  const web = await t.stack.startWeb("web-microsoft-approval", { WAKA_CONNECTOR_OAUTH_APPS: JSON.stringify({ one_drive: app }) });
  try {
    const page = await visitorPage(t, member);
    await microsoft(page);
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    await page.goto(web.url + "/connector/one_drive");
    await start(page);
    const popup = await authorize(page);
    await popup.getByRole("heading", { name: "Need admin approval" }).waitFor();
    await popup.close();
    const copy = page.getByRole("button", { name: "Copy approval link" });
    await copy.waitFor();
    await t.screenshot(page, "approval-link", { caption: "With the deployment's own app: the dialog offers the link for the Microsoft administrator." });
    await copy.click();
    await page.getByRole("button", { name: "Copied" }).waitFor();
    const link = new URL(await page.evaluate(() => navigator.clipboard.readText()));
    t.assert.equal(link.origin + link.pathname, "https://login.microsoftonline.com/organizations/v2.0/adminconsent");
    t.assert.equal(link.searchParams.get("client_id"), app.clientId);
    t.assert.equal(link.href.includes(app.clientSecret), false);
    const back = new URL(link.searchParams.get("redirect_uri"));
    t.assert.equal(back.pathname, "/api/connector-oauth/callback");

    // The administrator has no Waka account. Microsoft sends them back to the address in the link.
    const answer = (query) => `${web.url}${back.pathname}?${new URLSearchParams({ state: link.searchParams.get("state"), ...query })}`;
    const boss = await visitorPage(t);
    await boss.goto(answer({ error: "access_denied", error_description: "declined" }));
    await boss.getByRole("heading", { name: "Not approved yet" }).waitFor({ timeout: 60_000 });
    await t.screenshot(boss, "declined", { caption: "The administrator declined. Nothing changed in Setall." });
    await boss.goto(answer({ admin_consent: "True", tenant: "00000000-0000-0000-0000-000000000000" }));
    await boss.getByRole("heading", { name: "Approved", exact: true }).waitFor();
    t.assert.equal(new URL(boss.url()).pathname, "/connect/admin-approval");
    await t.screenshot(boss, "approved", { caption: "The administrator approved once for the whole organization. No Setall account is needed." });
    await boss.setViewportSize({ width: 390, height: 844 });
    await t.screenshot(boss, "approved-phone", { caption: "The same page on a phone." });
    t.assert.deepEqual(await t.query(`SELECT id FROM connection WHERE "organizationId" = $1 AND status = 'active'`, [team.id]), [], "the answer unlocks nothing by itself");

    approved = true;
    await authorize(page);
    await page.getByRole("link", { name: "Mia Silva's OneDrive", exact: true }).waitFor({ timeout: 45_000 });
    await t.screenshot(page, "member-connected", { caption: "After the approval, the member connects from the same dialog." });

    const events = await t.waitFor(() => {
      const found = t.posthog.events.filter((event) => event.event === "waka_admin_approval_interacted");
      return found.length >= 3 && found;
    });
    t.assert.deepEqual(events.map(({ properties }) => `${properties.surface}:${properties.action}`).sort(), ["console:link_copied", "result:approved", "result:declined"]);
    t.assert.equal(JSON.stringify(events).includes(app.clientId) || JSON.stringify(events).includes("adminconsent"), false);
    t.assert.deepEqual([...hosted.errors, ...page.errors, ...boss.errors], []);
  } finally {
    await web.stop();
  }
}, { timeout: 300_000 });
