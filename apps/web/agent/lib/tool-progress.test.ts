import assert from "node:assert/strict";
import { test } from "node:test";

import { progressLabels, rememberCatalogAction, toolProgress } from "./tool-progress";

test("only safe, single-line copy reaches progress, in all four locales", () => {
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    for (const label of Object.values(progressLabels)) assert.match(label[locale], /^[^\r\n]{1,50}$/u);
    const tool = (name: string, input?: Parameters<typeof toolProgress>[1]) =>
      toolProgress({ kind: "tool", name, label: "SECRET" }, input, locale);
    assert.equal(tool("publish_site"), progressLabels.site[locale]);
    assert.equal(tool("aisa_run", { calls: [{ tool: "createImageGeneration", arguments: { prompt: "SECRET" } }] }), progressLabels.image[locale]);
    assert.equal(tool("integration_execute", { actionId: "SECRET.get" }), progressLabels.connector[locale]);
    assert.equal(tool("mcp_private"), progressLabels.connector[locale]);
    assert.equal(tool("private_internal_id"), progressLabels.working[locale]);
  }
});

const execute = (actionId: string, locale: "en" | "zh" | "pt-BR" | "de" = "en") =>
  toolProgress({ kind: "tool", name: "integration_execute", label: "SECRET" },
    { actionId, account: "SECRET", input: { operationType: "read", query: "SECRET" } }, locale);

test("only a catalog read gets a checking verb, in all four locales", () => {
  rememberCatalogAction({ service: "notion", actionId: "notion.search_pages", operationType: "read" });
  rememberCatalogAction({ service: "notion", actionId: "notion.update_page", operationType: "destructive" });
  for (const [locale, read, use] of [
    ["en", "Checking Notion…", "Using Notion…"],
    ["zh", "正在查 Notion…", "正在使用 Notion…"],
    ["pt-BR", "Consultando Notion…", "Usando Notion…"],
    ["de", "Prüft Notion…", "Nutzt Notion…"],
  ] as const) {
    assert.equal(execute("notion.search_pages", locale), read);
    assert.equal(execute("notion.update_page", locale), use);
    assert.equal(execute("notion.get_unknown", locale), use);
  }
});

test("a cold catalog still uses local public names but never guesses read from an ID", () => {
  assert.equal(execute("notion.get_page"), "Using Notion…");
  assert.equal(execute("googledrive.permissions.create"), "Using Google Drive…");
  assert.equal(execute("17track.get_tracking"), "Using 17TRACK…");
  assert.equal(execute("posthog.create_insight"), "Using PostHog…");
});

test("PostHog follows the same catalog policy and a revised action loses its read verb", () => {
  const action = { service: "posthog", actionId: "posthog.run_query" };
  rememberCatalogAction({ ...action, operationType: "read" });
  assert.equal(execute(action.actionId), "Checking PostHog…");
  rememberCatalogAction({ ...action, operationType: "write" });
  assert.equal(execute(action.actionId), "Using PostHog…");
});

test("custom connections, malformed IDs and untrusted service values cannot supply display text", () => {
  for (const id of ["mcp:notion:search", "api:notion:GET", "PRIVATE.get", "__proto__.get", "constructor.get",
    "notion.", "notion.\nSECRET", "posthog.<@SECRET>", "notion..read", "notion.SECRET query", "notion:SECRET.search"]) {
    assert.equal(execute(id), progressLabels.connector.en);
  }
  for (const name of ["integration_search", "integration_connect", "mcp_execute", "custom_api_execute"]) {
    assert.equal(toolProgress({ name, kind: "tool", label: "SECRET" },
      { source: "custom_api", service: "notion", actionId: "notion.search_pages" }, "en"), progressLabels.connector.en);
  }
});

test("only a consistent, single-app batch names a catalog app", () => {
  const batch = (service: string, id: string) => toolProgress({ kind: "tool", name: "integration_execute" }, {
    service, items: [{ actionId: "github.create_issue" }, { actionId: id }],
  }, "en");
  assert.equal(batch("github", "github.create_issue"), "Using GitHub…");
  assert.equal(batch("github", "github.SECRET details"), progressLabels.connector.en);
  assert.equal(batch("github", "api:github:POST"), progressLabels.connector.en);
  assert.equal(batch("github\nSECRET", "github.create_issue"), progressLabels.connector.en);
});

test("expired or mismatched catalog metadata cannot claim a read", t => {
  t.mock.timers.enable({ apis: ["Date"], now: 1 });
  const actionId = "gmail.get_message";
  rememberCatalogAction({ actionId, service: "notion", operationType: "read" });
  assert.equal(execute(actionId), "Using Gmail…");
  rememberCatalogAction({ actionId, service: "gmail", operationType: "read" });
  assert.equal(execute(actionId), "Checking Gmail…");
  t.mock.timers.tick(5 * 60_000);
  assert.equal(execute(actionId), "Using Gmail…");
});
