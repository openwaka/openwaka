import assert from "node:assert/strict";
import { test } from "node:test";

import {
  applyPatchResponse, buildDraftPolicies, computePendingPatch, filterDiscordChannels, isPermissiveDelta,
  parseDiscordChannelsPatchResponse, parseDiscordChannelsResponse, policiesEqual,
  type DiscordChannelPolicy, type DiscordChannelsResponse, type DiscordPostMode,
} from "./discord-channels-view-model";

const channel = "100000000000000001";
const privateId = "100000000000000002";
const role = "100000000000000003";
const extra = "100000000000000004";
const external: DiscordChannelPolicy = {
  channelScope: "external", allowExternalPrompt: false, allowedRoleIds: null, threadReplyMode: "preview", newPostsMode: "preview",
};
const internal: DiscordChannelPolicy = { ...external, channelScope: "internal", threadReplyMode: "auto", newPostsMode: "auto" };
const restricted: DiscordChannelPolicy = { ...external, allowExternalPrompt: true, allowedRoleIds: [role], threadReplyMode: "auto" };
const initial: DiscordChannelsResponse = {
  guildId: "100000000000000005", guildName: "Example", allowExternalChannels: true,
  roles: [{ id: role, name: "Guest" }],
  channels: [
    { id: channel, name: "Public", detectedScope: "external", policy: external },
    { id: privateId, name: "Team", detectedScope: "internal", policy: internal },
  ],
};

test("channel and patch parsers reject malformed scopes, roles, ids and modes", () => {
  assert.deepEqual(parseDiscordChannelsResponse(initial), initial);
  for (const fields of [{ roles: {} }, { roles: [{ id: "bad", name: "Guest" }] }, { guildId: 123 }, { channels: [null] }]) {
    assert.equal(parseDiscordChannelsResponse({ ...initial, ...fields }), null);
  }
  for (const bad of [{ channelScope: "unknown" }, { allowedRoleIds: [] }, { newPostsMode: false }, { allowedRoleIds: ["bad"] }]) {
    const policy = { ...external, ...bad };
    assert.equal(parseDiscordChannelsResponse({ ...initial, channels: [{ ...initial.channels[0], policy }] }), null);
    assert.equal(parseDiscordChannelsPatchResponse({ allowExternalChannels: true, policies: { [channel]: policy } }), null);
  }
  for (const policies of [[], null, { bad: external }]) {
    assert.equal(parseDiscordChannelsPatchResponse({ allowExternalChannels: true, policies }), null);
  }
});

test("draft diffs ignore role order and forced modes but include internal channel overrides", () => {
  const drafts = buildDraftPolicies(initial.channels);
  drafts[privateId].newPostsMode = "preview";
  assert.deepEqual(computePendingPatch(initial, true, drafts), { changeCount: 0, payload: {} });
  drafts[privateId] = external;
  drafts[channel] = { ...restricted, threadReplyMode: "preview" };
  assert.deepEqual(computePendingPatch(initial, false, drafts), {
    changeCount: 3, payload: { allowExternalChannels: false, updates: [
      { channelId: channel, ...restricted }, { channelId: privateId, ...external },
    ] },
  });
  assert.ok(policiesEqual({ ...restricted, allowedRoleIds: [role, extra] }, { ...restricted, allowedRoleIds: [extra, role, role] }));
  assert.deepEqual(initial.channels[1].policy, internal);
});

test("role expansion, everyone, automatic posting and internal reclassification widen access", () => {
  const wider = { ...restricted, allowedRoleIds: [role, extra] };
  const everyone = { ...restricted, allowedRoleIds: null };
  assert.ok(isPermissiveDelta(external, restricted));
  assert.ok(isPermissiveDelta(restricted, wider));
  assert.ok(isPermissiveDelta(wider, everyone));
  assert.ok(!isPermissiveDelta(everyone, restricted));
  assert.ok(!isPermissiveDelta(wider, restricted));
  const modes: DiscordPostMode[] = ["auto", "preview"];
  for (const mode of modes) {
    assert.equal(isPermissiveDelta(external, { ...external, newPostsMode: mode }), mode === "auto");
    assert.equal(isPermissiveDelta(external, { ...external, threadReplyMode: mode }), mode === "auto");
  }
  assert.ok(isPermissiveDelta(external, internal));
});

test("saved policies change the effective filter while preserving detected scope and untouched rows", () => {
  const patch = parseDiscordChannelsPatchResponse({ allowExternalChannels: false, policies: { [privateId]: external } });
  assert.ok(patch);
  const updated = applyPatchResponse(initial, patch);
  assert.equal(updated.allowExternalChannels, false);
  assert.equal(updated.channels[1].detectedScope, "internal");
  assert.equal(updated.channels[0], initial.channels[0]);
  assert.deepEqual(filterDiscordChannels(updated.channels, " TEa ", "external"), [updated.channels[1]]);
  assert.deepEqual(filterDiscordChannels(updated.channels, "", "internal"), []);
  assert.deepEqual(filterDiscordChannels(updated.channels, "", "all"), updated.channels);
  assert.equal(computePendingPatch(updated, false, buildDraftPolicies(updated.channels)).changeCount, 0);
});
