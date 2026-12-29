import assert from "node:assert/strict";
import test from "node:test";
import { attachedRecording, extractRecording, timedSpeech } from "./recording-media";

const path = "/workspace/.eve/attachments/bb16ec73137ee596/step_1.mp4";
const clip = { kind: "file", filename: "step 1.mp4", mediaType: "video/mp4" } as const;

test("only a staged recording in the current delivery can start a lesson", () => {
  assert.ok(attachedRecording([clip], path));
  assert.ok(!attachedRecording([{ ...clip, unavailable: true }], path));
  assert.ok(!attachedRecording([], path));
  assert.ok(!attachedRecording([clip], path.replace("step_1", "step_2")));
  for (const invalid of ["/member/workspace/lesson.mp4", path + "/../../report.mp4", path + ".txt", "https://example.org/a.mp4"]) {
    assert.throws(() => extractRecording(invalid, "/tmp/lesson"));
  }
});

test("timed narration is relative to the original recording and a partial transcript never drops a rule", () => {
  assert.deepEqual(timedSpeech(2, { text: "skip returns", segments: [
    { startSecond: 0.2, text: "skip" }, { startSecond: 5.5, text: "returns" },
  ] }), ["40s: skip", "45s: returns"]);
  assert.deepEqual(timedSpeech(1, { text: "skip returns", segments: [{ startSecond: 7, text: "skip" }] }), ["20s: skip returns"]);
  assert.deepEqual(timedSpeech(1, { text: "skip returns" }), ["20s: skip returns"]);
  assert.deepEqual(timedSpeech(1, null), ["20s: transcription unavailable"]);
  assert.deepEqual(timedSpeech(2, { text: "" }), []);
});
