import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, makeTestOrg } from "@waka/db/testing";
import {
  consumeDailyExternalTurn, DEFAULT_SLACK_CHANNEL_POLICY, normalizeSlackChannelPolicy, resolveSlackChannelPolicy,
} from "./slack-channel-policy";

test("only a matching enabled installation can opt into automatic external replies", async t => {
  const organizationId = await makeTestOrg();
  const slackTeamId = "T" + randomUUID();
  t.after(() => dropTestOrgs([organizationId]));
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "off" });
  const resolve = () => resolveSlackChannelPolicy(organizationId, slackTeamId, "C1");
  const policy = normalizeSlackChannelPolicy({ ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: true });
  assert.equal(policy.threadReplyMode, "auto");
  await db.insert(tables.slackChannelPolicy).values({ organizationId, slackTeamId, slackChannelId: "C1", ...policy });
  const defaults = { ...DEFAULT_SLACK_CHANNEL_POLICY, enabled: true, workspaceAllowExternal: true };
  assert.deepEqual(await resolve(), { ...defaults, enabled: false });
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = organizationId;
  assert.deepEqual(await resolve(), defaults);
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Test", appId: "A", botUserId: "UBOT", botTokenSealed: "unused",
    allowExternalChannels: false,
  });
  assert.deepEqual(await resolve(), { ...defaults, ...policy, workspaceAllowExternal: false });
  assert.deepEqual(await resolveSlackChannelPolicy(organizationId, slackTeamId, "C2"), { ...defaults, workspaceAllowExternal: false });
  t.mock.method(db.query.slackChannelPolicy, "findFirst", async () => { throw Error("offline"); });
  assert.deepEqual(await resolve(), { ...defaults, workspaceAllowExternal: false });
});

test("concurrent external turns cannot exceed the per-channel UTC cap", async () => {
  const orgId = randomUUID();
  const claim = () => consumeDailyExternalTurn(orgId, "T1", "C1", 3);
  const claims = await Promise.all(Array.from({ length: 12 }, claim));
  assert.deepEqual(claims.filter(c => c.allowed).map(c => c.used).sort(), [1, 2, 3]);
  assert.deepEqual(await claim(), { allowed: false, used: 3, limit: 3 });
  assert.deepEqual(await consumeDailyExternalTurn(orgId, "T1", "C2", 3), { allowed: true, used: 1, limit: 3 });
  assert.deepEqual(await consumeDailyExternalTurn(orgId, "T1", "C1", null), { allowed: true, used: 0, limit: null });
});
