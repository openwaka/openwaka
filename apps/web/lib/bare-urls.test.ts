import assert from "node:assert/strict";
import { test } from "node:test";
import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";

import { endBareUrls } from "./bare-urls";

const links = (markdown: string) => [...micromark(endBareUrls(markdown), { extensions: [gfm()], htmlExtensions: [gfmHtml()] })
  .matchAll(/<a href="([^"]*)">(.*?)<\/a>/g)].map(([, href, text]) => [href, text]);

test("a bare address ends before wide punctuation, and the text after it is Markdown again", () => {
  const page = "https://openwaka.com/p/ce46fdcf";
  const source = `对比报告已交付（${page}）。三个缺口：**对比页面**、费用。`;
  assert.deepEqual(links(source), [[page, page]]);
  assert.match(micromark(endBareUrls(source)), /<\/a>）。三个缺口：<strong>对比页面<\/strong>、费用。/);
  for (const text of [`见 ${page}，团队可见`, `“${page}”`, `${page}.）`, `(${page})。`, `| a |\n| - |\n| ${page}。好 |`, `- 一\r\n- ${page}；二`]) {
    assert.deepEqual(links(text), [[page, page]], text);
  }
  assert.deepEqual(links(`${page}、https://openwaka.com/b_(c)。`), [[page, page], ["https://openwaka.com/b_(c)", "https://openwaka.com/b_(c)"]]);
});

test("every address of a row ends, in a long text too", () => {
  const row = Array.from({ length: 40 }, (_, i) => `https://openwaka.com/${i}`);
  const source = `来源：${row.join("、")}。\n\n` + "正文 **一段**。\n\n".repeat(8_000);
  assert.deepEqual(links(source).map(([href]) => href), row);
});

test("addresses without wide punctuation, links with their own text and code stay as they are", () => {
  for (const text of ["See https://openwaka.com/a?b=1.", "https://zh.wikipedia.org/wiki/北京 见", "https://ja.wikipedia.org/wiki/佐々木 を見る", "[报告](https://openwaka.com/a)。", "[a](https://openwaka.com/（a）)",
    "`https://openwaka.com/a。`", "```\nhttps://openwaka.com/a。\n```", "<https://openwaka.com/a>。", "没有链接。"]) {
    assert.equal(endBareUrls(text), text);
  }
});

test("plain text with a long list of references stays unchanged", () => {
  const refs = Array.from({ length: 8_000 }, (_, i) => `https://example.test/item/${i}`);
  const text = `参考资料 https://example.test/search?refs=${refs.join(",")}`;
  const start = performance.now();
  assert.equal(endBareUrls(text), text);
  assert.ok(performance.now() - start < 500, "plain text should skip Markdown parsing quickly");
});

test("only extra closing parentheses and final punctuation are outside an address", () => {
  const address = "https://example.test/a_(b_(c))";
  assert.equal(endBareUrls(`(${address}).!)。好`), `(<${address}>).!)。好`);
  assert.equal(endBareUrls(`${address}，下一条`), `<${address}>，下一条`);
});
