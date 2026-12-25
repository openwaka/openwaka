// A member presses Connect on a message in a Slack channel, chooses who can use the account, and the result returns to Slack.
import { createCipheriv, createHash, createHmac, randomBytes, randomUUID } from "node:crypto";

import { startFakeSlack } from "../fake-slack.mjs";
import { test } from "../harness.mjs";

const TEAM = "TCONNECT";
const CHANNEL = "CGENERAL";
/** The same format as sealChannelSecret in packages/db/src/channel-secret.ts. */
function seal(plaintext, env) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", createHash("sha256").update((env.CHANNEL_SECRET_KEY || env.BETTER_AUTH_SECRET).trim()).digest(), iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url")}`;
}
const PHONE = { width: 390, height: 844 };

test("slack connect: each member who presses Connect gets a private link, picks who can use the account, and returns to Slack", async (t) => {
  const boss = await t.user("Dana Boss");
  const team = await t.team(boss, "Northwind");
  const fay = await t.member(boss, team, "Fay Finance");
  const people = { UBOSS: boss, UFAY: fay };
  // Posted to Slack, by whom it is shown to.
  const posts = [];
  const fake = await startFakeSlack({ teamId: TEAM, handleRequest: async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    const input = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const method = req.url.split("/").at(-1);
    if (method === "users.info") {
      const guest = input.user === "UGUEST";
      return json({ ok: true, user: { id: input.user, team_id: TEAM, is_restricted: guest, profile: { email: people[input.user]?.email ?? "guest@example.test" } } });
    }
    if (method === "conversations.info") return json({ ok: true, channel: { id: input.channel, name: "general", is_channel: true, is_private: false, is_shared: false, is_member: true } });
    posts.push({ method, ...input, blocks: typeof input.blocks === "string" ? JSON.parse(input.blocks) : input.blocks });
    return json({ ok: true, channel: input.channel, ts: "1796000001.000001", message_ts: "1796000001.000001" });
  } });
  await t.query(`INSERT INTO slack_connection (id,"organizationId","slackTeamId","slackTeamName","appId","botUserId","botTokenSealed","updatedAt")
    VALUES ($1,$2,$3,'Northwind','AE2E','UBOT',$4,now())`, [randomUUID(), team.id, TEAM, seal("xoxb-e2e-slack", t.stack.env)]);

  let web;
  /** Press the button of a message posted some time ago, and return the link sent to this person, if any. */
  async function press(user) {
    const from = posts.length;
    const payload = { type: "block_actions", api_app_id: "AE2E", team: { id: TEAM }, user: { id: user }, channel: { id: CHANNEL },
      container: { type: "message", channel_id: CHANNEL, message_ts: "1795740000.000001" }, message: { ts: "1795740000.000001" },
      actions: [{ type: "button", action_id: "waka_connect:start", value: JSON.stringify({ service: "gmail", name: "Gmail" }) }] };
    const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
    const timestamp = String(Math.floor(Date.now() / 1000));
    const res = await fetch(web.url + "/eve/v1/slack", { method: "POST", body, headers: {
      "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp,
      "x-slack-signature": "v0=" + createHmac("sha256", fake.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest("hex"),
    } });
    t.assert.equal(res.status, 200, await res.text());
    const notice = await t.waitFor(() => posts.slice(from).find((post) => post.method === "chat.postEphemeral" && post.user === user), { timeout: 60_000, message: "the private message" });
    return { text: notice.text, url: notice.blocks?.flatMap((block) => block.elements ?? []).find((item) => item.url)?.url };
  }
  const shot = async (page, name, caption) => {
    t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits its screen`);
    await t.screenshot(page, name, { caption });
  };
  /** The service approves at once. Playwright does not route redirect hops, so the hop to it is rewritten on the form's own response. */
  const outside = (page) => page.context().route("**/api/connect/start", async (route) => {
    const response = await route.fetch({ maxRedirects: 0 });
    const headers = response.headers();
    await route.fulfill({ response, headers: { ...headers, location: headers.location.replace("https://oauth.example.test/", `${t.connector.origin}/oauth/`) } });
  });
  /** Press the button and return the address in Slack where the browser ends up. */
  const finish = async (page, button) => {
    const slack = page.waitForRequest((request) => request.url().startsWith("https://slack.com/"), { timeout: 60_000 });
    await button.click();
    return new URL((await slack).url());
  };
  const accounts = async () => (await t.query(`SELECT "accountLabel" AS label, "ownerMemberId" IS NULL AS team, status FROM connection WHERE "organizationId"=$1 ORDER BY "createdAt"`, [team.id]));

  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
    web = await t.stack.startWeb("web-slack-connect", { ...base, ...fake.env, SLACK_API_URL: fake.env.WAKA_E2E_SLACK_ORIGIN + "/api/" }, { cleanEnv: true });

    const guest = await press("UGUEST");
    t.assert.equal(guest.url, undefined);
    t.assert.match(guest.text, /Only full members/);

    const { url } = await press("UFAY");
    t.assert.ok(url.startsWith(web.url + "/connect/"));

    // Forwarded: a browser that is not signed in, and the boss's.
    const visitor = await t.page(null);
    await visitor.goto(url);
    await visitor.getByRole("link", { name: "Sign in to Waka", exact: true }).waitFor({ timeout: 90_000 });
    await shot(visitor, "forwarded-signed-out", "The link opened in a browser that is not signed in: sign in first, nothing starts.");
    const other = await t.page(boss);
    await other.goto(url);
    await other.getByText(/you are signed in to another account/).waitFor({ timeout: 60_000 });
    t.assert.equal(await other.getByRole("button", { name: /Gmail/ }).count(), 0);
    await shot(other, "forwarded-other", "Forwarded to the admin: the page says whose link it is and offers nothing.");

    const page = await t.page(fay);
    await outside(page);
    await page.goto(url);
    await page.getByText(/Everyone in Northwind, including admins/).waitFor({ timeout: 60_000 });
    await shot(page, "choose-en", "An ordinary member chooses who can use the account. Each choice says who will see the data.");
    await page.getByRole("radio", { name: "Whole team" }).check();
    await page.getByLabel("Account name").fill("Company books");
    await shot(page, "choose-team-en", "She picks the whole team and names the account.");
    const back = await finish(page, page.getByRole("button", { name: /Gmail/ }));
    t.assert.equal(back.pathname + back.search, `/app_redirect?team=${TEAM}&channel=${CHANNEL}`);
    t.assert.deepEqual(await accounts(), [{ label: "Company books", team: true, status: "active" }]);
    t.assert.match(posts.findLast((post) => post.method === "chat.postMessage").text, /<@UFAY> connected Gmail for the whole team/);
    await other.goto(web.url + "/connector/gmail");
    await other.getByRole("link", { name: "Company books", exact: true }).waitFor({ timeout: 60_000 });
    await shot(other, "boss-sees-team", "The admin sees the team account in Integrations and can ask Waka about its data.");

    // The used link is over. A new press, in Chinese on a phone, for herself only.
    await page.goto(url);
    await page.getByText(/expired|used/i).first().waitFor();
    const again = await press("UFAY");
    t.assert.notEqual(again.url, url);
    const phone = await t.page(fay, { locale: "zh", viewport: PHONE });
    await outside(phone);
    await t.query(`UPDATE "user" SET locale='zh' WHERE id=$1`, [fay.userId]);
    await phone.goto(again.url);
    await phone.getByText(/「Northwind」的所有成员/).waitFor({ timeout: 60_000 });
    await shot(phone, "choose-zh-390", "The same page in Chinese on a phone, with only herself selected.");
    await phone.getByLabel("账号名").fill("我的邮箱");
    t.assert.equal((await finish(phone, phone.locator('form button[type="submit"]').first())).pathname, "/app_redirect");
    t.assert.deepEqual((await accounts()).at(-1), { label: "我的邮箱", team: false, status: "active" });
    t.assert.match(posts.findLast((post) => post.method === "chat.postMessage").text, /Only <@UFAY> can use it/);
    await other.reload();
    await other.getByRole("link", { name: "Company books", exact: true }).waitFor({ timeout: 60_000 });
    t.assert.equal(await other.getByText("我的邮箱").count(), 0, "the admin does not see her private account");
    for (const each of [visitor, other, page, phone]) t.assert.deepEqual(each.errors, []);
  } finally {
    await web?.stop();
    await fake.close();
  }
});
