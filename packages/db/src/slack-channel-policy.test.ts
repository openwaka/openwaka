import assert from "node:assert/strict";
import { test } from "node:test";

import { db, hasDatabaseError } from "./client";
import { slackChannelPolicy, slackConnection } from "./schema";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "./testing";

test("Slack policies default to review, enforce channel rules, and follow tenant and updater deletion", async t => {
  const organizationId = await makeTestOrg();
  const updatedByUserId = await makeTestUser();
  t.after(async () => {
    await dropTestOrgs([organizationId]);
    await dropTestUsers([updatedByUserId]);
  });
  const target = { organizationId, slackTeamId: "T" + organizationId };
  const [connection] = await db.insert(slackConnection).values({
    ...target, slackTeamName: "Test", appId: "A", botUserId: "U", botTokenSealed: "unused",
  }).returning();
  assert.equal(connection.allowExternalChannels, true);
  const insert = { ...target, slackChannelId: "CONE", updatedByUserId };
  const [policy] = await db.insert(slackChannelPolicy).values(insert).returning();
  assert.deepEqual([policy.allowExternalPrompt, policy.threadReplyMode, policy.newPostsMode, policy.dailyExternalLimit],
    [false, "preview", "preview", 20]);
  assert.ok(policy.updatedAt instanceof Date);
  await assert.rejects(db.insert(slackChannelPolicy).values({ ...insert, slackTeamId: "TOTHER" }).execute(),
    error => hasDatabaseError(error, "23505"));
  for (const invalid of [
    { allowExternalPrompt: true, threadReplyMode: "preview" }, { threadReplyMode: "invalid" },
    { newPostsMode: "invalid" }, { dailyExternalLimit: 0 }, { dailyExternalLimit: 1001 },
  ]) {
    await assert.rejects(db.insert(slackChannelPolicy).values({ ...target, slackChannelId: "CTWO", ...invalid }).execute(),
      error => hasDatabaseError(error, "23514"));
  }
  await db.insert(slackChannelPolicy).values({
    ...target, slackChannelId: "CTWO", allowExternalPrompt: true, threadReplyMode: "auto", dailyExternalLimit: null,
  });
  await dropTestUsers([updatedByUserId]);
  assert.equal((await db.query.slackChannelPolicy.findFirst({ where: { id: policy.id } }))?.updatedByUserId, null);
  await dropTestOrgs([organizationId]);
  assert.deepEqual(await db.query.slackChannelPolicy.findMany({ where: { organizationId } }), []);
});
