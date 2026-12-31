import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { connectApiErrorKey } from "../app/(app)/connect-api/[token]/connect-api";

describe("connectApiErrorKey", () => {
  it("shows the admin-disabled personal custom tools notice only for member_custom_tools_disabled", () => {
    assert.equal(connectApiErrorKey(403, "member_custom_tools_disabled"), "mcpErrorPersonalDisabled");
    assert.equal(connectApiErrorKey(403, "forbidden_role"), "apiForbidden");
    assert.equal(connectApiErrorKey(403, null), "apiForbidden");
    assert.equal(connectApiErrorKey(410, "expired"), "apiExpired");
    assert.equal(connectApiErrorKey(500, "unexpected"), "connectorLoadError");
  });
});
