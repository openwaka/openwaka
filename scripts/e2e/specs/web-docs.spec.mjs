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
