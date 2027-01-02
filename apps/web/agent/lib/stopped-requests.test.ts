import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, readCreditBalance, recordAisaAsyncJob, tables, transaction, webThreadId } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import type { SessionAuthContext } from "eve/context";

import { deleteJob } from "../../lib/api/jobs-api";
import { captureEvents } from "../../lib/event-log-fixture";
import { startJob } from "../../lib/jobs";
import { chatAudience } from "./chat-audience";
import { linkifySlackMarkdown } from "./slack-markdown";
import { stoppedRequestFixture } from "./stopped-request-fixture";
import { rememberStoppedRequest } from "./stopped-requests";

after(() => db.$client.end());

const HOUR_MS = 3_600_000;
const cache = tables.chatStateCache;
const tool = (callId: string, name: string, turnId: string, ...end: [string, Record<string, unknown>][]): [string, Record<string, unknown>][] => [
  ["call.requested", { callId, capability: { kind: "tool", name }, owner: { turnId } }], ["call.started", { callId }], ...end,
];
const reply = (turnId: string, runId = "reply"): [string, Record<string, unknown>][] => [
  ["model.requested", { runId, owner: { turnId } }], ["model.started", { runId, modelId: "model", attempt: 0 }],
  ["content.completed", { partId: "part", runId, kind: "text", phase: "reply", text: "Here it is." }],
];

test("a request that credits stopped is saved, before it starts or halfway, and its notice says that Setall continues", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const web = f.chat(f.auth.web(f, { alwaysApprove: "true", batchApproval: "x", goalCap: "5", webGoalRequest: "digest", webGoalAnswer: "answer" }));
  const turn = await web.start("Send the report to Bob\nand thank him");
  assert.ok(turn.cancelled);
  const row = await web.row();
  assert.equal(row?.state, "waiting");
  assert.deepEqual(row.requests.map(({ title, text }) => [title, text]), [["Send the report to Bob", "Send the report to Bob\nand thank him"]]);
  assert.deepEqual(row.auth.attributes, f.auth.web().attributes, "a choice for one message is not used again");
  assert.equal(row.url, "/chat");
  assert.equal(await web.notice(turn), "Your team is out of credits. Ask an admin to add credits. I will start on my own if credits arrive within 24 hours. If you no longer need it, send `!stop`.");
  const [stored] = await db.select().from(cache).where(eq(cache.cacheKey, row.key));
  assert.doesNotMatch(stored!.value, /report/, "the words are sealed");
  assert.ok(Math.abs(stored!.expiresAt!.getTime() - Date.now() - 24 * HOUR_MS) < 60_000);

  await f.fund(1_000_000);
  const phone = f.chat(f.auth.phone());
  const begun = await phone.start("Plan the trip");
  await phone.runDry(begun, tool("a", "gmail_send", begun.turnId, ["call.settled", { callId: "a", outcome: "completed", output: {} }]));
  await phone.settle(begun, "cancelled");
  assert.equal((await phone.row())?.state, "waiting");
  const [short] = await db.select().from(cache).where(eq(cache.cacheKey, (await phone.row())!.key));
  assert.ok(Math.abs(short!.expiresAt!.getTime() - Date.now() - 22 * HOUR_MS) < 60_000, "WhatsApp takes no message after a day");
  // Credits that arrive before the notice is written do not change it.
  await f.fund(1_000_000);
  assert.match((await phone.notice(begun))!, /stopped before finishing\. .*I will continue on my own if credits arrive within 22 hours\./);
});

test("Slack and Teams requests are saved with the words the person wrote and the people who can read them", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const envelope = (text: string) => `<slack_message ts="1.1">\nEarlier: other words\n<content>\n${text}\n</content>\n</slack_message>`;
  for (const [auth, audience] of [
    [f.auth.slack("CPUBLIC"), /^public$/], [f.auth.slack("CPRIVATE"), /^private:[0-9a-f]{64}$/], [f.auth.slack("GROOM"), /^group:[0-9a-f]{64}$/],
    [f.auth.slack("DUSENDER"), /^direct$/], [f.auth.teams("personal"), /^direct$/], [f.auth.teams("groupChat"), /^groupChat:[0-9a-f]{64}$/],
    [f.auth.teams("channel"), /^channel:[0-9a-f]{64}$/],
  ] satisfies [SessionAuthContext, RegExp][]) {
    const chat = f.chat(auth);
    const words = "Tell <!channel> <@U123> <!-- x --> about it " + randomUUID();
    await chat.start(auth.authenticator === "waka-slack" ? envelope(words) : words);
    const row = await chat.row();
    assert.match(row?.audience ?? "nobody", audience, JSON.stringify(auth.attributes));
    assert.match(row!.requests[0]!.title, /^Tell +x +about it [0-9a-f-]+$/, "nothing that notifies people or hides text");
    assert.equal(row!.requests[0]!.text, words);
  }
});

/** The title that each message gets when credits stop it. */
async function titles(t: TestContext, channel: "slack" | "phone") {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const chat = f.chat(f.auth[channel]());
  return async (message: string | object[]) => {
    await chat.start(message as Parameters<typeof chat.start>[0]);
    return (await chat.row())!.requests.at(-1)!.title;
  };
}

test("a title cannot mention anyone or format Setall's line", async (t) => {
  const titled = await titles(t, "slack");
  for (const [words, title] of [
    ["Tell @anna the price", "Tell anna the price"], ["Ask @UANNA12345", "Ask UANNA12345"], ["Warn <`!channel> now", "Warn !channel now"],
    ["Hide <`!-- this", "Hide !-- this"], ["A *bold* ~old~ [link](https://example.com)", "A bold old link(https://example.com)"], ["Fix snake_case_name", "Fix snake_case_name"],
  ] as const) {
    assert.equal(await titled(words), title);
    assert.doesNotMatch(linkifySlackMarkdown(title, { mentions: [["anna", "UANNA12345"]] }), /<[@!]/);
  }
});

test("a file that came without words has no title", async (t) => {
  const titled = await titles(t, "phone");
  const file = { kind: "file", mediaType: "audio/ogg", data: "x" };
  for (const words of ["[Audio message]", "[Voice message]", "[Image]", "[Video]", "[Sticker]", "[Document: list.pdf]"]) {
    assert.equal(await titled([{ kind: "text", text: words }, file]), "", words);
  }
  assert.equal(await titled([{ kind: "text", text: "[Image] of a cat" }, file]), "Image of a cat");
  assert.equal(await titled("[Image]"), "Image", "typed, without a file");
});

test("a job's request leads back to its conversation, has the job's title where the app wrote it, and goes with the conversation", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const job = randomUUID().replaceAll("-", "").slice(0, 24);
  await startJob(f.memberId, job, { title: "Store *sales*", service: null, taskId: null }, "quiet");
  const talk = (webMessageId: string) => f.chat(f.auth.web(f, { webThreadId: webThreadId(f.memberId, job), webMessageId }));
  const [suggested, written, late] = [talk("quiet"), talk("written"), talk("late")];
  await suggested.start("Look up yesterday's sales: the total and how many orders it came from.");
  await written.start("Which product sells best?");
  const shown = async (chat: typeof suggested) => { const row = await chat.row(); return [row?.requests[0]?.title, row?.url]; };
  assert.deepEqual(await shown(suggested), ["Store sales", "/chat?job=" + job]);
  assert.deepEqual(await shown(written), ["Which product sells best?", "/chat?job=" + job]);

  await f.fund(1_000_000);
  const running = await late.start("And the worst?");
  assert.equal(running.cancelled, false);
  assert.deepEqual(await deleteJob({ organizationId: f.orgId, userId: f.userId, role: "member" }, job), { ok: true });
  assert.equal(await f.count(), 0);
  await late.runDry(running);
  assert.equal(await late.row(), null, "a turn that still ran saves nothing for a conversation that is gone");
});

test("nothing is saved where Setall cannot safely continue, and the old notice stays", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  /** Runs a turn that the hook stops, with one thing different from a request that is saved. */
  const stopped = async (auth: SessionAuthContext, during?: (turnId: string) => [string, Record<string, unknown>][], parent?: object) => {
    await f.fund(1_000_000);
    const chat = f.chat(auth, parent);
    const turn = await chat.start("Do it " + randomUUID());
    assert.equal(turn.cancelled, false);
    await chat.runDry(turn, during?.(turn.turnId));
    assert.ok(chat.cancelled.length, "the stop itself always happens");
    await chat.settle(turn, "cancelled");
    return { row: await chat.row(), notice: await chat.notice(turn) };
  };
  const control = await stopped(f.auth.web(), (turnId) => tool("a", "gmail_send", turnId, ["call.settled", { callId: "a", outcome: "failed", error: { message: "no" } }]));
  assert.ok(control.row, "a step with a known result does not matter");

  for (const [name, attempt] of Object.entries({
    "a step was still running": () => stopped(f.auth.web(), (turnId) => tool("a", "gmail_send", turnId)),
    "a step was cancelled, which may have been too late": () => stopped(f.auth.web(), (turnId) => tool("a", "gmail_send", turnId, ["call.settled", { callId: "a", outcome: "interrupted" }])),
    "the browser was stopped": () => stopped(f.auth.web(), (turnId) => tool("a", "use_browser", turnId, ["call.settled", { callId: "a", outcome: "completed", output: { status: "cancelled" } }])),
    "a mention was missing in Slack": () => stopped(f.auth.slack("CPUBLIC", { slackFollow: "true" })),
    "a mention was missing in Teams": () => stopped(f.auth.teams("channel", { teamsFollow: "true" })),
    "an automation was continued in a chat app": () => stopped(f.auth.slack("CPUBLIC", { continuedRun: "run" })),
    "an automation was continued in web chat": () => stopped(f.auth.web(f, { continuesRun: "run" })),
    "it was the introduction": () => stopped(f.auth.web(f, { webIntroduction: "true" })),
  })) {
    const { row, notice } = await attempt();
    assert.equal(row, null, name);
    assert.match(notice ?? "", /After a top-up, ask me to continue\.|then ask me to continue\./, name);
  }

  const inside = await stopped(f.auth.web(), undefined, { sessionId: "parent", turn: { id: "turn-0" }, callId: "call" });
  assert.equal(inside.row, null, "a subagent has no conversation of its own");
  const answered = await stopped(f.auth.web(), (turnId) => reply(turnId));
  assert.deepEqual(answered, { row: null, notice: null }, "the final credits paid for a whole answer");

  // Slack rooms that people outside the team read, that Slack does not describe, or whose member list is missing.
  for (const change of [{ external: true }, { unavailable: true }, { archived: true }, { members: undefined }] as Partial<typeof f.room>[]) {
    const before = { ...f.room };
    Object.assign(f.room, change);
    const { row } = await stopped(f.auth.slack("CPRIVATE"));
    assert.equal(row, null, JSON.stringify(change));
    Object.assign(f.room, before);
  }
  f.state.mode = "guest";
  assert.equal((await stopped(f.auth.teams("groupChat"))).row, null, "a guest in the Teams chat");
  f.state.mode = "ok";

  // A comment thread on a Slack canvas. Everyone in it is from the team.
  const { fetch } = globalThis, team = String(f.auth.slack().attributes.slackTeamId);
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.endsWith("/files.info")) return Response.json({ ok: true, file: { user: "USENDER", teams_shared_with: [], shares: { private: { CPRIVATE: [{}] } },
      dm_mpdm_users_with_file_access: [], private_channels_with_file_access_count: 0, has_more_shares: false } });
    const response = await fetch(input, init);
    if (!url.endsWith("/conversations.info") || new URLSearchParams(String(init?.body)).get("channel") !== "CCANVAS") return response;
    const { channel } = await response.json();
    return Response.json({ ok: true, channel: { ...channel, is_private: true, context_team_id: team, is_file: true, name_normalized: "FC:FPLAN:Launch" } });
  });
  assert.equal((await chatAudience({ current: f.auth.slack("CCANVAS") })).canvas?.title, "Launch");
  assert.equal((await stopped(f.auth.slack("CCANVAS"))).row, null, "a canvas comment");

  // Turns that never come from a person's message to Waka. The hook ends some of them earlier for other reasons.
  await f.fund(0);
  for (const [extra, from, saved] of [[{}, undefined, true], [{}, "colleague", false], [{ scheduledOccurrenceId: "run" }, undefined, false], [{ scheduledSegmentId: "run" }, undefined, false],
    [{ scheduledOccurrenceId: "wake", goalId: "goal" }, undefined, false], [{ eventRunId: "event" }, undefined, false]] as [Record<string, string>, string | undefined, boolean][]) {
    const chat = f.chat(f.auth.web());
    const { turnId } = await chat.start("Do it " + randomUUID(), { from });
    await db.delete(cache).where(eq(cache.cacheKey, (await chat.row())?.key ?? ""));
    await rememberStoppedRequest({ session: { id: chat.id, auth: { current: f.auth.web(f, extra), initiator: null } } as never, view: chat.view() }, turnId);
    assert.equal(Boolean(await chat.row()), saved, JSON.stringify([extra, from]));
  }
});

test("credits that jobs or another request hold stop a turn without a saved request", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  await f.fund(300_000);
  const first = f.chat(f.auth.web()), second = f.chat(f.auth.slack());
  const running = await first.start("One");
  assert.equal(running.cancelled, false);
  const waiting = await second.start("Two");
  assert.ok(waiting.cancelled);
  assert.equal(await second.row(), null);
  assert.match((await second.notice(waiting))!, /another request is already running/);
  await first.settle(running);
  await f.fund(1_000_000);
  await recordAisaAsyncJob({ jobId: randomUUID(), organizationId: f.orgId, anchorMessageId: null, heldMicros: BigInt(2_000_000), readCall: null });
  const held = await first.start("Three");
  assert.ok(held.cancelled);
  assert.equal(await first.row(), null);
  assert.match((await first.notice(held))!, /held by tasks still in progress/);
});

test("the same request counts once, wherever the person asks for it", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const web = f.chat(f.auth.web()), slack = f.chat(f.auth.slack());
  const turns = [await web.start("Send the report"), await web.start("send  the REPORT"), await web.start("Send the report")];
  assert.equal(await f.count(), 1);
  assert.equal((await web.row())!.requests.length, 1);
  for (const turn of turns) assert.match((await web.notice(turn))!, /I will start on my own/);
  await web.start("And book a room");
  assert.deepEqual((await web.row())!.requests.map(({ title }) => title), ["Send the report", "And book a room"]);

  await slack.start("Send the report");
  assert.deepEqual((await web.row())!.requests.map(({ title }) => title), ["And book a room"], "the newer one counts");
  assert.equal((await slack.row())!.requests.length, 1);
  await slack.start("And book a room");
  assert.equal(await web.row(), null);

  const file = [{ kind: "text", text: "Read this" }, { kind: "file", mediaType: "application/pdf", data: "x" }] as never;
  await web.start(file);
  await web.start(file);
  assert.equal((await web.row())!.requests.length, 2, "two files can differ under the same words");
});

test("a store that fails or hangs never holds up the stop, and writes nothing later", async (t) => {
  captureEvents(t);
  const warned = t.mock.method(console, "warn", () => {});
  const f = await stoppedRequestFixture(t);
  const chat = f.chat(f.auth.web());
  process.env.CHANNEL_SECRET_KEY = "";
  const failed = await chat.start("One");
  assert.ok(failed.cancelled);
  assert.match((await chat.notice(failed))!, /After a top-up, ask me to continue\./);
  process.env.CHANNEL_SECRET_KEY = "stopped-request-tests-only";

  let release = () => {};
  const held = new Promise<void>((resolve) => { release = resolve; });
  const locked = Promise.withResolvers<void>();
  const lock = transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"openwaka:stopped-request:" + f.orgId}, 0))`);
    locked.resolve();
    await held;
  }, { timeout: 30_000 });
  await locked.promise;
  const began = Date.now();
  assert.ok((await chat.start("Two")).cancelled);
  assert.ok(Date.now() - began < 7_000, String(Date.now() - began));
  release();
  await lock;
  await new Promise((resolve) => setTimeout(resolve, 300));
  assert.equal(await f.count(), 0);
  assert.equal(warned.mock.callCount(), 2);
});

test("the person's next message replaces what waits, a colleague's does not", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t), other = await f.colleague();
  const chat = f.chat(f.auth.slack());
  const stopped = await chat.start("Send the report");
  await f.fund(1_000_000);
  await chat.say("Hello", { auth: { ...f.auth.slack(), principalId: other.userId, attributes: { ...f.auth.slack().attributes, ...other } } });
  assert.equal((await chat.row())?.state, "waiting");
  await chat.say("Never mind, book a room");
  assert.equal(await chat.row(), null);
  assert.equal(await chat.notice(stopped), null);

  await f.fund(0);
  const web = f.chat(f.auth.web());
  await web.start("Send the report");
  await f.fund(1_000_000);
  await chat.say("Send the report");
  assert.equal(await web.row(), null, "the same request already runs elsewhere");
});

test("a reply that does not mention Setall replaces what waits only once Setall answers it", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  for (const [mention, followUp] of [
    [f.auth.slack(), f.auth.slack("CPUBLIC", { slackFollow: "true" })], [f.auth.teams("channel"), f.auth.teams("channel", { teamsFollow: "true" })],
  ] as const) {
    await f.fund(0);
    const chat = f.chat(mention);
    await chat.start("Send the report " + randomUUID());
    assert.ok((await chat.start("Thanks, Bob!", { auth: followUp })).cancelled);
    assert.equal((await chat.row())?.state, "waiting", "Setall could not read it");
    await f.fund(1_000_000);
    const silent = await chat.start("Thanks, Bob!", { auth: followUp });
    await chat.put(...tool("quiet", "no_reply", silent.turnId, ["call.settled", { callId: "quiet", outcome: "completed", output: {} }]));
    await chat.settle(silent);
    assert.equal((await chat.row())?.state, "waiting", "Setall said nothing");
    await chat.say("Never mind, book a room", { auth: followUp });
    assert.equal(await chat.row(), null);
  }
});

test("a turn that answers in full after its request was saved leaves nothing to continue", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  await f.fund(1_000_000);
  const chat = f.chat(f.auth.web());
  const turn = await chat.start("Send the report");
  await chat.runDry(turn);
  assert.equal((await chat.row())?.state, "waiting");
  // The process ended before Eve recorded the cancel, so the turn went on.
  await chat.put(...reply(turn.turnId));
  await chat.settle(turn);
  assert.equal(await chat.row(), null);
});

test("!stop calls off what waits, without credits, with them and while Setall continues", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const chat = f.chat(f.auth.web());
  const asked = await chat.start("Send the report");
  const inside = await chat.start("Why does !stop not work?");
  assert.match((await chat.notice(inside))!, /I will start on my own/, "part of a sentence is no command");
  const called = await chat.start(" !STOP ");
  assert.ok(called.cancelled);
  assert.equal(await chat.notice(called), "OK, I won't continue.");
  assert.doesNotMatch((await chat.notice(asked))!, /on my own/);
  await f.fund(1_000_000);
  await f.sweep();
  assert.equal(f.lines.length, 0);
  assert.equal((await chat.start("!stop")).cancelled, false, "an ordinary message when nothing waits");

  await f.fund(0);
  const phone = f.chat(f.auth.phone());
  await phone.start("Send the report");
  await f.fund(1_000_000);
  const paid = await phone.start("!stop");
  assert.ok(paid.cancelled);
  assert.equal(await phone.notice(paid), "OK, I won't continue.");

  await f.fund(0);
  const web = f.chat(f.auth.web());
  await web.start("Send the report");
  await f.fund(1_000_000);
  await f.sweep();
  await web.line();
  const work = await web.work();
  assert.equal(work.cancelled, false);
  await web.join(work, "!stop");
  assert.equal(web.cancelled.length, 2);
  await web.settle(work, "cancelled");
  assert.equal(await web.notice(work), "OK, I won't continue.");
});

test("a finished chat reply that spends the last credits is not cancelled or saved, and a step with work left is", async (t) => {
  captureEvents(t);
  const f = await stoppedRequestFixture(t);
  const spend = async (finishReason: string, during: (turnId: string) => ReturnType<typeof tool> = () => []) => {
    await f.fund(1_000_000);
    const web = f.chat(f.auth.web());
    const { turnId } = await web.start("List three order numbers");
    await web.put(...reply(turnId), ...during(turnId), ["model.settled", { runId: "reply", outcome: "completed", finishReason }]);
    await web.put(["usage.recorded", { kind: "model", owner: { runId: "reply" }, usage: { costUsd: 2 } }, { turnId }]);
    assert.equal(await readCreditBalance(f.orgId), BigInt(0), "the charge stands");
    return web;
  };

  const finished = await spend("stop");
  assert.deepEqual(finished.cancelled, []);
  await finished.settle({ turnId: "turn-0" });
  assert.equal(await finished.row(), null);
  assert.ok((await finished.start("And the first one?")).cancelled, "the next request needs credits");

  const working = await spend("tool-calls", (turnId) => [["call.requested", { callId: "a", capability: { kind: "tool", name: "gmail_send" }, owner: { turnId, runId: "reply" } }]]);
  assert.equal(working.cancelled.length, 1);
  assert.equal((await spend("length")).cancelled.length, 1, "a reply cut off by its length is not finished");
});
