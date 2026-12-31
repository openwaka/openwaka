import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";

import { db } from "./client";
import {
  attachNextStepMessageRef,
  claimNextStepAction,
  claimSlackPrompt,
  releaseSlackPrompt,
  retireSlackPromptSets,
  deleteNextStepActionsForMember,
  deleteNextStepActionsForOrg,
  deleteNextStepActionsForSlackOrg,
  deleteNextStepActionsForWebJobs,
  findNextStepActionSetByToken,
  generateNextStepToken,
  hasOfferedNextStepSchedule,
  markNextStepActionsShown,
  pruneExpiredNextStepActions,
  readActiveNextStepActionSet,
  readNextStepActionSet,
  releaseNextStepAction,
  retireActiveNextStepActions,
  saveNextStepActionSet,
  updateNextStepScheduleState,
} from "./next-step-actions";

after(() => db.$client.end());

function sampleRecord(overrides: Partial<Parameters<typeof saveNextStepActionSet>[0]> = {}): Parameters<typeof saveNextStepActionSet>[0] {
  const orgId = overrides.orgId ?? `org-${randomUUID()}`;
  const memberId = overrides.memberId ?? `mem-${randomUUID()}`;
  const userId = overrides.userId ?? `usr-${randomUUID()}`;
  return {
    token: generateNextStepToken(),
    orgId,
    memberId,
    userId,
    requesterName: "Ada",
    locale: "zh",
    channel: "slack",
    conversationKey: "T1:C1:1700.1",
    replyId: "reply-1",
    sessionId: "sess-1",
    auth: { authenticator: "waka-slack", principalId: userId, principalType: "user", attributes: { orgId, memberId, userId } },
    actions: [
      {
        kind: "schedule",
        label: "每个工作日 11:00 发到这里",
        message: "按每个工作日 11:00 设成定时任务",
        schedule: { kind: "weekly", weekdays: [1, 2, 3, 4, 5], minuteOfDay: 660, timeZone: "Asia/Shanghai", explicitTime: true, showTimeZone: false },
        requiresSpendConfirm: false,
      },
      { kind: "prompt", label: "再查三家同行", message: "再查三家同行的动态" },
    ],
    ...overrides,
  };
}

test("atomic claim allows only one concurrent click, release restores, and schedule state updates", async (t) => {
  const rec = sampleRecord();
  t.after(() => deleteNextStepActionsForOrg(rec.orgId));

  await saveNextStepActionSet(rec);
  assert.equal(await hasOfferedNextStepSchedule(rec.orgId, rec.memberId, rec.channel, rec.conversationKey), true);

  // Concurrent double-click: only one wins.
  const [first, second] = await Promise.all([
    claimNextStepAction(rec.orgId, rec.memberId, rec.token, 0),
    claimNextStepAction(rec.orgId, rec.memberId, rec.token, 0),
  ]);
  const winners = [first, second].filter(Boolean);
  assert.equal(winners.length, 1);
  const winner = winners[0]!;
  assert.equal(winner.record.scheduleState?.status, "setting");

  // Release on transient dispatch error restores open state so user can retry.
  assert.equal(await releaseNextStepAction(rec.orgId, rec.memberId, rec.token, "wrong-claim"), false);
  assert.equal(await releaseNextStepAction(rec.orgId, rec.memberId, rec.token, winner.claimId), true);

  const retry = await claimNextStepAction(rec.orgId, rec.memberId, rec.token, 0);
  assert.ok(retry);
  await updateNextStepScheduleState(rec.orgId, rec.memberId, rec.token, { status: "waiting_confirmation" });
  const waiting = await findNextStepActionSetByToken(rec.orgId, rec.token);
  assert.equal(waiting?.scheduleState?.status, "waiting_confirmation");

  await updateNextStepScheduleState(
    rec.orgId, rec.memberId, rec.token,
    { status: "scheduled", taskId: "task-123", summaryLabel: "每个工作日 11:00（北京时间）发到这里", nextRunLabel: "明天 11:00" },
    { createdTaskId: "task-123" },
  );
  // onlyIfNotScheduled must never overwrite a saved schedule.
  await updateNextStepScheduleState(rec.orgId, rec.memberId, rec.token, { status: "failed", reason: "not_saved" }, { onlyIfNotScheduled: true });
  const saved = await readNextStepActionSet(rec.orgId, rec.memberId, rec.token);
  assert.equal(saved?.scheduleState?.status, "scheduled");
  assert.equal(saved?.createdTaskId, "task-123");
});

test("retireActiveNextStepActions retires open set, returns messageRef, and preserves offeredSchedule", async (t) => {
  const rec = sampleRecord();
  t.after(() => deleteNextStepActionsForOrg(rec.orgId));

  await saveNextStepActionSet(rec);
  await attachNextStepMessageRef(rec.orgId, rec.memberId, rec.channel, rec.conversationKey, rec.token, {
    channel: "slack", teamId: "T1", channelId: "C1", ts: "1700.2", threadTs: "1700.1",
  });

  const retired = await retireActiveNextStepActions(rec.orgId, rec.memberId, rec.channel, rec.conversationKey);
  assert.equal(retired?.token, rec.token);
  assert.equal(retired?.messageRef?.channel === "slack" ? retired.messageRef.ts : null, "1700.2");
  assert.equal(await claimNextStepAction(rec.orgId, rec.memberId, rec.token, 1), null);
  assert.equal(await hasOfferedNextStepSchedule(rec.orgId, rec.memberId, rec.channel, rec.conversationKey), true);
});

test("expiry prune and scoped deletions clean up next-step rows", async (t) => {
  const orgId = `org-${randomUUID()}`;
  const memberId = `mem-${randomUUID()}`;
  t.after(() => deleteNextStepActionsForOrg(orgId));

  const oldNow = new Date(Date.now() - 8 * 24 * 60 * 60_000);
  const expiredRec = sampleRecord({ orgId, memberId, channel: "teams", conversationKey: "T:room1" });
  await saveNextStepActionSet(expiredRec, oldNow);
  assert.equal(await readNextStepActionSet(orgId, memberId, expiredRec.token), null);
  const pruned = await pruneExpiredNextStepActions(new Date());
  assert.ok(pruned >= 1);

  const mainWeb = sampleRecord({ orgId, memberId, channel: "web", conversationKey: `web:${memberId}:chat` });
  const jobWeb = sampleRecord({ orgId, memberId, channel: "web", conversationKey: `web:${memberId}:job12345678901234567890` });
  const slackRec = sampleRecord({ orgId, memberId, channel: "slack", conversationKey: "T1:C1:1.1" });
  await saveNextStepActionSet(mainWeb);
  await saveNextStepActionSet(jobWeb);
  await saveNextStepActionSet(slackRec);

  await deleteNextStepActionsForWebJobs(memberId, "job12345678901234567890");
  assert.equal(await readActiveNextStepActionSet(orgId, memberId, "web", jobWeb.conversationKey), null);
  assert.ok(await readActiveNextStepActionSet(orgId, memberId, "web", mainWeb.conversationKey));

  await deleteNextStepActionsForSlackOrg(orgId);
  assert.equal(await readNextStepActionSet(orgId, memberId, slackRec.token), null);
  assert.ok(await readNextStepActionSet(orgId, memberId, mainWeb.token));

  await deleteNextStepActionsForMember(memberId);
  assert.equal(await readNextStepActionSet(orgId, memberId, mainWeb.token), null);
});

test("markNextStepActionsShown records once per open token and enforces channel/conversation scope", async (t) => {
  const rec = sampleRecord({ channel: "web", conversationKey: "web:mem-shown:chat" });
  t.after(() => deleteNextStepActionsForOrg(rec.orgId));

  await saveNextStepActionSet(rec);
  // Wrong channel or conversation must not consume the shown flag.
  assert.equal(await markNextStepActionsShown(rec.orgId, rec.memberId, "slack", rec.conversationKey, rec.token), null);
  assert.equal(await markNextStepActionsShown(rec.orgId, rec.memberId, "web", "web:mem-shown:other", rec.token), null);
  assert.equal((await readNextStepActionSet(rec.orgId, rec.memberId, rec.token))?.shownTracked, undefined);

  // Concurrent first-render reports: only one succeeds.
  const [a, b] = await Promise.all([
    markNextStepActionsShown(rec.orgId, rec.memberId, "web", rec.conversationKey, rec.token),
    markNextStepActionsShown(rec.orgId, rec.memberId, "web", rec.conversationKey, rec.token),
  ]);
  const wins = [a, b].filter(Boolean);
  assert.equal(wins.length, 1);
  assert.equal(wins[0]!.shownTracked, true);
  assert.equal((await readNextStepActionSet(rec.orgId, rec.memberId, rec.token))?.shownTracked, true);

  // Subsequent reload report is a no-op.
  assert.equal(await markNextStepActionsShown(rec.orgId, rec.memberId, "web", rec.conversationKey, rec.token), null);
});

test("a Slack prompt stays available across follow-up replies until its requester writes again", async t => {
  const rec = sampleRecord();
  const { orgId, memberId, conversationKey } = rec;
  t.after(() => deleteNextStepActionsForOrg(orgId));
  await saveNextStepActionSet(rec);
  const next = sampleRecord({ orgId, memberId, userId: rec.userId, conversationKey,
    auth: { ...rec.auth, attributes: { ...rec.auth.attributes, slackPrompt: "true" } } });
  await saveNextStepActionSet(next);
  assert.equal((await findNextStepActionSetByToken(orgId, rec.token))?.status, "open");
  const theirs = sampleRecord({ orgId, conversationKey });
  const elsewhere = sampleRecord({ orgId, memberId, conversationKey: "T1:C1:1800.1" });
  await saveNextStepActionSet(theirs);
  await saveNextStepActionSet(elsewhere);
  const retired = await retireSlackPromptSets(orgId, memberId, conversationKey);
  assert.deepEqual(new Set(retired.map(row => row.token)), new Set([rec.token, next.token]));
  assert.equal((await findNextStepActionSetByToken(orgId, theirs.token))?.status, "open");
  assert.equal((await findNextStepActionSetByToken(orgId, elsewhere.token))?.status, "open");
  assert.equal(await claimSlackPrompt(rec, memberId, 1), null);
  assert.equal(await hasOfferedNextStepSchedule(orgId, memberId, "slack", conversationKey), true);
});

test("Slack prompts are atomic per member and index, with retries isolated to the failed click", async t => {
  const rec = sampleRecord();
  const { orgId, memberId, token } = rec;
  t.after(() => deleteNextStepActionsForOrg(orgId));
  rec.actions.push({ kind: "prompt", label: "Chart", message: "Make me a chart" });
  await saveNextStepActionSet(rec);
  const other = randomUUID();
  const [a, b, c] = await Promise.all([
    claimSlackPrompt(rec, memberId, 1), claimSlackPrompt(rec, memberId, 1), claimSlackPrompt(rec, other, 1),
  ]);
  assert.equal([a,b].filter(Boolean).length, 1);
  assert.ok(c);
  assert.ok(await claimSlackPrompt(rec, memberId, 2));
  assert.equal(await claimSlackPrompt(rec, memberId, 0), null);
  assert.equal(await claimSlackPrompt(rec, memberId, 3), null);
  assert.equal(await releaseSlackPrompt(rec, other, 1, (a ?? b)!), false);
  assert.equal(await releaseSlackPrompt(rec, other, 1, c), true);
  assert.ok(await claimSlackPrompt(rec, other, 1));
  assert.equal(await releaseSlackPrompt(rec, other, 1, c), false);
  assert.equal(await claimSlackPrompt(rec, memberId, 1), null);
  assert.ok(await claimNextStepAction(orgId, memberId, token, 0));
  assert.equal(await claimSlackPrompt(rec, other, 2), null);
});
