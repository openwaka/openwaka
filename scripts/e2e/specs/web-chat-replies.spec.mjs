import { test, waitFor } from "../harness.mjs";

// Reply rendering only: the page reads a fixed history, so no model or sandbox runs.
const QUESTION = "帮我整理一下上周店铺的销售周报，并告诉我下一步该做什么";
const EARLIER = "上个月的进货计划";
const earlierReply = (orgId) => `进货计划在这里：[march-plan.pdf](/api/orgs/${orgId}/files/${"c".repeat(64)}/march-plan.pdf)`;
const reply = (orgId, docUrl) => `我查了上周店铺的订单，并和前一周做了对比，明细在 [weekly-sales.csv](/api/orgs/${orgId}/files/${"a".repeat(64)}/weekly-sales.csv) 里，结论写进了 [周报：上周店铺销售](${docUrl})。

## 概要

营收增长 **12%**，主要来自春季系列。有两家供应商补货延迟，周五前可能有 3 个商品断货。

### 热销商品

| 商品 | 订单数 | 营收 | 环比 |
| --- | ---: | ---: | ---: |
| 亚麻衬衫 | 184 | R$ 27,416 | +18% |
| 帆布托特包 | 142 | R$ 9,798 | +9% |
| 草帽 | 97 | R$ 6,693 | −4% |
| 皮凉鞋 | 61 | R$ 12,139 | +31% |

### 供应商联系方式

1. **Atlas Textiles**（亚麻面料）：邮箱 vendas@atlastextiles.example，置信度 88。
2. **Uniplast Capa de Chuva**（雨衣厂）：邮箱 nvendas@uniplastcapadechuva.example，只在官网公开。
3. **TJPlass**：官网没有邮箱，只有电话。

> 注意：退款还没算进去，支付连接器目前只返回已结算的订单。

重新计算的 SQL：

\`\`\`sql
select product, count(*) as orders, sum(total) as revenue
from orders
where created_at >= now() - interval '7 days'
group by product
order by revenue desc;
\`\`\`

周报全文和明细：

[周报：上周店铺销售](${docUrl})

[weekly-sales.csv](/api/orgs/${orgId}/files/${"a".repeat(64)}/weekly-sales.csv)
[weekly-sales.xlsx](/api/orgs/${orgId}/files/${"b".repeat(64)}/weekly-sales.xlsx)

下一步我可以先给 Atlas Textiles 写邮件催货期，要我现在起草吗？`;

async function openChat(t, user, text, viewport, orgId) {
  const page = await t.page(user, { locale: "zh", viewport });
  await page.route("**/eve/v1/web", (route) => route.request().method() === "GET"
    ? route.fulfill({ contentType: "application/json", body: JSON.stringify({ messages: [
      { id: "u0", role: "user", parts: [{ type: "text", text: EARLIER }] },
      { id: "a0", role: "assistant", parts: [{ type: "text", text: earlierReply(orgId) }] },
      { id: "u1", role: "user", parts: [{ type: "text", text: QUESTION }] },
      { id: "a1", role: "assistant", parts: [{ type: "text", text }] },
    ] }) })
    : route.continue());
  await page.goto(t.stack.webUrl + "/chat");
  const answer = page.locator(".is-assistant").last();
  await answer.getByText("皮凉鞋").waitFor({ timeout: 60_000 });
  return { page, answer };
}

test("web chat replies mark file and Doc links, end with one card each, copy emails and whole replies", async (t) => {
  const owner = await t.user("Reply Reader");
  const team = await t.team(owner, "Reply Styles");
  const docUrl = `${t.stack.webUrl}/p/doc_e2e_weekly`;
  const text = reply(team.id, docUrl);
  const { page, answer } = await openChat(t, owner, text, { width: 1280, height: 900 }, team.id);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin: t.stack.webUrl });

  // Headings sit close to the body size, quotes are upright, and code is one panel.
  const heading = answer.locator('[data-streamdown="heading-2"]');
  t.assert.equal(await heading.evaluate((el) => getComputedStyle(el).fontSize), "17px");
  t.assert.equal(await answer.locator('[data-streamdown="blockquote"]').evaluate((el) => getComputedStyle(el).fontStyle), "normal");
  // Highlighting replaces the code block once it loads, and a replaced element has no style to read.
  await waitFor(() => answer.locator('[data-streamdown="code-block-body"]').evaluate((el) => getComputedStyle(el).borderTopWidth === "0px"),
    { message: "code to be one panel without an inner border" });
  await heading.scrollIntoViewIfNeeded();
  await t.screenshot(page, "reply-top", { fullPage: false, caption: "标题接近正文字号、上方留白；表格是一个面板（PR 前半部分）" });

  // Links in a sentence keep their place with a type icon; ordinary links get none.
  const inlineCsv = answer.locator('[data-chat-link="file"]', { hasText: "weekly-sales.csv" }).first();
  t.assert.equal(await inlineCsv.locator(".chat-file-link-icon").count(), 1);
  t.assert.equal(await inlineCsv.getAttribute("download"), "weekly-sales.csv");
  const inlineDoc = answer.locator('[data-chat-link="doc"]').first();
  t.assert.equal(await inlineDoc.getAttribute("target"), "_blank");
  t.assert.equal(await inlineDoc.locator(".chat-file-link-icon").count(), 1);

  // The reply ends with one card per Doc or file, in order of first mention, even when a link appears twice.
  const cards = answer.locator('[data-chat-cards] [data-chat-card]');
  t.assert.deepEqual(await cards.evaluateAll((els) => els.map((el) => el.getAttribute("data-chat-card"))), ["file", "doc", "file"]);
  t.assert.equal(await answer.locator('[data-chat-card]').count(), 3, "no card stays inside the text");
  const csv = answer.locator('[data-chat-card="file"]', { hasText: "weekly-sales.csv" });
  t.assert.equal(await csv.getAttribute("download"), "weekly-sales.csv");
  t.assert.match(await csv.innerText(), /CSV/);
  t.assert.match(await answer.locator('[data-chat-card="file"]', { hasText: "weekly-sales.xlsx" }).innerText(), /Excel/);
  const doc = answer.locator('[data-chat-card="doc"]');
  t.assert.equal(await doc.getAttribute("href"), docUrl);
  t.assert.equal(await doc.getAttribute("target"), "_blank");
  t.assert.match(await doc.innerText(), /周报：上周店铺销售\s+在线文档/);
  const [download] = await Promise.all([page.waitForEvent("download"), csv.click()]);
  t.assert.equal(download.suggestedFilename(), "weekly-sales.csv");

  // No files button sits above the message box; the cards at the end of each reply are the only list.
  t.assert.equal(await page.locator('[data-slot="chat-files-trigger"]').count(), 0);

  // An email address copies on click instead of opening a mail app.
  const email = answer.getByRole("button", { name: "复制邮箱 vendas@atlastextiles.example" });
  t.assert.equal(await answer.locator('a[href^="mailto:"]').count(), 0);
  await email.click();
  await page.getByText("已复制", { exact: true }).waitFor();
  t.assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "vendas@atlastextiles.example");
  await t.screenshot(page, "email-copied", { fullPage: false, caption: "点邮箱即复制，右下角提示“已复制”" });

  // Copy below the reply copies the whole reply as Markdown.
  const copy = answer.getByRole("button", { name: "复制", exact: true });
  await copy.click();
  await answer.getByRole("button", { name: "已复制", exact: true }).waitFor();
  t.assert.equal(await page.evaluate(() => navigator.clipboard.readText()), text);
  await doc.scrollIntoViewIfNeeded();
  await t.screenshot(page, "reply-bottom", { fullPage: false, caption: "回复末尾每个文件和在线文档一张卡片；句子里的链接前有类型图标" });

  // What the member wrote can be copied too.
  const own = page.locator(".is-user");
  t.assert.equal(await own.getByRole("button", { name: "复制", exact: true }).count(), await own.count());

  const phone = await openChat(t, owner, text, { width: 390, height: 844 }, team.id);
  await phone.answer.locator('[data-chat-card="doc"]').scrollIntoViewIfNeeded();
  t.assert.ok(await phone.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), "nothing widens the phone page");
  await t.screenshot(phone.page, "phone", { fullPage: false, caption: "手机 390px：卡片和代码块不撑宽页面" });

  // The Docs entry in the sidebar uses the outline Doc icon like the other entries.
  await t.screenshot(page, "sidebar-docs-icon", { fullPage: false, caption: "侧栏 Docs 换成线条版文档图标" });
});

test("a script approval shows literal comments and its options again after reload", async t => {
  const owner = await t.user("Script Reader");
  await t.team(owner, "Shop Reports");
  const page = await t.page(owner);
  const source = "title = '<!-- report -->'\nprint(title, '&lt;!--')  # monthly total";
  const block = "```python quoted-comments\ntitle = '&lt;!-- report -->'\nprint(title, '&amp;lt;!--')  # monthly total\n```";
  const answers = encodeURIComponent(JSON.stringify(["review", "approve", "deny"]));
  const text = [block, "Create this automation?  \nMonthly report", "1. Approve\n2. Deny", `<!--waka-answers:${answers}-->`].join("\n\n");
  await page.route("**/eve/v1/web", route => route.request().method() === "GET"
    ? route.fulfill({ json: { messages: [
      { id: "q", role: "user", parts: [{ type: "text", text: "Set up the monthly report." }] },
      { id: "a", role: "assistant", parts: [{ type: "text", text }] },
    ] } })
    : route.continue());
  await page.goto(t.stack.webUrl + "/chat");
  const answer = page.locator(".is-assistant").last();
  for (const view of ["open", "reload"]) {
    if (view === "reload") await page.reload();
    await answer.getByRole("button", { name: "Approve", exact: true }).waitFor({ timeout: 60_000 });
    await answer.getByRole("button", { name: "Deny", exact: true }).waitFor();
    const code = answer.locator("pre code").first();
    await code.waitFor();
    t.assert.equal((await code.innerText()).trimEnd(), source);
    await t.screenshot(page, "script-" + view, { caption: "批准前能看到完整脚本，包括注释符号和原样保留的字符串。" });
  }
});
