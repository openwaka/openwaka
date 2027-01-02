// Every app on Chat apps has the same row, and Manage opens the same skeleton. A new app belongs in APPS below: these
// tests list what the page shows, so an app with its own buttons, height or way to disconnect fails here.
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";

import { test } from "../harness.mjs";

const PERSONAL = ["WhatsApp", "Telegram", "iMessage"], TEAM = ["Slack", "Microsoft Teams"], APPS = [...PERSONAL, ...TEAM];
const PAGES = { Slack: "/channels/slack", "Microsoft Teams": "/channels/teams" };
const WIDTHS = [1280, 375];
const line = "+14155550100";
const catalog = [{ id: "anthropic/claude-sonnet-5.6", name: "Claude Sonnet 5.6", tier: "balanced" }];
const policy = { allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview" };
const slackChannels = {
  workspaceName: "Northwind", slackTeamId: "TCONSISTENT", externalPermissionsEnabled: true, allowExternalChannels: true, defaultAllowExternalPrompt: false, replyWithoutMention: true, catalog,
  channels: [
    { id: "C1", name: "acme-partners", isPrivate: false, isExternal: true, policy },
    { id: "C2", name: "launch", isPrivate: false, isExternal: false, policy: { ...policy, threadReplyMode: "auto", newPostsMode: "auto" } },
    { id: "C3", name: "finance", isPrivate: true, isExternal: false, policy: { ...policy, threadReplyMode: "auto", newPostsMode: "auto", replyWithoutMention: false } },
  ],
};
const teamsSettings = {
  connectionId: "connection", catalog, access: { allowed: ["alex@northwind.example"], blocked: [] },
  channels: ["General", "Deals"].map((name) => ({ id: name, name, teamId: "sales", teamName: "Sales", defaultModel: null })),
};

/** One web with all five apps set up, and a page signed in as `user` on it. */
async function withAllApps(t, team, run) {
  // Telegram's Bot API, so the page can read the bot's name and register the webhook.
  const telegram = createServer((req, res) => {
    req.resume();
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ ok: true, result: req.url.endsWith("/getMe") ? { id: 1, is_bot: true, first_name: "Setall", username: "WakaE2eBot" } : true }));
  }).listen(0, "127.0.0.1");
  await once(telegram, "listening");
  // Teams needs an HTTPS deployment. This local server models one behind a TLS terminator.
  const origin = "https://localhost";
  const pages = [];
  let web;
  try {
    web = await t.stack.startWeb("chat-apps-consistency", {
      BETTER_AUTH_URL: origin,
      TELEGRAM_BOT_TOKEN: "123456:e2e-consistency-token", WAKA_E2E_TELEGRAM_ORIGIN: `http://127.0.0.1:${telegram.address().port}`,
      LINQ_PHONE_NUMBER: line, LINQ_API_KEY: "e2e-linq-api-key", LINQ_WEBHOOK_SECRET: `whsec_${Buffer.from("e2e-linq-webhook-secret").toString("base64")}`,
      SLACK_CLIENT_ID: "e2e-slack-client", SLACK_CLIENT_SECRET: "e2e-slack-secret", SLACK_SIGNING_SECRET: "e2e-slack-signing-secret",
      WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: team.id,
      TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(), WAKA_FLAG_TEAMS_CHANNEL: team.id, WAKA_FLAG_TEAMS_EXTERNAL_PERMISSIONS: team.id,
      TEAMS_GRAPH_APP_ID: randomUUID(), TEAMS_GRAPH_CERTIFICATE: "local-test-certificate", TEAMS_GRAPH_PRIVATE_KEY: "local-test-private-key",
    });
    const signedIn = async (user, locale = "en", width = 1280) => {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
      const page = await t.page(user, { locale, viewport: { width, height: 900 } });
      pages.push(page);
      page.writes = [];
      await page.route("**/api/**", async (route) => {
        const request = route.request();
        if (request.method() === "GET") return route.continue();
        page.writes.push(`${request.method()} ${new URL(request.url()).pathname}`);
        await route.fulfill({ response: await route.fetch({ headers: { ...request.headers(), origin } }) });
      });
      // The channel lists come from Slack and Teams. Their own specs exercise the real routes. This one keeps what is saved.
      const slack = structuredClone(slackChannels);
      await page.route("**/channels/slack/channels", (route) => {
        const body = route.request().postDataJSON();
        if (body?.allowExternalChannels !== undefined) slack.allowExternalChannels = body.allowExternalChannels;
        if (body?.defaultAllowExternalPrompt !== undefined) slack.defaultAllowExternalPrompt = body.defaultAllowExternalPrompt;
        const policies = {};
        for (const { channelId, ...change } of body?.updates ?? []) {
          const channel = slack.channels.find(({ id }) => id === channelId);
          Object.assign(channel.policy, change);
          if (change.allowExternalPrompt !== undefined) {
            channel.policy.allowExternalPromptOverride = change.allowExternalPrompt === slack.defaultAllowExternalPrompt ? null : change.allowExternalPrompt;
          }
          if (channel.policy.allowExternalPrompt) channel.policy.threadReplyMode = "auto";
          policies[channelId] = channel.policy;
        }
        return route.fulfill({ json: route.request().method() === "GET" ? slack : { policies } });
      });
      await page.route("**/channels/teams/settings", (route) => route.fulfill({ json: teamsSettings }));
      for (const pair of user.cookies) {
        const index = pair.indexOf("=");
        await page.context().addCookies([{ name: "__Secure-" + pair.slice(0, index), value: pair.slice(index + 1), secure: true, domain: "localhost", path: "/" }]);
      }
      return page;
    };
    // The first request compiles each route. Do that outside the pages' own timeouts.
    for (const path of ["/channels", ...Object.values(PAGES), ...["", "/slack", "/teams", "/telegram", "/imessage", "/whatsapp"].map((app) => `/api/orgs/${team.id}/channels${app}`)]) {
      await (await fetch(web.url + path, { redirect: "manual" })).arrayBuffer();
    }
    await run({ url: web.url, signedIn });
  } finally {
    // Close this web's pages first, so Next's dev reload socket doesn't log refused reconnects after it stops.
    for (const page of pages) await page.close().catch(() => {});
    await web?.stop();
    telegram.close();
  }
}

async function connectAll(t, admin, team) {
  const [{ id }] = await t.query('SELECT id FROM member WHERE "organizationId" = $1 AND "userId" = $2', [team.id, admin.userId]);
  const number = String(Date.now()).slice(-9);
  await t.query('INSERT INTO whatsapp_binding ("memberId", "waUserId", "boundAt", "teamNumber") VALUES ($1, $2, now(), $3)', [id, "55" + number, t.stack.env.WHATSAPP_DISPLAY_NUMBER]);
  await t.query('INSERT INTO telegram_binding ("memberId", "telegramUserId", "boundAt") VALUES ($1, $2, now())', [id, number]);
  await t.query('INSERT INTO imessage_binding ("memberId", handle, "threadId", line, "boundAt") VALUES ($1, $2, $3, $4, now())', [id, "+15" + number, "linq:" + randomUUID(), line]);
  await t.query(`INSERT INTO slack_connection (id, "organizationId", "slackTeamId", "slackTeamName", "appId", "botUserId", "botTokenSealed", "createdById", "updatedAt")
    VALUES ($1, $2, $3, 'Northwind', 'AAPP', 'UBOT', 'sealed', $4, now())`, [randomUUID(), team.id, "T" + number, admin.userId]);
  await t.query('INSERT INTO teams_connection (id, "organizationId", "teamsTenantId", "createdById", "botId", "serviceUrl") VALUES ($1, $2, $3, $4, $5, $6)',
    [randomUUID(), team.id, randomUUID(), admin.userId, "28:" + randomUUID(), "https://smba.trafficmanager.net/emea/"]);
}

const settled = (page) => page.waitForFunction(() => document.querySelector("main h1") && !document.querySelector("main [data-slot=skeleton]"));

async function openList(page, url, apps = APPS) {
  await page.goto(url + "/channels");
  // Microsoft Teams has no placeholder while its status loads, so waiting for placeholders to go can miss its row.
  for (const app of apps) await page.getByRole("region", { name: app, exact: true }).waitFor();
  await settled(page);
}

/** Every app the page lists: its name, status, actions in order and height. */
const rows = (page) => page.locator("main section[aria-labelledby] section[aria-label]").evaluateAll((sections) => sections.map((section) => ({
  app: section.getAttribute("aria-label"),
  status: section.querySelector("p").textContent,
  actions: [...section.querySelectorAll("a, button, [role=switch], input:not([type=hidden])")].map((element) => element.textContent.trim()),
  height: section.getBoundingClientRect().height,
})));

const fits = (page) => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth);

test("Chat apps: all five connected apps have the same row, and each Disconnect asks first", async (t) => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  await connectAll(t, admin, team);
  await withAllApps(t, team, async ({ url, signedIn }) => {
    const page = await signedIn(admin);
    await openList(page, url);
    const list = await rows(page);
    t.assert.deepEqual(list.map(({ app, actions }) => [app, actions]), APPS.map((app) => [app, ["Open chat", "Manage"]]));
    t.assert.equal(new Set(list.map(({ height }) => height)).size, 1, `equal heights: ${JSON.stringify(list)}`);
    for (const { app, status } of list) t.assert.match(status, app === "Slack" ? /^Connected to Northwind · / : /^Connected · /);
    const main = page.getByRole("main");
    t.assert.equal(await main.getByRole("switch").count(), 0, "settings are behind Manage");
    t.assert.equal(await main.getByRole("button", { name: /Disconnect|Unlink/ }).count(), 0, "Disconnect is behind Manage");
    const row = (app) => main.getByRole("region", { name: app, exact: true });

    for (const app of APPS) {
      await row(app).getByText("Manage", { exact: true }).click();
      const path = PAGES[app];
      const place = path ? main : page.getByRole("dialog", { name: app });
      const disconnect = place.getByRole("button", { name: "Disconnect", exact: true });
      await disconnect.waitFor();
      t.assert.equal(new URL(page.url()).pathname, path ?? "/channels");
      if (path) {
        await settled(page);
        t.assert.equal(await main.getByRole("heading", { level: 1 }).textContent(), app);
        t.assert.deepEqual(await main.getByRole("heading", { level: 2 }).allTextContents(), ["Connection", "Access", "Channels"]);
        t.assert.equal(await main.getByRole("button", { name: /save/i }).count(), 0, "every setting saves when it changes");
        // Waka tells admins to reconnect Slack here when it needs a permission the workspace has not granted.
        const reconnect = main.getByRole("link", { name: "Reconnect Slack", exact: true });
        if (app === "Slack") t.assert.equal(await reconnect.getAttribute("href"), `/api/orgs/${team.id}/channels/slack/install`);
        else t.assert.equal(await reconnect.count(), 0);
      } else {
        await place.getByText("Connected", { exact: true }).waitFor();
        t.assert.deepEqual(await place.locator("[data-slot=dialog-footer] button").allTextContents(), ["Disconnect"], "the only Close is the one in the corner");
      }
      await disconnect.click();
      const confirm = page.getByRole("alertdialog", { name: `Disconnect ${app}?` });
      await confirm.getByText(/^(Setall|This removes) /).waitFor();
      if (path) t.assert.match(await confirm.textContent(), /channel triggers.*(deleted|cleared|clears)|clears channel triggers/, "it names what the whole team loses");
      await t.screenshot(page, `disconnect-${app.toLowerCase().replaceAll(" ", "-")}`, { fullPage: false, caption: `${app}: Disconnect asks first and says what stops.` });
      await confirm.getByRole("button", { name: "Cancel" }).click();
      await confirm.waitFor({ state: "detached" });
      if (path) await main.getByRole("link", { name: "Chat apps", exact: true }).click();
      else await place.getByRole("button", { name: "Close", exact: true }).click();
      await row(app).getByText("Manage", { exact: true }).waitFor();
    }
    t.assert.deepEqual(page.writes.filter((write) => write.startsWith("DELETE")), []);

    // The channel dialog has no Save either. People who close it must find what they chose.
    const channel = page.getByRole("dialog", { name: "acme-partners" });
    const openChannel = async () => {
      await page.goto(url + PAGES.Slack);
      await page.getByRole("row", { name: /acme-partners/ }).getByRole("button", { name: "Edit" }).click();
      await channel.waitFor();
    };
    const who = (name) => channel.getByRole("radiogroup", { name: "Who can prompt" }).getByRole("radio", { name });
    const ask = page.getByRole("alertdialog", { name: /acme-partners/ });
    await openChannel();
    t.assert.equal(await channel.getByRole("button", { name: /save/i }).count(), 0, "every choice saves when it is made");
    t.assert.deepEqual(await channel.locator("[data-slot=dialog-footer] button").allTextContents(), ["Close"]);
    await who(/^\+ External/).click();
    t.assert.equal(await ask.getByRole("listitem").count(), 2, "it opens prompts and direct replies, not new posts");
    await ask.getByText(/Guests can manage only Docs they create here/).waitFor();
    await t.screenshot(page, "external-docs", { fullPage: false, caption: "The administrator sees who can use Docs before enabling external questions." });
    await ask.getByRole("button", { name: "Cancel", exact: true }).click();
    await ask.waitFor({ state: "detached" });
    t.assert.equal(await who(/^Members only/).isChecked(), true, "cancelling keeps the old choice");
    await openChannel();
    t.assert.equal(await who(/^Members only/).isChecked(), true);
    await who(/^\+ External/).click();
    await ask.getByRole("button", { name: "Allow", exact: true }).click();
    await channel.getByRole("status").filter({ hasText: "Saved" }).waitFor();
    t.assert.equal(await who(/^\+ External/).isChecked(), true, "the dialog stays open on the new choice");
    await channel.locator("[data-slot=dialog-footer] button").click();
    await channel.waitFor({ state: "detached" });
    await openChannel();
    t.assert.equal(await who(/^\+ External/).isChecked(), true, "it is still on after a reload");

    // Posting controls follow who can prompt, so they wait while that saves.
    let release;
    const held = new Promise((resolve) => { release = resolve; });
    await page.route("**/channels/slack/channels", async (route) => { if (route.request().method() === "PATCH") await held; await route.fallback(); });
    const posting = channel.getByRole("radiogroup", { name: "Posting mode" });
    await who(/^Members only/).click();
    t.assert.equal(await posting.getAttribute("aria-disabled"), "true");
    release();
    await page.waitForFunction((element) => element.getAttribute("aria-disabled") !== "true", await posting.elementHandle());
    await channel.locator("[data-slot=dialog-footer] button").click();
    await channel.waitFor({ state: "detached" });

    // Pausing every external channel is immediate. Resuming opens access again, so it asks first.
    const external = page.getByRole("switch", { name: "Use Setall in Slack Connect channels", exact: true });
    const resume = page.getByRole("alertdialog", { name: "Use Setall in Slack Connect channels" });
    await external.click();
    await page.waitForFunction((element) => element.getAttribute("aria-checked") === "false" && !element.hasAttribute("data-disabled"), await external.elementHandle());
    await external.click();
    await resume.getByText("This resumes Setall in every external channel with its saved permissions.", { exact: true }).waitFor();
    await t.screenshot(page, "resume-external", { fullPage: false, caption: "Resuming Setall in external channels asks first" });
    await resume.getByRole("button", { name: "Cancel", exact: true }).click();
    await resume.waitFor({ state: "detached" });
    t.assert.equal(await external.isChecked(), false, "cancelling keeps them paused");

    // Pausing only blocks editing if there is no model to choose.
    const edit = page.getByRole("button", { name: "Edit", exact: true });
    for (const models of [catalog, []]) {
      if (!models.length) {
        await page.route("**/channels/slack/channels", route => route.fulfill({ json: { ...slackChannels, catalog: [] } }), { times: 1 });
        await page.getByRole("button", { name: "Refresh" }).click();
        await page.getByText("This deployment uses a single custom model endpoint.").waitFor();
      }
      for (const width of [1440, 390]) {
        await page.setViewportSize({ width, height: 900 });
        t.assert.equal(await edit.isEnabled(), models.length > 0);
      }
    }
    await page.setViewportSize({ width: 1280, height: 900 });
    await external.click();
    await resume.getByRole("button", { name: "Turn on", exact: true }).click();
    await page.waitForFunction((element) => element.getAttribute("aria-checked") === "true", await external.elementHandle());
    t.assert.deepEqual(page.errors, []);

    for (const [locale, manage, edit, outsiders] of [
      ["en", "Manage", "Edit", /^\+ External/], ["zh", "管理", "编辑", /^\+ 外部成员/],
      ["pt-BR", "Gerenciar", "Editar", /^\+ Externos/], ["de", "Verwalten", "Bearbeiten", /^\+ Extern/],
    ]) for (const width of WIDTHS) {
      const view = await signedIn(admin, locale, width);
      const shot = (name, caption) => t.screenshot(view, `${name}-${locale}-${width}`, { caption: `${caption} (${locale}, ${width}px)` });
      await openList(view, url);
      const translated = await rows(view);
      t.assert.equal(new Set(translated.map(({ actions }) => actions.join())).size, 1, JSON.stringify(translated));
      if (width === 1280) t.assert.equal(new Set(translated.map(({ height }) => height)).size, 1, JSON.stringify(translated));
      t.assert.ok(await fits(view), "no horizontal scroll");
      await shot("list-connected", "Every app connected");
      if (locale === "en" || locale === "zh") {
        for (const app of PERSONAL) {
          await view.getByRole("region", { name: app, exact: true }).getByRole("button", { name: manage, exact: true }).click();
          const dialog = view.getByRole("dialog", { name: app });
          // WhatsApp and iMessage read their details after opening.
          await view.waitForLoadState("networkidle");
          await t.screenshot(view, `dialog-${app.toLowerCase()}-${locale}-${width}`, { fullPage: false, caption: `Manage ${app} (${locale}, ${width}px)` });
          await view.keyboard.press("Escape");
          await dialog.waitFor({ state: "detached" });
        }
      }
      for (const [app, path] of Object.entries(PAGES)) {
        await view.goto(url + path);
        await view.getByRole("heading", { level: 2 }).nth(2).waitFor();
        await settled(view);
        t.assert.ok(await fits(view), `${app}: no horizontal scroll`);
        await shot(`settings-${path.split("/").at(-1)}`, `${app} settings`);
        if (app !== "Slack") continue;
        await view.getByRole("button", { name: edit, exact: true }).filter({ visible: true }).first().click();
        const channelDialog = view.getByRole("dialog", { name: "acme-partners" });
        await channelDialog.waitFor();
        await t.screenshot(view, `dialog-channel-${locale}-${width}`, { fullPage: false, caption: `One Slack channel: every choice saves at once (${locale}, ${width}px)` });
        await channelDialog.getByRole("radio", { name: outsiders }).click();
        await view.getByRole("alertdialog").waitFor();
        await t.screenshot(view, `confirm-channel-${locale}-${width}`, { fullPage: false, caption: `Letting outsiders prompt Setall asks first (${locale}, ${width}px)` });
      }
      t.assert.deepEqual(view.errors, []);
    }
  });
}, { timeout: 420_000 });

test("Chat apps: apps that are not connected have one button, and failed reads are said once, with one Retry", async (t) => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  await withAllApps(t, team, async ({ url, signedIn }) => {
    for (const locale of ["en", "zh"]) for (const width of WIDTHS) {
      const [status, connect, add, retry] = locale === "en" ? ["Not connected", "Connect", "Add to Slack", "Retry"] : ["未连接", "连接", "添加到 Slack", "重试"];
      const page = await signedIn(admin, locale, width);
      const shot = (name, caption, options) => t.screenshot(page, `${name}-${locale}-${width}`, { caption: `${caption} (${locale}, ${width}px)`, ...options });
      await openList(page, url);
      const list = await rows(page);
      t.assert.deepEqual(list.map((row) => [row.app, row.status, row.actions]), APPS.map((app) => [app, status, [app === "Slack" ? add : connect]]));
      if (width === 1280) t.assert.equal(new Set(list.map(({ height }) => height)).size, 1, JSON.stringify(list));
      t.assert.ok(await fits(page), "no horizontal scroll");
      await shot("list-not-connected", "No app connected");

      for (const app of PERSONAL) {
        await page.getByRole("region", { name: app, exact: true }).getByRole("button", { name: connect, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: app });
        await dialog.getByRole("img").first().waitFor();
        await shot(`connect-${app.toLowerCase()}`, `Connect ${app}`, { fullPage: false });
        await page.keyboard.press("Escape");
        await dialog.waitFor({ state: "detached" });
      }

      const statuses = /\/api\/orgs\/[^/]+\/channels(\/(slack|teams|telegram|imessage))?$/;
      const offline = (route) => route.abort("internetdisconnected");
      await page.route(statuses, offline);
      // Not everyone has Microsoft Teams, so its row waits for an answer.
      const listed = APPS.filter((app) => app !== "Microsoft Teams"), unread = locale === "en" ? "Couldn't load" : "没有加载出来";
      await page.goto(url + "/channels");
      await page.waitForFunction(({ count, unread }) => [...document.querySelectorAll("main section[aria-label] p")].filter((status) => status.textContent === unread).length === count, { count: listed.length, unread });
      t.assert.deepEqual((await rows(page)).map((row) => [row.app, row.status, row.actions]), listed.map((app) => [app, unread, []]));
      t.assert.equal(await page.getByRole("main").getByRole("alert").count(), 1, "one error for all of them");
      await shot("list-error", "No status could be read");
      await page.unroute(statuses, offline);
      await page.getByRole("main").getByRole("button", { name: retry, exact: true }).click();
      for (const app of APPS) await page.getByRole("region", { name: app, exact: true }).getByText(status, { exact: true }).waitFor();
      await settled(page);
      t.assert.equal(await page.getByRole("main").getByRole("alert").count(), 0);
      t.assert.deepEqual((await rows(page)).map((row) => row.status), APPS.map(() => status));
      t.assert.deepEqual(page.errors.filter((error) => !/channels/.test(error)), []);
    }
  });
}, { timeout: 420_000 });

test("Chat apps: apps the deployment has not set up look the same", async (t) => {
  const admin = await t.user("Morgan Lee");
  const team = await t.team(admin, "Northwind");
  const member = await t.member(admin, team, "Alex Chen");
  const web = await t.stack.startWeb("chat-apps-not-set-up", { WHATSAPP_ACCESS_TOKEN: "", WHATSAPP_PHONE_NUMBER_ID: "", WHATSAPP_APP_SECRET: "", WHATSAPP_VERIFY_TOKEN: "" });
  const pages = [];
  try {
    for (const [user, locale, guide] of [[admin, "en", "Setup guide"], [admin, "zh", "设置指南"], [member, "en"]]) for (const width of WIDTHS) {
      await t.query('UPDATE "user" SET locale = $1 WHERE id = $2', [locale, user.userId]);
      const page = await t.page(user, { locale, viewport: { width, height: 900 } });
      pages.push(page);
      await openList(page, web.url, [...PERSONAL, "Slack"]);
      const list = await rows(page);
      // Microsoft Teams is listed only for a team that is offered it.
      t.assert.deepEqual(list.map(({ app, actions }) => [app, actions]), [...PERSONAL, "Slack"].map((app) => [app, guide ? [guide] : []]));
      if (width === 1280) t.assert.equal(new Set(list.map(({ height }) => height)).size, 1, JSON.stringify(list));
      t.assert.ok(await fits(page), "no horizontal scroll");
      const role = user === admin ? "admin" : "member";
      await t.screenshot(page, `list-not-set-up-${role}-${locale}-${width}`, { caption: `No app set up, as an ${role === "admin" ? "admin" : "ordinary member"} sees it (${locale}, ${width}px)` });
      t.assert.deepEqual(page.errors, []);
    }
  } finally {
    for (const page of pages) await page.close().catch(() => {});
    await web.stop();
  }
}, { timeout: 240_000 });
