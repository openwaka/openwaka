import assert from "node:assert/strict";
import { test } from "node:test";

import { scheduledSessionAddress } from "./scheduled-run";
import { teamsSessionAddress } from "./teams-directory";

// Real Teams IDs are far longer than the short IDs other tests use.
const thread = {
  tenantId: "00000000-0000-4000-8000-000000000001",
  conversationId: "a:1" + "x".repeat(133),
  replyToActivityId: null,
  connectionId: "00000000-0000-4000-8000-000000000002",
  memberId: "00000000-0000-4000-8000-000000000003",
  senderId: "29:1" + "y".repeat(96),
};

test("Teams session addresses stay short enough for a workflow hook token", () => {
  const address = teamsSessionAddress(thread);
  assert.equal(address, teamsSessionAddress({ ...thread }));
  const scheduled = scheduledSessionAddress("teams", address, {
    principalType: "service", attributes: { scheduledOccurrenceId: "00000000-0000-4000-8000-000000000004" },
  });
  // Eve adds its own inbox and channel prefix. Vercel Workflow rejected tokens of 298 characters.
  for (const value of [address, scheduled]) {
    assert.ok(encodeURIComponent("eve:inbox:v1:teams:" + value).length < 200, value);
  }
});

test("each thread, installation, member, sender and external draft has its own Teams session", () => {
  const variants = [
    thread,
    { ...thread, tenantId: "other" },
    { ...thread, conversationId: "19:room@thread.tacv2" },
    { ...thread, replyToActivityId: "1797943230633" },
    { ...thread, connectionId: "other" },
    { ...thread, memberId: "other" },
    { ...thread, senderId: "other" },
    { ...thread, isolate: ["external", "fingerprint", "activity-1"] },
    { ...thread, isolate: ["external", "fingerprint", "activity-2"] },
  ];
  assert.equal(new Set(variants.map(teamsSessionAddress)).size, variants.length);
});
