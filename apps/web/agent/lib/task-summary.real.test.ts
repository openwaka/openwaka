import { db, grantManualCredits, markedUpMicros, readCreditBalance } from "@waka/db";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { readUsageBreakdown } from "../../lib/api/billing-usage";
import { slackWorkspace } from "./slack-room-fixture";
import { generateSummaryRecommendations } from "./task-summary-ai";

after(() => db.$client.end());

test("one real Gateway recommendation debits the disposable team once and matches Usage", {
  skip: process.env.WAKA_REAL_TASK_SUMMARY !== "1",
}, async t => {
  const url = new URL(process.env.DATABASE_URL!);
  assert.ok(["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) && url.pathname.startsWith("/waka_test_"));
  assert.ok(process.env.AI_GATEWAY_API_KEY && !process.env.WAKA_MODEL_BASE_URL);
  const { orgId, userId } = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "2", WAKA_CREDIT_USD: "0.00125" });
  await grantManualCredits(orgId, BigInt(2_000_000));
  const before = await readCreditBalance(orgId);
  const result = await generateSummaryRecommendations({
    organizationId: orgId, userId, digestId: randomUUID(), locale: "zh",
    tasks: [{
      id: "weekly-report", title: "每日库存检查", instruction: "每天早上把库存预警发到运营频道。",
      flags: ["failing"], windowRuns: 7, deliveredRuns: 2, failedRuns: 5, deterministicFailStreak: 5,
      latestFailureReason: "slack_send_failed is_archived", spendMicros: BigInt(90000), weeklyLabel: null,
    }],
  });
  assert.equal(result.usedAi, true);
  const charged = before - await readCreditBalance(orgId);
  assert.ok(charged > BigInt(0) && charged <= BigInt(20000));
  assert.equal(charged, markedUpMicros(result.costMicrosUsd));
  const usage = await readUsageBreakdown({ organizationId: orgId, userId, role: "admin" }, "7d", null);
  assert.equal(usage.byChannel.find(row => row.channel === "task_summary")?.totalMicros, charged.toString());
  assert.deepEqual(usage.recentActivity.filter(row => row.kind === "summary").map(row => row.totalMicros), [charged.toString()]);
  t.diagnostic(JSON.stringify({ suggestion: result.recommendations.get("weekly-report"), providerMicros: result.costMicrosUsd, teamMicros: charged.toString() }));
});
