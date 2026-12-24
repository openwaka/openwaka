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
      { type: "text-delta", id: "r", delta: url ? `Published [Launch notes](${url}).` : "Hi from Waka." },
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
    await page.getByText("Ask Waka in chat to write a doc for your team.", { exact: true }).waitFor();
    await page.goto(web.url + "/chat");
    await page.locator(".is-assistant").getByText("Hi from Waka.").waitFor({ timeout: 60_000 });
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    const input = page.getByRole("textbox", { name: "Message Waka" });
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

    const pdfPath = `/api/docs/${doc.id}/pdf`;
    const visitor = await t.page(null);
    t.assert.equal((await visitor.request.get(web.url + pdfPath)).status(), 404);
    await page.getByRole("button", { name: "Send", exact: true }).waitFor();
    await input.fill("Send me Launch notes as a PDF #e2e export PDF");
    await t.screenshot(page, "chat-pdf-request", { caption: "在网页聊天里请 Waka 把文档发成 PDF（结尾的 #e2e 标记让假模型调用 export_doc_pdf 工具）。" });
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
    await t.screenshot(outsider, "doc-unavailable-outsider", { caption: "已登录但没有权限：顶栏和说明里写出当前账号，「Back to Docs」和「Use another account」。" });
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
    await dialog.getByRole("button", { name: "Enable public sharing" }).click();
    await checkLink(shareOrigin, "Public link");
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
  const page = await t.page(ada);
  const queries = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === `/api/orgs/${team.id}/docs`) queries.push(url.searchParams.get("query"));
  });
  await page.goto("/pages");
  await page.getByText("No docs yet").waitFor({ timeout: 60_000 });
  // Count skeletons that appear from here on.
  await page.evaluate(() => {
    window.__skeletons = 0;
    new MutationObserver(() => {
      if (document.querySelector('[aria-busy="true"]')) window.__skeletons += 1;
    }).observe(document.body, { subtree: true, childList: true });
  });
  await page.getByRole("searchbox", { name: "Search docs" }).pressSequentially("report", { delay: 40 });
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
  const sent = page.waitForRequest(search);
  await page.getByRole("searchbox", { name: "Search docs" }).pressSequentially("report", { delay: 40 });
  await sent;
  t.assert.equal(await page.locator('[aria-busy="true"]').count(), 0);
  await t.screenshot(page, "docs-search-loading", { caption: "打完「report」停顿 250 毫秒才发一次请求；结果还没回来时，上一次的列表留在原处，不闪骨架屏。" });
  release();
  await page.getByRole("link", { name: "Hiring plan" }).waitFor({ state: "detached", timeout: 30_000 });
  await page.getByRole("link", { name: "Weekly report" }).waitFor();
  await t.screenshot(page, "docs-search-results", { caption: "结果回来后，列表换成匹配的「Weekly report」。" });
  t.assert.deepEqual(page.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
}, { timeout: 120_000 });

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
  await dialog.getByText("Teammates sign in with their Waka email. To add a client, ask Waka in chat.").waitFor();
  t.assert.deepEqual(await dialog.getByRole("radio").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("aria-label"))), ["Specific people", "Team members"]);
  t.assert.equal(await address.inputValue(), siteUrl);
  await dialog.getByRole("radio", { name: "Specific people" }).check();
  await dialog.getByRole("checkbox", { name: /Alex Chen/ }).check();
  await dialog.getByRole("button", { name: "Save" }).click();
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

test("specific-people Docs gate body, attachments, PDF, chat lookup and original upload, and block immediately after revoke", async (t) => {
  const admin = await t.user("ACL admin");
  const team = await t.team(admin, "Docs ACL team");
  const creator = await t.member(admin, team, "Maya Lin");
  const reader = await t.member(admin, team, "Noah Park");
  const outsider = await t.member(admin, team, "Erin Cho");
  const model = "anthropic/claude-sonnet-5.6";
  const floorCsv = "sku,floor_price_usd\nSKU-01,420\nSKU-02,195\n";
  let publishedDocId = null;
  let uploadedInboxPath = null;
  const chatLookups = [];

  const gateway = createServer(async (req, res) => {
    if (req.url === "/v1/models/catalog") {
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
        models: [{ slug: model, providers: [{ provider: "anthropic", providerModelId: "claude-sonnet-5.6", contextWindowTokens: 200_000 }] }],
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
    const inboxMatch = history.match(/inbox\/[a-f0-9]{24}\/floor-prices\.csv/);
    if (inboxMatch) uploadedInboxPath = inboxMatch[0];

    // Record tool results returned during chat lookup turns so the test verifies real tool-level ACL enforcement.
    const lookupTag = history.match(/#e2e lookup ([a-z-]+)/g)?.at(-1);
    const lookupKey = lookupTag ? lookupTag.replace(/^#e2e lookup /, "") : null;
    const listCallId = lookupKey ? `acl_list_${lookupKey}` : null;
    const readCallId = lookupKey ? `acl_read_${lookupKey}` : null;
    if (lookupTag && listCallId && (history.includes(listCallId) || history.includes(readCallId))) {
      chatLookups.push({ tag: lookupTag, history });
    }

    const writeAttach = history.includes("#e2e publish specific") && !history.includes("write-floor-csv");
    const publish = history.includes("#e2e publish specific") && history.includes("write-floor-csv") && !history.includes("publish-specific-call");
    const wantList = Boolean(listCallId && !history.includes(listCallId));
    const wantRead = Boolean(listCallId && readCallId && history.includes(listCallId) && !history.includes(readCallId));
    const url = history.match(/http:\/\/localhost:\d+\/p\/[a-z0-9-]+/)?.[0];

    const parts = writeAttach ? [{
      type: "tool-call",
      toolCallId: "write-floor-csv",
      toolName: "write_file",
      input: JSON.stringify({ filePath: "floor-prices.csv", content: floorCsv }),
    }] : publish ? [{
      type: "tool-call",
      toolCallId: "publish-specific-call",
      toolName: "publish_doc",
      input: JSON.stringify({
        title: "Internal floor price review",
        markdown: "# Internal floor price review\n\nConfidential cost breakdown attached.",
        visibility: "specific",
        sharedWith: [reader.email],
        attachments: [{ path: "floor-prices.csv", name: "floor-prices.csv" }],
      }),
    }] : wantList ? [{
      type: "tool-call",
      toolCallId: listCallId,
      toolName: "list_docs",
      input: JSON.stringify({ query: "floor price" }),
    }] : wantRead && publishedDocId ? [{
      type: "tool-call",
      toolCallId: readCallId,
      toolName: "read_doc",
      input: JSON.stringify({ docId: publishedDocId }),
    }] : [
      { type: "text-start", id: "r" },
      { type: "text-delta", id: "r", delta: lookupTag ? `Checked ${lookupTag}.` : url ? `Published [Internal floor price review](${url}).` : "Hi from Waka." },
      { type: "text-end", id: "r" },
    ];
    parts.push({
      type: "finish",
      finishReason: { unified: writeAttach || publish || wantList || (wantRead && publishedDocId) ? "tool-calls" : "stop" },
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
    }, { cleanEnv: true });

    // 1. Creator (regular member) uploads the bottom-price source file via the real member upload API and publishes a specific-people Doc in web chat.
    const creatorPage = await t.page(creator);
    // Warm /api/me/context before opening /chat so cold Turbopack compilation does not time out the browser fetch.
    await creatorPage.request.get(web.url + "/api/me/context?goals=1", { timeout: 120_000 });
    const uploadId = crypto.randomUUID();
    const uploadRes = await creatorPage.request.post(
      `${web.url}/api/orgs/${team.id}/uploads?upload=${uploadId}&part=0&parts=1&name=floor-prices.csv&type=text%2Fcsv`,
      { headers: { "content-type": "application/octet-stream" }, data: Buffer.from(floorCsv), timeout: 120_000 },
    );
    t.assert.equal(uploadRes.status(), 200, `member upload failed: ${await uploadRes.text()}`);
    const uploaded = await uploadRes.json();
    const uploadHash = uploaded.url.match(/\/uploads\/([a-f0-9]{24})\//)?.[1];
    t.assert.ok(uploadHash, `unexpected upload url: ${uploaded.url}`);
    uploadedInboxPath = `inbox/${uploadHash}/floor-prices.csv`;

    await creatorPage.goto(web.url + "/chat", { timeout: 120_000 });
    await creatorPage.locator(".is-assistant").getByText("Hi from Waka.").waitFor({ timeout: 120_000 });
    await creatorPage.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
    const creatorInput = creatorPage.getByRole("textbox", { name: "Message Waka" });
    await creatorInput.fill("#e2e publish specific");
    await creatorInput.press("Enter");
    const publishedReply = creatorPage.locator(".is-assistant").filter({ hasText: "Published Internal floor price review." });
    await publishedReply.getByRole("link", { name: "Internal floor price review", exact: true }).waitFor({ timeout: 60_000 });

    const [doc] = await t.query('SELECT id, visibility, "createdByUserId" FROM doc WHERE "organizationId" = $1', [team.id]);
    t.assert.equal(doc.visibility, "specific");
    t.assert.equal(doc.createdByUserId, creator.userId);
    publishedDocId = doc.id;
    const uploadUrl = `${web.url}${uploaded.url}`;
    const docPath = `/p/${doc.id}`;
    const attachmentUrl = `${web.url}/api/docs/${doc.id}/attachments/floor-prices.csv`;
    const pdfUrl = `${web.url}/api/docs/${doc.id}/pdf`;

    // Original web-chat upload stays private to the uploader's /member inbox.
    const creatorUploadRes = await creatorPage.request.get(uploadUrl);
    t.assert.equal(creatorUploadRes.status(), 200);
    t.assert.equal(await creatorUploadRes.text(), floorCsv);

    // 2. Authorized regular member (Noah Park) opens the Doc, downloads the attachment & PDF, and reads via chat.
    const readerPage = await t.page(reader);
    t.assert.equal((await readerPage.request.get(uploadUrl)).status(), 404);
    await readerPage.goto(web.url + "/pages", { timeout: 90_000 });
    await readerPage.getByRole("link", { name: "Internal floor price review" }).waitFor({ timeout: 60_000 });
    t.assert.equal((await readerPage.request.get(`${web.url}${docPath}/raw`, { timeout: 120_000 })).status(), 200);
    await readerPage.goto(web.url + docPath, { timeout: 90_000 });
    const readerFrame = readerPage.frameLocator('iframe[title="Internal floor price review"]');
    await readerFrame.getByRole("heading", { name: "Internal floor price review" }).waitFor({ timeout: 90_000 });
    await readerFrame.getByText("floor-prices.csv").waitFor({ timeout: 30_000 });
    await t.screenshot(readerPage, "specific-reader-allowed", { caption: "Authorized regular member opens the specific-people Doc and sees the attached floor-prices.csv." });

    const readerAttachRes = await readerPage.request.get(attachmentUrl, { timeout: 120_000 });
    t.assert.equal(readerAttachRes.status(), 200);
    t.assert.equal(readerAttachRes.headers()["cache-control"], "private, no-store");
    t.assert.equal(await readerAttachRes.text(), floorCsv);
    const readerPdfRes = await readerPage.request.get(pdfUrl, { timeout: 120_000 });
    t.assert.equal(readerPdfRes.status(), 200);
    t.assert.equal((await readerPdfRes.body()).subarray(0, 5).toString(), "%PDF-");

    // Authorized reader asks Waka in DM chat to list and read the Doc.
    await readerPage.goto(web.url + "/chat", { timeout: 90_000 });
    await readerPage.locator(".is-assistant").getByText("Hi from Waka.").waitFor({ timeout: 120_000 });
    await readerPage.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
    const readerInput = readerPage.getByRole("textbox", { name: "Message Waka" });
    await readerInput.fill("#e2e lookup reader-before");
    await readerInput.press("Enter");
    await readerPage.locator(".is-assistant").filter({ hasText: "Checked #e2e lookup reader-before." }).waitFor({ timeout: 60_000 });
    const readerBeforeLog = chatLookups.findLast((item) => item.tag === "#e2e lookup reader-before");
    t.assert.ok(readerBeforeLog?.history.includes(doc.id), "authorized reader's chat list_docs/read_doc returned the Doc");
    t.assert.ok(readerBeforeLog?.history.includes("floor-prices.csv"), "authorized reader's chat read_doc saw the attachment");

    // 3. Unauthorized regular member (Erin Cho) cannot see the Doc in /pages, direct URL, attachment, PDF, history, original upload, or chat.
    const outsiderPage = await t.page(outsider);
    await outsiderPage.goto(web.url + "/pages");
    await outsiderPage.getByText("No docs yet").waitFor({ timeout: 60_000 });
    await outsiderPage.goto(web.url + docPath);
    await outsiderPage.getByRole("heading", { name: "This doc can't be opened" }).waitFor({ timeout: 60_000 });
    await outsiderPage.getByText(`${outsider.email} doesn't have access.`).waitFor({ timeout: 30_000 });
    t.assert.equal(await outsiderPage.locator("iframe").count(), 0);
    await t.screenshot(outsiderPage, "specific-outsider-blocked", { caption: "Unauthorized regular member is blocked from opening the restricted Doc link." });

    for (const blockedUrl of [
      `${web.url}/api/docs/${doc.id}`,
      `${web.url}${docPath}/raw`,
      `${web.url}/api/docs/${doc.id}/file`,
      attachmentUrl,
      pdfUrl,
      `${web.url}/api/orgs/${team.id}/docs/${doc.id}`,
      uploadUrl,
    ]) {
      t.assert.equal((await outsiderPage.request.get(blockedUrl, { timeout: 120_000 })).status(), 404, `outsider must get 404 on ${blockedUrl}`);
    }

    // Unauthorized member asks Waka in DM chat to list and read the Doc.
    await outsiderPage.goto(web.url + "/chat", { timeout: 90_000 });
    await outsiderPage.locator(".is-assistant").getByText("Hi from Waka.").waitFor({ timeout: 120_000 });
    await outsiderPage.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 30_000 });
    const outsiderInput = outsiderPage.getByRole("textbox", { name: "Message Waka" });
    await outsiderInput.fill("#e2e lookup outsider");
    await outsiderInput.press("Enter");
    await outsiderPage.locator(".is-assistant").filter({ hasText: "Checked #e2e lookup outsider." }).waitFor({ timeout: 60_000 });
    const outsiderLog = chatLookups.findLast((item) => item.tag === "#e2e lookup outsider");
    t.assert.ok(outsiderLog && !outsiderLog.history.includes("Internal floor price review"), "outsider chat lookup must not return doc title");
    t.assert.ok(outsiderLog && !outsiderLog.history.includes("floor-prices.csv"), "outsider chat read_doc must not expose attachment");
    await outsiderPage.close();

    // 4. Creator revokes Noah Park's access in the Share dialog; Noah loses web, attachment, PDF, and chat access immediately.
    await creatorPage.request.get(`${web.url}/api/orgs/${team.id}/members`, { timeout: 120_000 });
    await creatorPage.goto(web.url + docPath, { timeout: 90_000 });
    await creatorPage.getByRole("button", { name: "Share", exact: true }).click();
    const dialog = creatorPage.getByRole("dialog");
    const readerCheckbox = dialog.getByRole("checkbox", { name: /Noah Park/ });
    await readerCheckbox.waitFor({ timeout: 60_000 });
    t.assert.equal(await readerCheckbox.isChecked(), true);
    await readerCheckbox.uncheck();
    await dialog.getByRole("button", { name: "Save" }).click();
    await dialog.getByText("Sharing saved.").waitFor({ timeout: 30_000 });
    await t.screenshot(creatorPage, "specific-access-revoked", { caption: "Creator unchecks the authorized member in the Share dialog and saves." });
    await dialog.getByRole("button", { name: "Done" }).click();
    t.assert.deepEqual(creatorPage.errors.filter((e) => !/\/api\/me\/context/.test(e)), []);
    await creatorPage.close();

    await readerPage.goto(web.url + docPath, { timeout: 90_000 });
    await readerPage.getByRole("heading", { name: "This doc can't be opened" }).waitFor({ timeout: 60_000 });
    await readerPage.getByText(`${reader.email} doesn't have access.`).waitFor({ timeout: 30_000 });
    t.assert.equal(await readerPage.locator("iframe").count(), 0);
    await t.screenshot(readerPage, "specific-reader-after-revoke", { caption: "Previously authorized member is blocked immediately after access is revoked." });
    await readerPage.goto(web.url + "/pages");
    await readerPage.getByText("No docs yet").waitFor({ timeout: 60_000 });

    for (const revokedUrl of [
      `${web.url}/api/docs/${doc.id}`,
      `${web.url}${docPath}/raw`,
      `${web.url}/api/docs/${doc.id}/file`,
      attachmentUrl,
      pdfUrl,
      `${web.url}/api/orgs/${team.id}/docs/${doc.id}`,
    ]) {
      t.assert.equal((await readerPage.request.get(revokedUrl, { timeout: 120_000 })).status(), 404, `revoked reader must get 404 on ${revokedUrl}`);
    }

    // Revoked reader also cannot list or read the Doc via chat.
    await readerPage.goto(web.url + "/chat", { timeout: 90_000 });
    await readerPage.getByRole("button", { name: "Send", exact: true }).waitFor({ timeout: 60_000 });
    await readerPage.getByRole("textbox", { name: "Message Waka" }).fill("#e2e lookup reader-after");
    await readerPage.getByRole("textbox", { name: "Message Waka" }).press("Enter");
    await readerPage.locator(".is-assistant").filter({ hasText: "Checked #e2e lookup reader-after." }).waitFor({ timeout: 60_000 });
    const readerAfterLog = chatLookups.findLast((item) => item.tag === "#e2e lookup reader-after");
    const afterStart = readerAfterLog?.history.lastIndexOf("#e2e lookup reader-after") ?? -1;
    const afterSlice = afterStart >= 0 ? readerAfterLog.history.slice(afterStart) : "";
    t.assert.ok(afterSlice.includes('"total":0') || afterSlice.includes('\\"total\\":0'), "revoked reader chat list_docs returns 0 docs");
    t.assert.ok(!afterSlice.includes("floor-prices.csv"), "revoked reader chat read_doc must not expose attachment");

    await readerPage.close();
  } finally {
    await web?.stop();
    await new Promise((resolve) => gateway.close(resolve));
  }
}, { timeout: 600_000 });
