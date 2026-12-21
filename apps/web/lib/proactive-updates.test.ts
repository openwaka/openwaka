import assert from "node:assert/strict";
import { test } from "node:test";
import { LOCALES } from "./locale";
import { buildUsageReportMarkdown, detectOutOfOfficeStatus, evaluateQuietBackoff, nextRoutineSlot, shouldSkipHeartbeat, SYSTEM_ROUTINES } from "./proactive-updates";

const now = new Date("2026-06-12T08:00:00Z");
const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
const input = { memberCount: 3, installedAt: ago(100), lastHumanActivityAt: ago(21),
  currentStatus: "active" as const, pauseReason: null, isPaidPlan: false, now };

test("quiet thresholds, subscriptions, manual pauses and message wakeup", () => {
  assert.equal(evaluateQuietBackoff(input).skip, true);
  assert.equal(evaluateQuietBackoff({ ...input, lastHumanActivityAt: ago(20.99) }).skip, false);
  assert.equal(evaluateQuietBackoff({ ...input, lastHumanActivityAt: ago(83.99) }).status, "active");
  const quiet = { ...input, lastHumanActivityAt: ago(84) };
  assert.equal(evaluateQuietBackoff(quiet).pauseReason, "free_84d_quiet");
  assert.equal(evaluateQuietBackoff({ ...quiet, isPaidPlan: true }).skip, false);
  const message = { ...input, lastHumanActivityAt: now };
  assert.equal(evaluateQuietBackoff({ ...message, currentStatus: "auto_paused", pauseReason: "free_84d_quiet" }).skip, false);
  assert.equal(evaluateQuietBackoff({ ...message, currentStatus: "paused", pauseReason: "manual" }).status, "paused");
  assert.equal(evaluateQuietBackoff({ ...message, currentStatus: "auto_paused", pauseReason: "small_workspace_quiet" }).status, "auto_paused");
});

test("the small Slack rule is independent of free-plan rules and requires all three thresholds", () => {
  const small = { ...input, memberCount: 2, installedAt: ago(4), lastHumanActivityAt: ago(3) };
  for (const isPaidPlan of [true, false]) {
    assert.equal(evaluateQuietBackoff({ ...small, isPaidPlan }).pauseReason, "small_workspace_quiet");
  }
  for (const change of [{ memberCount: 3 }, { installedAt: ago(3.99) }, { lastHumanActivityAt: ago(2.99) }, { isSlack: false }]) {
    assert.equal(evaluateQuietBackoff({ ...small, ...change }).skip, false);
  }
});

test("heartbeat requires a strictly newer visible message", () => {
  assert.equal(shouldSkipHeartbeat({ lastRunAt: null, lastVisibleMessageAt: null }), true);
  assert.equal(shouldSkipHeartbeat({ lastRunAt: now, lastVisibleMessageAt: now }), true);
  assert.equal(shouldSkipHeartbeat({ lastRunAt: now, lastVisibleMessageAt: ago(1) }), true);
  assert.equal(shouldSkipHeartbeat({ lastRunAt: ago(1), lastVisibleMessageAt: now }), false);
  assert.equal(shouldSkipHeartbeat({ lastRunAt: null, lastVisibleMessageAt: now }), false);
});

test("local hours survive DST and discovery counts business dates, backing off after delivery", () => {
  assert.equal(nextRoutineSlot("heartbeat", now, "UTC").toISOString(), "2026-06-12T09:00:00.000Z");
  assert.equal(nextRoutineSlot("heartbeat", new Date("2026-06-12T01:00Z"), "Asia/Singapore").toISOString(), "2026-06-12T07:00:00.000Z");
  assert.equal(nextRoutineSlot("heartbeat", new Date("2026-03-07T21:00Z"), "America/New_York").toISOString(), "2026-03-08T13:00:00.000Z");
  assert.equal(nextRoutineSlot("workflow_discovery", now, "UTC").toISOString(), "2026-06-16T09:00:00.000Z");
  assert.equal(nextRoutineSlot("workflow_discovery", now, "UTC", 1).toISOString(), "2026-06-18T09:00:00.000Z");
  for (const def of SYSTEM_ROUTINES) {
    assert.ok(!def.editable && !def.deletable);
    for (const locale of LOCALES) assert.ok(def[locale].description);
  }
});

test("expired and unrelated statuses never grant cover", () => {
  for (const status_text of ["OOO", "Out of office", "On vacation", "PTO", "away", "休假"]) {
    assert.ok(detectOutOfOfficeStatus({ status_text }, now));
  }
  assert.ok(detectOutOfOfficeStatus({ status_emoji: ":palm_tree:", status_expiration: 0 }, now));
  assert.ok(!detectOutOfOfficeStatus({ status_text: "OOO", status_expiration: now.getTime() / 1000 }, now));
  assert.ok(!detectOutOfOfficeStatus({ status_text: "Laptop repair" }, now));
});

test("reports never leak member details, private titles, markup or currency labels", () => {
  for (const locale of LOCALES) {
    const text = buildUsageReportMarkdown({
      range: "30d", effectiveRange: "30d", from: ago(29).toISOString(), to: now.toISOString(), scope: "team", daily: [],
      byMember: [{ name: "Confidential", email: "hidden@example.test", userId: null, totalMicros: "12500", turnCount: 3 }],
      totals: { totalMicros: "12500", turnCount: 3 }, byChannel: [{ channel: "scheduled", totalMicros: "12500", turnCount: 3 }],
      byTask: [{ reminderId: null, title: "Secret", visibility: "personal", runCount: 1, totalMicros: "2500" },
        { reminderId: "task", title: "Weekly [$1 USD](javascript:alert)", visibility: "team", runCount: 2, totalMicros: "10000" }],
    }, locale);
    assert.equal(text.match(/Weekly/g)?.length, 2);
    assert.match(text, /15/);
    assert.doesNotMatch(text, /Secret|Confidential|example|\$|USD|javascript:/i);
  }
});
