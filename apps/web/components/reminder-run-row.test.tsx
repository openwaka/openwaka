import assert from "node:assert/strict";
import { test } from "node:test";
import { renderToStaticMarkup } from "react-dom/server";

import { LocaleProvider } from "@/lib/i18n";
import type { SimulationRecord } from "@/lib/state";
import { RunRow } from "./reminder-detail-view";

const run: SimulationRecord = {
  id: "run/1", number: 3, trigger: "schedule", triggeredBy: null, durationMs: null, runAt: "2026-12-01T09:00:00.000Z",
  status: "delivered", summary: "", messages: ["Here is the report."], files: [], channelUsed: "slack", channel: "slack",
};
const html = (over: Partial<SimulationRecord>) =>
  renderToStaticMarkup(<LocaleProvider initialLocale="en">
    <RunRow resend={async () => {}} organizationId="org" run={{ ...run, ...over }} timeZone="UTC" formatAt={(at) => at ?? ""} />
  </LocaleProvider>);

test("a delivered run that was refused an approval says so next to Continue", () => {
  const refused = html({ taskOutcome: "partial", reason: "approval_required", continuable: true });
  assert.match(refused, /A step needed approval and was not done/);
  assert.doesNotMatch(refused, /Stopped/);
  assert.match(refused, /href="\/chat\?run=run%2F1"/);
});

test("a run that a needed approval ended still says it stopped", () => {
  assert.match(html({ status: "failed", reason: "approval_required" }), /Stopped because a step needed approval/);
});

test("other delivered runs keep hiding their reason, and only a kept run offers Continue", () => {
  assert.doesNotMatch(html({ reason: "some_other_reason" }), /did not succeed|some_other_reason/);
  assert.doesNotMatch(html({ taskOutcome: "partial", reason: "approval_required" }), /\/chat\?run=/);
});

test("only a refused result offers Send again and a lost receipt directs the reader to the chat", () => {
  assert.match(html({ status: "failed", canResend: true }), /Send again/);
  assert.doesNotMatch(html({ status: "failed", canResend: false }), /Send again/);
  assert.match(html({ status: "failed", canResend: true, reason: "slack_task_audience_unavailable" }), /not archived[^<]*Result saved/);
  assert.doesNotMatch(html({ status: "delivered", canResend: true }), /Send again/);
  const uncertain = html({ status: "unknown", reason: "telegram_delivery_unknown" });
  assert.match(uncertain, /Check the chat/);
  assert.doesNotMatch(uncertain, /Send again/);
});
