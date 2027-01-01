// A new team connects its Microsoft organization on the setup page, installs the app and gets a welcome in Teams.
// Signed Bot Connector events reach a real local Eve service. Microsoft endpoints stay on loopback.
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test, waitFor } from "../harness.mjs";

const origin = "https://localhost";
const serviceUrl = "https://smba.trafficmanager.net/emea/";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

test("Teams onboarding: connect, install, see it confirmed and get the first message", async t => {
  const admin = await t.user("Morgan Lee");
  const tenant = randomUUID(), appId = randomUUID(), storeId = randomUUID();
  const bot = { id: "28:" + appId, name: "Setall" };
  const from = { id: "sender", aadObjectId: randomUUID(), name: "Morgan Lee" };
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const posts = [];
  const fake = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const json = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    if (req.url === "/v1/.well-known/openidconfiguration") return json({ jwks_uri: "https://login.botframework.com/keys" });
    if (req.url === "/keys") return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "fixture" }] });
    if (req.url === "/botframework.com/oauth2/v2.0/token") return json({ access_token: "local-token", expires_in: 3600 });
    if (req.method === "GET" && req.url.endsWith("/members/sender")) return json({ ...from, tenantId: tenant, userRole: "user" });
    if (req.method === "POST" && req.url.endsWith("/activities")) {
      posts.push({ path: req.url, text: JSON.parse(Buffer.concat(chunks)).text });
      return json({ id: randomUUID() });
    }
    return json({}, 404);
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  const connector = "http://127.0.0.1:" + fake.address().port;
  const pages = [];
  let web, store;
  try {
    const { PORT, WAKA_NEXT_DIST_DIR, ...local } = t.stack.env;
    const settings = {
      ...local, BETTER_AUTH_URL: origin, TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: randomUUID(),
      WAKA_FLAG_TEAMS_CHANNEL: "1", WAKA_E2E_TEAMS_ORIGIN: connector,
    };
    web = await t.stack.startWeb("teams-onboarding", settings, { cleanEnv: true });
    const send = async (type, fields = {}) => {
      const now = Math.floor(Date.now() / 1000);
      const input = encode({ typ: "JWT", alg: "RS256", kid: "fixture" }) + "." +
        encode({ iss: "https://api.botframework.com", aud: appId, serviceurl: serviceUrl, iat: now, exp: now + 300 });
      const token = input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
      const response = await fetch(web.url + "/eve/v1/teams", {
        method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
        body: JSON.stringify({ id: randomUUID(), timestamp: new Date().toISOString(), type, channelId: "msteams", serviceUrl, from, recipient: bot,
          conversation: { id: "direct", conversationType: "personal", tenantId: tenant }, channelData: { tenant: { id: tenant } }, ...fields }),
      });
      await response.text();
      t.assert.equal(response.status, 200);
    };
    // This local server models an HTTPS deployment behind a TLS terminator.
    const signedIn = async (url, locale, width) => {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, admin.userId]);
      const page = await t.page(admin, { locale, viewport: { width, height: 900 } });
      pages.push(page);
      page.setDefaultNavigationTimeout(90_000);
      await page.route(url + "/api/auth/**", async route => {
        if (route.request().method() === "GET") return route.continue();
        const response = await route.fetch({ headers: { ...route.request().headers(), origin }, timeout: 90_000 });
        await route.fulfill({ response });
      });
      for (const pair of admin.cookies) {
        const index = pair.indexOf("=");
        await page.context().addCookies([{
          name: "__Secure-" + pair.slice(0, index), value: pair.slice(index + 1), secure: true, domain: "localhost", path: "/",
        }]);
      }
      return page;
    };
    const stepIn = (page, name) => page.getByRole("listitem").filter({ has: page.getByRole("heading", { name, exact: true }) });

    // Someone installed the app before their organization was connected. Each message gets an answer, a retry gets none.
    const install = { id: "unlinked-install", action: "add", locale: "en-US" };
    await send("installationUpdate", install);
    await waitFor(() => posts.length === 1, { timeout: 60_000, message: "the unlinked organization welcome" });
    await send("installationUpdate", install);
    for (const [index, text] of ["Hi", "help"].entries()) {
      await send("message", { text, locale: "en-US" });
      await waitFor(() => posts.length === index + 2, { timeout: 30_000, message: "the answer to " + text });
    }
    t.assert.match(posts[0].text, /^Hi, I’m Setall, your AI coworker\./);
    t.assert.match(posts[1].text, /^Hi, I’m Setall\. Your Microsoft organization isn’t connected to Setall yet\./);
    t.assert.equal(posts[2].text, posts[0].text);
    t.assert.ok(posts.every(post => post.text.includes(origin + "/setup?app=teams")));

    const page = await signedIn(web.url, "en", 1280);
    await page.goto(web.url + "/onboarding/org");
    await page.getByLabel("Team name").waitFor({ timeout: 90_000 });
    await t.createTeamInBrowser(page, "Northwind");
    const [team] = await t.query('SELECT o.id FROM organization o JOIN member m ON m."organizationId" = o.id WHERE m."userId" = $1', [admin.userId]);

    const step = stepIn(page, "Add Setall to Microsoft Teams");
    const connect = step.getByRole("button", { name: "Connect Microsoft Teams" });
    await connect.waitFor({ timeout: 60_000 });
    await t.screenshot(page, "connect", { caption: "First, a Microsoft administrator connects the organization." });

    // Check the real sign-in redirect locally, then return as Microsoft would.
    let result = "denied";
    await page.route("**/channels/teams/install?from=setup", async route => {
      const response = await route.fetch({ headers: { ...route.request().headers(), origin }, maxRedirects: 0, timeout: 90_000 });
      t.assert.equal(new URL(response.headers().location).hostname, "login.microsoftonline.com");
      if (result === "connected") {
        await t.query('INSERT INTO teams_connection (id,"organizationId","teamsTenantId","createdById") VALUES ($1,$2,$3,$4)',
          [randomUUID(), team.id, tenant, admin.userId]);
      }
      await route.fulfill({ status: 303, headers: { location: web.url + "/setup?app=teams&teams=" + result } });
    });
    await connect.click();
    await step.getByRole("alert").filter({ hasText: "Microsoft sign-in was cancelled" }).waitFor({ timeout: 30_000 });
    await t.screenshot(page, "connect-cancelled", { caption: "A cancelled Microsoft sign-in returns to setup with a way to try again." });
    result = "connected";
    await connect.click();

    const download = step.getByRole("link", { name: "Download package (ZIP)" });
    await download.waitFor({ timeout: 30_000 });
    await step.getByText("Nobody has installed Setall yet, as far as it can tell.").waitFor();
    await step.getByText("Done", { exact: true }).waitFor();
    await step.getByRole("link", { name: "Open Setall in Teams" }).waitFor();
    const zip = await page.request.get(new URL(await download.getAttribute("href"), web.url).href, { timeout: 90_000 });
    t.assert.equal((await zip.body()).subarray(0, 2).toString(), "PK");
    await t.screenshot(page, "install", { caption: "Connecting the organization does the step. Three steps follow: the package, the upload, and installing it for everyone." });
    const guide = (name) => step.getByRole("link", { name }).getAttribute("href");
    t.assert.equal(await guide("Microsoft’s guide: upload an app"), "https://learn.microsoft.com/en-us/microsoftteams/upload-custom-apps");
    t.assert.equal(await guide("Microsoft’s guide: install for everyone"), "https://learn.microsoft.com/en-us/microsoftteams/install-teams-apps");
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    await step.getByRole("button", { name: "Copy steps" }).click();
    await page.getByText("Steps copied").waitFor();
    const copied = await page.evaluate(() => navigator.clipboard.readText());
    t.assert.match(copied, /^Please add Setall[\s\S]*\n1\. Save the ZIP[\s\S]*\n2\. Upload it[\s\S]*Upload new app[\s\S]*\n3\. Install it for everyone \(Optional\)[\s\S]*Edit installs/);
    t.assert.doesNotMatch(copied, /\*\*/);

    // An administrator pushes the app to an employee, then the admin adds it personally. The page updates by itself.
    const sent = posts.length;
    await send("installationUpdate", { action: "add", conversation: { id: "pushed", conversationType: "personal", tenantId: tenant },
      channelData: { tenant: { id: tenant }, settings: { backgroundInstall: true } } });
    await step.getByText("Installed in Teams", { exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(posts.length, sent, "a background install sends nothing");
    await Promise.all([send("installationUpdate", { action: "add" }), send("conversationUpdate", { membersAdded: [bot] })]);
    await send("installationUpdate", { action: "add" });
    await waitFor(() => posts.length > sent, { timeout: 30_000, message: "the welcome" });
    await new Promise(resolve => setTimeout(resolve, 1_000));
    t.assert.equal(posts.length, sent + 1, "one welcome for repeated events");
    t.assert.equal(sent, 3);
    t.assert.match(posts[sent].text, /^Hi, I’m Setall, your AI coworker\.[\s\S]*1\. [\s\S]*2\. [\s\S]*3\. /);
    const open = step.getByRole("link", { name: "Open Setall in Teams" });
    t.assert.equal(await open.getAttribute("href"), "https://teams.microsoft.com/l/chat/0/0?users=" + encodeURIComponent(bot.id));
    await t.screenshot(page, "installed", { caption: "Teams reported the installation, and the step opens the chat with Setall." });
    await step.getByText("How to install it for everyone").click();
    await step.getByText(/Edit installs/).waitFor();
    await t.screenshot(page, "installed-everyone", { caption: "One person having the app does not mean everyone does, so the admin can open how to install it for all." });
    t.assert.deepEqual(page.errors, []);

    // The same page before installation, in the other languages on a phone.
    await t.query("DELETE FROM chat_state_cache WHERE key_prefix = $1", ["openwaka:teams-notice:" + team.id]);
    for (const [locale, name] of [["zh", "把 Setall 加到 Microsoft Teams"], ["pt-BR", "Adicione a Setall ao Microsoft Teams"], ["de", "Setall zu Microsoft Teams hinzufügen"]]) {
      const mobile = await signedIn(web.url, locale, 390);
      await mobile.goto(web.url + "/setup?app=teams");
      await stepIn(mobile, name).getByRole("link", { name: /ZIP/ }).waitFor({ timeout: 60_000 });
      t.assert.ok(await mobile.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await t.screenshot(mobile, "install-" + locale, { caption: "Installing the app at 390 px (" + locale + ")." });
    }

    // One setting replaces the package with the Teams Store listing.
    await web.stop();
    store = await t.stack.startWeb("teams-onboarding", { ...settings, TEAMS_STORE_APP_ID: storeId });
    const listed = await signedIn(store.url, "en", 1280);
    await listed.goto(store.url + "/setup?app=teams");
    const get = stepIn(listed, "Add Setall to Microsoft Teams").getByRole("link", { name: "Get Setall in Teams" });
    await get.waitFor({ timeout: 90_000 });
    t.assert.equal(await get.getAttribute("href"), "https://teams.microsoft.com/l/app/" + storeId);
    t.assert.equal(await listed.getByRole("link", { name: /ZIP/ }).count(), 0);
    await t.screenshot(listed, "store", { caption: "With a Teams Store listing configured, setup links to it instead of the package." });
  } finally {
    await Promise.all(pages.map(page => page.close()));
    await web?.stop();
    await store?.stop();
    fake.close();
  }
}, { timeout: 600_000 });
