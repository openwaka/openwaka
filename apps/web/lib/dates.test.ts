import assert from "node:assert/strict";
import { test } from "node:test";

import { dayText, momentText, weekdayText } from "./dates";

const now = Date.parse("2026-12-31T10:00:00Z"), at = "2026-12-30T23:02:41Z", timeZone = "UTC";

test("a date leaves out this year, and a time has no seconds", () => {
  assert.deepEqual((["en", "zh", "pt-BR", "de"] as const).map((locale) => dayText(at, locale, { timeZone, now })), ["Dec 30", "12 月 30 日", "30 de dez.", "30. Dez."]);
  assert.deepEqual((["en", "zh", "pt-BR", "de"] as const).map((locale) => momentText(at, locale, { timeZone, now })),
    ["Dec 30, 23:02", "12 月 30 日 23:02", "30 de dez., 23:02", "30. Dez., 23:02"]);
  assert.deepEqual((["en", "zh", "pt-BR", "de"] as const).map((locale) => weekdayText(at, locale, { timeZone, now })), ["Wed, Dec 30", "12 月 30 日 周三", "qua., 30 de dez.", "Mi., 30. Dez."]);
  assert.equal(dayText("2025-12-30T00:00:00Z", "en", { timeZone, now }), "Dec 30, 2025");
  assert.equal(momentText("2027-01-02T00:05:00Z", "zh", { timeZone, now }), "2027 年 1 月 2 日 00:05");
});

test("the day is the one in the viewer's time zone", () => {
  assert.equal(momentText(at, "en", { timeZone: "Asia/Shanghai", now }), "Dec 31, 07:02");
  assert.equal(dayText("not a date", "en"), "");
});
