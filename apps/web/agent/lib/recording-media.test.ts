import assert from "node:assert/strict";
import { createRequire } from "node:module";
import test from "node:test";
import { attachedRecording, extractRecording, hasRecording, timedSpeech } from "./recording-media";

const path = "/workspace/.eve/attachments/bb16ec73137ee596/step_1.mp4";
const clip = { kind: "file", filename: "step 1.mp4", mediaType: "video/mp4" } as const;

test("only a staged recording in the current delivery can start a lesson", () => {
  assert.ok(attachedRecording([clip], path));
  const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
  const { userPartsOf } = requireEve("#execution/attachments/user-parts.js");
  for (const data of [new Uint8Array([1]), new URL("waka-upload:/demo.mp4")]) {
    const parts = userPartsOf([{ type: "file", filename: clip.filename, mediaType: clip.mediaType, data }]);
    assert.equal(parts[0].unavailable, true);
    assert.ok(hasRecording(parts, []));
    assert.ok(attachedRecording(parts, path));
  }
  assert.ok(!hasRecording([{ kind: "text", text: path }], []));
  assert.ok(!attachedRecording([], path));
  assert.ok(!attachedRecording([clip], path.replace("step_1", "step_2")));
  for (const invalid of ["/member/workspace/lesson.mp4", path + "/../../report.mp4", path + ".txt", "https://example.org/a.mp4"]) {
    assert.throws(() => extractRecording(invalid, "/tmp/lesson"));
  }
});

test("timed narration is relative to the original recording and a partial transcript never drops a rule", () => {
  assert.deepEqual(timedSpeech(2, { text: "skip returns", segments: [
    { startSecond: 0.2, text: "skip" }, { startSecond: 5.5, text: "returns" },
  ] }), ["0:39: skip", "0:44: returns"]);
  assert.deepEqual(timedSpeech(1, { text: "skip returns", segments: [{ startSecond: 7, text: "skip" }] }), ["0:19: skip returns"]);
  assert.deepEqual(timedSpeech(1, { text: "skip returns" }), ["0:19: skip returns"]);
  assert.deepEqual(timedSpeech(1, null), ["0:19: transcription unavailable"]);
  assert.deepEqual(timedSpeech(2, { text: "" }), []);
});

test("a spoken exclusion across 20 seconds has the same timestamp in both clips", () => {
  const text = "Do not count refunds";
  const heard = (index: number, startSecond: number) => timedSpeech(index, { text, segments: [{ text, startSecond }] });
  assert.deepEqual(heard(0, 19.6), ["0:19: Do not count refunds"]);
  assert.deepEqual(heard(1, 0.6), heard(0, 19.6));
});

test("speech uses the original minute and second across clip boundaries, including missing audio", () => {
  assert.deepEqual(timedSpeech(3, { text: "verify then save", segments: [
    { startSecond: 0.8, text: "verify" }, { startSecond: 1, text: "then" }, { startSecond: 20.2, text: "save" },
  ] }), ["0:59: verify", "1:00: then", "1:19: save"]);
  assert.deepEqual(timedSpeech(4, null), ["1:19: transcription unavailable"]);
  assert.deepEqual(timedSpeech(4, { text: "Wait 95s: do not retry" }), ["1:19: Wait 95s: do not retry"]);
});
