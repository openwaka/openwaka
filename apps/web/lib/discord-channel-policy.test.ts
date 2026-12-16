import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { db, hasDatabaseError, tables } from "@waka/db";
import { dropTestOrgs, makeTestOrg } from "@waka/db/testing";

import { classifyDiscordChannelScope, discordOrigin, fetchDiscordGuild } from "./discord-api";
import {
  DEFAULT_DISCORD_CHANNEL_POLICY as defaults, discordChannelPatchSchema, normalizeDiscordChannelPolicy,
  resolveDiscordChannelPolicy,
} from "./discord-channel-policy";
import { DISCORD_BOT_PERMISSIONS, discordConfigured, readDiscordSettings } from "./discord-config";
import { DISCORD_CHANNEL_FLAG, evaluateBooleanFlag } from "./feature-flags";

const guildId = "100000000000000001";
const channelId = "100000000000000002";
const roleId = "100000000000000003";

test("Discord requires all four deployment settings and requests only the seven bot permissions", () => {
  const env = {
    ...process.env, DISCORD_CLIENT_ID: " test-client ", DISCORD_CLIENT_SECRET: " example ", DISCORD_APPLICATION_ID: "",
    DISCORD_PUBLIC_KEY: " public ", DISCORD_BOT_TOKEN: " bot ",
  };
  assert.deepEqual(readDiscordSettings(env), {
    clientId: "test-client", clientSecret: "example", publicKey: "public", botToken: "bot", applicationId: "test-client",
  });
  assert.equal(readDiscordSettings({ ...env, DISCORD_APPLICATION_ID: " app " })?.applicationId, "app");
  for (const key of ["DISCORD_CLIENT_ID", "DISCORD_CLIENT_SECRET", "DISCORD_PUBLIC_KEY", "DISCORD_BOT_TOKEN"]) {
    assert.equal(discordConfigured({ ...env, [key]: " " }), false);
  }
  assert.equal(DISCORD_BOT_PERMISSIONS, "309237763072");
});

test("Discord REST only permits local HTTP fakes outside production and rejects a mismatched guild", async t => {
  const env = { ...process.env, NODE_ENV: "test" as "test" | "production", WAKA_E2E_DISCORD_ORIGIN: "http://127.0.0.1:4000" };
  t.mock.property(process, "env", env);
  const guild = { id: guildId, name: "Guild" };
  const read = await fetchDiscordGuild(guildId, "fake", async (url, init) => {
    assert.equal(String(url), `http://127.0.0.1:4000/api/v10/guilds/${guildId}`);
    assert.equal(new Headers(init?.headers).get("Authorization"), "Bot fake");
    assert.equal(init?.redirect, "error");
    return Response.json(guild);
  });
  assert.deepEqual(read, guild);
  await assert.rejects(fetchDiscordGuild(guildId, "fake", async () => Response.json({ ...guild, id: roleId })), /mismatch/);
  for (const url of ["https://localhost", "http://bad@localhost", "http://example.test"]) {
    process.env.WAKA_E2E_DISCORD_ORIGIN = url;
    assert.throws(discordOrigin, /local http/);
  }
  env.NODE_ENV = "production";
  assert.equal(discordOrigin(), "https://discord.com");
});

test("only a valid @everyone VIEW_CHANNEL denial marks text or announcement channels internal", () => {
  const everyone = { id: guildId, type: 0, deny: "1024" };
  const classify = (overwrites: unknown, type = 0) =>
    classifyDiscordChannelScope({ type, permission_overwrites: overwrites }, guildId);
  assert.equal(classify([everyone]), "internal");
  assert.equal(classify([{ ...everyone, deny: "9007199254742016" }], 5), "internal");
  assert.equal(classify([everyone], 2), "external");
  for (const entries of [
    undefined, null, "broken", [], [null], [everyone, null], [{ ...everyone, type: 1 }], [{ ...everyone, id: roleId }],
    [{ ...everyone, deny: "0", allow: "1024" }], [{ ...everyone, deny: "2048" }],
    [everyone, { ...everyone, deny: "0" }], [{ ...everyone, allow: "invalid" }],
    [{ ...everyone, deny: "-1" }], [{ ...everyone, deny: "0x400" }], [{ ...everyone, deny: "unknown" }],
  ]) assert.equal(classify(entries), "external");
});

test("policies force internal auto delivery and external prompt replies without relaxing new posts", () => {
  assert.deepEqual(defaults, {
    channelScope: "external", allowExternalPrompt: false, allowedRoleIds: null, threadReplyMode: "preview", newPostsMode: "preview",
  });
  const prompts = { ...defaults, allowExternalPrompt: true, allowedRoleIds: [roleId] };
  assert.deepEqual(normalizeDiscordChannelPolicy(prompts), { ...prompts, threadReplyMode: "auto" });
  assert.deepEqual(normalizeDiscordChannelPolicy({ ...prompts, channelScope: "internal" }), {
    ...defaults, channelScope: "internal", threadReplyMode: "auto", newPostsMode: "auto",
  });
});

test("strict patches accept null or nonempty snowflake role lists and reject invalid fields", () => {
  const update = { ...defaults, channelId, allowExternalPrompt: true };
  const valid = (fields: object) => discordChannelPatchSchema.safeParse({ updates: [{ ...update, ...fields }] }).success;
  assert.ok(valid({ allowedRoleIds: [roleId] }));
  assert.ok(valid({ allowedRoleIds: null }));
  for (const fields of [
    { channelId: "123" }, { channelId: "1".repeat(21) }, { allowedRoleIds: [] }, { allowedRoleIds: [1] },
    { allowedRoleIds: ["@everyone"] }, { allowedRoleIds: ["1".repeat(16)] }, { channelScope: "public" },
    { newPostsMode: "send" }, { threadReplyMode: false }, { organizationId: "other" },
  ]) assert.equal(valid(fields), false);
  assert.equal(discordChannelPatchSchema.safeParse({ allowExternalChannels: "true" }).success, false);
  assert.equal(discordChannelPatchSchema.safeParse({ guildId }).success, false);
});

test("only an enabled matching installation can resolve internal defaults or override the detected scope", async t => {
  const organizationId = await makeTestOrg();
  const guildId = randomUUID();
  t.after(() => dropTestOrgs([organizationId]));
  t.mock.property(process, "env", { ...process.env, WAKA_FLAG_DISCORD_CHANNEL: "", FLAGS: "" });
  const resolve = () => resolveDiscordChannelPolicy(organizationId, guildId, channelId, "internal");
  const closed = { ...defaults, enabled: true, workspaceAllowExternal: false };
  assert.deepEqual(await resolve(), { ...closed, enabled: false });
  process.env.WAKA_FLAG_DISCORD_CHANNEL = organizationId;
  assert.equal(await evaluateBooleanFlag(DISCORD_CHANNEL_FLAG, false, { team: { id: organizationId } }), true);
  assert.deepEqual(await resolve(), closed);
  await db.insert(tables.discordConnection).values({ organizationId, guildId, guildName: "Guild" });
  assert.deepEqual(await resolve(), {
    ...closed, workspaceAllowExternal: true, channelScope: "internal", threadReplyMode: "auto", newPostsMode: "auto",
  });
  assert.deepEqual(await resolveDiscordChannelPolicy(organizationId, guildId, channelId), { ...closed, workspaceAllowExternal: true });
  const policy = { ...defaults, allowExternalPrompt: true, threadReplyMode: "auto", allowedRoleIds: [roleId] };
  await db.insert(tables.discordChannelPolicy).values({ organizationId, guildId, discordChannelId: channelId, ...policy });
  assert.deepEqual(await resolve(), { ...closed, ...policy, workspaceAllowExternal: true });
  assert.deepEqual(await resolveDiscordChannelPolicy(organizationId, "other", channelId, "internal"), closed);
  t.mock.method(db.query.discordChannelPolicy, "findFirst", async () => { throw Error("offline"); });
  assert.deepEqual(await resolve(), closed);
});

test("Postgres enforces all five Discord policy checks independently", async t => {
  const organizationId = await makeTestOrg();
  t.after(() => dropTestOrgs([organizationId]));
  for (const [key, bad] of Object.entries({
    scope: { channelScope: "public" }, reply_mode: { threadReplyMode: "invalid" },
    posts_mode: { newPostsMode: "invalid" }, external_auto: { allowExternalPrompt: true },
    internal_no_ext: { channelScope: "internal", allowExternalPrompt: true, threadReplyMode: "auto" },
  })) {
    await assert.rejects(async () => {
      await db.insert(tables.discordChannelPolicy).values({ organizationId, guildId, discordChannelId: channelId, ...bad });
    }, error => hasDatabaseError(error, "23514", `discord_channel_policy_${key}`));
  }
});
