// Continue with Microsoft Teams, from the button to the opened team, against a local Microsoft identity provider.
import { execFileSync } from "node:child_process";
import { createCipheriv, createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer as createTlsServer } from "node:tls";
import { seedObject, test } from "../harness.mjs";

const authority = "https://login.microsoftonline.com";
const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");

/** Teams settings need an HTTPS origin, so TLS ends here and the bytes go to the web process as they are. */
async function startTls() {
  const dir = await mkdtemp(join(tmpdir(), "teams-sign-in-cert-"));
  let key, cert;
  try {
    const keyFile = join(dir, "key.pem"), certFile = join(dir, "cert.pem");
    execFileSync("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-days", "1", "-subj", "/CN=localhost",
      "-addext", "subjectAltName=DNS:localhost", "-keyout", keyFile, "-out", certFile], { stdio: "ignore" });
    [key, cert] = await Promise.all([readFile(keyFile), readFile(certFile)]);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  let port;
  const sockets = new Set();
  const server = createTlsServer({ key, cert, ALPNProtocols: ["http/1.1"] }, socket => {
    const upstream = connect(port, "localhost");
    for (const [one, other] of [[socket, upstream], [upstream, socket]]) {
      sockets.add(one);
      one.on("error", () => other.destroy()).on("close", () => { sockets.delete(one); other.destroy(); }).pipe(other);
    }
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  return {
    origin: "https://localhost:" + server.address().port,
    target: url => { port = Number(new URL(url).port); },
    close: () => { for (const socket of sockets) socket.destroy(); server.close(); },
  };
}

/** Microsoft's token, key and Teams roster endpoints. Its account picker is a page the browser opens. */
async function startFakeMicrosoft(appId, tenant, roster) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const codes = new Map();
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    const json = (value, status = 200) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(value));
    const path = new URL(req.url, "http://localhost").pathname;
    if (path === "/common/discovery/v2.0/keys") {
      return json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "e2e", issuer: authority + "/{tenantid}/v2.0" }] });
    }
    if (path.endsWith("/oauth2/v2.0/token")) {
      const form = new URLSearchParams(body);
      if (form.get("grant_type") !== "authorization_code") return json({ access_token: "local-token", expires_in: 3600 });
      const grant = codes.get(form.get("code"));
      codes.delete(form.get("code"));
      const challenge = createHash("sha256").update(form.get("code_verifier") ?? "").digest("base64url");
      if (!grant || path !== "/organizations/oauth2/v2.0/token" || form.get("client_id") !== appId || !form.get("client_secret") ||
          form.get("redirect_uri") !== grant.redirectUri || challenge !== grant.challenge) return json({ error: "invalid_grant" }, 400);
      const now = Math.floor(Date.now() / 1000);
      const input = encode({ typ: "JWT", alg: "RS256", kid: "e2e" }) + "." + encode({ iss: `${authority}/${tenant}/v2.0`, tid: tenant,
        aud: appId, ver: "2.0", iat: now, exp: now + 300, sub: randomUUID(), ...grant.claims });
      return json({ token_type: "Bearer", access_token: "unused", expires_in: 3600,
        id_token: input + "." + sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url") });
    }
    if (req.headers["x-e2e-host"] === "smba.trafficmanager.net" && path.endsWith("/members")) return json(roster);
    return json({}, 404);
  });
  await once(server.listen(0, "127.0.0.1"), "listening");
  return {
    origin: "http://127.0.0.1:" + server.address().port,
    /** Choose this account when the browser reaches Microsoft. */
    pickAccount: (page, claims) => page.route(authority + "/organizations/oauth2/v2.0/authorize**", route => {
      const request = new URL(route.request().url()).searchParams;
      const code = randomUUID();
      codes.set(code, { claims, redirectUri: request.get("redirect_uri"), challenge: request.get("code_challenge") });
      const callback = `${request.get("redirect_uri")}?${new URLSearchParams({ code, state: request.get("state") })}`;
      return route.fulfill({ contentType: "text/html",
        body: `<!doctype html><title>Microsoft</title><h1>Pick an account</h1><a href="${callback.replaceAll("&", "&amp;")}">${claims.name}</a>` });
    }),
    close: () => new Promise(resolve => server.close(resolve)),
  };
}

test("Continue with Microsoft Teams opens the linked team and its files", async t => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  const invitation = await t.api(admin, "/api/auth/organization/invite-member", {
    method: "POST", body: { email: t.uid("invited-") + "@example.test", role: "member", organizationId: team.id },
  });
  const { token } = await t.api(admin, `/api/orgs/${team.id}/invite-link`, { method: "POST" });
  const entries = [["login", "/login"], ["invite", `/invite/${invitation.id}`], ["join", `/join/${token}`]];
  const labels = { en: "Continue with Microsoft Teams", zh: "使用 Microsoft Teams 继续", "pt-BR": "Continuar com Microsoft Teams", de: "Mit Microsoft Teams fortfahren" };

  // Without Teams sign-in the page offers the other ways only.
  const plain = await t.page(null);
  await plain.goto("/login");
  await plain.getByLabel("Work email").waitFor();
  t.assert.equal(await plain.getByRole("button", { name: labels.en }).count(), 0);

  const tenant = randomUUID(), appId = randomUUID(), connectionId = randomUUID(), secret = "e2e-teams-sign-in-secret";
  const colleague = { oid: randomUUID(), name: "Erin Employee", email: t.uid("erin-") + "@example.test", acct: 0, xms_edov: true };
  // Used Waka in Teams before: an account without a web login, owning one scheduled task.
  const regular = { oid: randomUUID(), name: "Riley Regular", email: t.uid("riley-") + "@example.test", acct: 0, xms_edov: true };
  const guest = { oid: randomUUID(), name: "Gil Guest", email: t.uid("gil-") + "@example.test", acct: 1, xms_edov: true };
  const unverified = { oid: randomUUID(), name: "Uma Unverified", email: admin.email, acct: 1 };
  const placeholder = createHash("sha256").update(JSON.stringify([tenant, regular.oid])).digest("hex") + "@teams.invalid";
  const regularId = randomUUID(), taskId = randomUUID();
  await t.query('INSERT INTO teams_connection (id,"organizationId","teamsTenantId","createdById","botId","serviceUrl") VALUES ($1,$2,$3,$4,$5,$6)',
    [connectionId, team.id, tenant, admin.userId, "28:" + appId, "https://smba.trafficmanager.net/emea/"]);
  await t.query('INSERT INTO "user" (id,name,email,"emailVerified","updatedAt") VALUES ($1,$2,$3,false,now())', [regularId, regular.name, placeholder]);
  await t.query('INSERT INTO member (id,"organizationId","userId",role,"createdAt") VALUES ($1,$2,$3,$4,now())', [randomUUID(), team.id, regularId, "member"]);
  await t.query(`INSERT INTO reminder (id,"organizationId","createdByUserId",title,instruction,kind,"minuteOfDay",weekdays,"timeZone",visibility,"updatedAt")
    VALUES ($1,$2,$3,'Weekly stock count','Count the stock','weekly',540,ARRAY[1],'UTC','personal',now())`, [taskId, team.id, regularId]);

  const share = { purpose: "teams-room-file", orgId: team.id, installation: connectionId, tenant, room: "room", scope: "groupChat",
    botId: "28:" + appId, serviceUrl: "https://smba.trafficmanager.net/emea/", filename: "Stock count.txt", expiresAt: Date.now() + 3_600_000, fileId: randomUUID() };
  await seedObject(t, `${team.id}/teams-downloads/${share.expiresAt}/${share.fileId}`, "Forty blue crates.", "text/plain");
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update(secret).digest(), iv);
  const sealed = Buffer.concat([cipher.update(JSON.stringify(share), "utf8"), cipher.final()]);
  const filePath = "/api/teams/files/" + encodeURIComponent("v1:" + Buffer.concat([iv, cipher.getAuthTag(), sealed]).toString("base64url"));

  const microsoft = await startFakeMicrosoft(appId, tenant, [colleague, regular].map(({ oid, name }) => (
    { id: "29:" + oid, aadObjectId: oid, name, tenantId: tenant, userRole: "user", email: "alias-" + oid + "@example.test" })));
  const tls = await startTls();
  const pages = [];
  let web;
  try {
    web = await t.stack.startWeb("teams-sign-in", {
      BETTER_AUTH_URL: tls.origin, CHANNEL_SECRET_KEY: secret, WAKA_FLAG_TEAMS_CHANNEL: team.id, WAKA_E2E_TEAMS_ORIGIN: microsoft.origin,
      TEAMS_APP_ID: appId, TEAMS_APP_PASSWORD: "local-secret", TEAMS_SIGN_IN: "1",
    });
    tls.target(web.url);
    // Compile the sign-in API before a page waits for it.
    await fetch(web.url + "/api/auth/get-session");
    const visitor = async (locale = "en", viewport, userAgent) => {
      const page = await t.page(null, { locale, viewport, userAgent, ignoreHTTPSErrors: true });
      page.setDefaultNavigationTimeout(120_000);
      pages.push(page);
      return page;
    };
    for (const locale of Object.keys(labels)) {
      const page = await visitor(locale, locale === "zh" || locale === "de" ? { width: 390, height: 844 } : { width: 1280, height: 900 });
      for (const [entry, path] of entries) {
        await page.goto(tls.origin + path);
        await page.getByRole("button", { name: labels[locale], exact: true }).waitFor({ timeout: 120_000 });
        t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        await t.screenshot(page, `teams-${entry}-${locale}`, { caption: `Continue with Microsoft Teams on the ${entry} page (${locale}).` });
      }
    }

    const signIn = async (page, claims) => {
      await microsoft.pickAccount(page, claims);
      await page.getByRole("button", { name: labels.en, exact: true }).click();
      await page.getByRole("link", { name: claims.name, exact: true }).click();
    };
    const context = async page => (await page.request.get(tls.origin + "/api/me/context")).json();

    // Someone new: button, Microsoft, the team.
    const reader = await visitor();
    await reader.goto(tls.origin + "/login?next=/members");
    await signIn(reader, colleague);
    await reader.waitForURL(url => url.origin === tls.origin && !url.pathname.startsWith("/login"), { timeout: 120_000 });
    const joined = await context(reader);
    t.assert.deepEqual([joined.orgId, joined.organizations.map(({ name, role }) => [name, role])], [team.id, [["Northwind", "member"]]]);
    await reader.getByText(colleague.email).filter({ visible: true }).first().waitFor({ timeout: 120_000 });
    await t.screenshot(reader, "teams-joined", { caption: "A new employee is on the team that is linked to their Microsoft organization, without an invitation." });

    // Someone who only used Teams follows a file card. After signing in the file downloads and their task is still theirs.
    const downloader = await visitor();
    await downloader.goto(tls.origin + filePath);
    await downloader.waitForURL(url => url.pathname === "/login");
    const started = downloader.waitForEvent("download", { timeout: 120_000 });
    await signIn(downloader, regular);
    const download = await started;
    t.assert.equal(download.suggestedFilename(), share.filename);
    t.assert.equal(await readFile(await download.path(), "utf8"), "Forty blue crates.");
    const session = await (await downloader.request.get(tls.origin + "/api/auth/get-session")).json();
    t.assert.deepEqual([session.user.id, session.user.email, session.session.activeOrganizationId], [regularId, regular.email, team.id]);
    await downloader.goto(tls.origin + "/reminders");
    await downloader.getByText("Weekly stock count").filter({ visible: true }).first().waitFor({ timeout: 120_000 });
    await t.screenshot(downloader, "teams-only-account-kept", { caption: "A person who only used Setall in Teams signs in, downloads the file and finds the task they created there." });

    // A guest gets an account but not the team, and an address Microsoft has not verified opens nothing.
    const outsider = await visitor();
    await outsider.goto(tls.origin + "/login?next=/members");
    await signIn(outsider, guest);
    await outsider.waitForURL(url => url.origin === tls.origin && !url.pathname.startsWith("/login"), { timeout: 120_000 });
    t.assert.ok(!(await context(outsider)).organizations.some(({ id }) => id === team.id));
    const refused = await visitor();
    await refused.goto(tls.origin + "/login?next=/members");
    await signIn(refused, unverified);
    await refused.getByRole("alert").filter({ hasText: "sign you in with Microsoft Teams" }).waitFor({ timeout: 120_000 });
    t.assert.equal((await refused.context().cookies()).some(({ name }) => name.includes("session_token")), false);
    await t.screenshot(refused, "teams-refused", { caption: "An account whose email Microsoft has not verified cannot use the address of an existing Setall account." });
    t.assert.equal((await t.query('SELECT id FROM account WHERE "userId" = $1', [admin.userId])).length, 0);

    // Someone who signs in by email connects the work account they use in Teams, which has another address.
    const connect = async (page, claims, name) => {
      await microsoft.pickAccount(page, claims);
      await page.getByRole("button", { name, exact: true }).click();
      await page.getByRole("link", { name: claims.name, exact: true }).click();
      await page.waitForURL(url => url.origin === tls.origin && url.pathname === "/account" && !url.search, { timeout: 120_000 });
    };
    const work = { oid: randomUUID(), name: "Morgan at work", email: t.uid("morgan-") + "@example.test", acct: 0, xms_edov: true };
    // PostHog drops events from a browser that looks automated.
    const agent = await reader.evaluate(() => navigator.userAgent.replace("Headless", ""));
    const profile = await visitor("en", undefined, agent);
    await profile.addInitScript(() => {
      for (const name of ["webdriver", "userAgentData"]) Object.defineProperty(Navigator.prototype, name, { get: () => undefined });
    });
    await t.signInInBrowser(profile, admin.email, tls.origin + "/login?next=/account");
    await profile.getByText("Not connected", { exact: true }).waitFor({ timeout: 120_000 });
    await t.screenshot(profile, "profile-not-connected", { caption: "The profile offers to connect the Microsoft account used in Teams." });
    await connect(profile, colleague, "Connect");
    await profile.getByRole("alert").filter({ hasText: "belongs to another Setall account" }).waitFor();
    await t.screenshot(profile, "profile-account-in-use", { caption: "A Microsoft account that another Setall account uses is refused with the next step." });
    await connect(profile, unverified, "Connect");
    await profile.getByRole("alert").filter({ hasText: "Couldn’t connect" }).waitFor();
    await connect(profile, work, "Connect");
    await profile.getByText("Connected", { exact: true }).waitFor();
    await profile.getByText("Microsoft account connected", { exact: true }).waitFor();
    await t.screenshot(profile, "profile-connected", { caption: "The account is connected although its email differs. The Setall email stays the same." });
    await profile.reload();
    await profile.getByText("Connected", { exact: true }).waitFor();
    t.assert.equal(await profile.getByText("Microsoft account connected", { exact: true }).count(), 0);
    t.assert.deepEqual((await t.query('SELECT "accountId" FROM account WHERE "userId" = $1', [admin.userId])).map(row => row.accountId), [`${tenant}:${work.oid}`]);

    // A sign-in older than 15 minutes has to be renewed first, and leads back to the profile.
    await t.query(`UPDATE session SET "createdAt" = now() - interval '16 minutes' WHERE "userId" = $1`, [admin.userId]);
    await profile.getByRole("button", { name: "Connect another", exact: true }).click();
    await profile.getByRole("alert").filter({ hasText: "sign in again" }).waitFor();
    await t.screenshot(profile, "profile-sign-in-again", { caption: "After 15 minutes the profile asks for a new sign-in before it connects an account." });
    await profile.getByRole("button", { name: "Sign in again", exact: true }).click();
    await profile.waitForURL(url => url.pathname === "/login" && url.searchParams.get("next") === "/account", { timeout: 120_000 });
    await profile.getByRole("status").filter({ hasText: "Sign in the way you usually do" }).waitFor({ timeout: 120_000 });
    await t.screenshot(profile, "login-before-connecting", { caption: "The sign-in page says to use the usual way before another Microsoft account is connected." });
    t.assert.equal(await profile.getByRole("button", { name: labels.en, exact: true }).count(), 1);
    // Back on the profile, connecting goes on by itself. It does so once, and only for the person who asked for it.
    const second = { oid: randomUUID(), name: "Morgan elsewhere", email: t.uid("morgan-") + "@example.test", acct: 0, xms_edov: true };
    await microsoft.pickAccount(profile, second);
    await t.signInInBrowser(profile, admin.email, profile.url());
    await profile.getByRole("link", { name: second.name, exact: true }).click({ timeout: 120_000 });
    await profile.getByText("Microsoft account connected", { exact: true }).waitFor({ timeout: 120_000 });
    t.assert.equal((await t.query('SELECT 1 FROM account WHERE "userId" = $1', [admin.userId])).length, 2);
    await profile.reload();
    await profile.getByText("Connected", { exact: true }).waitFor();
    await t.screenshot(profile, "profile-resumed-desktop", { caption: "After signing in again the second account is connected without another click." });
    await profile.setViewportSize({ width: 390, height: 844 });
    await t.screenshot(profile, "profile-resumed-phone", { caption: "The same page on a phone." });
    await profile.setViewportSize({ width: 1280, height: 900 });
    await profile.context().clearCookies({ name: /session/ });
    // With no Microsoft account connected, signing in with one would open another Waka account.
    await profile.goto(tls.origin + "/login?next=%2Faccount&connect=microsoft");
    await profile.getByRole("status").filter({ hasText: "Sign in the way you usually do" }).waitFor({ timeout: 120_000 });
    t.assert.equal(await profile.getByRole("button", { name: labels.en, exact: true }).count(), 0);
    await t.screenshot(profile, "login-without-microsoft", { caption: "Before a first Microsoft account is connected, the sign-in page does not offer it." });
    for (const [locale, label] of [["zh", "Microsoft 账号"], ["pt-BR", "Conta Microsoft"], ["de", "Microsoft-Konto"]]) {
      // The language saved in the account wins over the browser's.
      await t.query('UPDATE "user" SET locale = $1 WHERE email = $2', [locale, colleague.email]);
      const page = await visitor(locale, { width: 390, height: 844 });
      await page.context().addCookies((await reader.context().cookies()).filter(({ name }) => name !== "waka_locale"));
      await page.goto(tls.origin + "/account");
      await page.getByText(label, { exact: true }).waitFor({ timeout: 120_000 });
      t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await t.screenshot(page, `profile-${locale}`, { caption: `The connected Microsoft account on a phone (${locale}).` });
    }
    // The reload after connecting reports nothing.
    const outcomes = () => t.posthog.events.filter(({ event }) => event === "waka_account_link").map(({ properties }) => (
      [properties.provider, properties.stage, properties.reason].filter(Boolean).join(" "))).sort();
    const expected = [...Array(5).fill("microsoft started"), ...Array(2).fill("microsoft completed"), "microsoft failed account", "microsoft failed other", "microsoft failed expired"].sort();
    await t.waitFor(() => outcomes().length >= expected.length, { timeout: 30_000, message: "account link events" });
    t.assert.deepEqual(outcomes(), expected);
    for (const page of pages) t.assert.deepEqual(page.errors, []);
  } finally {
    await Promise.all(pages.map(page => page.close()));
    await web?.stop();
    tls.close();
    await microsoft.close();
  }
}, { timeout: 900_000 });
