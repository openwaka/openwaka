import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { ActivityFeed, ActivityItem, ActivitySource } from "@/lib/activity";
import { LocaleProvider, type Locale } from "@/lib/i18n";
import { ActivityContent } from "./activity-view";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const item = (id: string, over: Partial<ActivityItem> = {}): ActivityItem => ({
  id, kind: "approval", source: "slack", title: id, at: "2026-12-24T11:40:00.000Z", unread: false, url: "https://x.slack.com/1", href: null,
  room: "sales", direct: false, question: null, run: null, outcome: null, ...over,
});
const run = (over: Partial<NonNullable<ActivityItem["run"]>> = {}) => ({ status: "delivered" as const, taskOutcome: "completed" as const, reason: null, sentTo: null, ...over });

function render({ waiting = [], handled = [], source = null, status = "end", locale = "en", ...feed }: {
  waiting?: ActivityItem[]; handled?: ActivityItem[]; source?: ActivitySource | null; status?: "loading" | "error" | "more" | "end"; locale?: Locale;
} & Partial<Omit<ActivityFeed, "waiting">>) {
  const none = () => {};
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <ActivityContent feed={{ waiting, connected: ["slack"], sources: ["slack"], ...feed }} source={source} onSource={none} now={NOW} timeZone="UTC" onOpen={none} onChange={none}
        history={{ pages: status === "loading" || status === "error" ? undefined : [{ items: handled, next: null }], status, loadMore: none, retry: none }} />
    </LocaleProvider>,
  );
  const rows = html.split("<li").slice(1).map((row) => row.split("</li>")[0]);
  return { html, text: (part: string) => part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), row: (title: string) => rows.find((row) => row.includes(title)) ?? "" };
}

test("waiting and handled items are two groups, the handled ones by day", () => {
  const { html, text } = render({
    waiting: [item("Later card"), item("First card", { at: "2026-12-23T11:00:00.000Z" })],
    handled: [item("Morning", { outcome: "approved", at: "2026-12-24T08:00:00.000Z" }), item("Evening", { outcome: "denied", at: "2026-12-23T20:00:00.000Z" }), item("Before", { outcome: "expired", at: "2026-12-21T20:00:00.000Z" })],
  });
  assert.deepEqual([...html.matchAll(/<h[23][^>]*>(.*?)<\/h[23]>/g)].map((match) => match[1]), ["Waiting for you", "Handled", "Today", "Yesterday", "Mon, December 21"]);
  const order = ["First card", "Later card", "Morning", "Evening", "Before"].map((title) => text(html).indexOf(title));
  assert.deepEqual(order, order.toSorted((a, b) => a - b));
});

test("a filter keeps its own items and says how many wait elsewhere", () => {
  const waiting = [item("Card"), item("Meeting", { source: "web", href: "/chat", url: null, room: null })];
  assert.match(render({ waiting }).html, /aria-pressed="true" aria-label="All, 2 waiting for you"/);
  const web = render({ waiting, source: "web" });
  assert.ok(web.row("Meeting"));
  assert.equal(web.row("Card"), "");
  const goals = render({ waiting, source: "goal" });
  assert.match(goals.html, /Nothing is waiting for you in Goals/);
  assert.match(goals.html, /2 waiting in other types/);
  assert.match(goals.html, /Show all/);
  assert.match(render({ waiting, source: "slack", locale: "zh", connected: ["slack"] }).html, /Slack，1 件等你处理/);
  assert.match(render({ source: "slack", locale: "zh" }).html, /Slack 里没有等你处理的事/);
  assert.match(render({ source: "goal", locale: "zh" }).html, /目标里没有等你处理的事/);
});

test("a row is one link with its button outside it", () => {
  const { row } = render({ waiting: [item("Card", { unread: true }), item("Report", { kind: "run", source: "task", url: null, href: "/reminders/1", room: null, run: run({ status: "failed", reason: "approval_required", taskOutcome: null }) })] });
  assert.match(row("Card"), /<a href="https:\/\/x\.slack\.com\/1" target="_blank" rel="noreferrer"[^>]*title="Open Slack #sales"[^>]*>Card<\/a>/);
  assert.match(row("Card"), /aria-label="Unread"/);
  assert.match(row("Report"), /<a[^>]*href="\/reminders\/1"[^>]*>Report<\/a>/);
  for (const title of ["Card", "Report"]) {
    assert.match(row(title), new RegExp(`<button[^>]*aria-label="Dismiss: ${title}"`));
    assert.doesNotMatch(row(title), /<a[^>]*>(?:(?!<\/a>).)*<button/);
  }
});

test("a row without a link opens nothing, has no arrow and keeps its button", () => {
  for (const outcome of [null, "approved"] as const) {
    const lost = item("Lost card", { url: null, outcome }), { row } = render(outcome ? { handled: [lost] } : { waiting: [lost] });
    assert.doesNotMatch(row("Lost card"), /<a |lucide-arrow|lucide-chevron|hover:bg-muted/);
    assert.match(row("Lost card"), outcome ? /aria-label="Remove: Lost card"/ : /aria-label="Dismiss: Lost card"/);
  }
});

test("each row says what is asked and how it ended", () => {
  const goal = { kind: "question", source: "goal", title: "Compare offers", question: "20,000 or 30,000?", url: null, href: "/goals/1", room: null } as const;
  const waiting = render({ waiting: [
    item("Goal", { ...goal, at: null }),
    item("Weekly report", { kind: "run", source: "task", at: "2026-12-24T09:00:00.000Z", run: run({ status: "failed", reason: "approval_required", taskOutcome: null }) }),
    item("Stock", { kind: "run", source: "task", at: "2026-12-22T09:00:00.000Z", run: run({ status: "failed", reason: "model_failed", taskOutcome: null }) }),
  ] });
  const text = (page: ReturnType<typeof render>, title: string) => page.text(`<li${page.row(title)}`);
  assert.equal(text(waiting, "30,000"), "20,000 or 30,000? Needs an answer · Compare offers Dismiss");
  assert.equal(text(waiting, "Weekly report"), "Weekly report 09:00 Needs approval · The automation stopped Dismiss");
  assert.match(text(waiting, "Stock"), /^Stock 2 days Failed · Waka could not finish this run/);
  const task = { kind: "run", source: "task", href: "/reminders/1", url: null, room: null, at: "2026-12-24T09:00:00.000Z" } as const;
  const done = render({ handled: [
    item("Goal", { ...goal, outcome: "answered" }),
    item("Prices", { ...task, outcome: "done", unread: true, run: run({ sentTo: "#market" }) }),
    item("Private", { ...task, outcome: "done", direct: true, run: run() }),
    item("Broken", { ...task, outcome: "done", run: run({ status: "failed", taskOutcome: null }) }),
    item("Expired", { outcome: "expired" }), item("Teams post", { source: "teams", room: "Marketing", outcome: "withdrawn" }),
  ] });
  assert.match(text(done, "Compare offers"), /Answered · Asked: 20,000 or 30,000\?/);
  assert.match(text(done, "Prices"), /^Prices 09:00 Completed · Sent to #market/);
  assert.match(done.row("Prices"), /aria-label="New result"/);
  assert.match(text(done, "Private"), /Sent to your direct messages/);
  assert.match(text(done, "Broken"), /Not finished · Failed/);
  assert.match(text(done, "Expired"), /Expired · Nobody answered/);
  assert.match(text(done, "Teams post"), /Withdrawn · Teams Marketing/);
});

test("a new member sees what will come, everyone else what the lists hold", () => {
  assert.match(render({ sources: [] }).html, /No activity yet/);
  assert.match(render({ sources: [], status: "loading" }).html, /No activity yet/);
  const idle = render({ handled: [item("Old", { outcome: "approved" })] });
  assert.match(idle.html, /Nothing is waiting for you/);
  assert.match(idle.html, /When something needs your approval or answer/);
  assert.match(idle.html, /No older activity/);
  assert.doesNotMatch(render({ handled: [] }).html, /Handled|No older activity/);
});

test("the end of the history loads more, retries or says that it is the end", () => {
  const handled = [item("Old", { outcome: "approved" })];
  assert.match(render({ handled, status: "more" }).html, /<button[^>]*>Load older activity<\/button>/);
  assert.match(render({ status: "loading" }).html, /Loading older activity/);
  assert.match(render({ status: "error" }).html, /<button[^>]*>.*Retry<\/button>/);
});
