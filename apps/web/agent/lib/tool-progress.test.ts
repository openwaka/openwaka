import assert from "node:assert/strict";
import { test } from "node:test";

import { progressLabels, toolProgress } from "./tool-progress";

test("only fixed, single-line copy reaches progress, in all four locales", () => {
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    for (const label of Object.values(progressLabels)) assert.match(label[locale], /^[^\r\n]{1,50}$/u);
    const tool = (name: string, input?: Parameters<typeof toolProgress>[1]) =>
      toolProgress({ kind: "tool", name, label: "SECRET" }, input, locale);
    assert.equal(tool("publish_site"), progressLabels.site[locale]);
    assert.equal(tool("aisa_run", { calls: [{ tool: "createImageGeneration", arguments: { prompt: "SECRET" } }] }), progressLabels.image[locale]);
    assert.equal(tool("integration_execute", { actionId: "posthog.run_query", input: { query: "SECRET" } }), progressLabels.posthog[locale]);
    assert.equal(tool("integration_execute", { actionId: "SECRET.get" }), progressLabels.connector[locale]);
    assert.equal(tool("mcp_private"), progressLabels.connector[locale]);
    assert.equal(tool("private_internal_id"), progressLabels.working[locale]);
  }
});
