import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { before, test } from "node:test";

let copy: typeof import("./chat-copy");
before(async () => {
  // tsx runs tests as CommonJS; @streamdown/* exposes only its import condition.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      try {
        return next(specifier, context);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
        return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
      }
    },
  });
  copy = await import("./chat-copy");
  hook.deregister();
});
const of = (markdown: string) => copy.copiedReply(markdown, "https://waka.example");

test("a copied reply has no marks of Markdown in its words, and keeps its looks as HTML", () => {
  const { text, html } = of([
    "## Suppliers", "", "**Nordpack** is *faster*, see [the offer](https://nordpack.example/offer?id=1&v=2) and `SKU-1`.", "",
    "| | Nordpack | Boxline |", "| :-- | --: | :-: |", "| Price | $0.42 | **$0.38** |", "",
    "1. Call them", "2. Order", "   - 40 boxes", "   - ~~tape~~", "", "- [x] Budget", "- [ ] Contract", "", "> Prices hold until May.", "", "```js", "const a = 1 < 2;", "```", "", "<!--waka:note-->",
  ].join("\n"));
  assert.equal(text, [
    "Suppliers", "Nordpack is faster, see the offer (https://nordpack.example/offer?id=1&v=2) and SKU-1.",
    "\tNordpack\tBoxline\nPrice\t$0.42\t$0.38",
    "1. Call them\n2. Order\n   - 40 boxes\n   - tape", "- [x] Budget\n- [ ] Contract", "Prices hold until May.", "const a = 1 < 2;",
  ].join("\n\n"));
  assert.match(html, /^<h2>Suppliers<\/h2><p><strong>Nordpack<\/strong> is <em>faster<\/em>, see <a href="https:\/\/nordpack\.example\/offer\?id=1&amp;v=2">the offer<\/a> and <code>SKU-1<\/code>\.<\/p><table/);
  assert.match(html, /<td style="[^"]*text-align:right">\$0\.42<\/td><td style="[^"]*text-align:center"><strong>\$0\.38<\/strong><\/td>/);
  assert.match(html, /<ol><li>Call them<\/li><li>Order<ul><li>40 boxes<\/li><li><s>tape<\/s><\/li><\/ul><\/li><\/ol>/);
  assert.match(html, /<li>☑ Budget<\/li><li>☐ Contract<\/li>/);
  assert.match(html, /<pre><code>const a = 1 &lt; 2;<\/code><\/pre>$/);
});

test("Chinese next to a mark is read as the page reads it", () => {
  const { text, html } = of("建议用**诺德包装：**每箱贵 10%。\n详情见 https://waka.example/p/1，明天再说。");
  assert.equal(text, "建议用诺德包装：每箱贵 10%。\n详情见 https://waka.example/p/1，明天再说。");
  assert.match(html, /<strong>诺德包装：<\/strong>每箱/);
  assert.match(html, /<a href="https:\/\/waka\.example\/p\/1">https:\/\/waka\.example\/p\/1<\/a>，明天/);
});

test("files and docs of Setall keep an address that works elsewhere, and no script goes along", () => {
  assert.equal(of("[sales.csv](/api/orgs/o/files/f/sales.csv)").text, "sales.csv (https://waka.example/api/orgs/o/files/f/sales.csv)");
  assert.equal(of("See [example.com/prices](https://www.example.com/prices/).").text, "See example.com/prices.", "an address is not said twice");
  assert.equal(of("Write to ana@example.com").text, "Write to ana@example.com");
  const { text, html } = of("[x](javascript:alert(1)) <img src=x onerror=alert(1)> <script>alert(1)</script>");
  assert.doesNotMatch(html, /javascript:|<img|<script/);
  assert.match(text, /^x\s+alert\(1\)$/);
});

test("a table goes into a spreadsheet cell by cell", () => {
  const { text, html } = copy.copiedTable({ headers: ["Item", "Price"], rows: [["Wool\nblanket", "<$125"]] });
  assert.equal(text, "Item\tPrice\nWool blanket\t<$125");
  assert.match(html, /<th [^>]*>Item<\/th>.*<td [^>]*>&lt;\$125<\/td>/);
});
