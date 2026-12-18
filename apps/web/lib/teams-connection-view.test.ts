import assert from "node:assert/strict";
import { test } from "node:test";
import { parseTeamsBindCode, parseTeamsConnection } from "./teams-connection-view";

const status = {
  configured: true, connected: true, canManage: true, tenantName: "Sales", connectedAt: new Date().toISOString(),
  allowExternalChannels: false, allowTeamAccountsInChannels: true,
  openUrl: "https://teams.microsoft.com/l/chat/0/0?users=28:app-id",
  manifestUrl: "/api/orgs/my-org/channels/teams/manifest", storeInstallUrl: "https://teams.microsoft.com/l/app/app-id",
};

test("Teams card requires real flags and hides stale details and privileged links", () => {
  assert.deepEqual(parseTeamsConnection(status), status);
  assert.equal(parseTeamsConnection(null), null);
  assert.equal(parseTeamsConnection({ ...status, canManage: "true" }), null);
  assert.equal(parseTeamsConnection({ ...status, allowExternalChannels: null }), null);
  assert.deepEqual(parseTeamsConnection({ ...status, connected: false, canManage: false }), {
    ...status, connected: false, canManage: false, tenantName: null, connectedAt: null, openUrl: null, manifestUrl: null, storeInstallUrl: null,
  });
});

test("Teams links cannot redirect to unrelated sites or other app endpoints", () => {
  for (const url of ["//other.test", "/sign-out", "https://teams.microsoft.com.other.test/l/app/a", "javascript:void(0)", "/\\other.test"]) {
    const result = parseTeamsConnection({ ...status, openUrl: url, storeInstallUrl: url, manifestUrl: url })!;
    assert.equal(result.openUrl, null);
    assert.equal(result.storeInstallUrl, null);
    assert.equal(result.manifestUrl, null);
  }
});

test("Teams code requires four groups and a valid expiry", () => {
  const valid = { code: "TEAMS-ABCD-EFGH-JKLM-NPQR", expiresAt: new Date().toISOString() };
  assert.deepEqual(parseTeamsBindCode(valid), valid);
  assert.equal(parseTeamsBindCode({ ...valid, code: "TEAMS-ABCD" }), null);
  assert.equal(parseTeamsBindCode({ ...valid, expiresAt: "unknown" }), null);
});
