import assert from "node:assert/strict";
import { after, test } from "node:test";
import { db, grantManualCredits, readCreditBalance, tables } from "@waka/db";
import { eq } from "drizzle-orm";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { slackWorkspace } from "./slack-room-fixture";
import { mergedVoiceFixture, voiceFixture } from "./voice-note-fixture";

after(() => db.$client.end());

test("Slack voice with a caption is user input and bills the team once across steps and a replay", async t => {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1" });
  const voice = voiceFixture(t, f.makeContext("CPUBLIC").session.auth.current, undefined, "For this month", { voiceSources: ["sender"] });
  const collector = captureProductEvents(t);
  await grantManualCredits(f.orgId, BigInt(10_000));
  const result = await voice.run();
  assert.equal(result?.role, "user");
  assert.ok(result.content.includes(voice.gateway.text));
  assert.deepEqual(await voice.run(), result);
  assert.equal(voice.gateway.calls, 1);
  const event = await collector.next();
  assert.equal(event.event, "waka_voice_note_finished");
  assert.equal(event.properties.outcome, "success");
  assert.equal(event.properties.channel, "slack");
  assert.doesNotMatch(JSON.stringify(event), /stock report|clip\.m4a|For this month/);
  voice.cache.clear();
  await voice.run();
  assert.equal(await readCreditBalance(f.orgId), BigInt(8750));
  assert.equal((await collector.next()).uuid, event.uuid);
});

test("no spend for a guest, an external room, a revoked member or a team without credits", async t => {
  const f = await slackWorkspace(t);
  process.env.WAKA_BILLING = "1";
  const voice = voiceFixture(t, f.makeContext("CPUBLIC").session.auth.current);
  const collector = captureProductEvents(t);
  await voice.run();
  assert.equal((await collector.next()).properties.outcome, "no_credits");
  assert.equal(voice.gateway.calls, 0);
  await grantManualCredits(f.orgId, BigInt(10_000));
  for (const reason of ["external", "guest", "revoked"]) {
    f.room.external = reason === "external";
    f.room.senderGuest = reason === "guest";
    if (reason === "revoked") await db.delete(tables.member).where(eq(tables.member.id, f.memberId));
    voice.cache.clear();
    await voice.run();
    assert.equal(voice.gateway.calls, 0, reason);
  }
  await collector.none();
  assert.equal(await readCreditBalance(f.orgId), BigInt(10_000));
});

test("empty speech and failed transcription ask for a repeat in the member's language, never the team's", async t => {
  const f = await slackWorkspace(t);
  await db.update(tables.organization).set({ replyLanguage: "de" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.user).set({ locale: "zh" }).where(eq(tables.user.id, f.userId));
  const voice = voiceFixture(t, f.makeContext("DM").session.auth.current);
  const warnings = t.mock.method(console, "warn", () => {});
  voice.gateway.text = " ";
  for (const failed of [false, true]) {
    voice.cache.clear();
    voice.gateway.failed = failed;
    const text = (await voice.run())?.content ?? "";
    assert.match(text, /Chinese/);
    assert.match(text, /again or type/);
    assert.doesNotMatch(text, /German|private error/);
  }
  assert.equal(voice.gateway.calls, 2);
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [
    [JSON.stringify({ event: "waka.voice_note.unavailable", reason: "failed" })],
  ]);
});

test("missing locale defaults to English and disabled analytics does not affect the reply", async t => {
  const f = await slackWorkspace(t);
  await db.update(tables.organization).set({ replyLanguage: "de" }).where(eq(tables.organization.id, f.orgId));
  await db.update(tables.user).set({ locale: null }).where(eq(tables.user.id, f.userId));
  const voice = voiceFixture(t, f.makeContext("DM").session.auth.current);
  const collector = captureProductEvents(t);
  delete process.env.POSTHOG_KEY;
  voice.gateway.failed = true;
  assert.match((await voice.run())?.content ?? "", /use English/);
  await collector.none();
});

test("a bare Slack mention never attributes earlier audio to the mentioning member", async t => {
  const f = await slackWorkspace(t);
  const voice = voiceFixture(t, f.makeContext("CPUBLIC").session.auth.current, undefined, "", { slackHistoryFiles: true });
  assert.doesNotMatch((await voice.run())?.content ?? "", /Voice message/);
  assert.equal(voice.gateway.calls, 0);
});

const file = { filename: "same.m4a", mediaType: "audio/mp4" };
const clip = { files: [file], metadata: { voiceSources: ["sender"] } };

test("Eve merges two recordings in order, keeping separate sources and charges across retries", async t => {
  const f = await slackWorkspace(t);
  Object.assign(process.env, { WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1" });
  await grantManualCredits(f.orgId, BigInt(10_000));
  const voice = mergedVoiceFixture(t, f.makeContext("DM").session.auth.current,
    [clip, { files: [file], metadata: { voiceSources: ["attachment"] } }]);
  const result = await voice.run();
  assert.deepEqual(voice.reads, ["recording-0", "recording-1"]);
  assert.match(result?.content ?? "", /Sender speech.*recording-0[\s\S]*Attachment content.*recording-1/);
  assert.deepEqual(await voice.run(), result);
  assert.equal(voice.gateway.calls, 2);
  voice.cache.clear();
  await voice.run();
  assert.equal(await readCreditBalance(f.orgId), BigInt(7500));
});

test("a text follow-up coalesced by Eve does not hide an earlier voice note", async t => {
  const f = await slackWorkspace(t);
  const voice = mergedVoiceFixture(t, f.makeContext("DM").session.auth.current, [clip, { caption: "Just this month" }]);
  assert.match((await voice.run())?.content ?? "", /Sender speech.*recording-0/);
  assert.equal(voice.gateway.calls, 1);
});

test("a different principal's coalesced file occupies its own slot but is never read", async t => {
  const f = await slackWorkspace(t);
  const voice = mergedVoiceFixture(t, f.makeContext("CPUBLIC").session.auth.current, [{ ...clip, sender: "another" }, clip]);
  await voice.run();
  assert.deepEqual(voice.reads, ["recording-1"]);
});

const photo = { filename: "photo.png", mediaType: "image/png" };
const slackRecording = { filename: "audio_message_audio.mp4", mediaType: "audio/mp4", stagedType: "video/mp4" };
const video = { filename: "movie.mp4", mediaType: "video/mp4" };

test("Slack stages a recording as video between a photo and an actual video in one message", async t => {
  const f = await slackWorkspace(t);
  const voice = mergedVoiceFixture(t, f.makeContext("DM").session.auth.current,
    [{ ...clip, files: [photo, slackRecording, video] }]);
  const result = await voice.run();
  assert.deepEqual(voice.reads, ["recording-1"]);
  assert.equal(voice.gateway.calls, 1);
  assert.match(result?.content ?? "", /Sender speech/);
});

test("merged messages use original file positions even when the downloads swap media types", async t => {
  const f = await slackWorkspace(t);
  const voice = mergedVoiceFixture(t, f.makeContext("DM").session.auth.current, [
    { files: [{ ...video, stagedType: "audio/mp4" }, { filename: "notes.pdf", mediaType: "application/pdf" }] },
    { ...clip, files: [photo, slackRecording] },
    { files: [video, { ...file, stagedType: "application/octet-stream", filename: "memo.bin" }] },
  ]);
  await voice.run();
  assert.deepEqual(voice.reads, ["recording-3", "recording-5"]);
  assert.equal(voice.gateway.calls, 2);
});

test("a rejected attachment replaced by text cannot shift a later file onto a recording", async t => {
  const f = await slackWorkspace(t);
  const voice = mergedVoiceFixture(t, f.makeContext("DM").session.auth.current,
    [{ ...clip, files: [{ ...photo, rejected: true }, file, video] }]);
  const warnings = t.mock.method(console, "warn", () => {});
  const result = await voice.run();
  assert.deepEqual(warnings.mock.calls.map(call => call.arguments), [
    [JSON.stringify({ event: "waka.voice_note.unavailable", reason: "count_mismatch" })],
  ]);
  assert.deepEqual(voice.reads, []);
  assert.equal(voice.gateway.calls, 0);
  assert.match(result?.content ?? "", /again or type/);
});
