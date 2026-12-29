import { MockLanguageModelV4, MockProviderV4 } from "ai/test";
import { validateSkillFile } from "@waka/db";
import assert from "node:assert/strict";
import test from "node:test";
import { formatRecordingDraft, generateRecordingDraft, recordingDraft, recordingDraftContent } from "./recording-draft";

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

test("draft input preserves the narrated warning and pairs each timestamp with its JPEG file", () => {
  const frames = [Uint8Array.of(1), Uint8Array.of(2)];
  const narration = ["0:04: Saving the form publishes it under your account."];
  assert.deepEqual(recordingDraftContent("Teach me", narration, frames), [
    { type: "text", text: JSON.stringify({ guidance: "Teach me", narration }) },
    { type: "text", text: "0:00" },
    { type: "file", data: frames[0], mediaType: "image/jpeg" },
    { type: "text", text: "0:05" },
    { type: "file", data: frames[1], mediaType: "image/jpeg" },
  ]);
  assert.deepEqual(recordingDraftContent("", [], []), [
    { type: "text", text: JSON.stringify({ guidance: "", narration: "No speech" }) },
  ]);
});

test("frame labels stay in minutes and seconds through the last frame", () => {
  const frames = Array.from({ length: 60 }, () => Uint8Array.of(1));
  const content = recordingDraftContent("", [], frames);
  assert.ok(Array.isArray(content));
  for (const [index, time] of [[12, "1:00"], [15, "1:15"], [19, "1:35"], [59, "4:55"]] as const) {
    assert.deepEqual(content[1 + index * 2], { type: "text", text: time });
  }
});

test("each completed gateway call is accounted for once before draft validation", async t => {
  const previous = globalThis.AI_SDK_DEFAULT_PROVIDER;
  t.after(() => { globalThis.AI_SDK_DEFAULT_PROVIDER = previous; });
  const full = JSON.stringify({ name: "steps", description: "A test", body: "Do this" });
  for (const [reason, text, error] of [
    ["stop", full, null], ["length", full.slice(0, 10), /ended early \(length\)/], ["stop", "{}", /fields were missing/],
  ] as const) {
    const id = "google/gemini-3-flash";
    const model = new MockLanguageModelV4({ doGenerate: async () => ({
      warnings: [], finishReason: { unified: reason, raw: reason },
      providerMetadata: { gateway: { cost: "0.002" } },
      usage: { inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 5, text: 5, reasoning: 0 } },
      content: [{ type: "text", text }],
    }) });
    globalThis.AI_SDK_DEFAULT_PROVIDER = new MockProviderV4({ languageModels: { [id]: model } });
    const calls: unknown[] = [];
    const result = generateRecordingDraft("draft", t.signal, async (...args) => { calls.push(args); });
    if (error) await assert.rejects(result, error);
    else assert.ok(validateSkillFile(await result, "steps").ok);
    assert.deepEqual(calls, [["draft", id, "0.002", 10, 5, 0]]);
  }
});
