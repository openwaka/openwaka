import assert from "node:assert/strict";
import { globSync, readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { keepTogether, keepWords } from "@/components/landing/keep-words";
import de from "@/messages/de.json";
import en from "@/messages/en.json";
import ptBR from "@/messages/pt-BR.json";
import zh from "@/messages/zh.json";

/** Every string under `value`, however deep. */
function strings(value: unknown): string[] {
  if (typeof value === "string") return [value];
  if (value && typeof value === "object") return Object.values(value).flatMap(strings);
  return [];
}

/** The pieces that hold some of `word`, for each place `word` appears in `text`. */
function piecesOf(text: string, word: string): string[][] {
  const pieces = keepTogether(text);
  const found: string[][] = [];
  for (let at = text.indexOf(word); at !== -1; at = text.indexOf(word, at + 1)) {
    let start = 0;
    found.push(pieces.filter((piece) => {
      const end = start + piece.length;
      const overlaps = start < at + word.length && end > at;
      start = end;
      return overlaps;
    }));
  }
  return found;
}

describe("Chinese headings", () => {
  it("keep each word on one line", () => {
    // Headings from the site that used to break inside the word named after them.
    const cases: [string, string[]][] = [
      ["群里刚聊到的问题，就在群里解决。", ["问题", "群里", "解决"]],
      ["用哪些工具，给哪些权限，由你决定。", ["哪些", "工具", "权限", "决定"]],
      ["团队的做法，教一次就能复用。", ["做法", "教一次", "复用"]],
      ["弄清楚你的用户一直在要什么", ["用户", "什么"]],
      ["别再靠手动翻广告库截图凑创意周报", ["手动", "广告库", "截图", "创意", "周报"]],
      ["用一条消息拉出下一批目标市场达人短名单", ["消息", "下一批", "达人", "名单"]],
      ["别再靠首页截图和手工拼表做亚马逊选品", ["手工", "拼表", "亚马逊", "选品"]],
      ["一次关键词调研实际交付什么", ["关键词", "调研"]],
      ["别再凭感觉猜有没有人要你的东西", ["有没有", "你的"]],
      ["别再猜对手的访客为什么比你多", ["访客", "为什么"]],
      ["周一开会前，先知道你的市场在聊什么", ["开会前", "知道"]],
      ["暂停广告组「秋季上新」", ["广告组", "上新"]],
    ];
    for (const [text, words] of cases) {
      for (const word of words) {
        const found = piecesOf(text, word);
        assert.ok(found.length > 0, `${word} is in ${text}`);
        for (const pieces of found) assert.equal(pieces.length, 1, `${text}: ${word} is split across ${pieces.join(" | ")}`);
      }
    }
  });

  it("join a lone character only to the side it belongs to", () => {
    // "商", "人" and "化" end the word before them. Joined to the word after instead, they left a line only the break
    // inside the word: "供应" on one line and "商发邮件" on the next.
    const cases: [string, string][] = [
      ["给供应商发邮件", "供应商"],
      ["Setall 和聊天机器人有什么不同？", "机器人"],
      ["我需要自己搭建自动化流程吗？", "自动化"],
      ["按次充值", "充值"],
    ];
    for (const [text, word] of cases) {
      assert.ok(strings(zh).includes(text), `${text} is on the site`);
      for (const pieces of piecesOf(text, word)) assert.equal(pieces.length, 1, `${text}: ${word} is split across ${pieces.join(" | ")}`);
    }
    // A one-character word that no rule lists joins neither side, so a line can still break before it and after it.
    assert.deepEqual(keepTogether("给供应商发邮件"), ["给供应商", "发", "邮件"]);
    assert.deepEqual(keepTogether("为新品找达人"), ["为新品", "找", "达人"]);
    // "前" ends a word ("开会前"), but after "比" it starts the next one, so it does not join "比".
    assert.deepEqual(piecesOf("周一开会前，先知道你的市场在聊什么", "开会前").map((pieces) => pieces.length), [1]);
    assert.ok(!keepTogether("注册量比前一周涨了 9%").some((piece) => piece.endsWith("比前")));
  });

  it("take a listed word only where the dictionary cuts on both sides of it", () => {
    // "点开", "用上" and "说清" are listed, but here their characters belong to "开始", "上月" and "说清楚".
    const cases: [string, string][] = [
      ["把周报做出来吧，10 点开始和客户开会。", "开始"],
      ["Setall 先用上月结转的积分，再用本月套餐积分", "上月"],
      ["噪音和缺口说清楚", "说清楚"],
      ["别再每周一挨个点开竞品主页", "点开"],
      ["这次 Asana 体检查到了什么", "体检"],
    ];
    for (const [text, word] of cases) {
      assert.deepEqual(piecesOf(text, word).map((pieces) => pieces.length), [1], `${text}: ${word} is split across ${piecesOf(text, word).join(" | ")}`);
    }
  });

  it("start no line with a particle and leave no character alone at the end", () => {
    assert.deepEqual(keepTogether("群里刚聊到的问题").filter((piece) => piece.startsWith("的")), []);
    assert.equal(keepTogether("五个运动品牌的一周长什么样").at(-1), "长什么样");
    assert.equal(keepTogether("越来越多买家先问 AI，再下单").at(-1), "再下单");
  });

  it("change no character of any Chinese copy, and leave a line of words short enough for a phone", () => {
    for (const text of strings(zh)) {
      const pieces = keepTogether(text);
      assert.equal(pieces.join(""), text);
      const html = renderToStaticMarkup(<>{keepWords(text)}</>);
      for (const [, kept] of html.matchAll(/<span class="whitespace-nowrap">([^<]*)<\/span>/g)) assert.ok([...kept].length <= 6, `${kept} in ${text}`);
    }
  });

  it("leave the other languages' text as it is", () => {
    for (const text of [...strings(en), ...strings(ptBR), ...strings(de)].filter((value) => !/\p{Script=Han}/u.test(value))) {
      assert.equal(keepWords(text), text);
    }
    assert.equal(renderToStaticMarkup(<>{keepWords("Meet Setall, your team’s AI coworker.")}</>), "Meet Setall, your team’s AI coworker.");
  });

  it("go through keepWords on every public page", () => {
    // A heading whose whole content is one piece of copy. A client component is left out: it would cut the words again in
    // the browser, whose dictionary can differ from the server's.
    const heading = /<(h[123]|DocsTitle)\b[^\n]*?>\s*\{([^{}\n]+)\}\s*<\/\1>/g;
    const root = new URL("../../", import.meta.url);
    const pages = globSync("app/*/*/**/page.tsx", { cwd: root }).filter((file) => file.startsWith("app/(landing)/") || file.startsWith("app/(product-docs)/"));
    const files = [...globSync("components/landing/*.tsx", { cwd: root }), ...pages].filter((file) => !file.endsWith(".test.tsx"));
    for (const name of ["landing-view.tsx", "slack/page.tsx", "docs/[topic]/page.tsx"]) assert.ok(files.some((file) => file.endsWith(name)), `public page sources include ${name}`);
    let checked = 0;
    for (const file of files) {
      const source = readFileSync(new URL(file, root), "utf8");
      if (/^\s*["']use client["']/.test(source)) continue;
      for (const [, , content] of source.matchAll(heading)) {
        checked += 1;
        assert.match(content, /^keepWords\(/, `${file}: write the heading as {keepWords(${content})}, so its Chinese words do not break across lines`);
      }
    }
    assert.ok(checked > 60, `headings checked: ${checked}`);
  });

  it("wrap a Chinese word in a span that does not break, with the text unchanged around it", () => {
    assert.equal(
      renderToStaticMarkup(<h2>{keepWords("有了 Setall，团队少做哪几步？")}</h2>).replace(/<\/?span[^>]*>/g, ""),
      "<h2>有了 Setall，团队少做哪几步？</h2>",
    );
    assert.match(renderToStaticMarkup(<>{keepWords("常见问题")}</>), /<span class="whitespace-nowrap">常见<\/span><span class="whitespace-nowrap">问题<\/span>/);
  });
});
