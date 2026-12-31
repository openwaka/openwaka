import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { ACCOUNT_NAME_MAX, suggestAccountName } from "./connector-account-name";

describe("suggested connector account name", () => {
  it("names a private account after the person and the service", () => {
    assert.equal(suggestAccountName({ scope: "personal", userName: " nancy ", service: "Gmail" }), "nancy's Gmail");
  });

  it("falls back to the email prefix, then to the service alone", () => {
    assert.equal(suggestAccountName({ scope: "personal", userName: "  ", email: "nancy@example.com", service: "Gmail" }), "nancy's Gmail");
    assert.equal(suggestAccountName({ scope: "personal", service: "Gmail" }), "Gmail");
  });

  it("names a team account in English", () => {
    assert.equal(suggestAccountName({ scope: "team", userName: "nancy", service: "Gmail" }), "Team Gmail");
  });

  it("cuts a long name to the limit by characters", () => {
    const name = suggestAccountName({ scope: "personal", userName: "好".repeat(60), service: "Gmail" });
    assert.equal(Array.from(name).length, ACCOUNT_NAME_MAX);
  });

  it("skips names the service already shows", () => {
    const taken = ["nancy's Gmail", "nancy's Gmail 2"];
    assert.equal(suggestAccountName({ scope: "personal", userName: "nancy", service: "Gmail", taken }), "nancy's Gmail 3");
  });
});
