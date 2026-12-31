import assert from "node:assert/strict";
import { test } from "node:test";

import { momentLabel, pauses, shortMoment } from "./chat-times";

const NOW = Date.parse("2026-12-30T12:00:00Z");

test("the conversation says the time after a pause and on a new day", () => {
  const at = ["2026-12-29T15:00:00Z", "2026-12-29T15:10:00Z", undefined, "2026-12-29T16:30:00Z", "2026-12-30T08:00:00Z", "2026-12-30T08:59:00Z", "2026-12-30T10:00:00Z"];
  assert.deepEqual(pauses(at, NOW, "UTC"), [true, false, false, true, true, false, true]);
  assert.deepEqual(pauses(["2026-12-29T15:58:00Z", "2026-12-29T16:02:00Z"], NOW, "Asia/Shanghai"), [true, true], "midnight is the member's own");
  assert.deepEqual(pauses(["2026-12-30T11:00:00Z", "2026-12-30T11:01:00Z"], NOW, "UTC"), [false, false], "what began today has none on top");
  assert.deepEqual(pauses([], NOW, "UTC"), []);
});

test("a moment reads in the member's words", () => {
  const label = (at: string, locale: "en" | "zh" | "pt-BR" | "de") => momentLabel(at, NOW, "UTC", locale).replace(/\s/g, " ");
  assert.equal(label("2026-12-30T09:41:00Z", "en"), "Today 9:41 AM");
  assert.equal(label("2026-12-29T16:05:00Z", "en"), "Yesterday 4:05 PM");
  assert.equal(label("2026-12-20T16:05:00Z", "en"), "Dec 20 4:05 PM");
  assert.equal(label("2025-12-20T16:05:00Z", "en"), "Dec 20, 2025 4:05 PM");
  assert.equal(label("2026-12-30T09:41:00Z", "zh"), "今天 9:41");
  assert.equal(label("2026-12-29T16:05:00Z", "pt-BR"), "Ontem 16:05");
  assert.equal(label("2026-12-29T16:05:00Z", "de"), "Gestern 16:05");
  const short = ["2026-12-30T09:41:00Z", "2026-12-29T16:05:00Z", "2026-12-20T16:05:00Z"].map((at) => shortMoment(at, NOW, "UTC", "en").replace(/\s/g, " "));
  assert.deepEqual(short, ["9:41 AM", "Yesterday", "Dec 20"]);
});
