// Signed-in devices on the Profile page: one browser signs another one out, and the chat does the same (lib/api/devices.ts).
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { test } from "../harness.mjs";

const MAC = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.5 Mobile/15E148 Safari/604.1";
const model = "anthropic/claude-sonnet-5.6";

/** A model that signs out the other devices when asked, and stops in the middle of a slow reply until the test lets it go on. */
async function fakeModel() {
  const slow = Promise.withResolvers();
  const server = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") return res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
      models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: model.split("/")[1], contextWindowTokens: 200_000 }] }], providerAliases: {},
    }));
    if (!req.url.endsWith("/language-model")) return res.writeHead(404).end();
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks));
    const current = JSON.stringify(prompt.findLast(message => message.role === "user")?.content ?? "");
    const send = part => res.write(`data: ${JSON.stringify(part)}\n\n`);
    const text = delta => send({ type: "text-delta", id: "reply", delta });
    const finish = reason => { send({ type: "finish", finishReason: { unified: reason }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } }); res.end(); };
    res.writeHead(200, { "content-type": "text/event-stream" });
    const toolCallId = "devices-out", asked = current.includes("#e2e devices-out");
    const result = prompt.filter(message => message.role === "tool").flatMap(message => message.content).find(part => part.toolCallId === toolCallId);
    if (asked && !result) {
      send({ type: "tool-call", toolCallId, toolName: "user_settings", input: JSON.stringify({ action: "sign_out_other_devices" }) });
      return finish("tool-calls");
    }
    send({ type: "text-start", id: "reply" });
    if (current.includes("#e2e slow")) {
      text("The first half. ");
      await slow.promise;
      text("The second half.");
    } else text(asked ? `Result: ${JSON.stringify(result.output)}` : "Hello.");
    send({ type: "text-end", id: "reply" });
    finish("stop");
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { goOn: slow.resolve, origin: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(resolve => server.close(resolve)) };
}

test("Signed-in devices: one browser signs the others out, which land on the sign-in page", async t => {
  const maya = await t.user("Maya Silva"), team = await t.team(maya, "Northwind");
  // The sign-in of the test itself names no browser, and is an old one here.
  const [old] = await t.query(`UPDATE session SET "createdAt" = now() - interval '9 days', "updatedAt" = now() - interval '3 days' WHERE "userId" = $1
    RETURNING "createdAt" AT TIME ZONE 'UTC' AS signed, "updatedAt" AT TIME ZONE 'UTC' AS active`, [maya.userId]);
  const gateway = await fakeModel();
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  let web;
  try {
    web = await t.stack.startWeb("signed-in-devices", { ...base, WAKA_FLAG_NATIVE_CLIENT: team.id, WAKA_MODEL: model,
      WAKA_E2E_GATEWAY_ORIGIN: gateway.origin, AI_GATEWAY_API_KEY: "local-fake-key", WAKA_E2E_BASE_SANDBOX: "1" }, { cleanEnv: true });
    const open = async (options) => {
      const page = await t.page(null, options);
      await t.signInInBrowser(page, maya.email, web.url + "/login");
      return page;
    };
    const mac = await open({ userAgent: MAC, timezoneId: "UTC", viewport: { width: 1280, height: 900 } });
    const phone = await open({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, touch: true });
    const call = (page, path, options) => page.evaluate(async ([path, options]) => {
      const response = await fetch(path, options);
      return { status: response.status, body: await response.json().catch(() => null) };
    }, [path, options]);

    // The Setall app on a phone that gets notifications.
    const post = (path, body, headers) => fetch(web.url + path, { method: "POST", headers: { "content-type": "application/json", origin: web.url, ...headers }, body: JSON.stringify(body) });
    const verifier = randomBytes(32).toString("base64url");
    const { code } = await (await post("/api/auth/native-app/code", { challenge: createHash("sha256").update(verifier).digest("base64url") }, { cookie: maya.cookie })).json();
    const exchanged = await post("/api/auth/native-app/session", { code, verifier }, { "user-agent": "Setall (iPhone)" });
    const app = () => fetch(web.url + "/api/me/context", { headers: { authorization: `Bearer ${exchanged.headers.get("set-auth-token")}` } }).then(response => response.status);
    const phones = () => t.query(`SELECT p.token FROM push_device p JOIN session s ON s.id = p."sessionId" WHERE s."userId" = $1`, [maya.userId]);
    await t.query(`INSERT INTO push_device (token, platform, "sessionId") SELECT $2, 'ios', id FROM session WHERE "userId" = $1 AND "userAgent" = 'Setall (iPhone)'`, [maya.userId, randomUUID()]);
    t.assert.deepEqual([await app(), (await phones()).length], [200, 1]);

    const section = page => page.getByRole("region", { name: /^(Signed-in devices|已登录的设备|Dispositivos conectados|Angemeldete Geräte)$/ });
    const rows = page => section(page).getByRole("listitem");
    const names = async page => (await rows(page).allInnerTexts()).map(row => row.split("\n")[0]).sort();
    await mac.goto(web.url + "/account");
    await section(mac).getByText("Chrome on Mac").waitFor();
    t.assert.deepEqual(await names(mac), ["Chrome on Mac", "Safari on iPhone", "Setall app on iPhone", "Unknown device"]);
    t.assert.match(await rows(mac).first().innerText(), /^Chrome on Mac\nSigned in Today \d\d:\d\d\nThis device$/);
    const day = date => date.toLocaleDateString("en", { timeZone: "UTC", month: "short", day: "numeric",
      year: date.getUTCFullYear() === new Date().getUTCFullYear() ? undefined : "numeric" });
    t.assert.equal(await rows(mac).last().innerText(), `Unknown device\nSigned in ${day(old.signed)} · Last active around ${day(old.active)}\nSign out`);
    t.assert.equal(await rows(mac).first().getByRole("button").count(), 0, "the device in use has no button here");
    const tokens = (await t.query(`SELECT token FROM session WHERE "userId" = $1`, [maya.userId])).map(({ token }) => token);
    const listed = JSON.stringify(await call(mac, "/api/me/devices")), html = await mac.content();
    t.assert.ok(tokens.length === 4 && tokens.every(token => !listed.includes(token)), "the list has no session token");
    // React's development build, which the tests run, writes the cookies of the request into the page. Production does not.
    const own = decodeURIComponent((await mac.context().cookies()).find(({ name }) => name === "better-auth.session_token").value).split(".")[0];
    t.assert.ok(tokens.includes(own) && tokens.every(token => token === own || !html.includes(token)), "no other device's token reaches the page");
    await section(mac).scrollIntoViewIfNeeded();
    await t.screenshot(mac, "desktop-light", { caption: "Every device Maya is signed in on. The one in use comes first and has no button.", fullPage: false });
    const shoot = async (page, name, caption, { dark = false } = {}) => {
      if (dark) await page.evaluate(() => document.documentElement.classList.add("dark"));
      await section(page).scrollIntoViewIfNeeded();
      await t.screenshot(page, name, { caption, fullPage: false });
      t.assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${name}: nothing sticks out`);
    };
    await shoot(mac, "desktop-dark", "The same list in the dark theme.", { dark: true });
    await phone.goto(web.url + "/account");
    await section(phone).getByText("Safari on iPhone").waitFor();
    await shoot(phone, "phone-light", "The list on a phone, where this device is the phone.");
    await shoot(phone, "phone-dark", "The list on a phone in the dark theme.", { dark: true });
    // The longest texts, at the smallest width.
    const cookies = await phone.context().cookies();
    for (const locale of ["de", "pt-BR", "zh"]) {
      const page = await t.page(null, { locale, userAgent: IPHONE, viewport: { width: 375, height: 760 }, touch: true });
      await page.context().addCookies(cookies.filter(({ name }) => name !== "waka_locale"));
      await page.route("**/api/auth/get-session*", async route => {
        const response = await route.fetch(), body = await response.json();
        await route.fulfill({ response, json: body && { ...body, user: { ...body.user, locale } } });
      });
      await page.goto(web.url + "/account");
      await rows(page).nth(3).waitFor();
      await shoot(page, `phone-${locale}`, `The same list in ${locale}, 375 px wide.`);
      await page.close();
    }

    // The phone is in the middle of a reply when the other browser signs it out.
    await phone.goto(web.url + "/chat");
    const box = page => page.getByRole("textbox", { name: "Message Setall" });
    await box(phone).fill("#e2e slow");
    await box(phone).press("Enter");
    await phone.getByText("The first half.").waitFor();
    await rows(mac).filter({ hasText: "Safari on iPhone" }).getByRole("button", { name: "Sign out Safari on iPhone" }).click();
    await t.waitFor(async () => (await names(mac)).length === 3);
    t.assert.deepEqual(await names(mac), ["Chrome on Mac", "Setall app on iPhone", "Unknown device"]);
    t.assert.equal((await call(phone, "/api/me/context")).status, 401, "its next request is refused");
    gateway.goOn();
    await phone.getByText("The second half.").waitFor();
    await t.screenshot(phone, "open-reply", { caption: "A reply that was already being written when the phone was signed out still ends there.", fullPage: false });
    const refused = phone.waitForResponse(response => response.request().method() === "POST" && response.url().includes("/eve/v1/web"));
    await box(phone).fill("Is anyone there?");
    await box(phone).press("Enter");
    t.assert.equal((await refused).status(), 401);
    await phone.getByRole("alert").first().waitFor();
    await t.screenshot(phone, "refused-message", { caption: "The next message from that phone is refused.", fullPage: false });
    await phone.goto(web.url + "/account");
    await phone.waitForURL(url => url.pathname === "/login");
    await phone.getByLabel("Work email").waitFor();
    await t.screenshot(phone, "signed-out-phone", { caption: "The phone that was signed out lands on the sign-in page.", fullPage: false });

    // All the others at once.
    t.assert.equal(await app(), 200);
    await section(mac).getByRole("button", { name: "Sign out all others" }).click();
    await t.waitFor(async () => (await names(mac)).length === 1);
    t.assert.deepEqual(await names(mac), ["Chrome on Mac"]);
    t.assert.equal(await section(mac).getByRole("button").count(), 0, "nothing is left to sign out");
    t.assert.deepEqual([await app(), await phones()], [401, []], "the app is signed out and gets no more notifications");
    await shoot(mac, "only-this-one", "Nothing else is signed in.");

    // The chat knows which device asks.
    const again = await open({ userAgent: IPHONE, viewport: { width: 390, height: 844 }, touch: true });
    await mac.goto(web.url + "/chat");
    await box(mac).fill("#e2e devices-out");
    await box(mac).press("Enter");
    await mac.locator(".is-assistant", { hasText: /signedOut\W+1\b/ }).waitFor();
    t.assert.deepEqual([(await call(again, "/api/me/context")).status, (await call(mac, "/api/me/context")).status], [401, 200]);

    // Signing out here still works as before.
    await mac.goto(web.url + "/account");
    await mac.getByRole("main").getByRole("button", { name: "Sign out", exact: true }).click();
    await mac.waitForURL(url => url.pathname === "/login");
    t.assert.equal((await t.query(`SELECT id FROM session WHERE "userId" = $1`, [maya.userId])).length, 0);
    t.assert.deepEqual([mac, again].flatMap(page => page.errors), []);
  } finally {
    await web?.stop();
    await gateway.close();
  }
}, { timeout: 400_000 });
