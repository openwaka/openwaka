import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { ActivityFeed, ActivityFilter, ActivityItem, ActivityRequests } from "@/lib/activity";
import { docAccessText } from "@waka/protocol/doc-access-copy";
import { LocaleProvider, type Locale } from "@/lib/i18n";
import { LOCALES } from "@/lib/locale";
import { ActivityContent, type ActivityRequestsState, type HeldRow } from "./activity-view";

const NOW = Date.parse("2026-12-24T12:00:00.000Z");
const item = (id: string, over: Partial<ActivityItem> = {}): ActivityItem => ({
  id, kind: "approval", source: "slack", title: id, at: "2026-12-24T11:40:00.000Z", unread: false, url: "https://x.slack.com/1", href: null,
  room: "sales", direct: false, question: null, run: null, outcome: null, ...over,
});
const run = (over: Partial<NonNullable<ActivityItem["run"]>> = {}) => ({ status: "delivered" as const, taskOutcome: "completed" as const, reason: null, sentTo: null, ...over });

function render({ waiting = [], handled = [], source = null, status = "end", locale = "en", requests, held, problems, ...feed }: {
  waiting?: ActivityItem[]; handled?: ActivityItem[]; source?: ActivityFilter | null; status?: "loading" | "error" | "more" | "end"; locale?: Locale; requests?: ActivityRequestsState; held?: HeldRow[]; problems?: Record<string, string>;
} & Partial<Omit<ActivityFeed, "waiting">>) {
  const none = () => {};
  const html = renderToStaticMarkup(
    <LocaleProvider initialLocale={locale}>
      <ActivityContent feed={{ waiting, connected: ["slack"], sources: ["slack"], ...feed }} source={source} onSource={none} requests={requests} held={held} problems={problems} now={NOW} timeZone="UTC" onOpen={none} onChange={none}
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

test("web chat is named in the reader's language, in the filter and on each row", () => {
  const web = { source: "web", href: "/chat", url: null, room: null } as const;
  for (const [locale, name] of [["zh", "私聊"], ["en", "DMs"], ["de", "DMs"], ["pt-BR", "DMs"]] as const) {
    const page = render({ locale, sources: ["slack", "web"], waiting: [item("Meeting", web)], handled: [item("Start goal", { ...web, outcome: "approved" })] });
    const filters = [...page.html.matchAll(/<button[^>]*aria-pressed[^>]*>(.*?)<\/button>/g)].map((match) => page.text(match[1]));
    assert.ok(filters.some((filter) => filter.startsWith(name)), `${locale}: ${filters}`);
    for (const title of ["Meeting", "Start goal"]) assert.ok(page.text(`<li${page.row(title)}`).includes(name), `${locale}: ${title}`);
    if (locale === "zh") assert.doesNotMatch(page.html, /DMs/);
  }
  const only = render({ locale: "zh", source: "web", waiting: [item("Meeting", web), item("Card")] });
  assert.ok(only.row("Meeting"));
  assert.equal(only.row("Card"), "");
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

test("a row that was put aside keeps its place with Undo, and is not listed a second time", () => {
  const first = item("First", { at: "2026-12-24T09:00:00.000Z" }), second = item("Second", { at: "2026-12-24T10:00:00.000Z" }), last = item("Last");
  const page = render({ waiting: [first, last], handled: [{ ...second, outcome: "dismissed" }], held: [{ item: second, change: "dismiss", by: "mouse" }] });
  assert.deepEqual([...page.html.matchAll(/<li[^>]*>/g)].length, 3);
  assert.ok(page.html.indexOf("First") < page.html.indexOf("Second") && page.html.indexOf("Second") < page.html.indexOf("Last"));
  assert.match(page.text(`<li${page.row("Second")}`), /^Second Dismissed · Undo$/);
  assert.doesNotMatch(page.row("Second"), /<a /, "a second click opens nothing");
  assert.match(page.html, /All, 2 waiting for you/, "it no longer counts");
  assert.equal(render({ waiting: [first], held: [{ item: second, change: "dismiss", by: "mouse" }], source: "web" }).row("Second"), "", "a filter still applies");
  const old = item("Old", { outcome: "approved", at: "2026-12-24T08:00:00.000Z" });
  const removed = render({ handled: [item("New", { outcome: "approved" }), item("Older", { outcome: "approved", at: "2026-12-24T07:00:00.000Z" })], held: [{ item: old, change: "remove", by: "key", problem: "Not undone. Try again." }] });
  assert.ok(removed.html.indexOf("New") < removed.html.indexOf("Old<") && removed.html.indexOf("Old<") < removed.html.indexOf("Older"));
  assert.match(removed.text(`<li${removed.row("Old<")}`), /^Old Removed · Undo Not undone\. Try again\.$/);
});

test("a change that was not saved is explained in its row", () => {
  const page = render({ waiting: [item("Card")], problems: { Card: "Not dismissed. Try again." } });
  assert.match(page.row("Card"), /role="alert"[^>]*>Not dismissed\. Try again\./);
  assert.match(page.row("Card"), /aria-label="Dismiss: Card"/);
});

test("the dot is amber for what waits, blue for a new result and red for a run that failed", () => {
  const task = { kind: "run", source: "task", unread: true } as const;
  const page = render({
    waiting: [item("Card", { unread: true }), item("Stopped", { ...task, run: run({ status: "failed", reason: "approval_required", taskOutcome: null }) }), item("Broken", { ...task, run: run({ status: "failed", taskOutcome: null }) })],
    handled: [item("Report", { ...task, outcome: "done", run: run() })],
  });
  const dot = (title: string) => /role="img"[^>]*class="([^"]*)"/.exec(page.row(title))?.[1] ?? "";
  assert.match(dot("Card"), /bg-warning-dot/);
  assert.match(dot("Stopped"), /bg-warning-dot/);
  assert.match(dot("Broken"), /bg-destructive/);
  assert.match(dot("Report"), /bg-primary/);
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
  assert.match(text(waiting, "Stock"), /^Stock 2 days ago Failed · Setall could not finish this run/);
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

test("unified page merges open doc requests into Waiting, shows Sent, and keeps requests out of other filters", () => {
  const requests: ActivityRequests = {
    received: [
      { docId: "doc-old", memberId: "m-1", title: "Older Plan", name: "Mia", email: "mia@example.test", state: "open", at: "2026-12-24T09:00:00.000Z" },
      { docId: "doc-new", memberId: "m-2", title: "Newer Plan", name: "Ben", email: "ben@example.test", state: "open", at: "2026-12-24T11:50:00.000Z" },
      { docId: "doc-done", memberId: "m-3", title: "Budget", name: "Kim", email: "kim@example.test", state: "declined", at: "2026-12-24T10:00:00.000Z" },
    ],
    sent: [
      { docId: "doc-secret", title: null, state: "sent", at: "2026-12-24T11:45:00.000Z" },
      { docId: "doc-shared", title: "Team Notes", state: "allowed", at: "2026-12-24T08:00:00.000Z" },
    ],
  };

  const all = render({
    waiting: [item("Mid approval", { at: "2026-12-24T10:30:00.000Z" })],
    handled: [item("Morning", { outcome: "approved", at: "2026-12-24T11:00:00.000Z" })],
    requests: { data: requests, busyKey: { key: "doc-old:m-1", decision: "allow" }, notices: { "doc-old:m-1": "live" } },
  });
  // Filter counts include open received requests.
  assert.match(all.html, /aria-label="All, 3 waiting for you"/);
  assert.match(all.html, /aria-label="Requests, 2 waiting for you"/);
  // Longest-wait order across approvals and open doc requests.
  assert.ok(all.html.indexOf("Older Plan") < all.html.indexOf("Mid approval"));
  assert.ok(all.html.indexOf("Mid approval") < all.html.indexOf("Newer Plan"));
  // All decision buttons disable while one request is in flight, with only one spinner.
  const decisionButtons = [...all.html.matchAll(/<button\b[^>]*>(?:Allow viewing|Don&#x27;t allow|<svg[^>]*>.*?<\/svg>(?:Allow viewing|Don&#x27;t allow))<\/button>/g)].map((m) => m[0]);
  assert.equal(decisionButtons.length, 4);
  assert.ok(decisionButtons.every((tag) => tag.includes("disabled")));
  assert.equal([...all.html.matchAll(/animate-spin/g)].length, 1);
  assert.match(all.html, /Requesting access/);
  assert.match(all.html, /role="alert"/);
  // Sent section renders neutral vs allowed rows.
  assert.match(all.html, /Sent by you/);
  assert.match(all.html, /href="\/p\/doc-secret"/);
  assert.match(all.html, />Document access request</);
  assert.match(all.html, /href="\/p\/doc-shared"/);
  assert.match(all.html, /Team Notes/);
  // Handled merges both approvals and doc requests by day.
  assert.match(all.html, /Budget/);
  assert.match(all.html, /Not shared/);
  assert.match(all.html, /14 days/);

  // Selecting Slack hides all doc requests and counts them in "waiting in other types".
  const slackOnly = render({ waiting: [], requests: { data: requests }, source: "slack" });
  assert.doesNotMatch(slackOnly.html, /Older Plan|Sent by you|Budget|Document access request/);
  assert.match(slackOnly.html, /2 waiting in other types/);

  // Selecting Requests shows only doc requests and hides Slack items.
  const reqOnly = render({
    waiting: [item("Slack card")],
    handled: [item("Old Slack", { outcome: "approved" })],
    requests: { data: requests },
    source: "requests",
  });
  assert.doesNotMatch(reqOnly.html, /Slack card|Old Slack/);
  assert.match(reqOnly.html, /Older Plan/);
  assert.match(reqOnly.html, /Sent by you/);
  assert.match(reqOnly.html, /Budget/);
});

test("users with only doc requests do not see FirstVisit, and independent loading/error never blocks feed", () => {
  // Only a sent request -> never FirstVisit.
  const sentOnly = render({
    sources: [],
    requests: { data: { received: [], sent: [{ docId: "doc-1", title: null, state: "sent", at: "2026-12-24T11:00:00.000Z" }] } },
  });
  assert.doesNotMatch(sentOnly.html, /No activity yet/);
  assert.match(sentOnly.html, /Sent by you/);
  assert.match(sentOnly.html, /Document access request/);

  // Loading requests while openRequests > 0 does not flash "Nothing is waiting for you".
  const loadingReq = render({ openRequests: 1, requests: { loading: true } });
  assert.doesNotMatch(loadingReq.html, /Nothing is waiting for you/);
  assert.match(loadingReq.html, /Loading requests/);

  // Requests error still shows waiting approvals and provides a retry banner.
  const reqError = render({
    waiting: [item("Slack card")],
    requests: { error: new Error("HTTP 503"), retry: () => {} },
  });
  assert.match(reqError.html, /Slack card/);
  assert.match(reqError.html, /Could not load requests/);
  assert.match(reqError.html, /Retry/);

  // Requests initial error while openRequests > 0 must NOT claim "Nothing is waiting for you", and renders one retry banner.
  const reqOnlyError = render({
    waiting: [],
    openRequests: 2,
    requests: { error: new Error("HTTP 503"), retry: () => {} },
  });
  assert.doesNotMatch(reqOnlyError.html, /Nothing is waiting for you/);
  assert.equal([...reqOnlyError.html.matchAll(/Could not load requests/g)].length, 1);

  // Handled received doc request uses muted title (same as other handled rows, not black text-foreground).
  const handledDoc = render({
    requests: { data: { received: [{ docId: "doc-done", memberId: "m-1", title: "Old Plan", name: "Mia", email: null, state: "allowed", at: "2026-12-24T10:00:00.000Z" }], sent: [] } },
  });
  assert.doesNotMatch(handledDoc.row("Old Plan").match(/<a[^>]*>/)?.[0] ?? "", /text-foreground/);

  // Activity copy omits chat-only phrasing across all 4 locales.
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
