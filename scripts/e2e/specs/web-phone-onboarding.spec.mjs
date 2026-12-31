// The two ways to start with Waka on a phone: from its invitation in Slack, and from an ad.
import { createHmac } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";

import { startFakeConnector } from "../fake-connector.mjs";
import { startFakeSlack } from "../fake-slack.mjs";
import { test, waitFor } from "../harness.mjs";

const PHONE = { width: 390, height: 844 };
const SAFARI = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.1 Mobile/15E148 Safari/604.1";
const INSTAGRAM = "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/23B85 Instagram 410.0.0.32.79 (iPhone17,1; iOS 26_1; en_US; en; scale=3.00; 1206x2622; IABMV/1; 812345678) Safari/604.1";
const MODEL = "anthropic/claude-sonnet-5.5";
const PEOPLE = { UDANIEL: "Daniel Reed", UMIA: "Mia Torres", ULEO: "Leo Park" };
const LOGOS = ["web/public/brands/integrations", "client/assets/logos"].map((dir) => new URL(`../../../apps/${dir}/`, import.meta.url));
const SERVICES = [
  ["gmail", "Gmail"], ["googlecalendar", "Google Calendar"], ["google_analytics", "Google Analytics"], ["googleads", "Google Ads"], ["google_search_console", "Google Search Console"],
  ["klaviyo", "Klaviyo"], ["github", "GitHub"], ["hubspot", "HubSpot"], ["salesforce", "Salesforce"], ["stripe", "Stripe"], ["trello", "Trello"],
].map(([service, name]) => [
  service, name, "data:image/svg+xml;base64," + readFileSync(LOGOS.map((dir) => new URL(`${name.toLowerCase().replaceAll(" ", "-")}.svg`, dir)).find(existsSync), "base64"),
]);

const day = (back) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
const VISITORS = `Yesterday your site had

# 2,140 visitors

8% more than the same day last week

| Date | Visitors |
| --- | --- |
${[1981, 1804, 2052, 2390, 2318, 1755, 1876, 2140].map((value, index) => `| ${day(8 - index)} | ${value} |`).join("\n")}

- **1,120 came from search:** Most looked for “wool blanket”
- **460 viewed winter blankets:** Your most visited page`;
const EMAILS = `Since yesterday you have

# 3 emails to answer

Out of 41 that came in

- **Kiln Supply waits since Tuesday:** They need the new delivery date
- **Harbor Hotel asks for a quote:** 40 blankets by March`;
const MORNING = "* **2,140 people visited yesterday,** 8% more than last week.";

/** A Slack workspace, services that a sign-in connects, and a model that answers with `reply(prompt)`, behind a web of their own. */
async function startSite(t, { email, reply }) {
  const teamId = "T" + t.uid().toUpperCase();
  /** What Waka wrote, each to one person, and what it put in place of a message whose button was pressed. */
  const posts = [], replaced = [];
  const slackUser = (id) => ({
    id, team_id: teamId, is_bot: id === "UBOT", is_restricted: false, is_ultra_restricted: false, is_email_confirmed: true, locale: "en-US", tz: "America/New_York",
    profile: { email: id === "UDANIEL" ? email : `${id}.${teamId}@example.test`.toLowerCase(), real_name: PEOPLE[id], first_name: PEOPLE[id]?.split(" ")[0] },
  });
  const slack = await startFakeSlack({ teamId, workspaceName: "Northshore", installerId: "UDANIEL", handleRequest: async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const input = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const json = (value) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    const ok = (value) => json({ ok: true, ...value });
    if (req.url === "/v1/models/catalog") {
      return json({ providerAliases: {}, models: [{ slug: MODEL, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }] });
    }
    if (req.url.endsWith("/language-model")) {
      const delta = await reply(JSON.stringify(input.prompt));
      const parts = [{ type: "text-start", id: "r" }, { type: "text-delta", id: "r", delta }, { type: "text-end", id: "r" },
        { type: "finish", finishReason: { unified: "stop" }, usage: { inputTokens: { total: 10 }, outputTokens: { total: 5 } } }];
      return res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
    }
    if (req.url.startsWith("/actions/")) { replaced.push(input); return ok(); }
    const reader = input.channel?.replace(/^D/, "");
    switch (req.url.split("/").at(-1)) {
      case "users.info": return ok({ user: slackUser(input.user) });
      case "users.lookupByEmail": {
        const id = Object.keys(PEOPLE).find((known) => slackUser(known).profile.email === input.email);
        return id ? ok({ user: slackUser(id) }) : json({ ok: false, error: "users_not_found" });
      }
      case "users.list": return ok({ members: [...Object.keys(PEOPLE), "UBOT"].map(slackUser) });
      // Waka does not ask for im:write.
      case "conversations.open": return json({ ok: false, error: "missing_scope" });
      case "conversations.list": return ok({ channels: [] });
      case "conversations.info": return ok({ channel: { id: input.channel, is_im: true, user: reader, is_shared: false } });
      case "conversations.members": return ok({ members: [reader, "UBOT"] });
      case "conversations.history": case "conversations.replies": return ok({ messages: [], has_more: false });
      case "chat.postMessage": {
        const ts = `${Math.floor(Date.now() / 1000)}.${String(posts.length).padStart(6, "0")}`;
        posts.push({ to: reader, ts, text: input.markdown_text ?? input.text ?? "", blocks: JSON.parse(input.blocks ?? "[]") });
        return ok({ channel: "D" + reader, ts, message: { ts } });
      }
      default: return ok();
    }
  } });
  const connector = await startFakeConnector();
  connector.addServices(SERVICES);
  const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...base } = t.stack.env;
  const origin = slack.env.WAKA_E2E_SLACK_ORIGIN;
  const web = await t.stack.startWeb("web-phone-onboarding", {
    ...base, ...slack.env, ...connector.env, SLACK_API_URL: origin + "/api/", WAKA_E2E_GATEWAY_ORIGIN: origin, WAKA_MODEL: MODEL, AI_GATEWAY_API_KEY: "test-gateway-key",
    WAKA_FLAG_PHONE_ONBOARDING: "1",
  }, { cleanEnv: true });
  const written = (to, text) => posts.filter((post) => post.to === to && `${post.text}\n${JSON.stringify(post.blocks)}`.includes(text));
  return {
    url: web.url, written, replaced, operations: slack.operations,
    /** Someone's own link, from the button under the invitation in their DM. */
    invitationLink: (user) => written(user, "Get started")[0].blocks.find(({ type }) => type === "actions").elements[0].url,
    /** Every service's sign-in page approves at once and comes back. Playwright routes no redirect, so this changes the one that leads there. */
    approves: (page) => page.context().route("**/api/connect/start", async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      const headers = response.headers();
      await route.fulfill({ response, headers: { ...headers, location: headers.location.replace("https://oauth.example.test/", `${connector.origin}/oauth/`) } });
    }),
    /** Presses the button under a message, as Slack reports it. */
    async press(user, { ts, blocks }) {
      const [button] = blocks.find(({ type }) => type === "actions").elements;
      const body = new URLSearchParams({ payload: JSON.stringify({
        type: "block_actions", api_app_id: "AE2E", team: { id: teamId }, user: { id: user }, channel: { id: "D" + user }, message: { ts, blocks },
        response_url: `https://hooks.slack.com/actions/${teamId}/1/x`, actions: [button],
      }) }).toString();
      const timestamp = String(Math.floor(Date.now() / 1000));
      const signature = createHmac("sha256", slack.env.SLACK_SIGNING_SECRET).update(`v0:${timestamp}:${body}`).digest("hex");
      const response = await fetch(web.url + "/eve/v1/slack", { method: "POST", body, headers: {
        "content-type": "application/x-www-form-urlencoded", "x-slack-request-timestamp": timestamp, "x-slack-signature": "v0=" + signature,
      } });
      t.assert.equal(response.status, 200, await response.text());
    },
    async stop() {
      await web.stop();
      await connector.close();
      await slack.close();
    },
  };
}

async function shot(t, page, name, caption) {
  await page.evaluate(() => document.fonts.ready.then(() => true));
  t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${name} fits its screen`);
  await t.screenshot(page, name, { caption, fullPage: false });
}

test("phone: a colleague invited in Slack says where they work, connects a tool and gets an update in their DM", async (t) => {
  const daniel = await t.user("Daniel Reed");
  const team = await t.team(daniel, "Northshore");
  const site = await startSite(t, { email: daniel.email, reply: () => MORNING });
  try {
    const admin = await t.page(daniel);
    await admin.goto(`${site.url}/api/orgs/${team.id}/channels/slack/install`);
    await admin.getByRole("link", { name: "Allow", exact: true }).click();
    await admin.waitForURL(/slack=connected/, { timeout: 90_000 });
    const invited = await fetch(`${site.url}/api/orgs/${team.id}/channels/slack/people`, {
      method: "POST", headers: { cookie: daniel.cookie, origin: site.url, "content-type": "application/json" }, body: JSON.stringify({ ids: ["UMIA", "ULEO"] }),
    });
    t.assert.deepEqual((await invited.json()).sent.sort(), ["ULEO", "UMIA"]);
    const colleagues = () => t.query(`SELECT id, "userId", department FROM member WHERE "organizationId" = $1 AND "userId" <> $2`, [team.id, daniel.userId]);

    const phone = await t.page(null, { viewport: PHONE, touch: true, userAgent: SAFARI });
    await site.approves(phone);
    await phone.goto(site.invitationLink("UMIA"));
    await phone.getByRole("heading", { name: "What's your role?" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await colleagues(), [], "opening the link adds nobody to the team");
    await shot(t, phone, "role", "Get started in Setall's Slack message opens this page. Mia needs no Setall account. First she says where she works.");
    await phone.getByRole("button", { name: "Marketing", exact: true }).click();
    await phone.getByRole("heading", { name: "Connect a tool" }).waitFor();
    const [mia, ...others] = await colleagues();
    t.assert.deepEqual([mia.department, others], ["marketing", []]);
    // Someone she forwards the link to must see whose account theirs would become.
    await phone.getByText("Only Mia Torres can use the accounts connected here").waitFor();
    await phone.getByText("This link is for Mia Torres only.").waitFor();
    await shot(t, phone, "tools", "Tools that suit marketing come first.");
    await phone.getByRole("button", { name: /^Analytics/ }).click();
    await phone.getByText("Your first update will be in Slack in a few minutes.").waitFor({ timeout: 60_000 });
    await shot(t, phone, "connected", "After the sign-in at Google she is back here. The account is hers alone, and her first update is on its way.");
    t.assert.deepEqual(await t.query(`SELECT provider, status, "ownerMemberId" FROM connection WHERE "organizationId" = $1`, [team.id]),
      [{ provider: "google_analytics", status: "active", ownerMemberId: mia.id }]);

    // The update is due.
    const task = async () => (await t.query(`SELECT id, status, kind, visibility, weekdays, "minuteOfDay" FROM reminder WHERE "createdByUserId" = $1`, [mia.userId]))[0];
    const { id, ...planned } = await task();
    t.assert.deepEqual(planned, { status: "active", kind: "once", visibility: "personal", weekdays: [], minuteOfDay: null });
    await t.query(`UPDATE reminder SET "localStart" = date_trunc('minute', now() AT TIME ZONE "timeZone"), "nextRunAt" = date_trunc('minute', now() AT TIME ZONE 'UTC') WHERE id = $1`, [id]);
    const tick = await fetch(site.url + "/eve/v1/dev/schedules/reminders", { method: "POST" });
    t.assert.equal(tick.status, 200, await tick.text());
    const [update] = await waitFor(() => { const sent = site.written("UMIA", "Here's your first update"); return sent.length && sent; }, { timeout: 90_000, message: "the first update in her DM" });
    t.assert.match(JSON.stringify(update.blocks), /2,140 people visited yesterday/);
    await site.press("UMIA", update);
    await waitFor(async () => (await task()).kind === "weekly", { message: "the update to come every weekday" });
    t.assert.deepEqual(await task(), { id, status: "active", kind: "weekly", visibility: "personal", weekdays: [1, 2, 3, 4, 5], minuteOfDay: 510 });
    await waitFor(() => site.replaced.length, { message: "the message to lose its button" });
    t.assert.match(JSON.stringify(site.replaced), /2,140 people visited yesterday.*Every weekday at 8:30/);

    // Leo wants no messages.
    const other = await t.page(null, { locale: "zh", viewport: { width: 375, height: 812 }, touch: true, userAgent: SAFARI });
    await other.goto(site.invitationLink("ULEO"));
    await other.getByRole("heading", { name: "你做哪方面的工作？" }).waitFor({ timeout: 60_000 });
    await shot(t, other, "role-zh", "The same page in Chinese at 375 px, for Leo.");
    await other.getByRole("button", { name: "不再接收 Setall 的消息", exact: true }).click();
    await other.getByRole("heading", { name: "好的" }).waitFor();
    t.assert.equal((await colleagues()).length, 1, "stopping adds nobody to the team");
    await shot(t, other, "stopped-zh", "Leo wants no messages. Setall no longer writes to him by itself, and he can take that back.");
    await other.getByRole("button", { name: "撤销", exact: true }).click();
    // He skips the question. It does not come back, and he can still stop the messages.
    await other.getByRole("button", { name: "先跳过", exact: true }).click();
    await other.getByRole("heading", { name: "连接一个工具" }).waitFor();
    t.assert.deepEqual((await colleagues()).map(({ department }) => department).sort(), ["marketing", "other"]);
    await other.goto(site.invitationLink("ULEO"));
    await other.getByRole("heading", { name: "连接一个工具" }).waitFor();
    await shot(t, other, "skipped-zh", "Leo skipped the question, so tools that suit every job come first. He is not asked again.");
    await other.getByRole("button", { name: "不再接收 Setall 的消息", exact: true }).click();
    await other.getByRole("heading", { name: "好的" }).waitFor();
    t.assert.deepEqual([...phone.errors, ...other.errors], []);
  } finally {
    await site.stop();
  }
}, { timeout: 420_000 });

test("phone: someone from an ad reads a first report, gets it in Slack, invites colleagues and goes on in Safari", async (t) => {
  const email = `e2e-daniel-${t.uid()}@example.test`;
  const written = Promise.withResolvers();
  const requests = [];
  const site = await startSite(t, { email, reply: async (prompt) => {
    if (!prompt.includes("Answer with the report and nothing else")) return "Hello from Setall.";
    requests.push(prompt);
    await written.promise;
    return prompt.includes("Read the emails") ? EMAILS : VISITORS;
  } });
  try {
    const phone = await t.page(null, { viewport: PHONE, touch: true, userAgent: SAFARI });
    await site.approves(phone);
    await phone.goto(site.url + "/for/shops");
    await phone.getByRole("link", { name: "Continue with email" }).waitFor({ timeout: 60_000 });
    await shot(t, phone, "ad", "An ad for shops opens this page. Continue with Slack makes the account and the team and adds Setall to Slack in one step.");
    await phone.getByRole("link", { name: "Continue with Slack" }).click();
    await phone.getByRole("link", { name: "Allow", exact: true }).click({ timeout: 60_000 });
    await phone.getByRole("heading", { name: "Connect a tool your company uses" }).waitFor({ timeout: 90_000 });
    const [team] = await t.query(`SELECT o.id, o.name, m.role FROM organization o JOIN member m ON m."organizationId" = o.id JOIN "user" u ON u.id = m."userId" WHERE u.email = $1`, [email]);
    t.assert.deepEqual([team.name, team.role], ["Northshore", "admin"]);
    t.assert.deepEqual(
      (await phone.getByRole("listitem").allInnerTexts()).map((row) => row.split("\n")[0]),
      ["Google Analytics", "GitHub", "Gmail", "Google Calendar", "Competitor prices"], "tools by name, and last what needs none",
    );
    await shot(t, phone, "pick", "Daniel connects a tool that his company uses. Each one says what Setall will tell him.");
    await phone.getByRole("button", { name: /^Google Analytics/ }).click();
    await phone.getByRole("heading", { name: "Getting your first update" }).waitFor({ timeout: 60_000 });
    await waitFor(() => requests.length, { timeout: 60_000, message: "the request for the report" });
    await shot(t, phone, "working", "He signed in to Google Analytics, and Setall reads the numbers.");
    written.resolve();

    const reports = () => site.written("UDANIEL", "2,140 visitors");
    const tasks = () => t.query(`SELECT r.kind, r.status, r.visibility, r."minuteOfDay", r.weekdays, c.platform, c."channelId" FROM reminder r JOIN chat c ON c.id = r."chatId" WHERE r."organizationId" = $1`, [team.id]);
    const daily = { kind: "weekly", status: "active", visibility: "personal", minuteOfDay: 510, weekdays: [1, 2, 3, 4, 5, 6, 7], platform: "slack", channelId: "DUDANIEL" };
    await phone.getByText("Sent to you in Slack").waitFor({ timeout: 90_000 });
    await phone.getByRole("heading", { name: "2,140 visitors" }).waitFor();
    await shot(t, phone, "report", "The first report is on the page and in his own Slack DM. The next one comes at 8:30.");
    t.assert.equal(reports().length, 1);
    t.assert.match(JSON.stringify(reports()), /Every day at 8:30/);
    t.assert.deepEqual(await tasks(), [daily]);
    await phone.reload();
    await phone.getByText("The next one comes to you in Slack").waitFor({ timeout: 60_000 });
    t.assert.deepEqual([requests.length, reports().length, (await tasks()).length], [1, 1, 1], "opening the page again asks, sends and creates nothing");
    await phone.getByRole("button", { name: "Change time" }).click();
    await phone.locator("input[type=time]").fill("07:45");
    await shot(t, phone, "time", "He can have it at another time or turn it off.");
    await phone.getByRole("button", { name: "Save", exact: true }).click();
    await phone.getByText(/^Every day at 7:45/).waitFor();
    t.assert.deepEqual(await tasks(), [{ ...daily, minuteOfDay: 465 }]);

    await phone.getByRole("link", { name: "Continue", exact: true }).click();
    await phone.getByText("Everyone, 2 people").waitFor({ timeout: 60_000 });
    await shot(t, phone, "invite", "Then he can have Setall write to colleagues. Everyone is chosen at first.");
    await phone.getByRole("button", { name: "Invite all 2 people" }).waitFor();
    await phone.getByRole("button", { name: /^Everyone, 2/ }).click();
    const all = phone.getByRole("checkbox", { name: "All 2" });
    t.assert.equal(await all.isChecked(), true);
    await all.uncheck();
    await phone.getByRole("button", { name: "Done", exact: true }).waitFor();
    await all.check();
    await shot(t, phone, "people", "He chooses who gets a message.");
    await phone.getByRole("button", { name: "Done, 2 people" }).click();
    await phone.getByRole("button", { name: "See it" }).click();
    await phone.getByText(/^Hi Leo, I'm Setall/).waitFor();
    await shot(t, phone, "message", "He sees the message before it goes out.");
    await phone.getByRole("dialog").getByRole("button", { name: "Close" }).click();
    t.assert.deepEqual([site.written("UMIA", "I'm Setall"), site.written("ULEO", "I'm Setall")], [[], []]);
    await phone.getByRole("button", { name: "Invite all 2 people" }).click();
    await phone.getByRole("heading", { name: "You're all set" }).waitFor({ timeout: 60_000 });
    t.assert.deepEqual([site.written("UMIA", "Get started").length, site.written("ULEO", "Get started").length], [1, 1]);
    await shot(t, phone, "sent", "Mia and Leo have a message in Slack.");

    // Inside Instagram, Google signs nobody in. A link takes him on to Safari, which does not know him.
    const inside = await t.page(null, { viewport: PHONE, touch: true, userAgent: INSTAGRAM });
    await inside.context().addCookies(await phone.context().cookies());
    await inside.goto(site.url + "/start");
    await inside.getByRole("button", { name: /^Gmail/ }).click({ timeout: 60_000 });
    const leave = await inside.getByRole("link", { name: /^Open in Safari/ }).getAttribute("href");
    await shot(t, inside, "leave", "Inside Instagram, Google signs nobody in. Setall offers to go on in Safari.");
    const link = new URL(leave).searchParams.get("url");
    const safari = await t.page(null, { viewport: PHONE, touch: true, userAgent: SAFARI });
    await site.approves(safari);
    await safari.goto(link);
    await safari.getByText("Daniel Reed").first().waitFor({ timeout: 60_000 });
    await shot(t, safari, "handoff", "Safari does not know him yet. The page says whose sign-in it is.");
    await safari.getByRole("button", { name: "Continue to Gmail" }).click();
    await safari.getByRole("heading", { name: "3 emails to answer" }).waitFor({ timeout: 90_000 });
    await safari.getByText("Sent to you in Slack").waitFor({ timeout: 60_000 });
    await shot(t, safari, "safari", "He goes on in Safari, signed in, with the tool he picked inside Instagram.");
    const again = await t.page(null, { viewport: PHONE, touch: true, userAgent: SAFARI });
    await again.goto(link);
    await again.waitForURL((url) => url.pathname === "/login");
    t.assert.deepEqual([...phone.errors, ...inside.errors, ...safari.errors], []);
  } finally {
    written.resolve();
    await site.stop();
  }
}, { timeout: 420_000 });

test("phone: while new teams need an approved application, an ad leads to the form and nothing behind it makes a team", async (t) => {
  const email = `e2e-daniel-${t.uid()}@example.test`;
  const site = await startSite(t, { email, reply: () => "Hello from Setall." });
  try {
    const phone = await t.page(null, { viewport: PHONE, touch: true, userAgent: SAFARI });
    await phone.goto(site.url + "/for/shops");
    const apply = phone.getByRole("link", { name: "Apply for early access", exact: true });
    await apply.waitFor({ timeout: 60_000 });
    t.assert.equal(await phone.getByText("Continue with").count(), 0);
    await shot(t, phone, "apply", "While Setall is in early access, the ad's page leads to the application.");
    await apply.click();
    await phone.waitForURL(site.url + "/apply?from=for-shops", { timeout: 60_000 });

    // The addresses that the page has at other times still answer.
    await phone.goto(site.url + "/api/slack/install?from=start");
    await phone.getByRole("link", { name: "Allow", exact: true }).click();
    await phone.waitForURL(site.url + "/apply", { timeout: 60_000 });
    t.assert.equal(site.operations.at(-1), "/api/apps.uninstall", "Setall leaves the workspace");
    t.assert.deepEqual(await t.query(`SELECT id FROM "user" WHERE email = $1`, [email]), []);

    await phone.goto(site.url + "/start");
    await phone.getByLabel("Work email").fill(email, { timeout: 60_000 });
    const after = t.mailCursor();
    await phone.getByRole("button", { name: "Continue with email" }).click();
    await phone.getByLabel("Code from your email", { exact: true }).fill(await t.latestSignInCode(email, { after }));
    const notice = phone.getByRole("heading", { name: "Your team isn’t on Setall yet." });
    await notice.waitFor({ timeout: 60_000 });
    await shot(t, phone, "no-team", "Someone who signs in without an approved application has no team, and reads how to get one.");
    await phone.goto(site.url + "/for/shops");
    await phone.getByRole("link", { name: "Open console", exact: true }).click();
    await notice.waitFor({ timeout: 60_000 });
    t.assert.deepEqual(await t.query(`SELECT m.id FROM member m JOIN "user" u ON u.id = m."userId" WHERE u.email = $1`, [email]), []);
    t.assert.deepEqual(phone.errors, []);
  } finally {
    await site.stop();
  }
}, { earlyAccess: true, billing: true, timeout: 240_000 });

for (const earlyAccess of [false, true]) test(`web: someone signed in with another address reads which account has their team, and gets no second one${earlyAccess ? ", while new teams need an approved application" : ""}`, async (t) => {
  const own = await t.user("Daniel Reed");
  // This account is older than early access.
  if (earlyAccess) await t.query(`UPDATE "user" SET "createdAt" = '2019-01-01' WHERE email = $1`, [own.email]);
  const team = await t.team(own, "Northshore");
  const hidden = await t.user("Daniel");
  const site = await startSite(t, { email: own.email, reply: () => "Hello from Setall." });
  const teams = async () => (await t.query(`SELECT u.email, m."organizationId" FROM member m JOIN "user" u ON u.id = m."userId" WHERE u.email = ANY($1)`, [[own.email, hidden.email]]))
    .map((row) => [row.email, row.organizationId]);
  try {
    // From the public Slack page, and from an ad.
    for (const [query, viewport] of [["", undefined], ["?from=start", PHONE]]) {
      const page = await t.page(hidden, { viewport });
      await page.goto(site.url + "/api/slack/install" + query);
      await page.getByRole("link", { name: "Allow", exact: true }).click();
      const notice = page.getByText("Your Slack email already has a Setall account. Sign in with that email first, then add Setall to Slack.");
      await notice.waitFor({ timeout: 60_000 });
      // The page stays, and nothing made a team on the way to it.
      await page.getByRole("heading", { name: earlyAccess ? "Your team isn’t on Setall yet." : "Create your team" }).waitFor();
      await shot(t, page, query ? "refused-ad" : "refused", "Slack was not added: the page says which account to use.");
      t.assert.equal(new URL(page.url()).pathname, "/onboarding/org");
      t.assert.deepEqual(await teams(), [[own.email, team.id]]);
      t.assert.equal(site.operations.at(-1), "/api/apps.uninstall", "Setall leaves the workspace");

      if (!query) continue;
      // Signing out leads to sign-in, and the right account opens its own team.
      await page.getByRole("button", { name: "Sign out" }).click();
      await page.getByLabel("Work email").fill(own.email, { timeout: 60_000 });
      const after = t.mailCursor();
      await page.getByRole("button", { name: "Continue with email" }).click();
      await page.getByLabel("Code from your email", { exact: true }).fill(await t.latestSignInCode(own.email, { after }));
      await page.waitForURL((url) => ["/start", "/chat", "/setup"].includes(url.pathname), { timeout: 60_000 });
      t.assert.deepEqual(await teams(), [[own.email, team.id]]);
    }
  } finally {
    await site.stop();
  }
}, { earlyAccess, billing: earlyAccess, timeout: 300_000 });

test("phone: without the flag an ad's page is not found, and the steps after it lead a member to chat", async (t) => {
  for (const path of ["/for/shops", "/zh/for/shops"]) t.assert.equal((await t.request(path)).status, 404, path);
  const daniel = await t.user("Daniel Reed");
  await t.team(daniel, "Northshore");
  const phone = await t.page(daniel, { viewport: PHONE, touch: true, userAgent: SAFARI });
  for (const path of ["/start", "/start/visitors", "/start/invite"]) {
    await phone.goto(path);
    await phone.waitForURL((url) => url.pathname === "/chat");
  }
  t.assert.deepEqual(phone.errors, []);
});
