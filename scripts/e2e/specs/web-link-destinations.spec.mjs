// A link from an email or a chat opens the right page in the right team, and signing in, switching accounts or creating a
// team leads back to what the person was doing.
import { createCipheriv, createHash, randomBytes, randomUUID } from "node:crypto";
import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844 };
const link = (root, name) => root.getByRole("link", { name, exact: true });
const button = (root, name) => root.getByRole("button", { name, exact: true });

/** The same page at desktop and phone width. */
async function shots(t, page, name, caption) {
  for (const [size, viewport] of [["phone", PHONE], ["desktop", DESKTOP]]) {
    await page.setViewportSize(viewport);
    await page.evaluate(() => document.fonts.ready.then(() => true));
    // An open popover moves a moment after the window changes.
    await t.waitFor(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), { message: `${name} to fit ${size}`, timeout: 10_000 });
    await t.screenshot(page, `${name}-${size}`, { caption, fullPage: false });
  }
}

/** The link a chat gives one member to sign in to an account again (lib/connect-link.ts). */
async function connectPath(t, team, user, connectionId) {
  const [member] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, user.userId]);
  const { CHANNEL_SECRET_KEY, BETTER_AUTH_SECRET } = t.stack.env;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(CHANNEL_SECRET_KEY || BETTER_AUTH_SECRET).digest(), iv);
  const text = Buffer.concat([cipher.update(JSON.stringify({
    p: "connect-link", orgId: team.id, userId: user.userId, memberId: member.id, service: "gmail", scope: "team", connectionId,
    callbackUrl: `${t.base}/eve/connections/${randomUUID()}`, expiresAt: Date.now() + 3_600_000,
  }), "utf8"), cipher.final()]);
  return "/connect/" + Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64url");
}

test("link destinations: a link names its team, and switching teams leaves a page the other team does not have", async t => {
  const mia = await t.user("Mia Berg");
  const north = await t.team(mia, "North");
  await t.team(mia, "South");
  const taskId = randomUUID();
  await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId",title,instruction,kind,"minuteOfDay",weekdays,"timeZone",visibility,"updatedAt")
    VALUES ($1,$2,$3,'Weekly stock count','Count the stock','weekly',540,ARRAY[1],'UTC','org',now())`, [taskId, north.id, mia.userId]);
  const path = `/reminders/${taskId}?org=${north.id}`;
  const current = (page, name) => page.getByRole("button", { name: "Switch team" }).filter({ hasText: name }).waitFor({ timeout: 60_000 });

  // South was open. The link opens North, and the task in it.
  const page = await t.page(mia, { viewport: DESKTOP });
  await page.goto(path);
  await current(page, "North");
  await page.getByText("Weekly stock count").filter({ visible: true }).first().waitFor();
  await page.waitForURL(url => !url.searchParams.has("org"));

  // Someone from another team stays in their own and sees nothing of it.
  const noah = await t.user("Noah Lind");
  await t.team(noah, "Elsewhere");
  const outsider = await t.page(noah, { viewport: DESKTOP });
  await outsider.goto(path);
  await current(outsider, "Elsewhere");
  await outsider.waitForLoadState("networkidle");
  t.assert.equal(await outsider.getByText("Weekly stock count").count(), 0);

  await page.getByRole("button", { name: "Switch team" }).click();
  await page.getByRole("menuitem", { name: /South/ }).click();
  await page.waitForURL(url => url.pathname === "/reminders");
  await current(page, "South");
  await page.getByText("No automations yet").waitFor();
  await shots(t, page, "switched-team", "Switching teams on the page of one automation opens the other team's list.");
  t.assert.deepEqual([...page.errors, ...outsider.errors], []);
}, { timeout: 180_000 });

test("link destinations: a chat sign-in link offers the right account, or says to ask an admin", async t => {
  const ada = await t.user("Ada Admin");
  const team = await t.team(ada, "Bakery");
  const omar = await t.member(ada, team, "Omar Member");
  // One account connected by each of them. Only an admin can sign in again to an account someone else connected.
  const connections = {};
  for (const [name, user] of [["Orders", omar], ["Invoices", ada]]) {
    const id = connections[name] = randomUUID();
    await t.query(`INSERT INTO connection (id, "organizationId", provider, "accountLabel", status, "connectedByUserId", "connectedAccountId",
        "remoteProjectId", "providerConfigId", "remoteUserId", "updatedAt")
      VALUES ($1, $2, 'gmail', $3, 'expired', $4, $5, 'proj-e2e', 'pc_gmail', $2, now())`, [id, team.id, name, user.userId, "ca_" + id]);
  }

  const page = await t.page(omar, { viewport: DESKTOP });
  const forAda = await connectPath(t, team, ada, connections.Orders);
  await page.goto(forAda);
  await page.getByText("This link is for Ada Admin, but you are signed in to another account.").waitFor();
  t.assert.equal(await link(page, "Sign in as an admin").count(), 0, "signing in while signed in only leads back here");
  await shots(t, page, "connect-other-account", "The link is for someone else. The page offers to switch accounts.");
  await button(page, "Sign in with another account").click();
  await page.waitForURL(url => url.pathname === "/login" && url.searchParams.get("next") === forAda);
  await t.signInInBrowser(page, ada.email, page.url());
  await page.waitForURL(url => url.pathname === forAda);
  await page.getByText("Orders").first().waitFor();
  t.assert.equal(await page.getByText("signed in to another account").count(), 0);

  const member = await t.page(omar, { viewport: DESKTOP });
  await member.goto(await connectPath(t, team, omar, connections.Invoices));
  await member.getByText("An admin can connect or reconnect Gmail in Setall.").waitFor();
  t.assert.equal(await link(member, "Sign in as an admin").count(), 0);
  t.assert.equal(await button(member, "Sign in with another account").count(), 0);
  await shots(t, member, "connect-ask-admin", "The person the link is for is no admin. No sign-in would help, so the page says whom to ask.");
  t.assert.deepEqual([...page.errors, ...member.errors], []);
}, { timeout: 180_000 });

test("link destinations: an invitation that no longer works still offers sign-in", async t => {
  const user = await t.user("Vera Visitor");
  await t.team(user, "Studio");
  const page = await t.page(null, { viewport: DESKTOP });
  for (const [name, path] of [["join", "/join/" + "x".repeat(43)], ["invite", "/invite/" + randomUUID()]]) {
    await page.goto(path);
    const signIn = link(page, "Sign in");
    await signIn.waitFor();
    t.assert.equal(await signIn.getAttribute("href"), "/login?next=" + encodeURIComponent(path));
    await shots(t, page, name + "-gone", "Someone signed out can sign in from an invitation that no longer works.");
  }
  await page.getByText("ask an admin to invite you again").waitFor();
  await t.signInInBrowser(page, user.email, await link(page, "Sign in").getAttribute("href"));
  await page.waitForURL(url => url.pathname.startsWith("/invite/"));
  await button(page, "Continue").waitFor();
  t.assert.deepEqual(page.errors, []);
}, { timeout: 180_000 });

test("link destinations: team creation, Slack and its skills keep the person's place", async t => {
  const colleague = { email: t.uid("slack-") + "@example.test", name: "Kim Colleague" };
  const fake = await startFakeSlack({ teamId: "TLINKS", workspaceName: "Northwind", members: { UKIM: colleague } });
  let web;
  try {
    web = await t.stack.startWeb("link-destinations", fake.env);
    const nina = await t.user("Nina New");
    const page = await t.page(nina, { viewport: DESKTOP });
    await page.goto(web.url + "/reminders?view=calendar");
    await page.waitForURL(url => url.pathname === "/onboarding/org" && url.searchParams.get("next") === "/reminders?view=calendar");
    await page.getByLabel("Team name").fill("Northwind");
    await shots(t, page, "create-team", "Someone without a team opened a page. Creating the team remembers it.");
    await button(page, "Create and continue").click();
    await page.waitForURL(web.url + "/setup");

    // Cancelling in Slack leads back to setup, which says so.
    await link(page, "Add to Slack").click();
    await link(page, "Cancel").click();
    await page.waitForURL(web.url + "/setup");
    const notice = page.getByRole("alert").filter({ hasText: "You cancelled in Slack" });
    await notice.waitFor();
    await link(notice, "Retry").waitFor();
    t.assert.match(await link(notice, "Retry").getAttribute("href"), /\/slack\/install\?from=setup$/);
    t.assert.equal(await link(notice, "Use Web chat for now").count(), 0);
    await link(page, "Add to Slack").waitFor();
    await shots(t, page, "setup-slack-cancelled", "After cancelling in Slack the admin is back on the setup page and can try again.");
    await link(notice, "Retry").click();
    await link(page, "Allow").click();
    await button(page, "Skip for now").click();
    await page.waitForURL(web.url + "/setup");
    await button(page, "Finish setup").click();
    await page.waitForURL(web.url + "/reminders?view=calendar");

    // A setup link opens as soon as the team exists.
    const teams = await t.page(await t.user("Theo Teams"), { viewport: DESKTOP });
    await teams.goto(web.url + "/setup?app=teams");
    await teams.getByLabel("Team name").fill("Fabrikam");
    await button(teams, "Create and continue").click();
    await teams.waitForURL(web.url + "/setup?app=teams");

    // A Slack link cannot carry a message, so the person gets the text to paste.
    await page.addInitScript(() => {
      navigator.clipboard.writeText = async text => { window.name = text; };
    });
    await page.context().route("https://slack.com/**", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Slack</title>" }));
    await page.goto(web.url + "/skills");
    for (const [name, open] of [["skill-card", async () => {}], ["skill-detail", () => page.goto(web.url + "/skills/influencer-outreach?source=managed")]]) {
      await open();
      await button(page, "Use in Slack").first().click();
      const dialog = page.getByRole("dialog", { name: "Use in Slack" });
      const text = await dialog.getByText(/^@Setall \//).innerText();
      await dialog.getByText("Paste it in your direct message with Setall, then send it.").waitFor();
      await shots(t, page, name + "-slack", "Using a skill in Slack shows the message, copies it and opens the direct message.");
      if (name === "skill-card") {
        // Safari can block the tab. The dialog then stays, with a link that opens Slack.
        await page.evaluate(() => { window.realOpen = window.open; window.open = () => null; });
        await button(dialog, "Copy and open Slack").click();
        t.assert.equal(await link(dialog, "Open Slack").getAttribute("href"), "https://slack.com/app_redirect?app=AE2E&team=TLINKS");
        await page.evaluate(() => { window.open = window.realOpen; });
      }
      const slack = page.waitForEvent("popup");
      await button(dialog, "Copy and open Slack").click();
      t.assert.match((await slack).url(), /^https:\/\/slack\.com\/app_redirect\?app=AE2E&team=TLINKS$/);
      t.assert.equal(await page.evaluate(() => window.name), text);
      await dialog.waitFor({ state: "hidden" });
    }

    // Kim has a team already. Signing in with Slack joins and opens the connected one, so there is nothing to pick.
    const kim = await t.signIn(colleague.email, { name: colleague.name });
    await t.team(kim, "Kim's own");
    const visitor = await t.page(null, { viewport: DESKTOP });
    await fake.openSignIn(visitor, "UKIM");
    await visitor.goto(web.url + "/login");
    await button(visitor, "Continue with Slack").click();
    await link(visitor, "Allow").click();
    await visitor.waitForURL(web.url + "/chat");
    await visitor.getByRole("button", { name: "Switch team" }).filter({ hasText: "Northwind" }).waitFor();
    await visitor.getByRole("textbox", { name: "Message Setall" }).waitFor();
    await shots(t, visitor, "slack-sign-in", "Signing in with Slack opens the connected team without a team picker.");
    for (const tab of [page, teams, visitor]) t.assert.deepEqual(tab.errors, []);
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 420_000 });

// An example prompt clicked on the public site is still there after signing in.
test("link destinations: an example clicked before signing in fills the chat afterwards", async t => {
  const owner = await t.user("Prompt visitor");
  await t.team(owner, "Prompt team");
  const page = await t.page(null, { viewport: { width: 1280, height: 900 } });
  await page.goto("/");
  const example = page.locator('a[href*="prompt"]').first();
  await example.scrollIntoViewIfNeeded();
  const href = await example.getAttribute("href");
  const prompt = new URL(new URL(href, t.base).searchParams.get("next"), t.base).searchParams.get("prompt");
  t.assert.match(prompt, /\s/);
  await example.click();
  const sentAt = t.mailCursor();
  await page.getByLabel("Work email").fill(owner.email);
  await page.getByRole("button", { name: "Continue with email" }).click();
  const code = page.getByLabel("Code from your email");
  await code.waitFor({ timeout: 60_000 });
  await code.fill(await t.latestSignInCode(owner.email, { after: sentAt }));
  await page.waitForURL(url => url.pathname === "/chat", { timeout: 90_000 });
  const box = page.getByRole("textbox").first();
  await box.waitFor({ timeout: 60_000 });
  await t.waitFor(async () => ((await box.inputValue().catch(() => box.innerText())) || "").includes(prompt.slice(0, 40)), { message: "prompt in the composer", timeout: 30_000 });
  await t.screenshot(page, "prompt-after-sign-in", { caption: "The example prompt fills the chat after sign-in." });
}, { timeout: 240_000 });
