import { once } from "node:events";
import { createServer } from "node:http";
import { visitorPage } from "../analytics-page.mjs";
import { seedDocHtml, test } from "../harness.mjs";
import { publishLive } from "../live-doc.mjs";

const hostname = "status.example.test";

async function fakeVercel() {
  const state = { proof: "", certificate: false, attached: false };
  const server = createServer((req, res) => {
    const path = new URL(req.url, "http://localhost").pathname;
    const send = data => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(data));
    if (path === "/txt") return send(state.proof ? [[state.proof]] : []);
    if (path === "/v10/projects/prj_fixture/domains" && req.method === "POST") {
      state.attached = true;
      return send({ name: hostname });
    }
    if (path === "/v9/projects/prj_fixture/domains/" + hostname) {
      if (!state.attached) return res.writeHead(404).end();
      if (req.method === "DELETE") state.attached = false;
      return send({ name: hostname, apexName: "example.test", projectId: "prj_fixture", verified: true });
    }
    if (path === "/v6/domains/" + hostname + "/config") return send({
      configuredBy: "CNAME", misconfigured: false, recommendedIPv4: [],
      recommendedCNAME: [{ rank: 1, value: "preferred.example." }],
    });
    // The address itself: without a certificate the connection fails.
    if (path === "/robots.txt") return state.certificate ? res.writeHead(404).end() : req.socket.destroy();
    res.writeHead(500).end();
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  return { state, url: "http://127.0.0.1:" + server.address().port, stop() { server.close(); server.closeAllConnections(); } };
}

// Keep the browser's real origin and send the original Host to the local Next server. Never resolve the test domain externally.
async function customHost(t, webUrl, owner, viewport, host = hostname) {
  const guest = await t.page(null, { viewport });
  const origin = new URL(webUrl);
  origin.hostname = host;
  const read = path => guest.request.get(webUrl + path, {
    headers: { host: origin.host, cookie: owner.cookie }, maxRedirects: 0,
  });
  await guest.route(origin.origin + "/**", async route => {
    const url = new URL(route.request().url());
    await route.fulfill({ response: await read(url.pathname + url.search) });
  });
  // Next's development server delivers part of the React payload over the HMR socket.
  await guest.routeWebSocket("ws://" + origin.host + "/**", socket => {
    const url = new URL(socket.url());
    url.hostname = "localhost";
    const upstream = new WebSocket(url);
    upstream.binaryType = "arraybuffer";
    upstream.onmessage = ({ data }) => socket.send(typeof data === "string" ? data : Buffer.from(data));
    socket.onMessage(data => { if (upstream.readyState === 1) upstream.send(data); });
    socket.onClose(() => upstream.close());
  });
  return { guest, origin, read };
}

async function customReader(t, web, owner, viewport, id) {
  const { guest, origin, read } = await customHost(t, web.url, owner, viewport);
  const response = await guest.goto(origin.href);
  t.assert.equal(response.status(), 200);
  t.assert.equal(guest.url(), origin.href);
  await guest.frameLocator("iframe").getByRole("heading", { name: "All systems operational" }).waitFor();
  await t.screenshot(guest, viewport.width + "-reader", { caption: "Visitors see the public service status at the root of " + hostname + "." });
  const metadata = await (await read("/api/docs/" + id)).json();
  t.assert.equal(metadata.member, false);
  t.assert.equal(metadata.organizationId, undefined);
  for (const path of ["/chat", "/api/auth/session", "/api/docs/other", "/?version=1", "/p/" + id]) {
    t.assert.equal((await read(path)).status(), 404, path);
  }
  t.assert.deepEqual(guest.errors, []);
  return read;
}

test("a creator connects a custom domain in Share on desktop and at 375px", async t => {
  const owner = await t.user("Olivia Park");
  const team = await t.team(owner, "Northwind");
  const { id } = await seedDocHtml(t, team.id, owner.userId, "Service status", `
    <style>
      body { font: 16px system-ui; color: #1f2937; max-width: 660px; margin: 8vh auto; padding: 0 20px }
      h1 { font-size: clamp(21px, 4vw, 32px); margin: 8px 0 40px; letter-spacing: -.04em }
      p { border-top: 1px solid #ddd; padding: 18px 0; margin: 0 }
      b { float: right; color: #047857; font-size: 14px; font-weight: 500 }
    </style>
    <strong>Northwind</strong><h1>All systems operational</h1>
    <p>Dashboard <b>Operational</b></p><p>API <b>Operational</b></p><p>Notifications <b>Operational</b></p>`);
  await t.api(owner, `/api/orgs/${team.id}/docs/${id}`, { method: "PATCH", body: { visibility: "public", confirmPublic: true } });
  const path = "/p/" + id;
  const disabled = await t.page(owner);
  await disabled.goto(path);
  await disabled.getByRole("button", { name: "Public", exact: true }).click({ timeout: 60000 });
  await disabled.getByRole("dialog").getByText("Public link", { exact: true }).first().waitFor();
  t.assert.equal(await disabled.getByLabel("Custom domain").count(), 0);

  const fake = await fakeVercel();
  let web;
  try {
    web = await t.stack.startWeb("doc-domains", {
      WAKA_E2E_VERCEL_ORIGIN: fake.url,
      WAKA_DOCS_VERCEL_PROJECT_ID: "prj_fixture", WAKA_DOCS_VERCEL_TEAM_ID: "team_fixture", WAKA_DOCS_VERCEL_TOKEN: "fixture",
    });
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
      fake.state.proof = "";
      fake.state.certificate = false;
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
      await button(mobile ? "复制 TXT · 值" : "Copy TXT · Value").click();
      fake.state.proof = await page.evaluate(() => window.copiedRecord);
      t.assert.match(fake.state.proof, /^[a-f0-9]{64}$/);
      const check = button(mobile ? "重新检查" : "Check again");
      await check.click();
      await dialog.getByText(mobile ? "正在签发证书" : "Issuing certificate").waitFor();
      await shot("issuing", "DNS is ready. Certificate issuance is automatic.");
      fake.state.certificate = true;
      await check.click();
      await dialog.getByText(mobile ? "已上线" : "Live", { exact: true }).waitFor();
      await shot("live", "The new address is available alongside the shared link.");
      const read = await customReader(t, web, owner, page.viewportSize(), id);
      const update = visibility => t.api(owner, `/api/orgs/${team.id}/docs/${id}`, {
        method: "PATCH", body: { visibility, confirmPublic: true },
      });
      await update("team");
      for (const resource of ["/", path + "/raw", ...["", "/file", "/pdf", "/attachments/data.csv"].map(s => "/api/docs/" + id + s)]) {
        t.assert.equal((await read(resource)).status(), 404, resource);
      }
      // A Doc that is no longer public still lists the address, so it can be removed or wait for the Doc.
      const openShare = async name => {
        await page.reload();
        await page.getByRole("button", { name, exact: true }).click({ timeout: 60000 });
      };
      const remove = button(mobile ? "移除" : "Remove");
      await openShare(mobile ? "分享" : "Share");
      await dialog.getByText(mobile ? "已暂停" : "Paused", { exact: true }).waitFor();
      t.assert.equal(await field.count(), 0);
      await remove.waitFor();
      await shot("paused", "The address stops opening while the Doc is not public. It can still be removed.");
      await update("public");
      t.assert.equal((await read("/")).status(), 200);
      await openShare(mobile ? "已公开" : "Public");
      await dialog.getByText(mobile ? "已上线" : "Live", { exact: true }).waitFor();
      await remove.click();
      await dialog.getByRole("alert").waitFor();
      await shot("remove", "Removing an address requires confirmation and preserves the public link.");
      await remove.click();
      await dialog.getByText(hostname, { exact: true }).waitFor({ state: "detached" });
      t.assert.equal(fake.state.attached, false);
      t.assert.deepEqual(page.errors, []);
    }
    const actions = () => t.posthog.events.filter(e => e.event === "waka_doc_domain_requested" && e.properties.org_id === team.id);
    await t.waitFor(() => actions().length === 8, { message: "Domain action analytics" });
    t.assert.deepEqual(actions().map(e => e.properties.action).sort(), ["add", "add", "check", "check", "check", "check", "remove", "remove"]);
    t.assert.ok(!JSON.stringify(actions()).includes(hostname));
  } finally {
    fake.stop();
    await web?.stop();
  }
}, { timeout: 240_000 });

test("a public site shows its live data on a custom domain", async t => {
  const owner = await t.user("Olivia Park"), team = await t.team(owner, "Northwind");
  const { connectionId } = await t.api(owner, `/api/orgs/${team.id}/connectors/e2e_shop/api-key`, { method: "POST", body: { scope: "team", apiKey: "fixture", label: "Main shop" } });
  const [{ connectedAccountId }] = await t.query('SELECT "connectedAccountId" FROM connection WHERE id = $1', [connectionId]);
  t.connector.outputs.set(connectedAccountId, { orders: [{ id: "#1042" }, { id: "#1041" }] });
  const id = publishLive(t, team.id, owner.userId, connectionId, `<!doctype html><html lang="en"><head><title>Orders</title></head><body><main class="waka-doc"><h1>Orders</h1><p id="rows">Loading</p></main>
    <script>waka.data("orders", ({ rows }) => { if (rows.length) document.getElementById("rows").textContent = rows.map(row => row.id).join(", "); });</script></body></html>`, ["id"]);
  const host = "orders.example.test";
  await t.query(`UPDATE doc SET visibility = 'public' WHERE id = $1`, [id]);
  await t.query('INSERT INTO doc_domain (hostname, "organizationId", "docId", "verifiedAt") VALUES ($1, $2, $3, now())', [host, team.id, id]);
  // Due now, so the visitor's page has to read the account through its own address.
  await t.query(`UPDATE doc_version_source SET data = '[{"id":"old"}]', "fetchedAt" = now() - interval '2 hours', "nextAttemptAt" = now() - interval '1 minute' WHERE "connectionId" = $1`, [connectionId]);
  const { guest, origin } = await customHost(t, t.base, owner, { width: 1280, height: 860 }, host);
  await guest.goto(origin.href);
  await guest.frameLocator("iframe").getByText("#1042, #1041").waitFor({ timeout: 60_000 });
  await guest.getByRole("status").filter({ hasText: "Data updated" }).waitFor();
  await t.screenshot(guest, "site", { caption: "A visitor sees current orders at " + host + "." });
  t.assert.deepEqual(guest.errors.filter(text => !/Content.Security.Policy|Permissions policy|violates/i.test(text)), []);
}, { timeout: 120_000 });
