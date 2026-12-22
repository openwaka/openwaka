import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";
import { SWRConfig } from "swr";

import type { UsageBreakdown } from "@/lib/api/billing-usage";
import { LOCALES } from "@/lib/locale";
import { orgResources } from "@/lib/org-data";
import { buildUsageReportMarkdown } from "@/lib/usage-report";
import { billingFormat } from "./billing-format";
import { BillingReportView } from "./billing-report-view";

const CURRENCY = /\p{Sc}|\b(?:USD|EUR|BRL)\b/u;

const usage: UsageBreakdown = {
  range: "30d", effectiveRange: "30d", from: "2026-11-23T00:00:00.000Z", to: "2026-12-22T08:00:00.000Z", scope: "team", byMember: [],
  daily: [
    { date: "2026-12-20", totalMicros: "0", turnCount: 0 },
    { date: "2026-12-21", totalMicros: "1000000", turnCount: 300 },
    { date: "2026-12-22", totalMicros: "2500000", turnCount: 823 },
  ],
  totals: { totalMicros: "3500000", turnCount: 1123 },
  byChannel: [
    { channel: "slack", totalMicros: "2000000", turnCount: 800 }, { channel: "web", totalMicros: "1000000", turnCount: 200 },
    { channel: "telegram", totalMicros: "250000", turnCount: 100 }, { channel: "whatsapp", totalMicros: "250000", turnCount: 23 },
  ],
  byTask: [
    { reminderId: "task", title: "Weekly sales", visibility: "team", runCount: 20, totalMicros: "500000" },
    { reminderId: null, title: "Secret", visibility: "personal", runCount: 7, totalMicros: "2500" },
  ],
};

type Report = { status: string; reportMarkdown: string | null; generatedAt?: string | null };

function render(report: Report, breakdown?: UsageBreakdown, locale: (typeof LOCALES)[number] = "en") {
  const fallback = {
    [orgResources.billingReport("org").key]: { generatedAt: report.reportMarkdown ? "2026-12-22T08:00:00.000Z" : null, ...report },
    ...(breakdown ? { [orgResources.billingUsage("org", "30d", true).key]: breakdown } : {}),
  };
  return renderToStaticMarkup(
    <SWRConfig value={{ fallback }}><BillingReportView orgId="org" format={billingFormat(locale, "usd", "0.0025")} /></SWRConfig>,
  );
}

const count = (html: string, pattern: RegExp) => html.match(pattern)?.length ?? 0;

test("a report shows its figures, highlights, charts and private work without money in every language", () => {
  for (const locale of LOCALES) {
    const html = render({ status: "ready", reportMarkdown: buildUsageReportMarkdown(usage, locale) }, usage, locale);
    const { copy, number } = billingFormat(locale, "usd", "0.0025");
    assert.equal(count(html, /<dt/g), 3);
    assert.ok(html.includes(`>${number(1123)}</dd>`) && html.includes(`>${number(1400)}</dd>`), locale);
    assert.match(html, /text-2xl[^>]*>135 (?:min|分钟|Min\.)</);
    assert.equal(count(html, /lucide-sparkles/g), 1);
    assert.equal(count(html, /lucide-lock/g), 1);
    assert.equal(count(html, /pathLength="100"/g), 4); // Three channels and the rest.
    assert.match(html, /role="img"[^>]*aria-label="[^"]*Slack 71[.,]2\s?%[^"]* 2\s?%"/);
    assert.match(html, /role="group" aria-label="[^"]+"/);
    assert.ok(html.includes(copy.dailyRuns) && html.includes(copy.copyReport) && html.includes(copy.regenerateReport));
    assert.equal(count(html, /<button[^>]*aria-label="[^"]*"/g), 3);
    assert.ok(new RegExp(`aria-label="[^"]*${number(823)}[^"]*${number(1000)}"`).test(html), locale);
    assert.doesNotMatch(html, CURRENCY);
    assert.doesNotMatch(html, /Secret|NaN|undefined/);
  }
});

test("a report keeps its own language when the reader's differs", () => {
  const html = render({ status: "ready", reportMarkdown: buildUsageReportMarkdown(usage, "zh") }, usage, "en");
  assert.match(html, /每日运行次数/);
  assert.match(html, /Regenerate/);
  assert.doesNotMatch(html, /Daily runs|Credits used/);
});

test("the charts are left out without activity or usage data", () => {
  const reportMarkdown = buildUsageReportMarkdown(usage, "en");
  const quiet = { ...usage, totals: { totalMicros: "0", turnCount: 0 }, daily: usage.daily.slice(0, 1), byChannel: [], byTask: [] };
  assert.doesNotMatch(render({ status: "ready", reportMarkdown }), /Daily runs/);
  const html = render({ status: "ready", reportMarkdown: buildUsageReportMarkdown(quiet, "en") }, quiet);
  assert.doesNotMatch(html, /Daily runs|pathLength|lucide-sparkles|NaN|Infinity/);
  assert.match(html, /No recorded activity\./);
  assert.match(html, /No scheduled runs\./);
});

test("an unknown format falls back to Markdown, and each status has its own view", () => {
  const legacy = render({ status: "ready", reportMarkdown: "## Older report\n\nPlain **text**" });
  assert.match(legacy, /<h2>Older report<\/h2>/);
  assert.match(legacy, /<strong>text<\/strong>/);
  assert.match(legacy, />Copy</);
  assert.doesNotMatch(legacy, /<dl/);

  assert.match(render({ status: "idle", reportMarkdown: null }), /border-dashed.*No report yet\..*Generate report/);
  assert.match(render({ status: "failed", reportMarkdown: null }), /role="alert"[^>]*>Could not generate.*Generate report/);
  assert.match(render({ status: "generating", reportMarkdown: null }), /role="status".*Generating the report…/);
  const failed = render({ status: "failed", reportMarkdown: buildUsageReportMarkdown(usage, "en") });
  assert.match(failed, /role="alert".*<dl/);
});
