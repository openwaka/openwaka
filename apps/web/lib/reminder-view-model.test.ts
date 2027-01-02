import assert from "node:assert/strict";
import { describe, it } from "node:test";

import type { RunStatus } from "@waka/db/turn-outcome";

import { sourceState, type EventItem, type EventSource } from "./event-view-model";
import type { ReminderItem, SimulationRecord } from "./state";
import {
  SORT_COLUMNS,
  formatDuration,
  isChannelProblem,
  failingRun,
  latestRunProblem,
  matchesCreator,
  matchesSearch,
  matchesStatus,
  matchesTrigger,
  mergeAutomations,
  otherCreators,
  runHistoryCsv,
  shiftWeek,
  plannedSlots,
  weekEntries,
  weekStartOf,
} from "./reminder-view-model";

const SH = "Asia/Shanghai";

function item(input: Partial<ReminderItem> & { id: string }): ReminderItem {
  return {
    title: input.id,
    instruction: "",
    schedule: { kind: "weekly", time: "09:00", weekdays: [1, 2, 3, 4, 5, 6, 7] },
    timeZone: SH,
    channel: "whatsapp",
    chatId: null,
    chatType: null,
    visibility: "personal",
    createdBy: null,
    mine: true,
    canManage: true,
    runCount: 0,
    status: "active",
    nextRunAt: null,
    createdAt: "",
    contextMode: "conversation",
    aisaBudgetMicros: null,
    weeklyFrom: null,
    simulationHistory: [],
    ...input,
  };
}

function run(status: RunStatus, runAt: string): SimulationRecord {
  return { id: `${status}-${runAt}`, number: 1, trigger: "schedule", triggeredBy: null, durationMs: null, runAt, status, summary: "", messages: [], files: [], channelUsed: "whatsapp" };
}

function event(input: Partial<Omit<EventItem, "source">> & { id: string; source?: Partial<EventSource> }): EventItem {
  return {
    title: input.id, instruction: "", filterDescription: null, handlerType: "agent", scriptSource: null,
    deliveryChannel: "web", deliveryPlatform: null, deliverySlackChannel: null, createdBy: null, mine: true,
    visibility: "org", status: "active", createdAt: "", lastRunAt: null, lastRun: null, lastError: null, consecutiveFailures: 0, canManage: true,
    ...input,
    source: {
      id: "source", name: "Store", kind: "webhook", appTriggerId: null, appTriggerConfig: null, lastCheckAt: null, connectionId: null, missingSubscription: false,
      lastEventAt: null, lastError: null, slackChannelId: null, canManage: true, ...input.source,
    },
  };
}

describe("one list of schedules and events", () => {
  const ada = { id: "ada", name: "Ada", image: null };
  const list = mergeAutomations([
    item({ id: "daily", createdAt: "2026-12-03T00:00:00Z", nextRunAt: "2026-12-20T00:00:00Z", simulationHistory: [run("delivered", "2026-12-04T00:00:00Z")] }),
    item({ id: "missed", createdAt: "2026-12-01T00:00:00Z", nextRunAt: "2026-12-10T00:00:00Z", simulationHistory: [run("missed", "2026-12-02T00:00:00Z")] }),
    item({ id: "stopped", createdAt: "2026-11-01T00:00:00Z", status: "cancelled" }),
  ], [
    event({ id: "orders", instruction: "Tell me about refunds", createdAt: "2026-12-05T00:00:00Z", createdBy: ada, mine: false, lastRun: { status: "completed", output: null } }),
    event({ id: "broken", createdAt: "2026-12-02T00:00:00Z", status: "paused", lastError: "No reply", lastRun: { status: "failed", output: null } }),
    event({ id: "inbox", createdAt: "2026-11-15T00:00:00Z", status: "paused", source: { kind: "app", name: "Gmail · Support", missingSubscription: true } }),
  ]);
  const ids = (items: typeof list) => items.map(({ id }) => id);

  it("lists the newest first, whatever starts it", () => {
    assert.deepEqual(ids(list), ["orders", "daily", "broken", "missed", "inbox", "stopped"]);
  });

  it("filters by what starts an automation", () => {
    const by = (filter: Parameters<typeof matchesTrigger>[1]) => ids(list.filter(entry => matchesTrigger(entry, filter)));
    assert.equal(by("all").length, 6);
    assert.deepEqual(by("schedule"), ["daily", "missed", "stopped"]);
    assert.deepEqual(by("event"), ["orders", "broken", "inbox"]);
  });

  it("counts both kinds in every status tab, and a problem that also paused an event in both tabs", () => {
    const by = (filter: Parameters<typeof matchesStatus>[1]) => ids(list.filter(entry => matchesStatus(entry, filter)));
    assert.deepEqual(by("active"), ["orders", "daily", "missed"]);
    assert.deepEqual(by("failing"), ["broken", "missed", "inbox"]);
    assert.deepEqual(by("paused"), ["broken", "inbox"]);
    assert.deepEqual(by("cancelled"), ["stopped"]);
  });

  it("searches and filters by creator across both kinds", () => {
    const search = (query: string) => ids(list.filter(entry => matchesSearch(entry, query)));
    assert.deepEqual(search(" DAILY "), ["daily"]);
    assert.deepEqual(search("refunds"), ["orders"]);
    assert.deepEqual(search("gmail"), ["inbox"]);
    assert.deepEqual(otherCreators(list), [{ id: "ada", name: "Ada" }]);
    assert.deepEqual(ids(list.filter(entry => matchesCreator(entry, "user:ada"))), ["orders"]);
  });

  it("sorts events after planned runs, and problems first by last run", () => {
    const values = (id: string) => list.map(entry => SORT_COLUMNS.find(column => column.id === id)!.sortValue(entry));
    assert.deepEqual(values("nextRun"), [null, Date.parse("2026-12-20T00:00:00Z"), null, Date.parse("2026-12-10T00:00:00Z"), null, null]);
    assert.deepEqual(values("lastRun"), [3, 3, 0, 0, null, null]);
  });

  it("tells a lost account from a reconnected one and a source that needs access", () => {
    const state = (source: Partial<EventSource>) => sourceState(event({ id: "a", source: { kind: "app", ...source } }).source);
    assert.deepEqual(state({ connectionId: "c" }), {});
    assert.deepEqual(state({ missingSubscription: true }), { problem: "eventAppDisconnected" });
    assert.deepEqual(state({ connectionId: "c", missingSubscription: true }), { notice: "eventAppReconnected" });
    assert.deepEqual(state({ connectionId: "c", lastError: "Access has changed." }), { problem: "eventAppAccess" });
    assert.deepEqual(state({ connectionId: "c", lastError: "Could not pause." }), { problem: "eventAppPauseFailed" });
    assert.deepEqual(state({ kind: "webhook", lastError: "Ignored" }), {});
  });

  it("says why a watched page could not be read, never that an account is missing", () => {
    const state = (lastError: string | null) => sourceState(event({ id: "a", source: {
      kind: "app", appTriggerId: "web.page_changed", appTriggerConfig: { url: "https://example.test/pricing", everyMinutes: 60 }, lastError } }).source);
    assert.deepEqual(state(null), {});
    assert.deepEqual(state("Sign-in required or access blocked (HTTP 403)."), { problem: "eventPageLogin" });
    assert.deepEqual(state("The page timed out."), { problem: "eventPageTimeout" });
    assert.deepEqual(state("Page not found (HTTP 404)."), { problem: "eventReadFailed" });
  });
});

describe("failing filter", () => {
  it("shows unconfirmed Teams delivery on the task row without marking it as failed", () => {
    const unknown = { ...run("unknown", "2026-11-04T01:00:00Z"), reason: "teams_delivery_unknown" };
    const task = item({ id: "uncertain", channel: "teams", simulationHistory: [unknown] });
    assert.equal(latestRunProblem(task), unknown);
    assert.equal(failingRun(task), undefined);
  });

  it("uses the latest run for active tasks and the scheduled slot for completed tasks", () => {
    assert.equal(Boolean(failingRun(item({ id: "a", simulationHistory: [run("failed", "2026-11-04T01:00:00Z")] }))), true);
    assert.equal(Boolean(failingRun(item({ id: "b", simulationHistory: [run("missed", "2026-11-04T01:00:00Z")] }))), true);
    // Check only the latest run. An earlier failure does not count if the latest run delivered.
    assert.equal(Boolean(failingRun(item({ id: "c", simulationHistory: [run("delivered", "2026-11-04T02:00:00Z"), run("failed", "2026-11-04T01:00:00Z")] }))), false);
    assert.equal(Boolean(failingRun(item({ id: "d", status: "paused", simulationHistory: [run("failed", "2026-11-04T01:00:00Z")] }))), false);
    assert.equal(Boolean(failingRun(item({ id: "e" }))), false);
    const failure = run("failed", "2026-11-04T01:00:00Z");
    const manual = { ...run("delivered", "2026-11-04T02:00:00Z"), trigger: "manual" as const };
    assert.equal(failingRun(item({ id: "f", status: "completed", simulationHistory: [manual, failure] })), failure);
    assert.equal(failingRun(item({ id: "g", status: "completed", simulationHistory: [manual] })), undefined);
  });
});

describe("run helpers", () => {
  it("knows which failures a reconnect fixes", () => {
    assert.equal(isChannelProblem("channel_not_connected"), true);
    assert.equal(isChannelProblem("whatsapp_not_linked"), true);
    assert.equal(isChannelProblem("whatsapp_not_paired"), true);
    assert.equal(isChannelProblem("telegram_not_linked"), true);
    assert.equal(isChannelProblem("telegram_not_configured"), true);
    assert.equal(isChannelProblem("imessage_not_linked"), true);
    assert.equal(isChannelProblem("imessage_not_configured"), true);
    assert.equal(isChannelProblem("imessage_send_failed"), false);
    assert.equal(isChannelProblem("model_failed"), false);
    assert.equal(isChannelProblem("teams_recipient_unavailable"), false);
    assert.equal(isChannelProblem("teams_delivery_unknown"), false);
    assert.equal(isChannelProblem(null), false);
  });

  it("formats durations", () => {
    assert.equal(formatDuration(4_200, "en"), "4s");
    assert.equal(formatDuration(4_200, "zh"), "4 秒");
    assert.equal(formatDuration(125_000, "en"), "2m 5s");
    assert.equal(formatDuration(120_000, "zh"), "2 分钟");
    assert.equal(formatDuration(3_900_000, "en"), "1h 5m");
  });

  it("filters by creator", () => {
    const ada = { id: "ada", name: "Ada", image: null };
    const bob = { id: "bob", name: "Bob", image: null };
    const rows = [
      item({ id: "mine", createdBy: { id: "me", name: "Me", image: null } }),
      item({ id: "ada", mine: false, createdBy: ada }),
      item({ id: "bob", mine: false, createdBy: bob }),
      item({ id: "ownerless", mine: false, createdBy: null }),
    ];
    assert.deepEqual(otherCreators(rows), [ada, bob].map(({ id, name }) => ({ id, name })));
    assert.deepEqual(rows.filter((row) => matchesCreator(row, "mine")).map((row) => row.id), ["mine"]);
    assert.deepEqual(rows.filter((row) => matchesCreator(row, "user:bob")).map((row) => row.id), ["bob"]);
    assert.deepEqual(rows.filter((row) => matchesCreator(row, "none")).map((row) => row.id), ["ownerless"]);
    assert.equal(rows.filter((row) => matchesCreator(row, "anyone")).length, 4);
  });
});

describe("calendar week", () => {
  // Wednesday, 2026-11-04 at 12:00 in Shanghai.
  const now = new Date("2026-11-04T04:00:00Z");

  it("starts the week on Monday in the viewer's time zone", () => {
    assert.equal(weekStartOf(now, SH).toISOString(), "2026-11-01T16:00:00.000Z");
    assert.equal(shiftWeek(weekStartOf(now, SH), 1, SH).toISOString(), "2026-11-08T16:00:00.000Z");
    assert.equal(shiftWeek(weekStartOf(now, SH), -1, SH).toISOString(), "2026-10-25T16:00:00.000Z");
  });

  it("puts past runs and upcoming slots on their days", () => {
    const start = weekStartOf(now, SH);
    const entries = weekEntries(
      [item({ id: "daily", simulationHistory: [run("failed", "2026-11-03T01:00:00Z"), run("delivered", "2026-11-02T01:00:00Z")] })],
      start,
      SH,
      now,
    );
    // Monday and Tuesday ran. Wednesday's 09:00 slot has passed without a catch-up run, leaving four slots from Thursday to Sunday.
    assert.deepEqual(
      entries.map((entry) => [entry.day, entry.minute, entry.kind, entry.status]),
      [
        [0, 540, "run", "delivered"],
        [1, 540, "run", "failed"],
        [3, 540, "upcoming", null],
        [4, 540, "upcoming", null],
        [5, 540, "upcoming", null],
        [6, 540, "upcoming", null],
      ],
    );
  });

  it("ignores legacy weekly overrides when showing a daily task", () => {
    const start = weekStartOf(now, SH);
    const task = item({ id: "daily", weeklyFrom: "2026-11-06T02:00:00Z", nextRunAt: "2026-11-05T01:00:00Z" });
    assert.deepEqual(weekEntries([task], start, SH, now).map(entry => entry.day), [3, 4, 5, 6]);
    const next = shiftWeek(start, 1, SH);
    assert.deepEqual(weekEntries([task], next, SH, now).map(entry => entry.day), [0, 1, 2, 3, 4, 5, 6]);
    assert.equal(plannedSlots(task, next, shiftWeek(next, 1, SH), now).length, 7);
  });

  it("plans an active task's slots inside a window, and none that are past", () => {
    const start = weekStartOf(now, SH), end = shiftWeek(start, 1, SH);
    const slots = (task: Parameters<typeof plannedSlots>[0], from = start, to = end) => plannedSlots(task, from, to, now).map((at) => at.toISOString());
    assert.deepEqual(slots(item({ id: "daily" })), ["2026-11-05T01:00:00.000Z", "2026-11-06T01:00:00.000Z", "2026-11-07T01:00:00.000Z", "2026-11-08T01:00:00.000Z"]);
    // The end itself belongs to the next window.
    assert.deepEqual(slots(item({ id: "daily" }), start, new Date("2026-11-05T01:00:00Z")), []);
    assert.deepEqual(slots(item({ id: "daily" }), shiftWeek(start, -1, SH), start), []);
    assert.deepEqual(slots(item({ id: "daily", status: "paused" })), []);
  });

  it("collapses an interval task into one cell a day, and skips paused tasks' future", () => {
    const start = weekStartOf(now, SH);
    const entries = weekEntries(
      [
        item({ id: "often", schedule: { kind: "interval", everyMinutes: 60, at: "2026-11-01T00:00" } }),
        item({ id: "paused", status: "paused" }),
      ],
      start,
      SH,
      now,
    );
    assert.equal(entries.some((entry) => entry.reminderId === "paused"), false);
    const wednesday = entries.filter((entry) => entry.day === 2);
    assert.equal(wednesday.length, 1);
    // Eleven runs from 13:00 through 23:00.
    assert.deepEqual([wednesday[0]?.minute, wednesday[0]?.count], [13 * 60, 11]);
    assert.equal(entries.find((entry) => entry.day === 3)?.count, 24);
  });

  it("counts every interval in a future week, including short and long local days", () => {
    for (const [week, zone, sundayHours] of [
      ["2026-10-20", "UTC", 24],
      ["2026-10-27", "America/New_York", 25],
      ["2026-03-03", "America/New_York", 23],
    ] as const) {
      for (const everyMinutes of [10, 15, 20, 30, 60]) {
        const task = item({ id: "interval", timeZone: "Asia/Shanghai", schedule: { kind: "interval", everyMinutes, at: "2026-01-01T00:00" } });
        const entries = weekEntries([task], weekStartOf(new Date(week), zone), zone, new Date("2026-01-01"));
        assert.deepEqual(entries.map(({ day, count }) => [day, count]),
          [24, 24, 24, 24, 24, 24, sundayHours].map((hours, day) => [day, hours * 60 / everyMinutes]));
      }
    }
  });

  it("places a task in another time zone by the viewer's clock", () => {
    const start = weekStartOf(now, SH);
    // Daily at 21:00 in New York is 10:00 the next day in Shanghai for these dates.
    const entries = weekEntries([item({ id: "ny", timeZone: "America/New_York", schedule: { kind: "weekly", time: "21:00", weekdays: [3] } })], start, SH, now);
    assert.deepEqual(entries.map((entry) => [entry.day, entry.minute]), [[3, 600]]);
  });

  it("shows a one-off task once", () => {
    const start = weekStartOf(now, SH);
    const entries = weekEntries([item({ id: "once", schedule: { kind: "once", at: "2026-11-06T18:30" } })], start, SH, now);
    assert.deepEqual(entries.map((entry) => [entry.day, entry.minute, entry.kind]), [[4, 18 * 60 + 30, "upcoming"]]);
  });
});

describe("run history CSV export", () => {
  it("writes a UTF-8 BOM, header, and one row per run including delivered messages, files, channel and triggerer", () => {
    const done = {
      ...run("delivered", "2026-11-04T01:00:00Z"),
      number: 2,
      trigger: "manual" as const,
      triggeredBy: { id: "u1", name: "Alice", image: null },
      channelUsed: "web",
      durationMs: 1500,
      reason: null,
      summary: "",
      messages: ["今日汇总：销售增长 12%", "详见附件"],
      files: ["sales.xlsx", "summary.pdf"],
    };
    const failed = {
      ...run("failed", "2026-11-05T01:00:00Z"),
      number: 3,
      trigger: "schedule" as const,
      channelUsed: "whatsapp",
      durationMs: null,
      reason: "whatsapp_window_closed",
      summary: "whatsapp_window_closed",
      messages: [],
      files: [],
    };
    assert.equal(
      runHistoryCsv([failed, done]),
      "\uFEFFrun_number,timestamp,status,trigger,triggered_by,channel,duration_ms,reason,messages,files\r\n" +
        "3,2026-11-05T01:00:00Z,failed,schedule,,whatsapp,,whatsapp_window_closed,,\r\n" +
        '2,2026-11-04T01:00:00Z,delivered,manual,Alice,web,1500,,"今日汇总：销售增长 12%\n\n详见附件","sales.xlsx, summary.pdf"\r\n',
    );
    assert.equal(
      runHistoryCsv([]),
      "\uFEFFrun_number,timestamp,status,trigger,triggered_by,channel,duration_ms,reason,messages,files\r\n",
    );
  });

  it("quotes commas, quotes and newlines, and neutralizes formula prefixes across text columns", () => {
    const tricky = {
      ...run("failed", "2026-11-04T01:00:00Z"),
      triggeredBy: { id: "u1", name: "@admin", image: null },
      reason: '=HYPERLINK("https://example.com","click"), then\nsecond line',
      summary: '=HYPERLINK("https://example.com","click"), then\nsecond line',
      messages: ["- Bullet item 1\n- Bullet item 2"],
      files: ["=evil.csv"],
    };
    const csv = runHistoryCsv([tricky]);
    assert.ok(csv.includes(",'@admin,"));
    assert.ok(csv.includes(`"'=HYPERLINK(""https://example.com"",""click""), then\nsecond line"`));
    assert.ok(csv.includes(`"'- Bullet item 1\n- Bullet item 2"`));
    assert.ok(csv.includes(",'=evil.csv\r\n"));
    for (const reason of ["+1+1", "-1+1", "@SUM(A1:A2)", "  =1+1", "\t=1+1"]) {
      assert.ok(runHistoryCsv([{ ...tricky, reason, summary: reason }]).includes(`,'${reason},`), reason);
    }
    for (const reason of ["\n=1+1", "\r=1+1"]) {
      assert.ok(runHistoryCsv([{ ...tricky, reason, summary: reason }]).includes(`,"'${reason}",`), JSON.stringify(reason));
    }
    // Ordinary text starting with a letter is left alone.
    const clean = { ...run("delivered", "2026-11-04T01:00:00Z"), messages: ["All good"], files: ["report.pdf"] };
    assert.ok(runHistoryCsv([clean]).includes(",All good,report.pdf\r\n"));
  });
});
