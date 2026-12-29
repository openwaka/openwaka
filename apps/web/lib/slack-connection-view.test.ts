import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DICTIONARY } from "@/lib/i18n";
import { parseSlackConnection, slackLoginNotice, slackResultNotice } from "@/lib/slack-connection-view";

const install = "/api/orgs/org_1/channels/slack/install";
const open = "https://slack.com/app_redirect?app=A0CP76MTHLH&team=T0AN0BWKK09";

describe("parseSlackConnection", () => {
  it("reads a connected team", () => {
    assert.deepEqual(parseSlackConnection({
      configured: true, connected: true, workspaceName: "Acme", connectedAt: "2026-12-01T10:00:00.000Z", canManage: false, installUrl: null, openUrl: open,
    }), {
      configured: true,
      connected: true,
      workspaceName: "Acme",
      connectedAt: "2026-12-01T10:00:00.000Z",
      createdBy: null,
      canManage: false,
      installUrl: null,
      openUrl: open,
      externalPermissionsEnabled: false,
      allowExternalChannels: true,
      defaultAllowExternalPrompt: false,
      allowTeamAccountsInChannels: true,
      replyWithoutMention: true,
    });
  });

  it("reads optional external permission flags and falls back to safe defaults", () => {
    const base = {
      configured: true, connected: true, workspaceName: "Acme", connectedAt: "2026-12-01T10:00:00.000Z", canManage: true, installUrl: null, openUrl: open,
    };
    assert.equal(parseSlackConnection({ ...base, allowTeamAccountsInChannels: false })?.allowTeamAccountsInChannels, false);
    const enabled = parseSlackConnection({ ...base, externalPermissionsEnabled: true, allowExternalChannels: false, defaultAllowExternalPrompt: true });
    assert.equal(enabled?.externalPermissionsEnabled, true);
    assert.equal(enabled?.allowExternalChannels, false);
    assert.equal(enabled?.defaultAllowExternalPrompt, true);
    assert.equal(parseSlackConnection({ ...base, replyWithoutMention: false })?.replyWithoutMention, false);

    const invalid = parseSlackConnection({ ...base, externalPermissionsEnabled: "yes", allowExternalChannels: 0, defaultAllowExternalPrompt: "yes" });
    assert.equal(invalid?.externalPermissionsEnabled, false);
    assert.equal(invalid?.allowExternalChannels, true);
    assert.equal(invalid?.defaultAllowExternalPrompt, false);
  });

  it("keeps a valid Slack app_redirect openUrl and drops anything else", () => {
    const base = { configured: true, connected: true, workspaceName: "Acme", connectedAt: "2026-12-01T10:00:00.000Z", canManage: false, installUrl: null };
    assert.equal(parseSlackConnection({ ...base, openUrl: open })?.openUrl, open);
    for (const openUrl of [
      "https://slack.com/app_redirect?app=A1",
      "https://slack.com/app_redirect?team=T1",
      "https://evil.example/app_redirect?app=A1&team=T1",
      "javascript:alert(1)",
      "https://slack.com/app_redirect?app=A1/bad&team=T1",
      42,
    ]) {
      assert.equal(parseSlackConnection({ ...base, openUrl })?.openUrl, null, String(openUrl));
    }
  });

  it("keeps an admin's same-origin install path and drops anything else", () => {
    const base = { configured: true, connected: false, workspaceName: null, connectedAt: null, canManage: true };
    assert.equal(parseSlackConnection({ ...base, installUrl: install })?.installUrl, install);
    for (const installUrl of ["https://slack.com/oauth/v2/authorize", "//evil.example/install", "/\\evil.example", "javascript:alert(1)", 3]) {
      assert.equal(parseSlackConnection({ ...base, installUrl })?.installUrl, null, String(installUrl));
    }
  });

  it("reads a deployment without a Slack app", () => {
    const view = parseSlackConnection({ configured: false, connected: false, workspaceName: null, connectedAt: null, canManage: true, installUrl: null });
    assert.equal(view?.configured, false);
    assert.equal(view?.installUrl, null);
  });

  it("ignores a workspace on a disconnected team", () => {
    const view = parseSlackConnection({
      configured: true, connected: false, workspaceName: "Old", connectedAt: "2026-01-01", canManage: true, installUrl: install, openUrl: open,
    });
    assert.equal(view?.workspaceName, null);
    assert.equal(view?.connectedAt, null);
    assert.equal(view?.openUrl, null);
  });

  it("rejects bodies that are not the connection shape", () => {
    assert.equal(parseSlackConnection(null), null);
    assert.equal(parseSlackConnection({ error: "forbidden" }), null);
    assert.equal(parseSlackConnection({ connected: "yes", canManage: true, configured: true }), null);
    // The old shape, without `configured`.
    assert.equal(parseSlackConnection({ connected: false, canManage: true, workspaceName: null, connectedAt: null, createAppUrl: null }), null);
  });
});

describe("slackResultNotice", () => {
  it("names each result the Slack callback sends back, in every language", () => {
    const results = ["connected", "denied", "invalid_state", "forbidden", "workspace_taken", "wrong_workspace", "exchange_failed", "not_configured",
      "email_required", "sign_in_required", "team_limit"];
    const keys = new Set<string>();
    for (const result of results) {
      const notice = slackResultNotice(result);
      assert.ok(notice, result);
      assert.equal(notice.ok, result === "connected", result);
      keys.add(notice.key);
      for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
        assert.ok((DICTIONARY[locale] as Record<string, string>)[notice.key], `${locale} ${notice.key}`);
      }
    }
    assert.equal(keys.size, results.length, "each result has its own copy");
  });

  it("drops a missing or unknown result", () => {
    assert.equal(slackResultNotice(null), null);
    assert.equal(slackResultNotice(""), null);
    assert.equal(slackResultNotice("toString"), null);
    assert.equal(slackResultNotice("something_else"), null);
  });
});

describe("slackLoginNotice", () => {
  it("explains every failed install on the sign-in page and never shows a raw code", () => {
    for (const result of ["denied", "invalid_state", "workspace_taken", "exchange_failed", "not_configured", "email_required", "sign_in_required", "team_limit"]) {
      const key = slackLoginNotice(result);
      assert.ok(key, result);
      for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
        const copy: string | undefined = (DICTIONARY[locale] as Record<string, string>)[key];
        assert.ok(copy, `${locale} ${key}`);
        assert.ok(!copy.includes(result), `${locale} ${key}`);
      }
    }
    assert.notEqual(slackLoginNotice("workspace_taken"), slackResultNotice("workspace_taken")?.key);
  });

  it("shows nothing for success, a missing or an unknown result", () => {
    for (const result of ["connected", null, undefined, "", "toString", "<script>"]) assert.equal(slackLoginNotice(result), null);
  });
});
