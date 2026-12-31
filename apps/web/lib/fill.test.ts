import assert from "node:assert/strict";
import { test } from "node:test";

import { fill } from "./fill";

test("placeholders are filled as they are, and unknown ones stay", () => {
  assert.equal(fill("Paid {amount} by {name}", { amount: "$1", name: "$& Co" }), "Paid $1 by $& Co");
  assert.equal(fill("{count} of {total}", { count: 0 }), "0 of {total}");
  assert.equal(fill("Expires {date}", { date: "Jan 2, 2027" }), "Expires Jan 2, 2027");
});

test("Chinese has a space beside a number or a Latin name, and none beside a value in Chinese", () => {
  assert.equal(fill("{date} 过期", { date: "2027 年 1 月 2 日" }), "2027 年 1 月 2 日过期");
  assert.equal(fill("大约在 {date} 用完", { date: "3 月 14 日" }), "大约在 3 月 14 日用完");
  assert.equal(fill("{name} 于 {date} 批准", { name: "Lin Mei", date: "12 月 31 日 09:20" }), "Lin Mei 于 12 月 31 日 09:20 批准");
  assert.equal(fill("已请 {names} 补充积分", { names: "林梅" }), "已请林梅补充积分");
  assert.equal(fill("已请 {names} 补充积分", { names: "Lin Mei" }), "已请 Lin Mei 补充积分");
});
