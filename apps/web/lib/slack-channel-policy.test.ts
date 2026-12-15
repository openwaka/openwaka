import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, makeTestOrg } from "@waka/db/testing";
import {
  DEFAULT_SLACK_CHANNEL_POLICY, normalizeSlackChannelPolicy, resolveSlackChannelPolicy,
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
