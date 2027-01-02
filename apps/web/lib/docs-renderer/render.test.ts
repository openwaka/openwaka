import assert from "node:assert/strict";
import { test } from "node:test";
import { DocError, docSourceFingerprintFromDigests, sha256Hex, validateDocHtml } from "@waka/db";

import { detectDocLocale, renderDocMarkdown } from "./isolated";

function makeTinyPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(2, 0);
  ihdr.writeUInt32BE(2, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (type: string, data: Uint8Array) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.byteLength, 0);
    return Buffer.concat([len, Buffer.from(type, "ascii"), Buffer.from(data), Buffer.alloc(4)]);
  };
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IEND", Buffer.alloc(0))]);
}

test("renders the console theme with inline Inter, GFM tables, footnotes, TOC, anchors, callouts and Shiki code cards", async () => {
  const markdown = [
    "# 经营分析报告",
    "",
    "> 核心结论：3~5天完成首轮验证。",
    "",
    "## 产品对比",
    "",
    "| 指标 | 数值 |",
    "| :--- | ---: |",
    "| 访问量 | 425 |",
    "",
    "## 产品对比",
    "",
    "[回到第一段](#产品对比) [官网](https://example.test)",
    "",
    "- [x] 已完成",
    "",
    "说明[^a]。",
    "",
    "[^a]: 注释内容",
    "",
    "```typescript",
    "const total: number = 425;",
    "```",
  ].join("\n");

  const result = await renderDocMarkdown({
    title: "经营分析报告",
    markdown,
    runtimeBaseUrl: "https://waka.test/docs-runtime",
  });
  const html = result.bytes.toString("utf8");

  for (const expected of [
    '<html lang="zh">',
    '<meta name="waka-renderer" content="markdown-v2">',
    '<title>经营分析报告</title>',
    '--doc-accent: #1029d6',
    '--doc-desk: #fbfbfb',
    '--doc-font: Inter, ',
    '@font-face{font-family:Inter;',
    'src:url(data:font/woff2;base64,',
    'class="doc doc-has-toc"',
    'class="doc-toc-desktop"',
    '>目录<',
    'id="h-产品对比"',
    'id="h-产品对比-2"',
    'href="#h-产品对比"',
    'class="table-scroll"',
    'aria-label="表格"',
    'align="right"',
    'class="prose doc-article"',
    'class="doc-code-card"',
    'class="doc-code-copy"',
    'data-label-copy="复制"',
    'shiki',
    '3~5天',
    'id="user-content-fn-a"',
    'href="#user-content-fn-a"',
    'target="_blank"',
    'src="https://waka.test/docs-runtime/v2/ui.js"',
  ]) {
    assert.ok(html.includes(expected), `expected rendered HTML to include: ${expected}`);
  }

  assert.doesNotMatch(html, /user-content-user-content|mermaid\.min\.js|<del>3|@import|#2945db|url\(https?:/);
  assert.equal(result.warnings.length, 0);
  validateDocHtml(result.bytes, { allowedRuntimeOrigin: "https://waka.test" });
});

test("ends a bare address before Chinese punctuation", async () => {
  const { bytes } = await renderDocMarkdown({ title: "报告", markdown: "数据来源（https://example.test/a）。**下一步**：复查。" });
  assert.match(bytes.toString("utf8"), /<a href="https:\/\/example\.test\/a"[^>]*>https:\/\/example\.test\/a<\/a>）。<strong>下一步<\/strong>：复查。/);
});

test("renders Mermaid diagrams with interactive controls and loads mermaid.min.js on demand", async () => {
  const markdown = [
    "# System Flow",
    "",
    "## Pipeline",
    "",
    "```mermaid",
    "flowchart LR",
    '  A["Source"] --> B["Snapshot"]',
    "```",
    "",
    "## Unsupported Diagram Fallback",
    "",
    "```mermaid",
    "bogusDiagram",
    "  a -> b",
    "```",
  ].join("\n");

  const result = await renderDocMarkdown({
    title: "System Flow",
    markdown,
    runtimeBaseUrl: "https://waka.test/docs-runtime",
  });
  const html = result.bytes.toString("utf8");

  for (const expected of [
    '<html lang="en">',
    'class="doc-diagram"',
    'class="doc-diagram-toolbar"',
    'data-diagram-action="in"',
    'class="doc-mermaid-source"',
    'src="https://waka.test/docs-runtime/v1/mermaid.min.js"',
    'src="https://waka.test/docs-runtime/v2/ui.js"',
    ">Contents<",
  ]) {
    assert.ok(html.includes(expected), `expected rendered HTML to include: ${expected}`);
  }
  assert.match(result.warnings.join(" "), /Mermaid syntax is checked by the reader/);
  assert.match(result.warnings.join(" "), /unsupported diagram type/i);
  validateDocHtml(result.bytes, { allowedRuntimeOrigin: "https://waka.test" });
});

test("sanitizes raw HTML safely and rejects non-HTTPS images", async () => {
  const safe = await renderDocMarkdown({
    title: "<Review & Notes>",
    markdown: "# Heading\n\n<script>alert(1)</script>\n\n[Click](javascript:alert(1))\n\n![Photo](https://images.example.test/ok.png)",
    runtimeBaseUrl: "https://waka.test/docs-runtime",
  });
  const html = safe.bytes.toString("utf8");
  assert.match(html, /<title>&lt;Review &amp; Notes&gt;<\/title>/);
  assert.doesNotMatch(html, /<script>|javascript:|alert\(1\)/);
  assert.match(html, /<img src="https:\/\/images\.example\.test\/ok\.png"[^>]*referrerpolicy="no-referrer"/i);
  validateDocHtml(safe.bytes, { allowedRuntimeOrigin: "https://waka.test" });

  for (const badImage of [
    "![Bad](http://example.test/insecure.png)",
    "![Bad](assets/local.png)",
    "![Bad](data:image/png;base64,AAAA)",
  ]) {
    await assert.rejects(
      renderDocMarkdown({ title: "Bad", markdown: badImage }),
      (error: unknown) => error instanceof DocError && error.code === "unsupported_resources",
    );
  }
});

test("detects document locale from CJK content first and falls back to pt-BR or en", async () => {
  assert.equal(detectDocLocale("SEO Report", "## Summary", "zh"), "en");
  assert.equal(detectDocLocale("SEO Report", "## Summary", "pt-BR"), "pt-BR");
  assert.equal(detectDocLocale("中文报告", "English body", "en"), "zh");
  assert.equal(detectDocLocale("Report", "包含中文正文", "pt-BR"), "zh");

  const pt = await renderDocMarkdown({
    title: "Relatório",
    markdown: "# Relatório\n\n## Vendas\n\n| Produto | Valor |\n| --- | --- |\n| A | 10 |\n\n## Notas\n\nFonte[^a].\n\n[^a]: Exemplo.\n\n```text\nOlá\n```",
    locale: "pt-BR",
  });
  const html = pt.bytes.toString("utf8");
  for (const expected of ['lang="pt-BR"', ">Sumário<", 'aria-label="Tabela"', 'data-label-copy="Copiar"', "Voltar ao conteúdo"]) {
    assert.ok(html.includes(expected), expected);
  }
  validateDocHtml(pt.bytes);
});

test("embeds validated local assets and renders snapshot-pinned attachment download cards", async () => {
  const png = makeTinyPng();
  const csv = Buffer.from("sku,revenue\nA1,1200\n");
  const markdown = [
    "# 销售周报",
    "",
    "![趋势图][chart]",
    "",
    "[chart]: ./assets/trend.png",
  ].join("\n");
  const attachments = [{ name: "销售明细.csv", size: csv.byteLength, sha256: sha256Hex(csv) }];
  let readCalls = 0;

  const result = await renderDocMarkdown({
    title: "销售周报",
    markdown,
    docId: "doc-123",
    attachments,
    runtimeBaseUrl: "https://waka.test/docs-runtime",
    readAsset: async (assetPath) => {
      readCalls++;
      assert.equal(assetPath, "assets/trend.png");
      return png;
    },
  });

  assert.equal(readCalls, 1);
  assert.equal(result.assets.length, 1);
  assert.equal(result.assets[0]?.path, "assets/trend.png");
  assert.deepEqual(Buffer.from(result.assets[0]!.bytes), png);

  const expectedSnapshot = docSourceFingerprintFromDigests(Buffer.from(markdown), result.assets, attachments);
  const html = result.bytes.toString("utf8");
  assert.match(html, /<img src="data:image\/png;base64,/);
  assert.ok(html.includes('id="doc-attachments"'));
  assert.ok(html.includes(`https://waka.test/api/docs/doc-123/attachments/${encodeURIComponent("销售明细.csv")}?snapshot=${expectedSnapshot}`));
  validateDocHtml(result.bytes, { allowedRuntimeOrigin: "https://waka.test" });

  // Relative runtimeBaseUrl falls back to a relative attachment path.
  const rel = await renderDocMarkdown({
    title: "Relative",
    markdown: "# Relative",
    docId: "doc-123",
    attachments,
  });
  assert.ok(rel.bytes.toString("utf8").includes(`href="/api/docs/doc-123/attachments/${encodeURIComponent("销售明细.csv")}?snapshot=`));
  validateDocHtml(rel.bytes);

  await assert.rejects(
    renderDocMarkdown({
      title: "Bad Image Bytes",
      markdown: "![Corrupt](./assets/bad.png)",
      readAsset: async () => Buffer.from("not a real png"),
    }),
    (error: unknown) => error instanceof DocError && error.code === "invalid_doc",
  );
});

test("renders long literal links while keeping sentence punctuation, contents and dividers intact", async () => {
  const dots = ".".repeat(12288);
  const links = [
    "https://example.test/" + "!".repeat(12288) + "end",
    "https://example.test/" + "&a;".repeat(4096) + "end",
    "https://example" + dots + "test/path",
  ];
  const markdown = ["## Contents", "Overview" + dots + "12", "---", ...links.map(link => link + "!?"), "https://example.test/a(b))."].join("\n\n");
  const start = performance.now();
  const { bytes } = await renderDocMarkdown({ title: "Reading list", markdown });
  const elapsed = performance.now() - start;
  const html = bytes.toString("utf8").replaceAll(/&(?:amp|#x26);/g, "&");
  for (const link of links) {
    assert.ok(html.includes(">" + link + "</a>!?"));
  }
  assert.ok(html.includes("Overview" + dots + "12"));
  assert.match(html, /<hr\b/);
  assert.ok(html.includes(">https://example.test/a(b)</a>)."));
  assert.ok(elapsed < 2000, `Rendering the reading list took ${Math.round(elapsed)}ms`);
});

test("a full-size Markdown report yields to other requests and preserves the last paragraph", async () => {
  const start = "# Weekly report\n\n";
  const end = "\n\n**Last paragraph**";
  const markdown = start + "Data for the team. ".repeat(120_000).slice(0, 2 * 1024 * 1024 - start.length - end.length) + end;
  let yielded = false;
  setImmediate(() => { yielded = true; });
  const { bytes } = await renderDocMarkdown({ title: "Report", markdown });
  assert.ok(yielded, "rendering must give other requests a turn");
  assert.ok(Buffer.isBuffer(bytes));
  assert.ok(bytes.includes("<strong>Last paragraph</strong>"));
});

test("a missing workspace asset keeps its original error", async () => {
  const missing = new DocError("missing_file");
  await assert.rejects(
    renderDocMarkdown({
      title: "Sales",
      markdown: "![Chart](assets/chart.png)",
      readAsset: async () => { throw missing; },
    }),
    error => error === missing,
  );
});

test("the render deadline stops the worker, including while it awaits an image", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let started = false;
  await assert.rejects(
    renderDocMarkdown({
      title: "Chart",
      markdown: "![Chart](assets/chart.png)",
      readAsset: async () => {
        started = true;
        t.mock.timers.tick(10_000);
        return makeTinyPng();
      },
    }),
    (error: unknown) => error instanceof DocError && error.code === "render_timeout",
  );
  assert.ok(started);
  t.mock.timers.reset();
  const next = await renderDocMarkdown({ title: "Next", markdown: "**Published**" });
  assert.ok(next.bytes.includes("<strong>Published</strong>"));
});
