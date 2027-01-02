import { visitorPage } from "../analytics-page.mjs";
import { workspaceFileCall } from "../workspace-file.mjs";
import { once } from "node:events";
import { createServer } from "node:http";

import { test } from "../harness.mjs";

test("a member publishes and exports a Doc in chat, and anonymous readers reuse the cached PDF", async (t) => {
  const admin = await t.user("Docs admin");
  const team = await t.team(admin, "Docs team");
  const author = await t.member(admin, team, "Docs author");
  const model = "anthropic/claude-sonnet-5.5";
  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.5", contextWindowTokens: 200_000 }] }],
        providerAliases: {},
      }));
      return;
    }
    if (!req.url?.endsWith("/language-model")) {
      res.writeHead(404).end();
      return;
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const { prompt } = JSON.parse(Buffer.concat(chunks).toString());
    const history = JSON.stringify(prompt);
    const url = history.match(/http:\/\/localhost:\d+\/p\/[a-z0-9-]+/)?.[0];
    const publish = history.includes("#e2e publish") && !history.includes("publish-doc-call");
    const exportPdf = history.includes("#e2e export PDF") && !history.includes("export-doc-call");
    const file = workspaceFileCall(history);
    const parts = file ? [file] : exportPdf ? [{
      type: "tool-call", toolCallId: "export-doc-call", toolName: "export_doc_pdf",
      input: JSON.stringify({ doc: "Launch notes" }),
    }] : publish ? [{
      type: "tool-call", toolCallId: "publish-doc-call", toolName: "publish_doc",
      input: JSON.stringify({ title: "Launch notes", markdown: "# Checklist\n\n- Test the release" }),
    }] : [
      { type: "text-start", id: "r" },
      { type: "text-delta", id: "r", delta: url ? `Published [Launch notes](${url}).` : "Hi from Setall." },
      { type: "text-end", id: "r" },
    ];
    parts.push({
      type: "finish",
      finishReason: { unified: file || publish || exportPdf ? "tool-calls" : "stop" },
      usage: { inputTokens: { total: 10, noCache: 10 }, outputTokens: { total: 5, text: 5 } },
    });
    res.writeHead(200, { "content-type": "text/event-stream" }).end(parts.map((part) => `data: ${JSON.stringify(part)}\n\n`).join(""));
  }).listen(0, "127.0.0.1");
  await once(gateway, "listening");

  let web;
  try {
    const { PORT, BETTER_AUTH_URL, WAKA_NEXT_DIST_DIR, ...stackEnv } = t.stack.env;
    web = await t.stack.startWeb("web-docs", {
      ...stackEnv,
      CHROME_PATH: process.env.CHROME_PATH ?? "",
      WAKA_E2E_GATEWAY_ORIGIN: `http://127.0.0.1:${gateway.address().port}`,
      WAKA_MODEL: model,
      AI_GATEWAY_API_KEY: "test-gateway-key",
    }, { cleanEnv: true, publicDocs: true });
    const shareOrigin = web.url.replace("localhost", "127.0.0.1");
    const page = await t.page(author);
    await page.goto(web.url + "/pages");
    await page.getByText("Ask Setall in chat to write a doc for your team.", { exact: true }).waitFor();
    await page.goto(web.url + "/chat");
    await page.locator(".is-assistant").getByText("Hi from Setall.").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    const input = page.getByRole("textbox", { name: "Message Setall" });
    await input.fill("#e2e publish");
    await input.press("Enter");
    const reply = page.locator(".is-assistant").filter({ hasText: "Published Launch notes." });
    // Same-origin links in web chat are plain links that open directly, without the external-link confirmation.
    // The reply also has a card for the doc, whose name is longer than the link's.
    const docLink = reply.getByRole("link", { name: "Launch notes", exact: true });
    await docLink.waitFor({ timeout: 60_000 });
    const [doc] = await t.query('SELECT id, visibility, "createdByUserId" FROM doc WHERE "organizationId" = $1', [team.id]);
    t.assert.equal(doc.visibility, "team");
    t.assert.equal(doc.createdByUserId, author.userId);
    t.assert.equal(new URL(await docLink.getAttribute("href"), web.url).href, `${web.url}/p/${doc.id}`);
    // Chat links may open in a new tab (target="_blank") or in place; check the reader either way.
    if (await docLink.getAttribute("target") === "_blank") {
      const [reader] = await Promise.all([page.waitForEvent("popup"), docLink.click()]);
      await reader.waitForURL(`${web.url}/p/${doc.id}`);
      await reader.frameLocator('iframe[title="Launch notes"]').getByRole("heading", { name: "Checklist" }).waitFor({ timeout: 60_000 });
      await reader.close();
    } else {
      await docLink.click();
      await page.waitForURL(`${web.url}/p/${doc.id}`);
      await page.frameLocator('iframe[title="Launch notes"]').getByRole("heading", { name: "Checklist" }).waitFor({ timeout: 60_000 });
      await page.goBack();
      await page.waitForURL(`${web.url}/chat`);
    }

    // Older links that requested an inline file should also download the original.
    for (const query of ["version=1", "version=1&inline=1"]) {
      const download = await page.request.get(`${web.url}/api/docs/${doc.id}/file?${query}`);
      t.assert.equal(download.status(), 200);
      t.assert.match(download.headers()["content-disposition"] ?? "", /^attachment;/);
      t.assert.match(await download.text(), /Test the release/);
    }

    const pdfPath = `/api/docs/${doc.id}/pdf`;
    const visitor = await t.page(null);
    t.assert.equal((await visitor.request.get(web.url + pdfPath)).status(), 404);
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    await input.fill("Send me Launch notes as a PDF #e2e export PDF");
    await t.screenshot(page, "chat-pdf-request", { caption: "在网页聊天里请 Setall 把文档发成 PDF（结尾的 #e2e 标记让假模型调用 export_doc_pdf 工具）。" });
    await input.press("Enter");
    const exportLink = page.locator(".is-assistant").getByRole("link", { name: "Launch notes-v1.pdf" });
    await exportLink.waitFor({ timeout: 60_000 });
    await t.screenshot(page, "chat-pdf", { caption: "网页聊天发送当前文档版本的 PDF 下载链接。" });
    t.assert.equal(new URL(await exportLink.getAttribute("href"), web.url).href, `${web.url}${pdfPath}?version=1`);
    const teamExport = await page.request.get(web.url + pdfPath + "?version=1");
    t.assert.equal(teamExport.status(), 200);
    const pdf = await teamExport.body();
    t.assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
    t.assert.equal((await visitor.request.get(web.url + pdfPath)).status(), 404);

    await input.fill("#e2e workspace file");
    await input.press("Enter");
    // The first is the link in the text, the second its card.
    const shared = page.locator(".is-assistant").getByRole("link", { name: "vendas.csv" }).first();
    await shared.waitFor({ timeout: 60_000 });
    const downloadUrl = new URL(await shared.getAttribute("href"), web.url).href;
    t.assert.match(downloadUrl, /\/vendas\.csv$/);
    const download = await page.request.get(downloadUrl);
    t.assert.equal(download.status(), 200);
    t.assert.match(download.headers()["content-disposition"], /^attachment;/);
    t.assert.equal(await download.text(), "produto,total\ncafé,12");
    const teammate = await t.page(admin);
    t.assert.equal((await teammate.request.get(downloadUrl)).status(), 404);
    t.assert.equal((await visitor.request.get(downloadUrl)).status(), 401);
    const outsider = await t.page(await t.user("Other shop"));
    t.assert.equal((await outsider.request.get(downloadUrl)).status(), 404);

    await page.goto(web.url + "/pages");
    await page.getByRole("link", { name: "Launch notes" }).click();
    await page.frameLocator('iframe[title="Launch notes"]').getByRole("heading", { name: "Checklist" }).waitFor();
    t.assert.equal(await page.frameLocator('iframe[title="Launch notes"]').getByText("Test the release").count(), 1);
    await page.getByRole("button", { name: "Download" }).click();
    await page.getByRole("menuitem", { name: "Export as PDF" }).waitFor();
    await t.screenshot(page, "doc-export-menu", { caption: "文档页的「Download」菜单里有「Export as PDF」，导出的是当前版本。" });
    await page.keyboard.press("Escape");
    const readerPath = `/p/${doc.id}`;
    await visitor.goto(web.url + readerPath);
    await visitor.getByRole("link", { name: "Sign in" }).waitFor();
    t.assert.equal(visitor.url(), web.url + readerPath);
    await visitor.getByRole("heading", { name: "This doc can't be opened" }).waitFor();
    t.assert.equal(await visitor.getByRole("link", { name: "Sign in" }).getAttribute("href"), `/login?next=${encodeURIComponent(readerPath)}`);
    t.assert.equal(await visitor.getByRole("link", { name: "Go to homepage" }).getAttribute("href"), "/");
    await t.screenshot(visitor, "doc-unavailable-visitor", { caption: "未登录访客打开团队文档：文档卡片加蓝色锁的插画，「Sign in」和「Go to homepage」。" });
    const phone = await t.page(null, { viewport: { width: 390, height: 844 } });
    await phone.goto(web.url + readerPath);
    await phone.getByRole("heading", { name: "This doc can't be opened" }).waitFor();
    await t.screenshot(phone, "doc-unavailable-phone", { caption: "手机上按钮改为上下排列、占满宽度。" });
    await outsider.goto(web.url + readerPath);
    await outsider.getByRole("heading", { name: "This doc can't be opened" }).waitFor();
    await outsider.getByText("doesn't have access").waitFor();
    t.assert.equal(await outsider.getByRole("link", { name: "Back to Docs" }).getAttribute("href"), "/pages");
    t.assert.equal(await outsider.getByRole("link", { name: "Sign in" }).count(), 0);
    await outsider.getByRole("button", { name: "Use another account" }).waitFor();
    // Someone from another team sees the same button. Whether it reaches anyone is not said here.
    await outsider.getByRole("button", { name: "Request access" }).waitFor();
    await t.screenshot(outsider, "doc-unavailable-outsider", { caption: "已登录但没有权限：顶栏和说明里写出当前账号，「Request access」、「Back to Docs」和「Use another account」。" });
    let failLoad = true;
    await outsider.route(`**/api/docs/${doc.id}`, (route) => (failLoad ? route.fulfill({ status: 503, contentType: "application/json", body: '{"error":"doc_unavailable"}' }) : route.continue()));
    await outsider.reload();
    await outsider.getByRole("heading", { name: "Couldn't load this doc" }).waitFor();
    await outsider.getByText("Error 503").waitFor();
    await t.screenshot(outsider, "doc-load-error", { caption: "服务暂时出错（503）时不再说「没有权限」：灰色断网插画、「Retry」和错误码。" });
    failLoad = false;
    await outsider.getByRole("button", { name: "Retry" }).click();
    await outsider.getByRole("heading", { name: "This doc can't be opened" }).waitFor();
    await outsider.unrouteAll();
    const sharedRequest = (path) => visitor.request.get(shareOrigin + path, { headers: { cookie: author.cookie }, maxRedirects: 0 });
    for (const path of [`/api/docs/${doc.id}`, readerPath + "/raw"]) {
      t.assert.equal((await sharedRequest(path)).status(), 404);
    }
    for (const path of ["/", "/chat", "/overview", "/api/auth/session", readerPath + "/manage", `/docs/${doc.id}/manage`]) {
      const moved = await sharedRequest(path + "?from=share");
      t.assert.equal(moved.status(), 308);
      t.assert.equal(moved.headers().location, web.url + path + "?from=share");
    }
    await page.bringToFront();
    await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: web.url });
    await page.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = page.getByRole("dialog");
    async function checkLink(origin, label) {
      const link = dialog.getByRole("textbox", { name: label });
      await link.waitFor();
      t.assert.equal(await link.inputValue(), origin + readerPath);
      await dialog.getByRole("button", { name: "Copy link" }).click();
      await dialog.getByText("Link copied to clipboard.").waitFor();
      t.assert.equal(await page.evaluate(() => navigator.clipboard.readText()), origin + readerPath);
    }
    await checkLink(web.url, "Team link");
    await t.screenshot(page, "team-link", { caption: "Team links open on the app host and require a team account." });
    await dialog.getByRole("radio", { name: "Public link" }).check();
    // Until it is on, the public link opens nothing for the people it is sent to, so it is not shown and copying turns it on first.
    t.assert.equal(await dialog.getByRole("textbox", { name: "Public link" }).inputValue(), "");
    t.assert.equal(await dialog.getByRole("button", { name: "Copy link" }).count(), 0);
    await t.screenshot(page, "public-link-off", { caption: "Before public sharing is on, the only copy button also turns it on." });
    await dialog.getByRole("button", { name: "Enable and copy" }).click();
    await dialog.getByText("Link copied to clipboard.").waitFor();
    await dialog.getByRole("button", { name: "Copied", exact: true }).waitFor();
    t.assert.equal(await page.evaluate(() => navigator.clipboard.readText()), shareOrigin + readerPath);
    t.assert.equal(await dialog.getByRole("textbox", { name: "Public link" }).inputValue(), shareOrigin + readerPath);
    await t.screenshot(page, "public-link", { caption: "Enabling public sharing changes both the displayed and copied link." });
    await dialog.getByRole("button", { name: "Done" }).click();
    await page.reload();
    await page.getByRole("button", { name: "Public", exact: true }).waitFor();
    t.assert.equal(page.url(), web.url + readerPath);
    const anonymous = await (await sharedRequest(`/api/docs/${doc.id}`)).json();
    t.assert.equal(anonymous.member, false);
    t.assert.equal((await sharedRequest(readerPath + "/raw")).status(), 200);
    const publicExport = await visitor.request.get(web.url + pdfPath);
    t.assert.equal(publicExport.status(), 200);
    t.assert.deepEqual(await publicExport.body(), pdf);
    // Links shared before the reader moved to /p/ redirect permanently and keep the pinned version.
    const legacy = await visitor.request.get(web.url + `/docs/${doc.id}?version=1`, { maxRedirects: 0 });
    t.assert.equal(legacy.status(), 308);
    t.assert.equal(legacy.headers().location, `/p/${doc.id}?version=1`);
    await visitor.goto(web.url + `/docs/${doc.id}`);
    t.assert.equal(new URL(visitor.url()).pathname, `/p/${doc.id}`);
    await visitor.frameLocator('iframe[title="Launch notes"]').getByRole("heading", { name: "Checklist" }).waitFor({ timeout: 60_000 });
    t.assert.equal(visitor.url(), shareOrigin + readerPath);
    t.assert.equal(await visitor.evaluate(() => document.cookie), "");
    t.assert.deepEqual(visitor.errors.filter(error => !error.includes("/api/me/context")), []);
    await t.screenshot(visitor, "public-reader", { caption: "文档公开后，未登录读者打开同一版本；读者下载的 PDF 与聊天里导出的字节完全一致（同一版本只生成一次，第二次直接用缓存）。" });
    await page.bringToFront();
    await page.getByRole("button", { name: "Public", exact: true }).click();
    await dialog.getByRole("radio", { name: "Team members" }).check();
    await dialog.getByRole("button", { name: "Disable public sharing" }).click();
    await dialog.getByRole("button", { name: "Confirm disable" }).click();
    await checkLink(web.url, "Team link");
    t.assert.equal((await sharedRequest(readerPath + "/raw")).status(), 404);
    t.assert.ok((await t.storedFiles(team.id)).every((file) => !file.path.endsWith(".pdf")));
    t.assert.deepEqual(page.errors, []);
  } finally {
    await web?.stop();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 180_000 });

test("docs search waits for typing to pause and keeps the list on screen", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  const id = t.uid("doc-");
  await t.query('INSERT INTO doc (id, "organizationId", "createdByUserId", title) VALUES ($1, $2, $3, $4)', [id, team.id, ada.userId, "Launch notes"]);
  await t.query('INSERT INTO doc_version (id, "docId", number, size, sha256, "sourceSha256", "createdByUserId") VALUES ($1, $2, 1, 1, $3, $3, $4)', [t.uid("ver-"), id, "0".repeat(64), ada.userId]);
  const page = await t.page(ada);
  const queries = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/api/orgs/${team.id}/docs`) queries.push(url.searchParams.get("query"));
  });
  await page.goto("/pages");
  await page.getByRole("link", { name: "Launch notes" }).waitFor({ timeout: 60_000 });
  // The recent chats sidebar can still be loading independently of the Docs list.
  const docs = page.getByRole("main");
  await docs.evaluate((root) => {
    window.__skeletons = 0;
    new MutationObserver(() => {
      if (root.querySelector('[aria-busy="true"]')) window.__skeletons += 1;
    }).observe(root, { subtree: true, childList: true, attributeFilter: ["aria-busy"] });
  });
  await docs.getByRole("searchbox", { name: "Search docs" }).pressSequentially("report", { delay: 40 });
  await page.getByText("No matching docs").waitFor({ timeout: 30_000 });
  await page.waitForTimeout(500);
  t.assert.deepEqual(queries, ["", "report"], "one request for the page and one for the finished word");
  t.assert.equal(await page.evaluate(() => window.__skeletons), 0, "no skeleton while the search loads");
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });

test("docs search keeps the current list on screen while the next results load", async (t) => {
  const ada = await t.user("Ada");
  const team = await t.team(ada, "Ada Team");
  // Three docs in the list. Only the list is read here, so the versions need no stored bodies.
  for (const title of ["Weekly report", "Launch notes", "Hiring plan"]) {
    const id = t.uid("doc-");
    await t.query('INSERT INTO doc (id, "organizationId", "createdByUserId", title) VALUES ($1, $2, $3, $4)', [id, team.id, ada.userId, title]);
    await t.query('INSERT INTO doc_version (id, "docId", number, size, sha256, "sourceSha256", "createdByUserId") VALUES ($1, $2, 1, 1, $3, $3, $4)', [t.uid("ver-"), id, "0".repeat(64), ada.userId]);
  }
  const page = await t.page(ada);
  await page.goto("/pages");
  await page.getByRole("link", { name: "Hiring plan" }).waitFor({ timeout: 60_000 });
  await t.screenshot(page, "docs-list", { caption: "文档列表：三篇文档。" });

  // Hold the search response so the moment between typing and results stays on screen.
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const search = /\/docs\?query=report&/;
  await page.route(search, async (route) => { await held; await route.continue(); });
  const docs = page.getByRole("main");
  const sent = page.waitForRequest(search);
  await docs.getByRole("searchbox", { name: "Search docs" }).pressSequentially("report", { delay: 40 });
  await sent;
  t.assert.equal(await docs.locator('[aria-busy="true"]').count(), 0);
  t.assert.ok(await docs.getByRole("link", { name: "Hiring plan" }).isVisible());
  await t.screenshot(page, "docs-search-loading", { caption: "打完「report」停顿 250 毫秒才发一次请求；结果还没回来时，上一次的列表留在原处，不闪骨架屏。" });
  release();
  await page.getByRole("link", { name: "Hiring plan" }).waitFor({ state: "detached", timeout: 30_000 });
  await page.getByRole("link", { name: "Weekly report" }).waitFor();
  await t.screenshot(page, "docs-search-results", { caption: "结果回来后，列表换成匹配的「Weekly report」。" });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });

test("a site with sign-in and connected data never polls the embedded reader, even on an older version", async t => {
  const owner = await t.user("Sam Rivera"), team = await t.team(owner, "Client Services");
  const id = t.uid("portal-"), title = "Connected client portal";
  const [{ id: memberId }] = await t.query('SELECT id FROM member WHERE "userId" = $1 AND "organizationId" = $2', [owner.userId, team.id]);
  const connectionId = t.uid("crm-"), dataRequests = [];
  await t.query(`INSERT INTO connection (id, "organizationId", provider, "accountLabel", "remoteUserId", "updatedAt")
    VALUES ($1, $2, 'crm', 'Sales', $3, now())`, [connectionId, team.id, memberId]);
  async function publish(number) {
    const version = t.uid("ver-");
    await t.query(`INSERT INTO doc_version (id, "docId", number, size, sha256, "sourceSha256", "createdByUserId", source_format)
      VALUES ($1, $2, $3, 1, $4, $4, $5, 'app')`, [version, id, number, "0".repeat(64), owner.userId]);
    await t.query(`INSERT INTO doc_version_source ("versionId", name, "memberId", "connectionId", operation, input, selection, "refreshMinutes", "nextAttemptAt")
      VALUES ($1, 'orders', $2, $3, 'crm.list', '{}', '{"rows":"","fields":["id"]}', 60, now() + interval '1 hour')`, [version, memberId, connectionId]);
  }
  async function noReaderData(page) {
    t.assert.equal(await page.getByText(/Updating data…|Live data unavailable|Live data shows only in the latest version/).count(), 0);
    t.assert.deepEqual(dataRequests, []);
  }
  await t.query('INSERT INTO doc (id, "organizationId", "createdByUserId", title) VALUES ($1, $2, $3, $4)', [id, team.id, owner.userId, title]);
  await publish(1);
  await publish(2);
  const page = await visitorPage(t, owner);
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === `/api/docs/${id}/data`) dataRequests.push(request.method());
  });
  await page.goto("/p/" + id);
  await page.getByRole("link", { name: "Open site" }).waitFor({ timeout: 60_000 });
  await page.getByText(/v2 · /).waitFor();
  await noReaderData(page);
  await t.screenshot(page, "site-data-reader", { caption: "Only the site itself reads its connected data." });
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await page.getByRole("dialog").getByRole("button", { name: /^v1/ }).click();
  await page.getByText("Viewing v1. The live site runs v2.").waitFor();
  await noReaderData(page);
  await t.screenshot(page, "site-data-history", { caption: "Version history shows the live site version without an embedded data warning." });
});

// This stack has no hosting service. The Doc and its versions are real rows, and the browser is told that they are a site with
// sign-in. Restoring and deleting would reach the hosting service, so the browser answers those too.
test("a site with sign-in opens at its own address, keeps its data on restore and says what deleting removes", async (t) => {
  const owner = await t.user("Sam Rivera"), team = await t.team(owner, "Client Services");
  const peer = await t.member(owner, team, "Alex Chen");
  const id = t.uid("portal-"), siteUrl = `https://waka-site-${id}.vercel.app`, title = "Client portal for deliverables, invoices and approvals";
  const publish = (number) => t.query('INSERT INTO doc_version (id, "docId", number, size, sha256, "sourceSha256", "createdByUserId") VALUES ($1, $2, $3, 1, $4, $4, $5)', [t.uid("ver-"), id, number, "0".repeat(64), owner.userId]);
  await t.query('INSERT INTO doc (id, "organizationId", "createdByUserId", title) VALUES ($1, $2, $3, $4)', [id, team.id, owner.userId, title]);
  await publish(1);
  await publish(2);
  const api = `/api/orgs/${team.id}/docs`, changes = [];
  let answer;
  async function open(user, options) {
    const page = await visitorPage(t, user, options), context = page.context();
    const asSite = (doc) => doc.id === id ? { ...doc, kind: "site", siteUrl, version: { ...doc.version, sourceFormat: "app" } } : doc;
    await context.route((url) => url.pathname === `/api/docs/${id}` || url.pathname === api, async (route) => {
      const response = await route.fetch(), body = await response.json();
      await route.fulfill({ response, json: body.items ? { ...body, items: body.items.map((doc) => { const { siteUrl: _, ...row } = asSite(doc); return row; }) } : asSite(body) });
    });
    await context.route((url) => url.pathname.startsWith(`${api}/${id}`), async (route) => {
      const request = route.request();
      if (request.method() !== "DELETE" && !request.url().endsWith("/restore")) return route.fallback();
      changes.push({ method: request.method(), body: request.postDataJSON() });
      await route.fulfill(await answer());
    });
    await context.route(siteUrl + "/**", (route) => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Client portal</title><h1>Sign in with your email</h1>" }));
    return page;
  }
  const events = (name) => t.posthog.events.filter((event) => event.event === name && event.properties.org_id === team.id).map(({ properties }) => properties);
  const opened = (count) => t.waitFor(() => events("waka_doc_opened").length === count, { timeout: 10_000, message: `${count} openings` });
  const fits = async (page) => t.assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "the page does not scroll sideways");

  const page = await open(owner, { viewport: { width: 1280, height: 800 } });
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: t.base });
  await page.goto("/pages");
  const row = page.locator("article").filter({ hasText: title });
  await row.getByText("Site", { exact: true }).waitFor({ timeout: 60_000 });
  await row.getByRole("button", { name: /^More actions/ }).click();
  await page.getByRole("menuitem", { name: "Delete site" }).waitFor();
  t.assert.deepEqual(await page.getByRole("menuitem").allInnerTexts(), ["Rename site", "Delete site"]);
  await t.screenshot(page, "site-list", { caption: "In the Docs list it looks like any other site. Its menu has no downloads." });
  await page.keyboard.press("Escape");
  await page.getByRole("combobox", { name: "Filter sharing" }).click();
  await page.getByRole("option", { name: "Specific people" }).click();
  await row.waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Clear filters" }).click();
  await row.getByRole("button", { name: "Share", exact: true }).click();
  const dialog = page.getByRole("dialog"), address = dialog.getByRole("textbox", { name: "Site address" });
  await t.waitFor(async () => await address.inputValue() === siteUrl, { message: "the site address in Share, opened from the list" });
  await dialog.getByRole("button", { name: "Done" }).click();

  await row.getByRole("link").click();
  await page.waitForURL(`**/p/${id}`);
  const openSite = page.getByRole("link", { name: "Open site" });
  await openSite.waitFor({ timeout: 60_000 });
  await page.getByText("People sign in with their email to use this site.").waitFor();
  t.assert.equal(await page.locator("iframe").count(), 0);
  t.assert.equal(await page.getByRole("button", { name: "Download" }).count(), 0);
  await t.screenshot(page, "site-reader", { caption: "A site with sign-in runs at its own address, so its page links to it instead of showing a snapshot." });
  await openSite.focus();
  const [site] = await Promise.all([page.waitForEvent("popup"), page.keyboard.press("Enter")]);
  await site.getByRole("heading", { name: "Sign in with your email" }).waitFor();
  t.assert.equal(new URL(site.url()).origin, siteUrl);
  t.assert.equal(await site.evaluate(() => window.opener), null);
  await site.close();
  await page.getByRole("button", { name: "Copy link" }).click();
  await page.getByRole("button", { name: "Copied" }).waitFor();
  t.assert.equal(await page.evaluate(() => navigator.clipboard.readText()), siteUrl);

  await page.getByRole("button", { name: "Share", exact: true }).click();
  await dialog.getByText("Teammates sign in with their Setall email. To add a client, ask Setall in chat.").waitFor();
  t.assert.deepEqual(await dialog.getByRole("radio").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))), ["Specific people", "Team members"]);
  t.assert.equal(await address.inputValue(), siteUrl);
  await dialog.getByRole("radio", { name: "Specific people" }).check();
  await dialog.getByRole("checkbox", { name: /Alex Chen/ }).check();
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await dialog.getByText("Sharing saved.").waitFor();
  t.assert.equal((await t.query("SELECT visibility FROM doc WHERE id = $1", [id]))[0].visibility, "specific");
  await t.screenshot(page, "site-share", { caption: "Share offers specific people and the team, never a public link, and says how clients are added." });
  await dialog.getByRole("button", { name: "Done" }).click();

  // A teammate who cannot manage the site can open it, and has nothing in the list menu.
  const reader = await open(peer);
  await reader.goto("/pages");
  await reader.locator("article").filter({ hasText: title }).getByText("Site", { exact: true }).waitFor({ timeout: 60_000 });
  t.assert.equal(await reader.getByRole("button", { name: /^More actions/ }).count(), 0);
  await reader.goto("/p/" + id);
  await reader.getByRole("link", { name: "Open site" }).waitFor();
  t.assert.equal(await reader.getByRole("button", { name: "Share", exact: true }).count(), 0);
  await opened(2);
  await reader.close();

  // An earlier version is restored: the first try fails, the second finishes.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Version history" }).click();
  await dialog.getByRole("button", { name: /^v1/ }).click();
  await page.getByText("Viewing v1. The live site runs v2.").waitFor();
  await page.getByRole("button", { name: "Restore this version" }).click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByText("Only the code goes back to v1, as a new version. The data people entered stays. This takes up to two minutes.").waitFor();
  await t.screenshot(page, "site-restore", { caption: "Before restoring v1, the dialog says that only the code goes back and the data stays." });
  let finish;
  answer = () => new Promise((resolve) => { finish = resolve; });
  await confirm.getByRole("button", { name: "Restore", exact: true }).click();
  await confirm.getByRole("status").filter({ hasText: "Publishing the code again…" }).waitFor();
  await confirm.getByText("0:02").waitFor();
  t.assert.ok(await confirm.getByRole("button", { name: "Restoring…" }).isDisabled());
  await confirm.getByRole("button", { name: "Restoring…" }).click({ force: true });
  await page.keyboard.press("Escape");
  t.assert.ok(await confirm.isVisible(), "the dialog stays while the site is being restored");
  await t.screenshot(page, "site-restoring", { caption: "While the code is published again, the dialog shows the elapsed time and cannot be sent twice." });
  finish({ status: 503, json: { error: "doc_unavailable" } });
  await confirm.getByRole("alert").filter({ hasText: "Could not confirm the restore. Reload the page to see which version is live" }).waitFor();
  t.assert.deepEqual(changes, [{ method: "POST", body: { version: 1, expectedVersion: 2, confirmRestore: true } }]);
  await t.screenshot(page, "site-restore-failed", { caption: "If the restore cannot be confirmed, the dialog says what to check before trying again." });
  answer = async () => { await publish(3); return { json: { id, version: 3 } }; };
  await confirm.getByRole("button", { name: "Restore", exact: true }).click();
  await page.getByText("Version restored as a new publication.").waitFor();
  await page.getByText(/v3 · /).waitFor();
  t.assert.equal(changes.length, 2);

  // Looking at versions is not another opening. No address leaves with the events.
  await opened(2);
  t.assert.deepEqual(events("waka_doc_opened").map((event) => [event.viewer_relation, event.live]), [["creator", false], ["other_member", false]]);
  t.assert.deepEqual(events("waka_result_action").map((event) => [event.action, event.object_kind, event.outcome]), [["copy_link", "doc", "success"]]);
  t.assert.ok(![...events("waka_doc_opened"), ...events("waka_result_action")].some((event) => JSON.stringify(event).includes("waka-site-")));

  // The same page and dialogs on a phone, in every language.
  for (const { locale, open: label, history, restore, text } of [
    { locale: "en", open: "Open site", history: "Viewing v1. The live site runs v3.", restore: "Restore this version", text: "Only the code goes back to v1" },
    { locale: "zh", open: "打开站点", history: "正在查看 v1，线上站点运行的是 v3。", restore: "恢复此版本", text: "只有代码会恢复到 v1" },
    { locale: "pt-BR", open: "Abrir site", history: "Visualizando v1. O site no ar usa a v3.", restore: "Restaurar esta versão", text: "Só o código volta para a v1" },
    { locale: "de", open: "Website öffnen", history: "Sie sehen v1. Die aktive Website nutzt v3.", restore: "Diese Version wiederherstellen", text: "Nur der Code wird auf v1 zurückgesetzt" },
  ]) {
    const phone = await open(owner, { locale, viewport: { width: 375, height: 812 } });
    await phone.goto(`/p/${id}?version=1`);
    await phone.getByRole("link", { name: label }).waitFor();
    const band = await phone.getByText(history).boundingBox();
    t.assert.ok(band.height < 45, `the version line takes at most two lines, not ${band.height}px`);
    await fits(phone);
    await t.screenshot(phone, `site-phone-${locale}`, { caption: `An earlier version on a 375 px phone (${locale}): the live site runs the latest one.` });
    await phone.getByRole("button", { name: restore }).click();
    await phone.getByRole("alertdialog").getByText(text).waitFor();
    await fits(phone);
    await t.screenshot(phone, `site-phone-restore-${locale}`, { caption: `The restore question at 375 px (${locale}).` });
    t.assert.deepEqual(phone.errors, []);
    await phone.close();
  }

  // Deleting names the data. A failed removal can be tried again.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Delete site" }).click();
  await confirm.getByText("The site and all data people entered in it are permanently deleted.").waitFor();
  await t.screenshot(page, "site-delete", { caption: "Deleting a site says that all data people entered is deleted for good." });
  answer = () => ({ status: 503, json: { error: "doc_unavailable" } });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await confirm.getByRole("alert").filter({ hasText: "Could not finish deleting the site. Please try again." }).waitFor();
  answer = () => ({ json: { id } });
  await confirm.getByRole("button", { name: "Delete", exact: true }).click();
  await page.getByRole("heading", { name: "Site deleted" }).waitFor();
  await page.getByText("The site and all data people entered in it were deleted.").waitFor();
  t.assert.deepEqual(changes.slice(2).map(({ method }) => method), ["DELETE", "DELETE"]);
  t.assert.deepEqual(page.errors.filter((text) => !/^HTTP 503 .*(\/restore|\/docs\/portal-)/.test(text)), []);
}, { timeout: 240_000 });
