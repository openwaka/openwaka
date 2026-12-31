import assert from "node:assert/strict";
import { test } from "node:test";

import {
  formatScheduleButtonLabel,
  formatScheduleConfirmedSummary,
  formatScheduleStateText,
  normalizeActionLabel,
  normalizeMemberPrompt,
  parseTimeOfDay,
  roundMinuteOfDay,
} from "./next-step-actions";

test("normalizeMemberPrompt requires Setall prefix and rejects bad content", () => {
  assert.equal(normalizeMemberPrompt("Setall, check three more competitors"), "Check three more competitors");
  assert.equal(normalizeMemberPrompt("Setall，再查三家同行"), "再查三家同行");
  assert.equal(normalizeMemberPrompt("Waka, continue"), "Continue", "written under the former name");
  assert.equal(normalizeMemberPrompt("Should I schedule this?"), null);
  assert.equal(normalizeMemberPrompt("Setall, https://example.com/a"), null);
  assert.equal(normalizeMemberPrompt("Setall, /skill run"), null);
  assert.equal(normalizeMemberPrompt('Setall, "quoted whole thing"'), null);
  assert.equal(normalizeMemberPrompt("Setall, NONE"), null);
});

test("normalizeActionLabel strips optional Setall prefix and enforces length", () => {
  assert.equal(normalizeActionLabel("Setall, save as skill"), "Save as skill");
  assert.equal(normalizeActionLabel("Waka, save as skill"), "Save as skill");
  assert.equal(normalizeActionLabel("存成技能"), "存成技能");
  assert.equal(normalizeActionLabel("x".repeat(45)), null);
  assert.equal(normalizeActionLabel("https://example.com"), null);
});

test("parseTimeOfDay and roundMinuteOfDay handle edge hours", () => {
  assert.equal(parseTimeOfDay("09:30"), 570);
  assert.equal(parseTimeOfDay("23:59"), 1439);
  assert.equal(parseTimeOfDay("24:00"), null);
  assert.equal(parseTimeOfDay("bad"), null);
  assert.equal(roundMinuteOfDay(14, 14), 14 * 60);
  assert.equal(roundMinuteOfDay(14, 16), 14 * 60 + 30);
  assert.equal(roundMinuteOfDay(23, 50), 0);
});

test("schedule button labels show timezone only when showTimeZone is true, and confirmed summary always shows timezone", () => {
  const userTz = {
    kind: "weekly" as const,
    weekdays: [1, 2, 3, 4, 5],
    minuteOfDay: 11 * 60,
    timeZone: "Asia/Shanghai",
    explicitTime: true,
    showTimeZone: false,
  };
  assert.equal(formatScheduleButtonLabel(userTz, "zh", false), "每个工作日 11:00 发到这里");
  assert.equal(formatScheduleButtonLabel(userTz, "zh", true), "每个工作日 11:00 发到这里（需确认花费）");
  assert.equal(formatScheduleConfirmedSummary(userTz, "zh"), "每个工作日 11:00（北京时间）发到这里");

  const inferredTz = { ...userTz, showTimeZone: true };
  assert.equal(formatScheduleButtonLabel(inferredTz, "zh", false), "每个工作日 11:00（北京时间）发到这里");
  assert.equal(formatScheduleButtonLabel(inferredTz, "en", false), "Weekdays 11:00 (Beijing time) here");
  assert.equal(formatScheduleButtonLabel(inferredTz, "en", true), "Weekdays 11:00 (Beijing time) here (confirm spend)");
});

test("formatScheduleStateText covers every lifecycle state", () => {
  assert.equal(formatScheduleStateText({ status: "setting" }, "zh"), "正在设置…");
  assert.equal(formatScheduleStateText({ status: "waiting_confirmation" }, "zh"), "等你确认，确认后才会设好");
  assert.equal(
    formatScheduleStateText({ status: "scheduled", taskId: "t1", summaryLabel: "每个工作日 11:00（北京时间）发到这里", nextRunLabel: "明天 11:00" }, "zh"),
    "已设好：每个工作日 11:00（北京时间）发到这里，下一次是 明天 11:00。",
  );
  assert.equal(formatScheduleStateText({ status: "denied" }, "zh"), "没有设好：你没有同意");
  assert.equal(formatScheduleStateText({ status: "failed", reason: "credits" }, "zh"), "没有设好：团队积分不足");
  assert.equal(formatScheduleStateText({ status: "failed", reason: "not_saved" }, "zh"), "没有设好，可以直接跟我说");
});
