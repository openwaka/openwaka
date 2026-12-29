import { captureProductEvents } from "./analytics/capture-fixture";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, makeTestOrg } from "@waka/db/testing";
import {
  DEFAULT_SLACK_CHANNEL_POLICY, normalizeSlackChannelPolicy, repliesWithoutMention, resolveSlackChannelPolicy, saveSlackChannelPolicies,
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
  const defaults = { ...DEFAULT_SLACK_CHANNEL_POLICY, replyWithoutMention: false, enabled: true, workspaceAllowExternal: true };
  assert.deepEqual(await resolve(), { ...defaults, enabled: false });
  process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = organizationId;
  assert.deepEqual(await resolve(), defaults);
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Test", appId: "A", botUserId: "UBOT", botTokenSealed: "unused",
    allowExternalChannels: false,
  });
  assert.deepEqual(await resolve(), { ...defaults, ...policy, replyWithoutMention: false, workspaceAllowExternal: false });
  assert.deepEqual(await resolveSlackChannelPolicy(organizationId, slackTeamId, "C2"), { ...defaults, workspaceAllowExternal: false });
  t.mock.method(db.query.slackChannelPolicy, "findFirst", async () => { throw Error("offline"); });
  assert.deepEqual(await resolve(), { ...defaults, workspaceAllowExternal: false });
});

test("saving part of a channel policy keeps the other saved fields and checks the workspace", async t => {
  const organizationId = await makeTestOrg();
  const slackTeamId = "T" + randomUUID();
  t.after(() => dropTestOrgs([organizationId]));
  assert.equal(await saveSlackChannelPolicies(organizationId, null, { updates: [{ channelId: "C1", newPostsMode: "auto" }] }), null);
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Test", appId: "A", botUserId: "UBOT", botTokenSealed: "unused",
  });
  assert.equal(await saveSlackChannelPolicies(organizationId, null, { slackTeamId: "TOTHER", updates: [{ channelId: "C1", newPostsMode: "auto" }] }), null);
  assert.equal(await db.query.slackChannelPolicy.findFirst({ where: { organizationId } }), undefined);
  const events = captureProductEvents(t);
  const first = await saveSlackChannelPolicies(organizationId, null, { slackTeamId, updates: [{ channelId: "C1", newPostsMode: "auto" }] });
  // When external prompting is off, replies and new posts share one posting mode.
  assert.deepEqual(first?.policies.C1, { ...DEFAULT_SLACK_CHANNEL_POLICY, threadReplyMode: "auto", newPostsMode: "auto" });
  await saveSlackChannelPolicies(organizationId, null, { updates: [{ channelId: "C1", allowExternalPrompt: true }] });
  const second = await saveSlackChannelPolicies(organizationId, null, { updates: [{ channelId: "C1", threadReplyMode: "preview" }] });
  // Letting outside people ask Waka always posts its thread replies directly.
  assert.deepEqual(second?.policies.C1, { ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: true, threadReplyMode: "auto", newPostsMode: "auto" });
  // Mismatched legacy rows with external prompting off normalize conservatively to preview.
  assert.deepEqual(
    normalizeSlackChannelPolicy({ ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: false, threadReplyMode: "auto", newPostsMode: "preview" }),
    { ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview" },
  );
  assert.deepEqual(
    normalizeSlackChannelPolicy({ ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "auto" }),
    { ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview" },
  );
  // Turning off external prompting while newPostsMode is preview returns both modes to preview.
  await saveSlackChannelPolicies(organizationId, null, { updates: [{ channelId: "C1", newPostsMode: "preview" }] });
  const closed = await saveSlackChannelPolicies(organizationId, null, { updates: [{ channelId: "C1", allowExternalPrompt: false }] });
  assert.deepEqual(closed?.policies.C1, { ...DEFAULT_SLACK_CHANNEL_POLICY, allowExternalPrompt: false, threadReplyMode: "preview", newPostsMode: "preview" });
  assert.equal((await events.next()).event, "waka_channel_policy_changed");
  const changed = await events.next();
  assert.deepEqual([changed.properties.thread_reply, changed.properties.external_prompt], ["auto", true]);
  assert.equal((await events.next()).event, "waka_channel_policy_changed");
  assert.equal((await events.next()).event, "waka_channel_policy_changed");
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS: "off" });
  for (const replyWithoutMention of [true, true, false]) {
    await saveSlackChannelPolicies(organizationId, null, { updates: [{ channelId: "C1", replyWithoutMention }] });
    assert.deepEqual(await resolveSlackChannelPolicy(organizationId, slackTeamId, "C1"), {
      ...DEFAULT_SLACK_CHANNEL_POLICY, enabled: false, workspaceAllowExternal: true, replyWithoutMention,
    });
  }
  for (const enabled of [true, false]) {
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.policy_kind, event.properties.enabled],
      ["waka_channel_policy_changed", "reply_without_mention", enabled]);
  }
  await events.none();
  const upgraded = normalizeSlackChannelPolicy({ ...DEFAULT_SLACK_CHANNEL_POLICY, defaultModel: "anthropic/claude-opus-5.5" });
  assert.equal(upgraded.defaultModel, "anthropic/claude-opus-5.6");
});

test("a channel follows the switch for all internal channels unless it has its own setting", async t => {
  const organizationId = await makeTestOrg();
  const slackTeamId = "T" + randomUUID();
  t.after(() => dropTestOrgs([organizationId]));
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Test", appId: "A", botUserId: "UBOT", botTokenSealed: "unused",
  });
  t.mock.property(process, "env", { ...process.env });
  const events = captureProductEvents(t);
  const save = (change: Parameters<typeof saveSlackChannelPolicies>[2]) => saveSlackChannelPolicies(organizationId, null, change);
  const stored = async (slackChannelId: string) =>
    (await db.query.slackChannelPolicy.findFirst({ where: { organizationId, slackChannelId } }))?.replyWithoutMention;
  const replies = async (channelId: string) => {
    const connection = await db.query.slackConnection.findFirst({ where: { organizationId } });
    const applies = await repliesWithoutMention(connection!, channelId);
    // The external-permissions flag must not change the answer.
    for (const flag of ["off", organizationId]) {
      process.env.WAKA_FLAG_SLACK_EXTERNAL_PERMISSIONS = flag;
      assert.equal((await resolveSlackChannelPolicy(organizationId, slackTeamId, channelId)).replyWithoutMention, applies);
    }
    return applies;
  };
  const change = async (kind: string, enabled: boolean) => {
    const event = await events.next();
    assert.deepEqual([event.event, event.properties.policy_kind, event.properties.enabled], ["waka_channel_policy_changed", kind, enabled]);
  };

  assert.equal(await replies("CNEW"), false, "off by default");
  await save({ updates: [{ channelId: "CON", replyWithoutMention: true }, { channelId: "CPLAIN", replyWithoutMention: false }] });
  assert.deepEqual([await stored("CON"), await stored("CPLAIN")], [true, null]);
  assert.deepEqual([await replies("CON"), await replies("CPLAIN")], [true, false], "an exception replies with the switch off");
  await change("reply_without_mention", true);

  assert.equal((await save({ replyWithoutMention: true }))?.replyWithoutMention, true);
  await change("workspace_reply_without_mention", true);
  await save({ replyWithoutMention: true });
  assert.deepEqual([await replies("CNEW"), await replies("CPLAIN")], [true, true], "a channel without a row or a value follows the switch");
  assert.equal((await save({ updates: [{ channelId: "COFF", replyWithoutMention: false }] }))?.policies.COFF.replyWithoutMention, false);
  await change("reply_without_mention", false);
  assert.equal(await replies("COFF"), false, "an exception stays silent with the switch on");
  await save({ updates: [{ channelId: "COFF", defaultModel: null, newPostsMode: "preview" }] });
  assert.equal(await stored("COFF"), false, "other settings keep the exception");

  await save({ updates: [{ channelId: "CON", replyWithoutMention: true }] });
  assert.equal(await stored("CON"), null, "a value equal to the switch follows it");
  await save({ replyWithoutMention: false, updates: [{ channelId: "COFF", replyWithoutMention: false }, { channelId: "CPLAIN", replyWithoutMention: true }] });
  assert.deepEqual([await stored("COFF"), await stored("CPLAIN"), await replies("CON")], [null, true, false], "compared with the new switch");
  await change("workspace_reply_without_mention", false);
  await change("reply_without_mention", true);
  await events.none();
});
