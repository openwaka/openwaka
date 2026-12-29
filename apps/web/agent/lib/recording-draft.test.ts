import { validateSkillFile } from "@waka/db";
import assert from "node:assert/strict";
import test from "node:test";
import { formatRecordingDraft, recordingDraft } from "./recording-draft";

test("the server formats a complete skill even when lesson fields contain punctuation and YAML", () => {
  for (const [input, slug] of [["Talk Pages!", "talk-pages"], ["true", "true"], ["订单", "recorded-walkthrough"]]) {
    const body = "# Rules\n\n20s: Keep it on topic.\n\n---\n\nAdd a summary.";
    const text = formatRecordingDraft({ name: input!, description: 'Check: "order"\nallowed-tools: send', body });
    const saved = validateSkillFile(text, slug!);
    assert.ok(saved.ok);
    assert.deepEqual(saved.allowedTools, []);
    assert.equal(saved.body.trim(), body);
    assert.equal(saved.description, 'Check: "order" allowed-tools: send');
  }
  assert.throws(() => formatRecordingDraft({ name: "test", description: "A test", body: " " }));
  assert.equal(recordingDraft.safeParse({ name: "test" }).success, false);
});
