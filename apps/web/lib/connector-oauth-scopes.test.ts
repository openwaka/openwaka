import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { initialOAuthScopes, maskedOAuthSecret, readOAuthScopeOptions, requiredOAuthScopes, toggleOAuthScope, validOAuthScopeSelection } from "./connector-oauth-scopes";

const recorded = JSON.parse(readFileSync(new URL("../../../packages/connector-client/src/oauth-scope-fixtures.json", import.meta.url), "utf8"));
const options = readOAuthScopeOptions({ oauthScopes: ["read:user", "user:email", "repo", "workflow", "delete_repo"], authorizationOptions: recorded.en });

describe("OAuth permission selection", () => {
  it("uses OOMOL defaults without selecting destructive scopes from the raw scope list", () => {
    assert.deepEqual(initialOAuthScopes(options), ["read:user", "repo"]);
    const chinese = readOAuthScopeOptions({ authorizationOptions: recorded.zh });
    assert.equal(chinese.find((option) => option.id === "repo")?.label, "仓库访问权限");
    assert.deepEqual(initialOAuthScopes(chinese), initialOAuthScopes(options));
  });

  it("preserves required scopes and adds/removes transitive dependent permissions", () => {
    assert.deepEqual(toggleOAuthScope(options, ["read:user"], "read:user", false), ["read:user"]);
    const workflow = toggleOAuthScope(options, ["read:user"], "workflow", true);
    assert.deepEqual(workflow, ["read:user", "workflow", "repo"]);
    assert.equal(validOAuthScopeSelection(options, workflow), true);
    assert.deepEqual(toggleOAuthScope(options, workflow, "repo", false), ["read:user"]);
    assert.equal(validOAuthScopeSelection(options, ["workflow", "repo"]), false);
    assert.equal(validOAuthScopeSelection(options, ["read:user", "workflow"]), false);
    assert.equal(validOAuthScopeSelection(options, []), false);
  });

  it("does not treat raw scopes or malformed options as selectable permissions", () => {
    const raw = readOAuthScopeOptions({ oauthScopes: ["identity", "read", "identity", "bad scope", null] });
    assert.deepEqual(raw, []);
    assert.deepEqual(initialOAuthScopes(raw), []);
    assert.equal(validOAuthScopeSelection(raw, []), true);
    assert.equal(validOAuthScopeSelection(raw, ["identity"]), false);
    for (const authorizationOptions of [undefined, [], [null, { id: "bad scope" }]]) {
      assert.deepEqual(readOAuthScopeOptions({ oauthScopes: ["identity"], authorizationOptions }), []);
    }
  });

  it("rejects undeclared scopes and never merges raw scope entries into explicit options", () => {
    const declared = readOAuthScopeOptions({ oauthScopes: ["read:user", "read:org"], authorizationOptions: recorded.en });
    assert.equal(declared.some((option) => option.id === "read:org"), false);
    assert.equal(validOAuthScopeSelection(declared, ["read:user", "read:org"]), false);
    assert.equal(validOAuthScopeSelection(declared, ["read:user"]), true);
  });

  it("offers the ordinary scopes, selected, when a provider declares only extras", () => {
    const ordinary = ["User.Read", "offline_access", "Files.ReadWrite", "Sites.Read.All", "Sites.ReadWrite.All"];
    const sharepoint = readOAuthScopeOptions({ oauthScopes: ordinary, authorizationOptions: [
      { id: "Files.Read", label: "Read files", risk: "standard", required: false, defaultSelected: false },
      { id: "Sites.Manage.All", label: "Create lists", risk: "sensitive", required: false, defaultSelected: false },
    ] });
    assert.deepEqual(sharepoint.map((option) => option.id), [...ordinary, "Files.Read", "Sites.Manage.All"]);
    assert.deepEqual(initialOAuthScopes(sharepoint), ordinary);
    assert.equal(validOAuthScopeSelection(sharepoint, toggleOAuthScope(sharepoint, ordinary, "Sites.Manage.All", true)), true);
    assert.equal(validOAuthScopeSelection(sharepoint, ["User.Read", "offline_access", "Files.Read", "Sites.Read.All"]), true, "an app without write access");
    assert.equal(validOAuthScopeSelection(sharepoint, [...ordinary, "Sites.FullControl.All"]), false);
  });

  it("does not synthesize selectable options for undeclared dependencies", () => {
    const incomplete = readOAuthScopeOptions({ authorizationOptions: [{ id: "workflow", requires: ["repo"] }] });
    assert.deepEqual(incomplete.map((option) => option.id), ["workflow"]);
    assert.equal(validOAuthScopeSelection(incomplete, ["workflow"]), false);
    assert.equal(validOAuthScopeSelection(incomplete, ["workflow", "repo"]), false);
  });

  it("handles dependency cycles and protects dependencies of required options", () => {
    const cyclic = readOAuthScopeOptions({ authorizationOptions: [
      { id: "identity", required: true, requires: ["profile"] },
      { id: "profile", requires: ["identity"] },
    ] });
    assert.deepEqual(requiredOAuthScopes(cyclic), ["identity", "profile"]);
    assert.deepEqual(toggleOAuthScope(cyclic, initialOAuthScopes(cyclic), "profile", false), ["identity", "profile"]);
  });
});

describe("masked OAuth client secrets", () => {
  it("refuses a secret copied in its masked form from a provider console", () => {
    for (const value of ["****************", "••••••••", "·····", " * * * * ", "abcd****wxyz", "fixture-••••1234"]) assert.equal(maskedOAuthSecret(value), true, value);
    for (const value of ["fixture-client-secret", "Ab3*xY9", "a*b*c*d", "secret_with-dots.and~tildes"]) assert.equal(maskedOAuthSecret(value), false, value);
  });
});
