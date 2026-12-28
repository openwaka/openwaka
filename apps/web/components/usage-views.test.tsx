import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import type { UsageActivity, UsageBreakdown } from "@/lib/api/billing-usage";
import { LOCALES } from "@/lib/locale";
import { OwnUsage } from "./account-usage";
import { billingFormat } from "./billing-format";
import { UsageViews } from "./billing-usage-view";

const CURRENCY = /\p{Sc}|\b(?:USD|EUR|BRL|dollars?|euros?|reais)\b|美元|欧元|雷亚尔/iu;

const row: UsageActivity = {
  at: "2026-07-15T12:00:00.000Z", kind: "chat", channel: "web", chatType: "p2p", private: false, title: null, href: "/chat",
  totalMicros: "2500", turnCount: 1,
};
const usage = {
  range: "7d", effectiveRange: "7d", from: "2026-07-14T00:00:00.000Z", to: "2026-07-15T18:00:00.000Z",
  totals: { totalMicros: "10000000", turnCount: 12 }, scheduledRuns: 5, activeDays: 2,
  daily: [{ date: "2026-07-14", totalMicros: "4000000" }, { date: "2026-07-15", totalMicros: "6000000" }],
  byChannel: [{ channel: "web", totalMicros: "10000000", turnCount: 12 }],
  byModel: [
    { model: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5", totalMicros: "7500000", turnCount: 9 },
    { model: null, name: null, totalMicros: "2500000", turnCount: 3 },
  ],
  byTask: [
    { reminderId: "r1", handlerId: null, title: "Weekly report", visibility: "team", totalMicros: "5000000", runCount: 4 },
    { reminderId: null, handlerId: "h1", title: "New lead alert", visibility: "team", totalMicros: "1000000", runCount: 2 },
    { reminderId: null, handlerId: null, title: "Private automations", visibility: "personal", totalMicros: "2500000", runCount: 1 },
  ],
  recentActivity: [
    row,
    { ...row, channel: "slack", private: true, href: null },
    { ...row, channel: "slack", chatType: "group", href: null },
    { ...row, kind: "task", title: "Weekly report", href: "/reminders/r1" },
    { ...row, kind: "task", private: true, href: null },
  ],
} satisfies Partial<UsageBreakdown>;
const team: UsageBreakdown = {
  ...usage, scope: "team", byMember: [{ userId: "u1", name: "Maya Silva", email: null, totalMicros: "10000000", turnCount: 12 }],
};
const hours = Array.from({ length: 24 }, (_, hour) => hour === 9 ? 3 : 0);
const self: UsageBreakdown = { ...usage, scope: "self", whenYouWork: { timeZone: "America/Sao_Paulo", hours } };
const format = (locale: (typeof LOCALES)[number]) => billingFormat(locale, "usd", "0.0025");
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
const view = (data: UsageBreakdown, name: string, locale: (typeof LOCALES)[number] = "en") =>
  renderToStaticMarkup(<UsageViews usage={data} format={format(locale)} view={name} onView={() => {}} />);

test("each Usage view shows its own breakdown, and only admins have Team", () => {
  assert.match(text(view(team, "overview")), /Overview Team Activity Automations .*Daily.*By channel.*By model.*Claude Sonnet 5\.5/);
  assert.match(text(view(team, "team")), /By member.*Maya Silva 12 100% 4,000/);
  assert.match(text(view(team, "routines")), /By automation.*Weekly report 4 50% 2,000.*New lead alert 2 10% 400/);
  const tabs = text(view(self, "overview"));
  assert.match(tabs, /Overview Activity Automations/);
  assert.doesNotMatch(tabs, /By member/);
});

test("activity names and links only what the reader can open", () => {
  const html = view(team, "activity");
  assert.match(text(html), /Web chat.*Open chat.*Private chat.*Slack group.*Weekly report.*Open automation.*Private automation/);
  assert.deepEqual([...html.matchAll(/href="([^"]+)"/g)].map(match => match[1]), ["/chat", "/reminders/r1"]);
});

test("Profile usage shows working hours in the member's time zone, and models", () => {
  const html = renderToStaticMarkup(<OwnUsage usage={self} format={format("en")} />);
  assert.match(text(html), /When you work Last 30 days · S[ãa]o Paulo/);
  assert.equal(html.match(/aria-label="\d\d:00 to \d\d:00, runs: \d+"/g)?.length, 24);
  assert.match(html, /aria-label="09:00 to 10:00, runs: 3"/);
  assert.match(text(html), /Models.*Claude Sonnet 5\.5/);
});

test("usage is in credits only, in every language", () => {
  for (const locale of LOCALES) {
    for (const name of ["overview", "team", "activity", "routines"]) assert.doesNotMatch(view(team, name, locale), CURRENCY);
    assert.doesNotMatch(renderToStaticMarkup(<OwnUsage usage={self} format={format(locale)} />), CURRENCY);
  }
});
