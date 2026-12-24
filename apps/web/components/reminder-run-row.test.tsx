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
    <RunRow organizationId="org" run={{ ...run, ...over }} timeZone="UTC" formatAt={(at) => at ?? ""} />
  </LocaleProvider>);

test("a delivered run that was refused an approval says so", () => {
  const refused = html({ taskOutcome: "partial", reason: "approval_required" });
  assert.match(refused, /Stopped because a step needed approval/);
});

test("other delivered runs keep hiding their reason", () => {
  assert.doesNotMatch(html({ reason: "some_other_reason" }), /did not succeed|some_other_reason/);
});
