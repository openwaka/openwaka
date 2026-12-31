import { copy } from "../copy.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { seedDocHtml, test } from "../harness.mjs";

const target = "/channels?install=slack";
const login = "/login?next=" + encodeURIComponent(target);

test("Slack Marketplace serves the install page and disclosures in every language", async (t) => {
  for (const [locale, prefix, add, accuracy, plan] of [
    ["en", "", "Add to Slack", "AI answers can be inaccurate", "a paid Slack plan"],
    ["zh", "/zh", "添加到 Slack", "AI 生成的回答可能有误", "Slack 付费套餐"],
    ["pt-BR", "/pt-br", "Adicionar ao Slack", "respostas geradas por IA podem conter erros", "um plano pago do Slack"],
    ["de", "/de", "Zu Slack hinzufügen", "KI-Antworten können Fehler enthalten", "kostenpflichtiger Slack-Tarif"],
  ]) {
    const viewport = locale === "zh" || locale === "de" ? { width: 390, height: 844 } : { width: 1280, height: 900 };
    const page = await t.page(null, { locale, viewport });
    const moved = await page.request.get(t.base + prefix + "/integrations/slack?ref=install", { maxRedirects: 0 });
    t.assert.equal(moved.status(), 308);
    t.assert.equal(new URL(moved.headers().location, t.base).href, t.base + prefix + "/slack?ref=install");
    const response = await page.goto(prefix + "/slack");
    t.assert.equal(response.status(), 200);
    const main = page.getByRole("main");
    await main.getByRole("heading", { level: 1, name: /Slack/ }).waitFor();
    t.assert.equal(await page.locator('link[rel="canonical"]').getAttribute("href"), t.base + prefix + "/slack");
    t.assert.equal(await page.locator('meta[property="og:image"]').getAttribute("content"), `${t.base}/og/${locale.toLowerCase()}/slack.jpg`);
    t.assert.equal(await main.getByRole("link", { name: add, exact: true }).getAttribute("href"), login);
    t.assert.equal(await main.locator('[aria-labelledby="slack-setup"] li').count(), 3);
    for (const text of [accuracy, plan]) t.assert.ok(await main.getByText(text).isVisible(), text);
    for (const path of ["/privacy", "/support", "/docs/channel-slack"]) {
      t.assert.ok(await main.locator(`a[href="${prefix}${path}"]`).isVisible(), path);
    }
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await t.screenshot(page, "slack-" + locale, { caption: `Slack setup, AI accuracy and plan requirements in ${locale}.` });
    t.assert.deepEqual(page.errors, []);
  }
}, { timeout: 120_000 });

test("Slack Marketplace installs without an account and signs the installer in", async (t) => {
  const email = t.uid("slack-direct-") + "@example.test";
  const installer = { email, name: "Dana Installer", confirmed: false };
  const colleague = { email: t.uid("slack-colleague-") + "@example.test", name: "Cleo Colleague" };
  const guest = { email: t.uid("slack-guest-") + "@example.test", name: "Gil Guest", guest: true };
  const fake = await startFakeSlack({
    teamId: "TDIRECT", workspaceName: "Northwind Traders", installer, members: { UCOLLEAGUE: colleague, UGUEST: guest },
  });
  let web;
  try {
    web = await t.stack.startWeb("slack-direct", fake.env);
    const page = await t.page(null);
    const add = page.getByRole("main").getByRole("link", { name: "Add to Slack", exact: true });
    const install = async () => {
      await page.goto(web.url + "/slack");
      t.assert.equal(await add.getAttribute("href"), "/api/slack/install");
      await add.click();
      await page.waitForURL(url => url.origin === fake.env.WAKA_E2E_SLACK_ORIGIN && url.pathname === "/oauth/v2/authorize");
    };
    const alert = (text) => page.getByRole("alert").filter({ hasText: text });

    await install();
    await page.getByRole("link", { name: "Cancel", exact: true }).click();
    await page.waitForURL(url => url.pathname === "/login");
    t.assert.deepEqual(fake.operations, []);

    // Slack has not confirmed the installer's email: no account, and the app leaves the workspace again.
    await install();
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await alert("Confirm your email in Slack, then try again.").waitFor();
    t.assert.deepEqual(fake.operations, ["/api/oauth.v2.access", "/api/users.info", "/api/apps.uninstall"]);
    t.assert.equal((await page.context().cookies()).some(({ name }) => name.includes("session_token")), false);
    await t.screenshot(page, "slack-email-required", { caption: "An installer whose email Slack has not confirmed is told what to do. Setall creates no account and removes the app from the workspace." });

    installer.confirmed = true;
    await install();
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    const notice = page.getByRole("status").filter({ hasText: "Next steps" });
    await notice.waitFor();
    await page.waitForURL(web.url + "/channels");
    await page.getByRole("region", { name: "Slack", exact: true }).getByText("Connected to Northwind Traders", { exact: true }).waitFor();
    const context = await (await page.request.get(web.url + "/api/me/context")).json();
    const session = await (await page.request.get(web.url + "/api/auth/get-session")).json();
    t.assert.deepEqual([session.user.email, session.user.emailVerified, session.session.activeOrganizationId], [email, true, context.orgId]);
    t.assert.deepEqual(context.organizations.map(({ name, role }) => [name, role]), [["Northwind Traders", "admin"]]);
    await t.screenshot(page, "slack-direct-connected", { caption: "One approval in Slack signs the installer in, creates a team named after the workspace and connects Slack." });

    // Someone else in the same workspace cannot take it over.
    installer.email = t.uid("slack-other-") + "@example.test";
    const other = await t.page(null);
    await other.goto(web.url + "/api/slack/install");
    await other.getByRole("link", { name: "Allow", exact: true }).click();
    await other.getByRole("alert").filter({ hasText: copy.en.loginSlackWorkspaceTaken }).waitFor();
    t.assert.equal((await other.context().cookies()).some(({ name }) => name.includes("session_token")), false);
    await t.screenshot(other, "slack-workspace-taken", { caption: "A second person installing into a workspace that already has a team is not signed in." });

    // A colleague opens a team-only Doc link from Slack: Continue with Slack is enough to read it.
    const doc = await seedDocHtml(t, context.orgId, session.user.id, "Launch plan", "<h1>Launch plan</h1><p>Ship on Friday.</p>");
    const openDoc = async (userId) => {
      const visitor = await t.page(null);
      await fake.openSignIn(visitor, userId);
      await visitor.goto(`${web.url}/p/${doc.id}`);
      await visitor.getByRole("link", { name: "Sign in", exact: true }).click();
      await visitor.getByRole("button", { name: "Continue with Slack", exact: true }).click();
      await visitor.getByRole("link", { name: "Allow", exact: true }).click();
      await visitor.waitForURL(`${web.url}/p/${doc.id}`);
      return visitor;
    };
    const teams = async (visitor) => (await (await visitor.request.get(web.url + "/api/me/context")).json()).organizations;
    const reader = await openDoc("UCOLLEAGUE");
    await reader.frameLocator('iframe[title="Launch plan"]').getByText("Ship on Friday.").waitFor();
    t.assert.deepEqual((await teams(reader)).map(({ name, role }) => [name, role]), [["Northwind Traders", "member"]]);
    const joined = await (await reader.request.get(web.url + "/api/auth/get-session")).json();
    t.assert.deepEqual([joined.user.email, joined.session.activeOrganizationId], [colleague.email, context.orgId]);
    await t.screenshot(reader, "slack-colleague-doc", { caption: "A colleague from the connected workspace opens a team-only Doc right after Continue with Slack, without an invitation." });
    const outsider = await openDoc("UGUEST");
    await outsider.getByRole("heading", { level: 1 }).waitFor();
    t.assert.ok(!(await teams(outsider)).some(({ id }) => id === context.orgId));
    await t.screenshot(outsider, "slack-guest-doc", { caption: "A Slack guest signs in the same way but does not join the team, so the Doc stays closed." });
    for (const tab of [page, other, reader, outsider]) {
      await tab.close();
      t.assert.deepEqual(tab.errors, []);
    }
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });

test("Slack Marketplace continues through sign-in, team selection and Slack consent", async (t) => {
  const fake = await startFakeSlack({ teamId: "TMARKETPLACE" });
  let web;
  try {
    web = await t.stack.startWeb("slack-marketplace", fake.env);
    const page = await t.page(null);
    const add = { name: "Add to Slack", exact: true };
    await page.goto(web.url + login);
    // Slack's own sign-in page is outside the stack: check the request, then return here.
    let signIn;
    await page.route("https://slack.com/openid/connect/authorize**", (route) => {
      signIn = new URL(route.request().url());
      return route.fulfill({ contentType: "text/html", body: "<title>Slack</title>" });
    });
    const slackButton = page.getByRole("button", { name: "Continue with Slack", exact: true });
    await slackButton.waitFor();
    await t.screenshot(page, "slack-sign-in", { caption: "The sign-in page offers Continue with Slack when the deployment has a Slack app." });
    await slackButton.click();
    await page.waitForURL("https://slack.com/openid/connect/authorize**");
    t.assert.equal(signIn.searchParams.get("client_id"), fake.env.SLACK_CLIENT_ID);
    t.assert.equal(signIn.searchParams.get("redirect_uri"), web.url + "/api/auth/callback/slack");
    t.assert.deepEqual(signIn.searchParams.get("scope").split(" ").sort(), ["email", "openid", "profile"]);
    await page.goto(web.url + login);
    const email = t.uid("slack-") + "@example.test";
    const after = t.mailCursor();
    await page.getByLabel("Work email").fill(email);
    await page.getByRole("button", { name: "Continue with email", exact: true }).click();
    await page.getByLabel("Code").fill(await t.latestSignInCode(email, { after }));
    await page.getByLabel("Team name").fill("Launch team");
    await page.getByRole("button", { name: "Create and continue" }).click();
    await page.waitForURL(web.url + target);
    const card = page.getByRole("region", { name: "Slack", exact: true });
    await card.getByRole("link", add).click();
    await page.waitForURL(url => url.origin === fake.env.WAKA_E2E_SLACK_ORIGIN && url.pathname === "/oauth/v2/authorize");
    const cookie = (await page.context().cookies()).find(({ name }) => name === "waka_slack_oauth");
    t.assert.ok(cookie?.httpOnly);
    t.assert.equal(cookie.sameSite, "Lax");
    t.assert.equal(cookie.path, "/api/slack/oauth/callback");
    const invalid = await page.request.get(web.url + "/api/slack/oauth/callback?state=wrong&code=wrong", { maxRedirects: 0 });
    t.assert.equal(invalid.headers().location, web.url + "/channels?slack=invalid_state");
    t.assert.deepEqual(fake.operations, []);
    await page.goto(web.url + login);
    await card.getByRole("link", add).click();
    await page.getByRole("link", { name: "Allow", exact: true }).click();
    await page.getByRole("button", { name: "Skip for now" }).click();
    const notice = page.getByRole("status").filter({ hasText: "Next steps" });
    await notice.waitFor();
    await page.waitForURL(web.url + "/channels");
    t.assert.equal(await notice.getByRole("listitem").count(), 4);
    t.assert.equal(await notice.getByRole("link").getAttribute("href"), "/connector");
    await card.getByText("Connected to E2E Slack", { exact: true }).waitFor();
    await t.screenshot(page, "slack-next-steps", { caption: "The admin returns from Slack with four next steps and a link to Integrations." });
    await notice.getByRole("button", { name: "Close" }).click();
    await notice.waitFor({ state: "hidden" });
    await page.goto(web.url + login);
    await card.getByRole("link", { name: "Reconnect Slack" }).waitFor();

    const admin = await t.user("Workspace admin");
    const team = await t.team(admin, "Design team");
    const member = await t.member(admin, team);
    const visitor = await t.page(member);
    await visitor.goto(web.url + login);
    await visitor.getByText(copy.en.slackAskAdmin.replace("{admin}", "a team admin (Workspace admin)"), { exact: true }).waitFor();
    t.assert.equal(await visitor.getByRole("link", add).count(), 0);
    await t.team(admin, "Product team");
    const picker = await t.page(admin);
    await picker.goto(web.url + login);
    await picker.getByRole("button", { name: /Design team/ }).waitFor();
    await t.screenshot(picker, "slack-picker", { caption: "A visitor with multiple teams chooses which team will connect to Slack." });
    await picker.getByRole("button", { name: /Design team/ }).click();
    await picker.waitForURL(web.url + target);
    const install = picker.getByRole("link", add);
    t.assert.equal(await install.getAttribute("href"), `/api/orgs/${team.id}/channels/slack/install`);
    await t.screenshot(picker, "slack-team", { caption: "Selecting a Setall team brings its Slack install action to the top of Chat apps." });
    // Close the dev server's live-reload sockets before stopping this test's private web process.
    for (const tab of [page, visitor, picker]) {
      await tab.close();
      t.assert.deepEqual(tab.errors, []);
    }
  } finally {
    await web?.stop();
    await fake.close();
  }
}, { timeout: 240_000 });
