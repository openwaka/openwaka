import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { NoTranscriptGeneratedError } from "ai";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test } from "node:test";

import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { handleVoiceInput, VOICE_INPUT_MODELS } from "./voice-input";

const org = randomUUID(), member = randomUUID(), loner = randomUUID();
let caller: string | null = member;
process.env.WAKA_FLAG_NATIVE_CLIENT = org;

before(async () => {
  await makeTestUser(member);
  await makeTestUser(loner);
  await makeTestOrg(org);
  await makeTestMember(org, member);
  setSessionResolverForTests(async () => caller);
});
after(async () => {
  setSessionResolverForTests(undefined);
  await dropTestOrgs(org);
  await dropTestUsers([member, loner]);
});

function recording(seconds: number, rate = 16_000) {
  const wav = Buffer.alloc(44 + seconds * 32_000);
  wav.write("RIFF", 0);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(rate, 24);
  wav.writeUInt16LE(16, 34);
  return wav;
}
const request = (body: Buffer, type = "audio/wav") =>
  new Request("https://waka.test/api/me/voice", { method: "POST", headers: { "content-type": type }, body: new Uint8Array(body) });
const untouched = async () => assert.fail("a refused recording reached a speech model");

test("a member's recording comes back as words, from the second model when the first one fails", async (t) => {
  const events = captureProductEvents(t);
  const asked: string[] = [];
  const response = await handleVoiceInput(request(recording(3)), async (model, audio) => {
    asked.push(model);
    assert.equal(audio.length, 96_044);
    if (model === VOICE_INPUT_MODELS[0]) throw new Error("overloaded");
    return "周五之前发给老王";
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { text: "周五之前发给老王" });
  assert.deepEqual(asked, VOICE_INPUT_MODELS);
  const { duration_ms, ...sent } = ownProperties(await events.next());
  assert.equal(typeof duration_ms, "number");
  assert.deepEqual(sent, { outcome: "success", fallback: true, audio_ms: 3_000, product: "waka", source: "web", org_id: org });
});

test("silence is an answer and pays for one model only", async (t) => {
  const events = captureProductEvents(t);
  let asked = 0;
  const response = await handleVoiceInput(request(recording(1)), async () => {
    asked++;
    throw new NoTranscriptGeneratedError({ responses: [] });
  });
  assert.deepEqual([response.status, await response.json(), asked], [200, { text: "" }, 1]);
  assert.equal((await events.next()).properties.outcome, "empty");
});

test("reports a failure when no model answers", async (t) => {
  const events = captureProductEvents(t);
  const response = await handleVoiceInput(request(recording(1)), async () => { throw new Error("down"); });
  assert.equal(response.status, 502);
  assert.equal((await events.next()).properties.outcome, "failed");
});

test("only a team member's own kind of recording reaches a speech model", async (t) => {
  const events = captureProductEvents(t);
  const status = async (body: Buffer, type?: string) => (await handleVoiceInput(request(body, type), untouched)).status;
  assert.equal(await status(recording(126)), 413);
  assert.equal(await status(recording(1, 48_000)), 400);
  assert.equal(await status(Buffer.alloc(44)), 400);
  assert.equal(await status(Buffer.from("RIFF")), 400);
  assert.equal(await status(recording(1), "text/plain"), 415);
  caller = loner;
  assert.equal(await status(recording(1)), 403);
  caller = null;
  assert.equal(await status(recording(1)), 401);
  caller = member;
  process.env.WAKA_FLAG_NATIVE_CLIENT = "another-team";
  t.after(() => { process.env.WAKA_FLAG_NATIVE_CLIENT = org; });
  assert.equal(await status(recording(1)), 404);
  await events.none();
});
