import { db, grantManualCredits, readCreditBalance, recordAisaAsyncJob } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, test, type TestContext } from "node:test";

import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { setSessionResolverForTests } from "../auth/session-user";
import { readUsageBreakdown, readWorkSummary } from "./billing-usage";
import type { OrgActor } from "./org-context";
import { handleVoiceInput, VOICE_INPUT_MODELS } from "./voice-input";

Object.assign(process.env, { AI_GATEWAY_API_KEY: "test-key", WAKA_BILLING: "1", WAKA_CREDIT_MARKUP: "1", WAKA_FLAG_NATIVE_CLIENT: "1" });

const orgs: string[] = [], users: string[] = [];
let caller: string | null = null;

before(() => setSessionResolverForTests(async () => caller));
after(async () => {
  setSessionResolverForTests(undefined);
  await dropTestOrgs(orgs);
  await dropTestUsers(users);
});

/** From now on the caller is a new member of a new team, which has this much left to spend. */
async function memberOfTeamWith(micros: number) {
  const organizationId = await makeTestOrg(), userId = await makeTestUser();
  orgs.push(organizationId);
  users.push(userId);
  await makeTestMember(organizationId, userId);
  if (micros) await grantManualCredits(organizationId, BigInt(micros));
  caller = userId;
  return { organizationId, userId, role: "member" } as OrgActor;
}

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
const speak = (body: Buffer, type = "audio/wav") => handleVoiceInput(
  new Request("https://waka.test/api/me/voice", { method: "POST", headers: { "content-type": type }, body: new Uint8Array(body) }),
);

/** Stands in for the speech models behind the AI Gateway. An answer without a text is a failure. */
function gateway(t: TestContext, ...answers: { text?: string; cost?: string }[]) {
  const asked: { model: string | null; bytes: number }[] = [];
  const pass = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "ai-gateway.vercel.sh" || !url.pathname.endsWith("/transcription-model")) return pass(input, init);
    const { audio } = JSON.parse(String(init?.body)) as { audio: string };
    asked.push({ model: new Headers(init?.headers).get("ai-model-id"), bytes: Buffer.from(audio, "base64").length });
    const { text, cost } = answers.shift() ?? {};
    if (text === undefined) return Response.json({ error: { message: "overloaded", type: "internal_server_error" } }, { status: 503 });
    return Response.json({ text, segments: [], warnings: [], providerMetadata: { gateway: { ...(cost && { cost }) } } });
  });
  const log = t.mock.method(console, "error", () => {});
  /** The calls a person has to look up, as model and reason. */
  const unreconciled = (organizationId: string) => log.mock.calls.map(({ arguments: [line] }) => {
    const { event, orgId, model, reason } = JSON.parse(String(line)) as Record<string, string>;
    assert.deepEqual([event, orgId], ["waka.billing.voice_unreconciled", organizationId]);
    return [model, reason];
  });
  return { asked, unreconciled };
}

test("a member's recording comes back as words, from the second model when the first one fails, and the team pays for it", async (t) => {
  const { asked, unreconciled } = gateway(t, {}, { text: " 周五之前发给老王\n", cost: "0.00125" });
  const events = captureProductEvents(t);
  const member = await memberOfTeamWith(10_000);
  const response = await speak(recording(3));
  assert.deepEqual([response.status, await response.json()], [200, { text: "周五之前发给老王" }]);
  assert.deepEqual(asked, VOICE_INPUT_MODELS.map((model) => ({ model, bytes: 96_044 })));
  const { duration_ms, ...sent } = ownProperties(await events.next());
  assert.equal(typeof duration_ms, "number");
  assert.deepEqual(sent, { outcome: "success", fallback: true, audio_ms: 3_000, product: "waka", source: "web", org_id: member.organizationId });

  assert.equal(await readCreditBalance(member.organizationId), BigInt(8_750));
  assert.deepEqual(unreconciled(member.organizationId), [[VOICE_INPUT_MODELS[0], "GatewayInternalServerError"]]);
  const { byModel, recentActivity: [activity, ...others] } = await readUsageBreakdown(member, "7d", null);
  assert.deepEqual(byModel.map(({ model, totalMicros }) => [model, totalMicros]), [[VOICE_INPUT_MODELS[1], "1250"]]);
  assert.deepEqual([activity?.kind, activity?.channel, activity?.href, others], ["chat", "web", "/chat", []]);
});

test("silence is an answer: one model is asked and paid", async (t) => {
  const { asked } = gateway(t, { text: "", cost: "0.0004" }, { text: "Thank you for watching!", cost: "0.0004" });
  const events = captureProductEvents(t);
  const { organizationId } = await memberOfTeamWith(10_000);
  const response = await speak(recording(1));
  assert.deepEqual([response.status, await response.json(), asked.length], [200, { text: "" }, 1]);
  assert.equal((await events.next()).properties.outcome, "empty");
  assert.equal(await readCreditBalance(organizationId), BigInt(9_600));
});

test("a cost that nobody names is left for a person to look up", async (t) => {
  const { unreconciled } = gateway(t, { text: "Call Ann" }, {}, {});
  const events = captureProductEvents(t);
  const { organizationId } = await memberOfTeamWith(10_000);
  assert.deepEqual(await (await speak(recording(1))).json(), { text: "Call Ann" });
  assert.equal((await events.next()).properties.outcome, "success");
  assert.equal((await speak(recording(1))).status, 502);
  assert.equal((await events.next()).properties.outcome, "failed");
  const [first, second] = VOICE_INPUT_MODELS;
  assert.deepEqual(unreconciled(organizationId), [[first, "no_cost"], [first, "GatewayInternalServerError"], [second, "GatewayInternalServerError"]]);
  assert.equal(await readCreditBalance(organizationId), BigInt(10_000));
});

test("the words come back when their charge cannot be written down", async (t) => {
  const { asked, unreconciled } = gateway(t, { text: "Call Ann", cost: "0.0004" });
  const { organizationId } = await memberOfTeamWith(10_000);
  const { member } = db.query, find = member.findFirst.bind(member);
  t.mock.method(member, "findFirst", ((...query: Parameters<typeof find>) => asked.length ? Promise.reject(new TypeError("terminated")) : find(...query)) as typeof find);
  const response = await speak(recording(1));
  assert.deepEqual([response.status, await response.json(), asked.length], [200, { text: "Call Ann" }, 1]);
  assert.deepEqual(unreconciled(organizationId), [[VOICE_INPUT_MODELS[0], "TypeError"]]);
  assert.equal(await readCreditBalance(organizationId), BigInt(10_000));
});

test("a team without credits is told so before a model is asked, unless billing is off", async (t) => {
  const { asked } = gateway(t, { text: "Call Ann", cost: "0.0004" });
  const events = captureProductEvents(t);
  const { organizationId } = await memberOfTeamWith(0);
  const refused = async () => {
    const response = await speak(recording(1));
    assert.deepEqual([response.status, await response.json()], [402, { error: "no_credits" }]);
    const { outcome, fallback } = (await events.next()).properties;
    assert.deepEqual([outcome, fallback], ["no_credits", false]);
  };
  await refused();
  // A job that has not settled holds all there is.
  await grantManualCredits(organizationId, BigInt(1_000));
  await recordAisaAsyncJob({ jobId: randomUUID(), organizationId, anchorMessageId: null, heldMicros: BigInt(1_000), readCall: null });
  await refused();
  assert.deepEqual(asked, []);

  t.after(() => { process.env.WAKA_BILLING = "1"; });
  process.env.WAKA_BILLING = "0";
  assert.deepEqual(await (await speak(recording(1))).json(), { text: "Call Ann" });
  assert.equal(await readCreditBalance(organizationId), BigInt(1_000));
});

test("credit alerts do not count recordings as requests that Setall handled", async (t) => {
  gateway(t, ...Array.from({ length: 10 }, () => ({ text: "Call Ann", cost: "0.0001" })));
  const { organizationId } = await memberOfTeamWith(10_000);
  for (let i = 0; i < 10; i++) assert.equal((await speak(recording(1))).status, 200);
  assert.equal(await readCreditBalance(organizationId), BigInt(9_000));
  assert.equal(await readWorkSummary(organizationId), null);
});

test("only a team member's own kind of recording reaches a speech model", async (t) => {
  const { asked } = gateway(t);
  const events = captureProductEvents(t);
  const status = async (body: Buffer, type?: string) => (await speak(body, type)).status;
  const { userId } = await memberOfTeamWith(10_000);
  assert.equal(await status(recording(126)), 413);
  assert.equal(await status(recording(1, 48_000)), 400);
  assert.equal(await status(Buffer.alloc(44)), 400);
  assert.equal(await status(Buffer.from("RIFF")), 400);
  assert.equal(await status(recording(1), "text/plain"), 415);
  users.push(caller = await makeTestUser());
  assert.equal(await status(recording(1)), 403);
  caller = null;
  assert.equal(await status(recording(1)), 401);
  caller = userId;
  process.env.WAKA_FLAG_NATIVE_CLIENT = "another-team";
  t.after(() => { process.env.WAKA_FLAG_NATIVE_CLIENT = "1"; });
  assert.equal(await status(recording(1)), 404);
  await events.none();
  assert.deepEqual(asked, []);
});
