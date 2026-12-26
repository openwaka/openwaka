import assert from "node:assert/strict";
import { test } from "node:test";

import { chatPath, listOfPage, withOrg } from "./org-link";
import { runPath } from "./run-link";

test("adds the team to a path, next to its query and before its anchor", () => {
  assert.equal(withOrg("/billing", "org-1"), "/billing?org=org-1");
  assert.equal(withOrg("/billing?tab=usage", "org-1"), "/billing?tab=usage&org=org-1");
  assert.equal(withOrg("/billing#billing-credits", "org-1"), "/billing?org=org-1#billing-credits");
  assert.equal(withOrg(runPath("task", "run"), "org-1"), "/reminders/task?tab=runs&run=run&org=org-1");
  assert.equal(withOrg("/goals/g1?org=org-1", "org-1"), "/goals/g1?org=org-1");
});

test("a link in a chat reply names the team, except in web chat, which has it open", () => {
  assert.equal(chatPath("/connector/gmail", "org-1", "waka-slack"), "/connector/gmail?org=org-1");
  assert.equal(chatPath("/connector/gmail", "org-1"), "/connector/gmail?org=org-1");
  assert.equal(chatPath("/connector/gmail", "org-1", "waka-web"), "/connector/gmail");
});

test("a page about one thing has a list to open in another team", () => {
  assert.deepEqual(["/reminders/task-1", "/goals/goal-1", "/skills/weekly", "/connector/github/account-1", "/connector/mcp/server-1", "/connector/api/api-1", "/connector/social/account-1", "/connector/ads/account-1"].map(listOfPage),
    ["/reminders", "/goals", "/skills", "/connector/github", "/connector", "/connector", "/connector", "/connector"]);
  for (const page of ["/chat", "/reminders", "/goals", "/goals/new", "/skills", "/connector", "/connector/github", "/channels/slack", "/billing"]) {
    assert.equal(listOfPage(page), null, page);
  }
});
