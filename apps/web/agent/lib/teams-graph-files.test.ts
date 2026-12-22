import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { graphThrottled } from "./teams-graph-auth";
import { sharedWithOrganization, teamsShareLinks } from "./teams-graph-files";

test("Only the exact organization sharing link with download rights permits a room attachment", () => {
  const url = "https://tenant.sharepoint.com/:t:/s/team/abc";
  const link = { scope: "organization", type: "view", webUrl: url };
  const check = (changes: object) => sharedWithOrganization({ roles: ["read"], link, ...changes }, url);
  assert.ok(check({}));
  assert.equal(check({ link: { scope: "organization", type: "view" } }), false);
  assert.equal(check({ link: { scope: "existingAccess", type: "view" } }), false);
  assert.equal(sharedWithOrganization({ value: [{ roles: ["read"], link }] }, url), false);
  assert.ok(check({ roles: ["write"], link: { ...link, type: "edit" } }));
  for (const changes of [
    { link: { ...link, webUrl: url + "2" } }, { link: { ...link, preventsDownload: true } },
    { link: { ...link, scope: "anonymous" } }, { link: { ...link, scope: "users" } },
    { link: { ...link, type: "blocksDownload" } }, { roles: [] }, { hasPassword: true },
    { expirationDateTime: "invalid" }, { expirationDateTime: new Date(0).toISOString() },
  ]) assert.equal(check(changes), false);
});

test("Graph Retry-After only pauses the affected tenant and expires", t => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const tenant = randomUUID();
  assert.ok(graphThrottled(tenant, new Response(null, { status: 429, headers: { "retry-after": "30" } })));
  assert.equal(graphThrottled(randomUUID()), false);
  t.mock.timers.tick(29999);
  assert.ok(graphThrottled(tenant));
  t.mock.timers.tick(1);
  assert.equal(graphThrottled(tenant), false);
});

test("Explicit Teams file links require a standalone SharePoint sharing URL", () => {
  const url = "https://tenant.sharepoint.com/:t:/s/team/abc?e=def";
  assert.deepEqual(teamsShareLinks("read " + url + " " + url), [{ contentType: "reference", contentUrl: url }]);
  for (const text of ["https://tenant.sharepoint.com/sites/a", "https://tenant.sharepoint.com.example/:t:/a", "x" + url,
    url + "#frag", "https://example.com/?url=" + url]) assert.deepEqual(teamsShareLinks(text), []);
});
