import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { LocaleProvider } from "@/lib/i18n";
import { GoalRoute, goalCapped, visibleGoalLogLines } from "./goal-parts";

/** The lines of a plan with `count` steps, the first `done` of them finished. */
const lines = (count: number, done: number, ended = false) => renderToStaticMarkup(
  <LocaleProvider initialLocale="en">
    <GoalRoute steps={Array.from({ length: count }, (_, index) => ({ step: `Step ${index + 1}`, done: index < done }))} ended={ended} tick="Checks tomorrow" end="All booked" />
  </LocaleProvider>,
).split("</li>").map((line) => line.replace(/<span class="sr-only">.*?<\/span>|<[^>]+>/g, "")).filter(Boolean);

test("a long plan folds its far ends, but never a single step", () => {
  assert.deepEqual(lines(12, 6), ["5 earlier steps done", "Step 6", "Step 7", "Checks tomorrow", "Step 8", "Step 9", "3 more steps", "All booked"]);
  assert.deepEqual(lines(7, 2), ["Step 1", "Step 2", "Step 3", "Checks tomorrow", "Step 4", "Step 5", "2 more steps", "All booked"]);
  assert.deepEqual(lines(8, 4), ["3 earlier steps done", "Step 4", "Step 5", "Checks tomorrow", "Step 6", "Step 7", "Step 8", "All booked"]);
});

test("a goal whose steps are all done still says when it goes on, until it ends", () => {
  assert.deepEqual(lines(2, 2), ["Step 1", "Step 2", "Checks tomorrow", "All booked"]);
  assert.deepEqual(lines(8, 8), ["7 earlier steps done", "Step 8", "Checks tomorrow", "All booked"]);
  assert.deepEqual(lines(2, 2, true), ["Step 1", "Step 2", "All booked"]);
});

test("reopened goals omit every finish log entry already shown as a :result message, while keeping normal progress lines", () => {
  const longResult = "A".repeat(520);
  const longTruncated = "A".repeat(499) + "…";
  // Newest-first log as returned by GET /goals/{id}, across two finish -> reopen cycles plus normal progress.
  const logNewestFirst = [
    { at: "2026-12-30T12:05:00.000Z", text: "Follow-up after second reopen" },
    { at: "2026-12-30T12:00:00.000Z", text: longTruncated },
    { at: "2026-12-30T11:00:00.000Z", text: "Booked 2 more interviews" },
    { at: "2026-12-30T10:00:00.000Z", text: "All 10 interviews booked" },
    { at: "2026-12-30T08:00:00.000Z", text: "All 10 interviews booked" }, // earlier normal progress with identical text, 2h earlier
  ];
  const resultMessages = [
    { at: Date.parse("2026-12-30T10:00:02.000Z"), text: "All 10 interviews booked" },
    { at: Date.parse("2026-12-30T12:00:03.000Z"), text: longResult },
  ];

  // Reopened: currentResult is null, both finish log entries must be hidden; normal progress (including 2h-earlier text) stays.
  assert.deepEqual(
    visibleGoalLogLines(logNewestFirst, resultMessages, null).map((entry) => entry.text),
    ["All 10 interviews booked", "Booked 2 more interviews", "Follow-up after second reopen"],
  );

  // Currently finished WITH :result message: must NOT double-pop the preceding normal progress entry.
  const finishedLog = [
    { at: "2026-12-30T10:00:00.000Z", text: "All 10 interviews booked" },
    { at: "2026-12-30T09:00:00.000Z", text: "Sent invites" },
  ];
  assert.deepEqual(
    visibleGoalLogLines(finishedLog, [{ at: Date.parse("2026-12-30T10:00:02.000Z"), text: "All 10 interviews booked" }], "All 10 interviews booked").map((e) => e.text),
    ["Sent invites"],
  );

  // Legacy/Slack finished goal WITHOUT :result message: still hides the trailing finish copy.
  assert.deepEqual(
    visibleGoalLogLines(finishedLog, [], "All 10 interviews booked").map((e) => e.text),
    ["Sent invites"],
  );

  // Completed goal whose result contains a Markdown table: omits the raw table log copy while keeping normal progress.
  const tableResult = "汇总完成：\n\n| 店名 | 状态 |\n| --- | --- |\n| 山谷咖啡 | 已签约 |";
  const tableFinishedLog = [
    { at: "2026-12-30T10:00:00.000Z", text: tableResult },
    { at: "2026-12-30T09:00:00.000Z", text: "核对了门店签约进度" },
  ];
  assert.deepEqual(
    visibleGoalLogLines(tableFinishedLog, [], tableResult).map((e) => e.text),
    ["核对了门店签约进度"],
  );
});

test("goalCapped is false when pausedFor is owner or access, true for credits or legacy missing pausedFor", () => {
  const overCap = { used: 120, cap: 100 };
  assert.equal(goalCapped({ state: "paused", pausedFor: "owner", credits: overCap }), false);
  assert.equal(goalCapped({ state: "paused", pausedFor: "access", credits: overCap }), false);
  assert.equal(goalCapped({ state: "paused", pausedFor: "credits", credits: overCap }), true);
  assert.equal(goalCapped({ state: "paused", pausedFor: null, credits: overCap }), true);
  assert.equal(goalCapped({ state: "paused", pausedFor: "credits", credits: { used: 50, cap: 100 } }), false);
});
