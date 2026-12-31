import assert from "node:assert/strict";
import { test } from "node:test";

import { namesService, serviceName } from "./service-name";

test("a service id becomes the name people know", () => {
  assert.deepEqual(["posthog", "gmail", "google_search_console", "googlesheets", "custom-crm"].map(serviceName),
    ["PostHog", "Gmail", "Google Search Console", "Google Sheets", "Custom Crm"]);
});

test("a label names its service only at its end and with whole words", () => {
  for (const [label, service] of [["Team Customer.io", "customerio"], ["Team PostHog", "posthog"], ["Ada's Google Search Console 2", "google_search_console"], ["my googlesheets", "googlesheets"]] as const) {
    assert.equal(namesService(label, service), true, label);
  }
  for (const [label, service] of [["Team CustomerXio", "customerio"], ["Growth", "posthog"], ["Shared inbox", "box"], ["ada@paperkite.example", "gmail"], ["Google work", "google_search_console"],
    ["Front desk", "front"], ["Monday reports", "monday"], ["Notion to Slack", "notion"]] as const) {
    assert.equal(namesService(label, service), false, label);
  }
});
