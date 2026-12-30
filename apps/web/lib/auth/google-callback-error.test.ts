import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { callbackProvider, mapGoogleCallbackError } from "./google-callback-error";
import { microsoftCancelled } from "./microsoft-cancelled";

describe("mapGoogleCallbackError", () => {
  it("maps an unlinked account to the email-code sign-in copy", () => {
    assert.equal(mapGoogleCallbackError("account_not_linked"), "loginErrorAccountNotLinked");
    assert.equal(mapGoogleCallbackError("account not linked"), "loginErrorAccountNotLinked");
  });

  it("maps other Google callback codes to the generic message and never returns the raw code", () => {
    for (const code of ["unable_to_link_account", "invalid_code", "email_not_verified"]) {
      const mapped = mapGoogleCallbackError(code);
      assert.equal(mapped, "loginErrorGoogle");
      assert.notEqual(mapped, code);
    }
  });

  it("returns nothing when the callback has no error", () => {
    assert.equal(mapGoogleCallbackError(null), null);
    assert.equal(mapGoogleCallbackError(undefined), null);
    assert.equal(mapGoogleCallbackError(""), null);
  });
});

describe("AIsa callback errors", () => {
  it("shares the not-linked copy and uses the AIsa message otherwise", () => {
    assert.equal(mapGoogleCallbackError("account_not_linked", "aisa"), "loginErrorAccountNotLinked");
    assert.equal(mapGoogleCallbackError("invalid_code", "aisa"), "loginErrorAisa");
    assert.equal(mapGoogleCallbackError(null, "aisa"), null);
  });

  it("reads the provider from the via query and defaults to Google", () => {
    assert.equal(callbackProvider("aisa"), "aisa");
    assert.equal(callbackProvider(null), "google");
    assert.equal(callbackProvider("other"), "google");
  });
});

describe("Slack callback errors", () => {
  it("shares the not-linked copy and uses the Slack message otherwise", () => {
    assert.equal(callbackProvider("slack"), "slack");
    assert.equal(mapGoogleCallbackError("account_not_linked", "slack"), "loginErrorAccountNotLinked");
    for (const code of ["access_denied", "invalid_code", "email_not_found"]) {
      assert.equal(mapGoogleCallbackError(code, "slack"), "loginErrorSlack");
    }
    assert.equal(mapGoogleCallbackError(null, "slack"), null);
  });
});

describe("Microsoft callback errors", () => {
  it("shares the not-linked copy and uses the Microsoft Teams message otherwise", () => {
    assert.equal(callbackProvider("microsoft"), "microsoft");
    assert.equal(mapGoogleCallbackError("account_not_linked", "microsoft"), "loginErrorAccountNotLinked");
    for (const code of ["access_denied", "invalid_code", "unable_to_get_user_info"]) {
      assert.equal(mapGoogleCallbackError(code, "microsoft"), "loginErrorTeams");
    }
  });
});

describe("Apple callback errors", () => {
  it("shares the not-linked copy and uses the Apple message otherwise", () => {
    assert.equal(callbackProvider("apple"), "apple");
    assert.equal(mapGoogleCallbackError("account_not_linked", "apple"), "loginErrorAccountNotLinked");
    for (const code of ["user_cancelled_authorize", "email_not_found"]) assert.equal(mapGoogleCallbackError(code, "apple"), "loginErrorApple");
  });
});

describe("Cancelling at Microsoft", () => {
  it("recognizes a declined sign-in or consent page", () => {
    assert.equal(microsoftCancelled("access_denied", null), true);
    assert.equal(microsoftCancelled("consent_required", "AADSTS65004: User declined to consent to access the app."), true);
  });

  it("still reports missing consent and every other failure", () => {
    assert.equal(microsoftCancelled("consent_required", "AADSTS65001: The user or administrator has not consented to use the application."), false);
    assert.equal(microsoftCancelled("consent_required", null), false);
    assert.equal(microsoftCancelled("account_already_linked_to_different_user", null), false);
    assert.equal(microsoftCancelled(null, null), false);
  });
});
