import { visitorPage } from "../analytics-page.mjs";
import { seedDocHtml, test } from "../harness.mjs";

test("a creator connects a custom domain in Share on desktop and at 375px", async t => {
  const owner = await t.user("Olivia Park");
  const team = await t.team(owner, "Northwind");
  const { id } = await seedDocHtml(t, team.id, owner.userId, "Service status", "<h1>All systems operational</h1>");
  await t.api(owner, `/api/orgs/${team.id}/docs/${id}`, { method: "PATCH", body: { visibility: "public", confirmPublic: true } });
  const path = "/p/" + id;
  const disabled = await t.page(owner);
  await disabled.goto(path);
  await disabled.getByRole("button", { name: "Public", exact: true }).click({ timeout: 60000 });
  await disabled.getByRole("dialog").getByText("Public link", { exact: true }).first().waitFor();
  t.assert.equal(await disabled.getByLabel("Custom domain").count(), 0);

  const web = await t.stack.startWeb("doc-domains", {
    WAKA_DOCS_VERCEL_PROJECT_ID: "prj_fixture", WAKA_DOCS_VERCEL_TEAM_ID: "team_fixture", WAKA_DOCS_VERCEL_TOKEN: "fixture",
  });
  try {
    const hostname = "status.example.org";
    for (const width of [1280, 375]) {
      const mobile = width === 375;
      const page = await visitorPage(t, owner, { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:145.0) Gecko/20100101 Firefox/145.0", viewport: { width, height: mobile ? 812 : 940 }, locale: mobile ? "zh" : "en" });
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.copiedRecord = value; } } });
      });
      const dialog = page.getByRole("dialog");
      const button = name => dialog.getByRole("button", { name, exact: true });
      const shot = async (name, caption) => {
        await dialog.evaluate(el => { el.scrollTop = el.scrollHeight; });
        t.assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
        await t.screenshot(page, width + "-" + name, { caption });
      };
      let checks = 0;
      await page.route("**/docs/" + id + "/domains", route => {
        if (route.request().method() === "GET") return route.fulfill({ json: { items: [] } });
        const { action } = route.request().postDataJSON();
        if (action === "remove") return route.fulfill({ json: {} });
        if (action === "check") checks++;
        return route.fulfill({ json: { domain: { hostname, status: ["pending", "issuing", "live"][checks], records: [
          { type: "TXT", name: "_waka." + hostname, value: "0123456789abcdef".repeat(4) },
          { type: "CNAME", name: hostname, value: "preferred.example." },
        ] } } });
      });
      await page.goto(web.url + path);
      await page.getByRole("button", { name: mobile ? "已公开" : "Public", exact: true }).click({ timeout: 60000 });
      const field = dialog.getByLabel(mobile ? "自定义域名" : "Custom domain");
      await field.fill(hostname);
      await shot("add", "The creator enters a domain below the public link.");
      await button(mobile ? "添加" : "Add").click();
      await dialog.getByText(mobile ? "等待 DNS 生效" : "Waiting for DNS").waitFor();
      await shot("dns", "Each DNS name and value can be copied separately.");
      await button(mobile ? "复制 CNAME · 值" : "Copy CNAME · Value").click();
      t.assert.equal(await page.evaluate(() => window.copiedRecord), "preferred.example.");
      const check = button(mobile ? "重新检查" : "Check again");
      await check.click();
      await dialog.getByText(mobile ? "正在签发证书" : "Issuing certificate").waitFor();
      await shot("issuing", "DNS is ready. Certificate issuance is automatic.");
      await check.click();
      await dialog.getByText(mobile ? "已上线" : "Live", { exact: true }).waitFor();
      await shot("live", "The new address is available alongside the shared link.");
      const remove = button(mobile ? "移除" : "Remove");
      await remove.click();
      await dialog.getByRole("alert").waitFor();
      await shot("remove", "Removing an address requires confirmation and preserves the public link.");
      await remove.click();
      await dialog.getByText(hostname, { exact: true }).waitFor({ state: "detached" });
      t.assert.deepEqual(page.errors, []);
    }
    const actions = () => t.posthog.events.filter(e => e.event === "waka_doc_domain_requested" && e.properties.org_id === team.id);
    await t.waitFor(() => actions().length === 8, { message: "Domain action analytics" });
    t.assert.deepEqual(actions().map(e => e.properties.action).sort(), ["add", "add", "check", "check", "check", "check", "remove", "remove"]);
    t.assert.ok(!JSON.stringify(actions()).includes(hostname));
  } finally {
    await web.stop();
  }
}, { timeout: 240_000 });
