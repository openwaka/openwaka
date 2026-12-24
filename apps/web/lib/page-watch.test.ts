import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import type { ToolContext } from "eve/tools";
import { webFetch } from "eve/tools/web_fetch";

import { localPage } from "../evals/everyday/page-fixture";
import { pageBaseline, pageChanges, readPage } from "./page-watch";

async function reader(t: TestContext) {
  const page = await localPage();
  t.after(page.close);
  return Object.assign(page, { async read(body: string | Buffer, type = "text/html") {
    Object.assign(page, { body, type });
    return readPage(page.url);
  } });
}
const paragraphs = (...lines: string[]) => lines.map(line => `<p>${line}</p>`).join("");
const event = (before: string[], now: string[]) => pageChanges({ lines: before }, { title: "", lines: now }).event;
const latin1 = (text: string) => Buffer.from(text, "latin1");

test("only the time since something happened is ignored, in every console language", () => {
  const same = [
    ["Updated 5 minutes ago", "Updated 2 hours ago", "Updated just now", "Updated about an hour ago", "Updated 1 day, 3 hours ago", "Updated 5 min. ago", "Updated 3h ago", "Updated yesterday"],
    ["Aktualisiert vor 5 Minuten", "Aktualisiert vor 3 Stunden", "Aktualisiert vor einem Tag", "Aktualisiert vor 5 Min.", "Aktualisiert vor etwa 2 Jahren", "Aktualisiert gerade eben"],
    ["Atualizado há 5 minutos", "Atualizado há 2 dias", "Atualizado há um mês", "Atualizado 3 horas atrás", "Atualizado há cerca de 2 horas", "Atualizado agora mesmo"],
    ["更新于 5 分钟前", "更新于 3小时前", "更新于 2 个月前", "更新于 半小时前", "更新于 刚刚", "更新于 大约 1 小时前", "更新于 3天前"],
    ["5分钟前更新", "3小时前更新"], ["5分钟前 · 张三", "2天前 · 张三"],
  ];
  for (const lines of same) for (const line of lines) {
    assert.equal(event(["Standard", lines[0], "$30"], ["Standard", line, "$30"]), undefined, line);
  }
  for (const [before, now] of [
    ["Updated 2026-12-24", "Updated 2026-12-25"], ["Updated 24 December", "Updated 25 December"], ["Stand 24.12.2026", "Stand 25.12.2026"],
    ["Atualizado em 24/12/2026", "Atualizado em 25/12/2026"], ["更新于 12月24日", "更新于 12月25日"], ["2025年前", "2026年前"],
    ["入住7天前可免费取消", "入住3天前可免费取消"], ["$30", "$31"], ["12 sold", "13 sold"], ["v2.3.1", "v2.3.2"], ["Ships in 2 days", "Ships in 5 days"], ["há 2 vagas", "há 3 vagas"],
  ]) assert.deepEqual(event(["Standard", before], ["Standard", now]), { changes: [{ linesAbove: ["Standard"], removed: [before], added: [now], linesBelow: [] }], note: undefined });
});

test("a change comes with the page lines around it, also when values swap, repeat or stand under a label", () => {
  /** Each change as "lines above > removed > added > lines below". */
  const changes = (before: string, now: string) => event(before.split("/"), now.split("/"))?.changes
    ?.map(change => [change.linesAbove, change.removed, change.added, change.linesBelow].map(lines => lines.join("/")).join(" > "));
  assert.deepEqual(changes("Basic/$10/Pro/$30/Contact", "Basic/$10/Pro/$45/Contact"), ["Basic/$10/Pro > $30 > $45 > Contact"]);
  assert.deepEqual(changes("Basic/$10/Pro/$30/Contact", "Basic/$30/Pro/$10/Contact"), ["Basic > $10/Pro/$30 > $30/Pro/$10 > Contact"]);
  assert.deepEqual(changes("Red/Sold out/Blue/In stock/Green/Sold out", "Red/In stock/Blue/In stock/Green/Sold out"),
    ["Red > Sold out > In stock > Blue/In stock/Green/Sold out"]);
  assert.deepEqual(changes("Red/Price/$10/each/Blue/Price/$20/each", "Red/Price/$20/each/Blue/Price/$10/each"),
    ["Red/Price > $10/each/Blue/Price/$20 > $20/each/Blue/Price/$10 > each"]);
  // Sizes repeat under every color, so no single line tells them apart.
  assert.deepEqual(changes("Red/S/Sold out/M/In stock/Blue/S/In stock/M/Sold out", "Red/S/In stock/M/Sold out/Blue/S/In stock/M/Sold out"),
    ["Red/S > Sold out/M/In stock > In stock/M/Sold out > Blue/S/In stock/M"]);
  assert.deepEqual(changes("Jobs/Cook/Berlin/Driver/Bonn", "Jobs/Nurse/Berlin/Cook/Berlin/Driver/Bonn"), ["Jobs >  > Nurse/Berlin > Cook/Berlin/Driver/Bonn"]);
  assert.deepEqual(changes("Jobs/Nurse/Cook/Driver/Bonn", "Jobs/Cook/Driver/Bonn"), ["Jobs > Nurse >  > Cook/Driver/Bonn"]);
  // Shops repeat the name and add a subtitle. Property lists show the address below the price.
  assert.deepEqual(changes("$115/Runner/Runner/Shoes/$95/$110/Court/Court/Shoes/$80", "$115/Runner/Runner/Shoes/$99/$110/Court/Court/Shoes/$80"),
    ["$115/Runner/Runner/Shoes > $95 > $99 > $110/Court/Court/Shoes"]);
  assert.deepEqual(changes("Save/1 of 8/$300,000/Guide price/12 Mill Lane/Save/1 of 8/$250,000/Guide price/3 High Street", "Save/1 of 8/$280,000/Guide price/12 Mill Lane/Save/1 of 8/$240,000/Guide price/3 High Street"),
    ["Save/1 of 8 > $300,000 > $280,000 > Guide price/12 Mill Lane/Save/1 of 8", "Guide price/12 Mill Lane/Save/1 of 8 > $250,000 > $240,000 > Guide price/3 High Street"]);
});

test("the lines around many separate changes stay bounded, and every change gets its nearest ones", () => {
  const shop = (price: number) => Array.from({ length: 40 }, (_, i) => [`Lamp ${i} ` + "x".repeat(300), "In stock", `$${price + i}`, "Free delivery", "Add to basket"]).flat();
  const changes = event(shop(100), shop(200))!.changes!;
  assert.equal(changes.length, 40);
  assert.ok(changes.every(change => change.linesAbove.at(-1) === "In stock" && change.linesBelow[0] === "Free delivery"));
  const around = changes.flatMap(change => [...change.linesAbove, ...change.linesBelow]);
  assert.ok(around.some(line => line.startsWith("Lamp") && line.length === 200));
  assert.ok(around.join("").length <= 12_000, String(around.join("").length));
});

test("many counters do not push out the one price below them", () => {
  const shop = (n: number, price: number) => [...Array.from({ length: 60 }, (_, i) => [`Item ${"abcdefghij"[i % 10]}${"klmnop"[i % 6]}`, `${n + i} sold`]).flat(), `Desk lamp €${price}`];
  const result = event(shop(1000, 20), shop(2000, 35))!;
  assert.match(result.note!, /left out/);
  assert.equal(result.changes!.flatMap(part => part.added).length, 40);
  assert.ok(result.changes!.some(part => part.removed.includes("Desk lamp €20") && part.added.includes("Desk lamp €35")));
});

test("long paragraphs and preformatted text show the sentence that changed", async t => {
  const page = await reader(t);
  const terms = (last: string) => page.read(paragraphs("Terms", "We deliver within approx. 5 days, e.g. by post. ".repeat(40) + last, "。".padStart(400, "价") + "退款" + last));
  const before = await terms("Refunds within 30 days."), now = await terms("No refunds.");
  assert.deepEqual(pageChanges(before, now).event?.changes?.map(part => [part.removed, part.added]),
    [[["Refunds within 30 days."], ["No refunds."]], [["退款Refunds within 30 days."], ["退款No refunds."]]]);
  const log = (last: string) => page.read("<pre>" + "Fixed a bug\n".repeat(200) + last + "\nEnd</pre>");
  assert.deepEqual(pageChanges(await log("v1.0"), await log("v2.0")).event?.changes?.map(part => [part.removed, part.added]), [[["v1.0"], ["v2.0"]]]);
  // Without a sentence end, a change after the first 1,000 characters still shows.
  const spans = (last: string) => page.read("<p>" + "<span>word </span>".repeat(400) + last + "</p>");
  const [part] = pageChanges(await spans("$30"), await spans("$45")).event!.changes!;
  assert.match(part.removed.join(), /\$30/);
  assert.match(part.added.join(), /\$45/);
});

test("text a visitor sees is read, also when it is hidden from screen readers or streamed into a hidden element", async t => {
  const page = await reader(t);
  const { lines } = await page.read(`<h3><a href="/p">iPhone 15 (128 GB)</a></h3><div><span role="img" aria-label="3636 reais"><span aria-hidden="true"><span>R$</span></span><span
    aria-hidden="true">3.636</span></span></div><div><!--$?--><template id="B:0"></template><!--/$--></div><p hidden>Not shown</p><div hidden id="menu"><p>Closed menu</p></div>
    <div hidden id="S:0"><p>Scale</p><p>$90 / mo</p><p hidden>Not shown</p></div><script>$RC("B:0","S:0")</script>${"<p>Terms apply.</p>".repeat(20)}`);
  assert.deepEqual(lines.filter(line => line !== "Terms apply."), ["iPhone 15 (128 GB)", "R$3.636", "Scale", "$90 / mo"]);
});

test("pages and feeds in other character sets are readable", async t => {
  const page = await reader(t);
  const gbk = "\xbc\xdb\xb8\xf1\xce\xe5", shiftJis = "\x89\xbf\x8a\x69\x8c\xdc";
  for (const [type, body, text] of [
    ["text/html; charset=gbk", `<p>${gbk}</p>`, "价格五"],
    ["text/html", `<meta http-equiv="Content-Type" content="text/html; charset=gb2312"><p>${gbk}</p>`, "价格五"],
    ["text/html", `<meta charset="Shift_JIS"><p>${shiftJis}</p>`, "価格五"],
    ["text/html; charset=unheard-of", "<p>Plan \xe2\x82\xac30</p>", "Plan €30"],
    ["text/html", `<meta charset="utf-16"><p>Plan \xe2\x82\xac30</p>`, "Plan €30"],
  ]) assert.deepEqual((await page.read(latin1(body), type)).lines, [text], type);
  const { items } = await page.read(latin1(`<?xml version="1.0" encoding="Shift_JIS"?><rss><channel><item><title>${shiftJis}</title></item></channel></rss>`), "text/xml");
  assert.equal(items![0].title, "価格五");
});

test("feeds may start with a stylesheet, comments or a document type, repeat their name and leave out IDs", async t => {
  const page = await reader(t);
  const prolog = '<?xml version="1.0"?>\n<?xml-stylesheet type="text/xsl" href="/rss.xsl"?>\n<!-- Made by a <feed> tool -->\n<!DOCTYPE rss>\n';
  const rss = (...titles: string[]) => prolog + "<rss><channel><title>News</title><image><title>News</title><link>https://example.test</link></image>"
    + titles.map(title => `<item><title>${title}</title></item>`).join("") + "<item><description>Nothing to tell it apart</description></item></channel></rss>";
  for (const type of ["application/rss+xml", "application/xml", "text/xml"]) {
    const first = await page.read(rss("One"), type);
    assert.equal(first.title, "News");
    assert.deepEqual(first.items, [{ id: "One", title: "One", link: "" }]);
  }
  const { version } = pageChanges({ lines: [], ids: [] }, await page.read(rss("One")));
  assert.deepEqual(pageChanges(version, await page.read(rss("Two", "One"))).event?.items?.map(item => item.title), ["Two"]);
  const atom = await page.read(prolog.replace("DOCTYPE rss", "DOCTYPE feed") + `<feed><title>Planet</title><entry><id>1</id><title>Hi</title><link href="https://example.test/1"/>
    <source><id>s</id><title>Source</title><link href="https://source.test"/></source></entry></feed>`, "application/xml");
  assert.deepEqual(atom.items, [{ id: "1", title: "Hi", link: "https://example.test/1" }]);
});

test("sign-in and bot check pages are refused, pages that only mention them are read", async t => {
  const page = await reader(t);
  const notices = Array.from({ length: 60 }, (_, i) => `第 ${i} 号采购公告已经发布`);
  const login = '<form><input name="user"><input type="password"></form>', script = "<script src=/app.js></script>";
  for (const [body, reason] of [
    ["<h1>Sign in</h1>" + login, /sign-in/],
    ["<title>Just a moment...</title><p>Verify you are human</p>" + script, /blocks automated access/],
    ["<title>Access Denied</title><p>You don't have permission to access this page. " + "Contact support. ".repeat(30) + "</p>", /blocks automated access/],
    [paragraphs("Enter the characters you see below", "Sorry, we just need to make sure you're not a robot. ".repeat(8)), /blocks automated access/],
    ["<title>Pardon Our Interruption</title>" + paragraphs("Something about your browser made us think you were a bot. ".repeat(8)), /blocks automated access/],
    ["<title>Robot or human?</title>" + paragraphs("Terms of Use. ".repeat(20)), /blocks automated access/],
    [paragraphs("Activate and hold the button to confirm that you’re human. Thank You!", "Terms of Use. ".repeat(20)), /blocks automated access/],
    ["<title>36</title><p>正在进行安全检测...</p>" + script, /JavaScript/],
    ["<p>Please enable JavaScript</p>" + script, /JavaScript/],
  ] as const) await assert.rejects(page.read(body), reason);
  assert.equal((await page.read(login + paragraphs(...notices))).lines.length, 60);
  assert.equal((await page.read(script + paragraphs("Please enable JavaScript for the best experience.", ...notices))).lines.length, 61);
  for (const line of ["The editor no longer requires JavaScript to load.", "To restart, press and hold the button for 5 seconds."]) {
    assert.deepEqual((await page.read(paragraphs(line))).lines, [line]);
  }
});

test("a short page with almost nothing of the saved version is a failed read, a redesign is a change", async t => {
  const page = await reader(t);
  const shop = ["Acme", "Standard", "$30", ...Array.from({ length: 37 }, (_, i) => "Feature " + "abcdefghij"[i % 10].repeat(i + 1))];
  const saved = await page.read(paragraphs(...shop));
  const gone = "We will be right back. Our shop is down for maintenance.";
  for (const lines of [[gone], ["Acme", gone, "Incident 4411"]]) {
    const now = await page.read(paragraphs(...lines, "Thank you for your patience. ".repeat(10)) + "<script src=/check.js></script>");
    assert.throws(() => pageChanges(saved, now), /almost nothing of its saved version/);
  }
  assert.ok(event(shop, ["Acme", "Standard", "Sold out"]), "a short page with a twentieth of the lines");
  assert.ok(event(shop, Array.from({ length: 60 }, (_, i) => `Entirely new paragraph ${"x".repeat(i)} about the relaunch`)), "a long redesign");
  assert.ok(event(["Basic", "$10", "Pro", "$20"], ["Coming back in May"]), "a page of a few lines");
  const metals = (price: number) => ["Gold", "Silver", "Tin", "Zinc", "Iron"].map((name, i) => `${name}: $${(price + i).toLocaleString("en-US")}`);
  assert.ok(event(metals(990), metals(1050)), "a new price on every line, now with a comma");
});

test("a watched page gets the request web_fetch sends, and setup returns the start of what was read", async t => {
  const page = await reader(t);
  page.body = paragraphs("Standard $30", ..."x".repeat(500).split("").map((_, i) => "Feature " + i));
  await webFetch.execute({ url: page.url }, { abortSignal: new AbortController().signal } as ToolContext);
  const { "user-agent": agent, "accept-language": language } = page.headers;
  assert.match(agent!, /Mozilla/);
  const { extract } = await pageBaseline(page.url);
  assert.deepEqual([page.headers["user-agent"], page.headers["accept-language"]], [agent, language]);
  assert.match(extract, /^Standard \$30\nFeature 0\n/);
  assert.equal(extract.length, 3001);
  assert.ok(extract.endsWith("…"));
  Object.assign(page, { type: "application/rss+xml", body: "<rss><channel><title>News</title><item><title>One</title><guid>1</guid></item></channel></rss>" });
  assert.equal((await pageBaseline(page.url)).extract, "One");
  assert.equal((await page.read("<title>Plans\u202e\u0007now</title><p>Standard $30</p>", "text/html")).title, "Plans  now");
});
