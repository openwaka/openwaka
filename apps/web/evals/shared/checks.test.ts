import assert from "node:assert/strict";
import { test } from "node:test";
import { asks_once, has_markdown_table, no_closing_offer, no_jargon, numbers_match, questionCount, records_as_lines, unknownFigures } from "./checks";

test("internal tool names, workspace paths and error codes stay out of replies", () => {
  for (const text of ["用 connector_get_action 查过", "用了 read_file", "去 /team/workspace 看", "写入 /member 失败", "HTTP 502", "ENOENT", "provider_error"]) {
    assert.equal(no_jargon(text), false, text);
  }
  assert.ok(no_jargon("客户 502 的回执没有找到，可以在集成页重新连接。"));
});

test("count independent questions, including unpunctuated lists, but allow choices for one decision", () => {
  assert.equal(questionCount("不客气。"), 0);
  for (const one of ["最想达成什么目标？", "想拉新、促活，还是成交？", "预算是多少？（大概范围就行）", "目标是什么，比如拉新还是留存？",
    "是什么类型的活动？比如客户答谢会、团队团建，还是产品发布会？"]) {
    assert.ok(asks_once(one), one);
  }
  for (const many of ["多少人？预算多少？", "有几个人，打算花多少钱", "1. 什么时候办\n2. 在哪里办", "目标、人数和预算分别是多少？", "预算多少？比如场地要在哪里办？"]) {
    assert.equal(asks_once(many), false, many);
  }
});

test("detect closing offers without forbidding actionable advice", () => {
  for (const offer of ["不客气！有需要随时找我。", "如果需要，我可以展开解释。", "You’re welcome. Let me know if you need anything else."]) {
    assert.equal(no_closing_offer(offer), false, offer);
  }
  for (const answer of ["有四个季度。", "不客气！", "建议先向发链接的人核实。"]) assert.ok(no_closing_offer(answer));
});

test("numeric comparisons preserve sign and multiplicity and normalize grouping and decimal zeros", () => {
  assert.ok(numbers_match("成交 1,240.00，退单 -20", "-20 和 1240"));
  assert.ok(numbers_match("￥２００", "200.0 元"));
  const fields = ["青禾", "Q-201", "310", "已发货", "周一", "林宁"];
  assert.ok(numbers_match("青禾,Q-201,310,已发货,周一,林宁".split(","), fields));
  assert.equal(numbers_match("青禾,Q-201,3100,已发货,周一,林宁".split(","), fields), false);
  for (const actual of ["1", "11", "1、1、1", "-1、1", "1.1、1"]) assert.equal(numbers_match(actual, "1、1"), false);
});

test("Markdown tables require a header, matching delimiter, the requested width and data rows", () => {
  const table = "客户 | 金额 | 日期 | 状态\n:--- | ---: | --- | ---\n青禾 | 10 | 周一 | 已付";
  assert.ok(has_markdown_table(table, 4, 6, 1));
  assert.equal(has_markdown_table(table, 4, 6, 2), false);
  assert.equal(has_markdown_table(table, 5), false);
  assert.equal(has_markdown_table(table.replace(" | 已付", "")), false);
  assert.equal(has_markdown_table("| --- | --- |"), false);
  assert.equal(has_markdown_table("```md\n" + table + "\n```"), false);
});

test("numbered records keep each source value together and use consistent middle-dot field order", () => {
  const rows = [["青禾", "Q-201", "310"], ["松涛", "Q-202", "480"]];
  const lines = "1. Q-201 · 青禾 · ￥310\n2. Q-202 · 松涛 · ￥480";
  assert.ok(records_as_lines(lines, rows));
  assert.ok(records_as_lines("前两笔如下。\n" + lines, rows));
  for (const invalid of [lines.replace("2.", "3."), lines.replace("Q-202 · 松涛", "松涛 · Q-202"),
    lines.replace("480", "310"), lines.replace("310", "3100"), lines.replaceAll(" · ", " / "),
    lines.replace("Q-202", "Q-201"), "# 订单\n" + lines, "**订单**\n" + lines, lines.split("\n")[0]]) {
    assert.equal(records_as_lines(invalid, rows), false, invalid);
  }
});

test("figures around a right result must be known, and dates, links and IDs are not figures", () => {
  const known = [18_402, 4218];
  // Both totals are wrong, and their ratio still rounds to the right 22.92%.
  assert.deepEqual(unknownFigures("Net profit 4,238 on revenue 18,492 across all 12 SKUs, 22.92%", known), [4238, 18_492]);
  for (const text of ["Net profit $4,218 on revenue $18,402.00, 22.92%", "**18402** in q3-margins.csv, posted 2026-12-28 at 14:30",
    "See https://files.example/F0D41452/31415 or `sku 9999`", "File F0D41452DC2, Q3 2026, 60 days"]) assert.deepEqual(unknownFigures(text, known), [], text);
  assert.deepEqual(unknownFigures("$261,906, or $261,905.63 exactly", [74_381_200 / 284]), []);
  assert.deepEqual(unknownFigures("$261,905.99, so about $261,906", [74_381_200 / 284]), [261_905.99]);
});
