import assert from "node:assert/strict";
import { test } from "node:test";

import { withOrg } from "./org-link";
import { runPath } from "./run-link";

test("adds the team to a path, next to its query and before its anchor", () => {
  assert.equal(withOrg("/billing", "org-1"), "/billing?org=org-1");
  assert.equal(withOrg("/billing?tab=usage", "org-1"), "/billing?tab=usage&org=org-1");
  assert.equal(withOrg("/billing#billing-credits", "org-1"), "/billing?org=org-1#billing-credits");
  assert.equal(withOrg(runPath("task", "run"), "org-1"), "/reminders/task?tab=runs&run=run&org=org-1");
  assert.equal(withOrg("/goals/g1?org=org-1", "org-1"), "/goals/g1?org=org-1");
});
