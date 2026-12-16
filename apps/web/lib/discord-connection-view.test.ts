import assert from "node:assert/strict";
import { test } from "node:test";

import { discordResultNotice, parseDiscordConnection } from "./discord-connection-view";

const guildId = "100000000000000001";
const status = {
  configured: true, enabled: true, connected: true, canManage: true, memberLinked: true,
  guildId, guildName: "Example", connectedAt: "2026-01-01T00:00:00Z", memberDiscordUsername: "example",
  openUrl: `https://discord.com/channels/${guildId}`,
  installUrl: "/api/orgs/org_1/channels/discord/install", linkUrl: "/api/orgs/org_1/channels/discord/link",
};

test("Discord server and personal status are independent", () => {
  assert.deepEqual(parseDiscordConnection(status), status);
  assert.deepEqual(parseDiscordConnection({ ...status, connected: false }), {
    ...status, connected: false, guildId: null, guildName: null, connectedAt: null, openUrl: null,
  });
  assert.deepEqual(parseDiscordConnection({ ...status, memberLinked: false, canManage: false }), {
    ...status, memberLinked: false, canManage: false, memberDiscordUsername: null, installUrl: null,
  });
  for (const key of ["configured", "enabled", "connected", "canManage", "memberLinked"]) {
    assert.equal(parseDiscordConnection({ ...status, [key]: "true" }), null);
  }
});

test("Discord links are limited to enabled local routes and the connected guild", () => {
  for (const url of ["//example.test", "/\\example.test", "javascript:alert(1)", "https://discord.com/channels/100000000000000002", 42]) {
    const view = parseDiscordConnection({ ...status, openUrl: url, installUrl: url, linkUrl: url });
    assert.deepEqual([view?.openUrl, view?.installUrl, view?.linkUrl], [null, null, null]);
  }
  for (const fields of [{ enabled: false }, { configured: false }]) {
    const view = parseDiscordConnection({ ...status, ...fields });
    assert.deepEqual([view?.installUrl, view?.linkUrl], [null, null]);
  }
});

test("Discord OAuth notices distinguish success, conflicts and unknown results", () => {
  for (const code of ["connected", "linked"]) assert.ok(discordResultNotice(code)?.ok);
  for (const code of ["denied", "invalid_state", "forbidden", "exchange_failed", "not_configured", "guild_taken", "user_taken"]) {
    assert.equal(discordResultNotice(code)?.ok, false);
  }
  for (const code of ["__proto__", "other", undefined, null]) assert.equal(discordResultNotice(code), null);
});
