import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { slackLoginEnabled } from "./slack";

describe("slackLoginEnabled", () => {
  it("is on only when both credentials are set", () => {
    assert.equal(slackLoginEnabled({ SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "secret" }), true);
    assert.equal(slackLoginEnabled({ SLACK_CLIENT_ID: " client ", SLACK_CLIENT_SECRET: " secret " }), true);
  });

  it("is off when either credential is missing or blank", () => {
    assert.equal(slackLoginEnabled({}), false);
    assert.equal(slackLoginEnabled({ SLACK_CLIENT_ID: "client" }), false);
    assert.equal(slackLoginEnabled({ SLACK_CLIENT_SECRET: "secret" }), false);
    assert.equal(slackLoginEnabled({ SLACK_CLIENT_ID: "  ", SLACK_CLIENT_SECRET: "secret" }), false);
    assert.equal(slackLoginEnabled({ SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "" }), false);
  });
});
