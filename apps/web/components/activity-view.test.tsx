import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { ActivityFeed, ActivityItem, ActivityRequests, ActivitySource } from "@/lib/activity";
import { docAccessText, type DocRequestAnswer } from "@/lib/doc-access-copy";
import { LocaleProvider, type Locale } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";
import { ActivityContent, ActivityRequestsContent, type RequestsBox } from "./activity-view";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const item = (id: string, over: Partial<ActivityItem> = {}): ActivityItem => ({
  id, kind: "approval", source: "slack", title: id, at: "2026-12-24T11:40:00.000Z", unread: false, url: "https://x.slack.com/1", href: null,
  room: "sales", direct: false, question: null, run: null, outcome: null, ...over,
});
const run = (over: Partial<NonNullable<ActivityItem["run"]>> = {}) => ({ status: "delivered" as const, taskOutcome: "completed" as const, reason: null, sentTo: null, ...over });

function render({ waiting = [], handled = [], source = null, status = "end", locale = "en", onOpenRequests, ...feed }: {
  waiting?: ActivityItem[]; handled?: ActivityItem[]; source?: ActivitySource | null; status?: "loading" | "error" | "more" | "end"; locale?: Locale; onOpenRequests?: () => void;
} & Partial<Omit<ActivityFeed, "waiting">>) {
  const none = () => {};
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <ActivityContent feed={{ waiting, connected: ["slack"], sources: ["slack"], ...feed }} source={source} onSource={none} onOpenRequests={onOpenRequests} now={NOW} timeZone="UTC" onOpen={none} onChange={none}
        history={{ pages: status === "loading" || status === "error" ? undefined : [{ items: handled, next: null }], status, loadMore: none, retry: none }} />
    </LocaleProvider>,
  );
  const rows = html.split("<li").slice(1).map((row) => row.split("</li>")[0]);
  return { html, text: (part: string) => part.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim(), row: (title: string) => rows.find((row) => row.includes(title)) ?? "" };
}

function renderRequests({ requests, box = "received", locale = "en", notices = {}, busyKey = null }: {
  requests: ActivityRequests; box?: RequestsBox; locale?: Locale; notices?: Record<string, DocRequestAnswer>;
  busyKey?: { key: string; decision: "allow" | "decline" } | null;
}) {
  const none = () => {};
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <ActivityRequestsContent requests={requests} box={box} onBox={none} now={NOW} busyKey={busyKey} notices={notices} onDecide={none} />
    </LocaleProvider>,
  );
  return { html, text: html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim() };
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

test("empty feed states point to open requests when any are waiting", () => {
  const none = () => {};
  const firstVisit = render({ sources: [], openRequests: 2, onOpenRequests: none });
  assert.match(firstVisit.html, /2 waiting in Requests/);
  assert.match(firstVisit.html, /View requests/);

  const idle = render({ handled: [item("Old", { outcome: "approved" })], openRequests: 1, onOpenRequests: none });
  assert.match(idle.html, /1 waiting in Requests/);
  assert.match(idle.html, /View requests/);

  const quiet = render({ sources: [], openRequests: 0, onOpenRequests: none });
  assert.doesNotMatch(quiet.html, /View requests/);
});

test("requests tab renders received actions, handled outcomes, and neutral vs allowed sent rows", () => {
  const requests: ActivityRequests = {
    received: [
      { docId: "doc-open", memberId: "m-1", title: "Q3 Plan", name: "Mia", email: "mia@example.test", state: "open", at: "2026-12-24T11:30:00.000Z" },
      { docId: "doc-done", memberId: "m-2", title: "Budget", name: "Ben", email: "ben@example.test", state: "declined", at: "2026-12-24T10:00:00.000Z" },
    ],
    sent: [
      { docId: "doc-secret", title: null, state: "sent", at: "2026-12-24T11:45:00.000Z" },
      { docId: "doc-shared", title: "Team Notes", state: "allowed", at: "2026-12-24T09:00:00.000Z" },
    ],
  };

  const received = renderRequests({ requests, box: "received", notices: { "doc-open:m-1": "live" } });
  assert.match(received.html, /href="\/p\/doc-open"/);
  assert.match(received.html, /Q3 Plan/);
  assert.match(received.html, /Allow viewing/);
  assert.match(received.html, /Don&#x27;t allow/);
  assert.match(received.html, /role="alert"/);
  assert.match(received.html, /Not shared/);
  assert.match(received.html, /14 days/);

  const sent = renderRequests({ requests, box: "sent" });
  assert.match(sent.html, /href="\/p\/doc-secret"/);
  assert.match(sent.html, />Document access request</);
  assert.match(sent.html, /Sent<\/span>/);
  assert.match(sent.html, /href="\/p\/doc-shared"/);
  assert.match(sent.html, /Team Notes/);
  assert.match(sent.html, /Allowed<\/span>/);

  const emptyZh = renderRequests({ requests: { received: [], sent: [] }, box: "received", locale: "zh" });
  assert.match(emptyZh.html, /没有收到的协作请求/);
  assert.match(emptyZh.html, /14 天/);
});

test("open received requests sort longest-wait first, disable all rows while deciding, and omit chat-only phrasing on Activity", () => {
  const requests: ActivityRequests = {
    received: [
      { docId: "doc-new", memberId: "m-1", title: "Newer Plan", name: "Mia", email: "mia@example.test", state: "open", at: "2026-12-24T11:50:00.000Z" },
      { docId: "doc-old", memberId: "m-2", title: "Older Plan", name: "Ben", email: "ben@example.test", state: "open", at: "2026-12-24T09:00:00.000Z" },
    ],
    sent: [],
  };
  const rendered = renderRequests({ requests, box: "received", busyKey: { key: "doc-old:m-2", decision: "allow" } });
  assert.ok(rendered.html.indexOf("Older Plan") < rendered.html.indexOf("Newer Plan"), "longest wait is listed first");
  const buttons = [...rendered.html.matchAll(/<button\b[^>]*>/g)].map((m) => m[0]).filter((tag) => !tag.includes("aria-pressed"));
  assert.equal(buttons.length, 4);
  assert.ok(buttons.every((tag) => tag.includes("disabled")), "all decision buttons disable while one request is in flight");
  assert.equal([...rendered.html.matchAll(/animate-spin/g)].length, 1, "only the active button shows a spinner");

  const chatOnly: Record<Locale, string> = { en: "ask me here", zh: "在这里告诉我", "pt-BR": "aqui", de: "mich hier darum" };
  for (const locale of LOCALES) {
    for (const state of ["allowed", "ended", "live"] as const) {
      const activityText = docAccessText(state, { title: "Q3 Plan", name: "Mia" }, locale, "activity");
      const chatText = docAccessText(state, { title: "Q3 Plan", name: "Mia" }, locale, "chat");
      assert.ok(chatText.includes(chatOnly[locale]), `chat keeps phrasing for ${locale} ${state}`);
      assert.equal(activityText.includes(chatOnly[locale]), false, `activity omits chat-only phrasing for ${locale} ${state}`);
    }
  }
});
