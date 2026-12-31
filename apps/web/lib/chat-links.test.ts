import assert from "node:assert/strict";
import { test } from "node:test";

import { linkDoubt, MAX_CARRIED } from "./chat-links";

test("a link opens at once when its words are true and its address is short", () => {
  for (const [href, words] of [
    ["https://example.com/docs", "Example"],
    ["https://www.example.com/docs?page=2#prices", "example.com/docs"],
    ["https://docs.example.com/", "https://example.com"],
    ["https://example.com/", "docs.example.com"],
    ["https://nodejs.org/en/", "Node.js"],
    ["https://github.com/acme/shop/blob/main/README.md", "README.md"],
    ["https://example.com/v2.1/notes", "Version 2.1, e.g. the notes"],
    ["https://münchen.example/", "münchen.example"],
    ["http://example.com:8080/", "example.com:8080"],
    ["https://shop.example/?utm_source=newsletter&utm_medium=email&utm_campaign=autumn_sale_2026&utm_content=header&gclid=Cj0KCQjwyo60BhBiARIsAHmVLJcK3sA9vXn2Tq4L8pYw7ZbR0uE5dGfH1iJ6kMoN", "the autumn sale"],
  ] as const) assert.equal(linkDoubt(href, words), null, `${words} → ${href}`);
});

test("a link that shows its own address opens at once, whatever stands in the path", () => {
  for (const href of [
    "https://example.com/index.php",
    "https://www.gov.br/pt-br/servicos/lista.aspx",
    "https://web.archive.org/web/2020/https://example.com/",
    "https://github.com/socketio/socket.io",
    "https://example.com?next=other.example#third.example",
  ]) assert.equal(linkDoubt(href, href), null, href);
});

test("words that name another site are asked about", () => {
  assert.deepEqual(linkDoubt("https://evil.example/login", "paypal.com"), { reason: "elsewhere", named: "paypal.com", host: "evil.example" });
  for (const [href, words] of [
    ["https://paypal.com.evil.example/", "https://www.paypal.com/signin"],
    ["https://evil-paypal.com/", "Sign in at paypal.com today"],
    ["https://paypal.com@evil.example/", "https://paypal.com@evil.example/"],
    // The second letter of this one is Cyrillic.
    ["https://p\u0430ypal.com/", "paypal.com"],
    ["https://evil.example/", "https://report.pdf/"],
    ["https://evil.example/", "请到 paypal.com 登录"],
    ["https://evil.example/", "https://paypal.com/evil.example"],
    ["https://evil.example/", "evil.example/start or paypal.com"],
  ] as const) assert.equal(linkDoubt(href, words)?.reason, "elsewhere", `${words} → ${href}`);
});

test("an address that carries a long text is asked about, wherever behind the path it stands", () => {
  const long = "x".repeat(MAX_CARRIED);
  assert.deepEqual(linkDoubt(`https://example.com/?q=${long}`, "Results"), { reason: "carries", host: "example.com" });
  assert.equal(linkDoubt(`https://example.com/#${long}`, "Results")?.reason, "carries");
  assert.equal(linkDoubt(`https://example.com/?${long.slice(1)}`, "Results"), null);
  assert.equal(linkDoubt("not an address", "Results"), null);
});
