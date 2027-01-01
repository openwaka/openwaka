import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { test } from "../harness.mjs";

test("integrations load local cards independently of social and ad accounts", async t => {
  const admin = await t.user("Casey");
  const preview = await t.team(admin, "West");
  const classic = await t.team(admin, "East");
  const teams = [classic, preview];
  for (const team of teams) await t.api(admin, `/api/orgs/${team.id}/custom-apis`, {
    method: "POST", body: { name: team.name + " orders", baseUrl: "https://example.com/orders", allowedMethods: ["GET"], authType: "bearer", credentials: { secret: "fixture" } },
  });
  const remove = t.connector.addServices([["instagram", "Instagram"], ["googleads", "Google Ads"]]);
  let hold, failures = [];
  const fake = createServer(async (req, res) => {
    const send = data => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ data }));
    if (req.url.startsWith("/apis/v1/social/profiles")) return send(teams.map(team => ({ name: "waka-org-" + team.id, id: team.name })));
    const social = req.url.startsWith("/apis/v1/social/accounts");
    const source = social ? "social" : "ads";
    if (hold) {
      hold.started.resolve();
      await hold.release.promise;
    }
    if (failures.includes(source)) return res.writeHead(503).end();
    send([
      { id: social ? "acc_1" : "adc_1", platform: social ? "instagram" : "google", profileId: "East", displayName: "Studio", status: "active" },
      ...(social ? [{ id: "acc_2", platform: "linkedin", profileId: "West", displayName: "News", status: "active" }] : []),
    ]);
  }).listen(0, "127.0.0.1");
  await once(fake, "listening");
  let web;
  try {
    const origin = "http://127.0.0.1:" + fake.address().port;
    web = await t.stack.startWeb("web-unified", {
      // Keep this smaller catalog out of the cache used by the platform detail tests.
      OOMOL_ORGANIZATION_NAME: "integration-loading",
      AISA_API_KEY: "fixture", AISA_API_URL: origin, AISA_MCP_URL: origin, WAKA_FLAG_PLUGIN_PREVIEW: preview.id,
    });
    const link = (page, id) => page.locator('a[href="/connector/' + id + '"]');
    const pause = () => hold = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    const resume = () => { hold.release.resolve(); hold = undefined; };
    const returnToDirectory = async page => {
      await page.locator('a[href="/skills"]').first().click();
      await page.waitForURL(/\/skills$/);
      pause();
      await page.goBack();
      await hold.started.promise;
    };
    for (const team of teams) {
      await t.api(admin, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: team.id } });
      for (const locale of ["en", "zh"]) {
        await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale } });
        const page = await visitorPage(t, admin, { locale });
        await page.addInitScript(() => localStorage.setItem("__ph_opt_in_out_phc_e2e", "0"));
        const zh = locale === "zh";
        const name = team === classic ? (zh ? /^已连接/ : /^Connected/) : (zh ? /^已添加/ : /^Added/);
        const added = page.getByRole("tab", { name });
        const heights = new Map();
        const shots = async (state, caption) => {
          for (const width of [1440, 390]) {
            await page.setViewportSize({ width, height: width === 390 ? 844 : 900 });
            t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            if (team === preview) {
              const card = link(page, "googleads");
              const description = zh ? "投放数据、广告和预算" : "Ad results, campaigns and budgets";
              t.assert.ok(await card.getByText(description).isVisible());
              if (state !== "ready") {
                const status = state === "loading" ? (zh ? "读取中…" : "Loading…") : (zh ? "状态未知" : "Status unknown");
                t.assert.ok(await card.getByText(status).isVisible());
              }
              const height = (await card.boundingBox()).height;
              if (state === "loading") heights.set(width, height);
              else t.assert.equal(height, heights.get(width), "status does not change the card height");
            }
            await t.screenshot(page, [team.name, locale, width, state].join("-"), { fullPage: false, caption });
          }
        };
        failures = ["social", "ads"];
        pause();
        await page.goto(web.url + "/connector");
        await hold.started.promise;
        await link(page, "instagram").getByText(zh ? "读取中…" : "Loading…").waitFor({ timeout: 6000 });
        await link(page, "linear").waitFor();
        if (team === preview) await page.getByRole("tab", { name: zh ? /^全部/ : /^All/ }).getByText(/\d/).waitFor();
        await page.getByRole("tabpanel").getByText(team.name + " orders", { exact: true }).waitFor();
        t.assert.doesNotMatch(await added.innerText(), /\d/);
        await added.click();
        await page.getByRole("tabpanel", { name }).getByText(team.name + " orders", { exact: true }).waitFor();
        await page.getByRole("tab").first().click();
        await link(page, "instagram").waitFor();
        await shots("loading", "The account service is still reading both lists.");
        resume();
        const retry = page.getByRole("button", { name: zh ? "重试" : "Retry", exact: true });
        await retry.waitFor();
        await shots("failed", "Both account lists are temporarily unavailable.");
        t.assert.doesNotMatch(await page.locator("body").innerText(), /Couldn't load this page|页面没有加载出来/);
        await added.click();
        await page.getByRole("tabpanel", { name }).getByText(team.name + " orders", { exact: true }).waitFor();
        t.assert.doesNotMatch(await added.innerText(), /\d/);
        await page.getByRole("tab").first().click();
        failures = [];
        await retry.click({ timeout: 6000 });
        await retry.waitFor({ state: "hidden" });
        await added.getByText(team === classic ? "4" : "3", { exact: true }).waitFor();
        await shots("ready", "Retry restores the account lists and the exact count.");
        if (zh) {
          await page.setViewportSize({ width: 1440, height: 900 });
          if (team === classic) await added.click();
          const known = team === classic ? link(page.getByRole("tabpanel", { name }), "instagram")
            : link(page.locator('section[aria-labelledby="added-plugins"]'), "linkedin");
          const label = await known.innerText();
          const count = await added.innerText();
          await returnToDirectory(page);
          await page.getByText("正在读取社媒和广告账号…").waitFor();
          await page.getByRole("tab").first().getByText(/\d/).waitFor();
          t.assert.equal(await added.innerText(), count, "the known total stays visible during a refresh");
          t.assert.equal(await known.innerText({ timeout: 2000 }), label);
          await t.screenshot(page, team.name + "-zh-1440-return", {
            fullPage: false, caption: "Back keeps known accounts and their count while both lists refresh.",
          });
          failures = ["social"];
          resume();
          await page.getByText("暂时无法读取社媒账号。").waitFor();
          await retry.waitFor();
          t.assert.doesNotMatch(await added.innerText(), /\d/);
          t.assert.match(await known.innerText(), /已连接/, "a failed refresh keeps the known account in place");
        }
        if (!zh) {
          pause();
          await page.setViewportSize({ width: 390, height: 480 });
          await page.goto(web.url + "/connector?q=i&category=social&sort=name");
          await hold.started.promise;
          const anchor = link(page, "twitter");
          await anchor.evaluate(el => el.scrollIntoView({ block: "center" }));
          const before = await anchor.boundingBox();
          t.assert.ok(await page.evaluate(() => scrollY > 0));
          const url = page.url();
          resume();
          await added.getByText(/\d/).waitFor();
          t.assert.equal(page.url(), url);
          t.assert.match(url, /q=i&category=social&sort=name/);
          t.assert.equal((await anchor.boundingBox()).y, before.y, "the visible result stays in place");
        }
        t.assert.deepEqual(page.errors, []);
        await page.close();
      }
    }
    await t.api(admin, "/api/auth/organization/set-active", { method: "POST", body: { organizationId: classic.id } });
    await t.api(admin, "/api/auth/update-user", { method: "POST", body: { locale: "en" } });
    const reads = () => t.posthog.events.filter(e => e.event === "waka_catalog_accounts_loaded");
    t.assert.deepEqual(reads(), [], "no capture when opted out");
    const page = await visitorPage(t, admin);
    failures = ["ads"];
    await page.goto(web.url + "/connector?tab=connected");
    await page.getByText("Can’t load ad accounts right now.").waitFor();
    await link(page, "instagram").waitFor();
    await returnToDirectory(page);
    resume();
    await page.getByText("Can’t load ad accounts right now.").waitFor();
    const retry = page.getByRole("button", { name: "Retry" });
    failures = ["social"];
    await retry.click();
    await page.getByText("Can’t load social accounts right now.").waitFor();
    await link(page, "googleads").waitFor();
    failures = [];
    pause();
    await retry.click();
    await hold.started.promise;
    await page.getByRole("button", { name: "Switch team" }).click();
    await page.getByRole("menuitem", { name: /West/ }).click();
    await page.getByText("West orders", { exact: true }).waitFor();
    resume();
    const west = page.getByRole("tab", { name: /^Added/ });
    await west.getByText("3").waitFor();
    await west.click();
    await link(page, "linkedin").waitFor();
    await t.waitFor(() => reads().length >= 4, { message: "the first read, return, retry and new team read" });
    t.assert.deepEqual(reads().map(({ properties: p }) => [p.org_id, p.retry, p.missing]), [
      [classic.id, false, "ads"], [classic.id, false, "ads"], [classic.id, true, "social"], [preview.id, false, "none"],
    ]);
    t.assert.doesNotMatch(JSON.stringify(reads()), /Studio|fixture|orders/);
    t.assert.equal(await page.getByRole("tabpanel", { name: /^Added/ }).getByText("Instagram").count(), 0);
    await page.route("**/integrations?part=local", route => route.abort("internetdisconnected"));
    await page.goto(web.url + "/connector");
    await page.getByRole("alert").filter({ hasText: "Couldn't load this page." }).waitFor();
    t.assert.deepEqual(page.errors, []);
  } finally {
    hold?.release.resolve();
    remove();
    await web?.stop();
    fake.closeAllConnections();
    await new Promise(resolve => fake.close(resolve));
  }
}, { timeout: 240_000 });
