import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test, type TestContext } from "node:test";
import { db, GOOGLE_COMMENT_HOLD_MS, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import { sessions } from "eve/server";

import hook from "../hooks/waiting-approvals";
import { clearWaitingApprovals, listWaitingApprovals, saveWaitingApproval, SLACK_REVIEW_SESSION, sweepWaitingApprovals } from "../../lib/waiting-approvals";
import { slackWorkspace } from "./slack-room-fixture";
import { approvalTitle, approvalWaits, checkWaitingApprovals, slackCardPlace } from "./waiting-approvals";

after(() => db.$client.end());

const cache = tables.chatStateCache;
/** A finished turn with its own answered card, as in a conversation that has gone on for a while. */
const earlier = [{ type: "turn.started" }, { type: "interaction.opened", data: { interactionId: "before" } },
  { type: "interaction.settled", data: { interactionId: "before" } }, { type: "turn.settled" }, { type: "turn.started" }];

/** Puts a card before every new one, so cards other test files left behind cannot fill the batch. */
const checkFirst = (sessionId: string, interactionId: string) =>
  db.update(cache).set({ updatedAt: new Date(-86_400_000) }).where(eq(cache.cacheKey, sessionId + "/" + interactionId));

async function fixture(t: TestContext) {
  const f = await slackWorkspace(t);
  t.after(() => clearWaitingApprovals({ orgId: f.orgId }));
  const ctx = f.makeContext("CPUBLIC");
  const wait = (interactionId: string, session = ctx.session) =>
    approvalWaits(session, { interactionId, channel: "slack", title: "Send this email?\nTo: jo@example.test", room: "sales", direct: false });
  const listed = async (userId = f.userId) => (await listWaitingApprovals(f.orgId, userId)).map(card => card.interactionId);
  /** The stream eve recorded after a card, by session. */
  const streams = new Map<string, { type: string; data?: object }[] | Error>();
  const read: string[] = [];
  t.mock.method(sessions, "attach", (id: string) => ({ id, async *stream() {
    read.push(id);
    const events = streams.get(id) ?? [];
    if (events instanceof Error) throw events;
    yield* events;
  } }) as never);
  return { ...f, ctx, wait, listed, streams, read };
}

test("a card that can still be answered stays, however old it is", async t => {
  const f = await fixture(t);
  await f.wait("open");
  await checkFirst(f.ctx.session.id, "open");
  f.streams.set(f.ctx.session.id, [...earlier, { type: "interaction.opened", data: { interactionId: "open" } }, { type: "interaction.settled", data: { interactionId: "another" } }]);
  await checkWaitingApprovals();
  assert.deepEqual(await f.listed(), ["open"]);
  await checkWaitingApprovals();
  assert.equal(f.read.filter(id => id === f.ctx.session.id).length, 1, "a checked card is left alone for a while");

  await checkFirst(f.ctx.session.id, "open");
  f.streams.set(f.ctx.session.id, new Error("store unavailable"));
  await checkWaitingApprovals();
  assert.deepEqual(await f.listed(), ["open"], "an unreadable session does not hide a card that may still work");
});

test("an answered, withdrawn or expired card is not counted", async t => {
  const f = await fixture(t);
  const run = (event: "interaction.settled" | "session.ended", data: object) =>
    (hook.events[event] as (event: object, ctx: object) => Promise<void>)({ data }, f.ctx);
  await f.wait("answered");
  await f.wait("kept");
  await run("interaction.settled", { interactionId: "answered" });
  assert.deepEqual(await f.listed(), ["kept"]);
  await run("session.ended", {});
  assert.deepEqual(await f.listed(), []);

  // The hook missed it: the next check finds the answer in the session.
  for (const ending of [{ type: "interaction.settled", data: { interactionId: "missed" } }, { type: "turn.settled" }, { type: "session.ended" }]) {
    await f.wait("missed");
    await checkFirst(f.ctx.session.id, "missed");
    f.streams.set(f.ctx.session.id, [...earlier, { type: "interaction.opened", data: { interactionId: "missed" } }, ending]);
    await checkWaitingApprovals();
    assert.deepEqual(await f.listed(), [], ending.type);
  }

  const card = { orgId: f.orgId, userId: f.userId, sessionId: randomUUID(), channel: "teams" as const, title: "Post", at: new Date().toISOString(), direct: true, room: null, url: null };
  await saveWaitingApproval({ ...card, interactionId: "expired" }, new Date(Date.now() - 1));
  await saveWaitingApproval({ ...card, interactionId: "valid" }, new Date(Date.now() + 60_000));
  assert.deepEqual(await f.listed(), ["valid"], "hidden before any cleanup runs");
  await checkWaitingApprovals();
  assert.equal(await db.$count(cache, eq(cache.cacheKey, card.sessionId + "/expired")), 0);
});

test("the preview for an external channel waits exactly as long as its draft", async t => {
  const f = await fixture(t);
  const id = randomUUID(), keyPrefix = "openwaka:slack-review:" + f.orgId, later = new Date(Date.now() + 60_000);
  await saveWaitingApproval({ orgId: f.orgId, userId: f.userId, sessionId: SLACK_REVIEW_SESSION, interactionId: id, channel: "slack",
    title: "Post to #partners", at: new Date().toISOString(), direct: false, room: "partners", url: null }, later);
  t.after(() => db.delete(cache).where(eq(cache.keyPrefix, keyPrefix)));
  assert.deepEqual(await f.listed(), [], "no draft");
  await db.insert(cache).values({ keyPrefix, cacheKey: id, value: "{}", expiresAt: later });
  assert.deepEqual(await f.listed(), [id]);
  await checkWaitingApprovals();
  assert.deepEqual(await f.listed(), [id], "the check does not look for a session");
  await db.delete(cache).where(eq(cache.keyPrefix, keyPrefix));
  assert.deepEqual(await f.listed(), []);
});

test("only the person who asked sees a card, and a scheduled run's card is left out", async t => {
  const f = await fixture(t);
  await f.wait("mine");
  assert.deepEqual(await f.listed(randomUUID()), []);
  assert.deepEqual(await listWaitingApprovals(randomUUID(), f.userId), []);
  const { current } = f.ctx.session.auth;
  await f.wait("scheduled", { ...f.ctx.session, auth: { ...f.ctx.session.auth, current: { ...current, attributes: { ...current.attributes, ...{ scheduledOccurrenceId: "run" } } } } });
  await approvalWaits(undefined, { interactionId: "none", channel: "slack", title: "Post" });
  const [card, ...rest] = await listWaitingApprovals(f.orgId, f.userId);
  assert.deepEqual(rest, []);
  assert.equal(card.title, "Send this email?", "recipients and message text stay on the card");
  await clearWaitingApprovals({ orgId: "" });
  await clearWaitingApprovals({ orgId: f.orgId, userId: "" });
  assert.deepEqual(await f.listed(), ["mine"], "an empty ID matches nobody");
  await clearWaitingApprovals({ userId: f.userId });
  assert.deepEqual(await f.listed(), []);
});

test("the card of a request in a Google file comment is listed until its hold ends", async t => {
  const f = await fixture(t);
  const { current } = f.ctx.session.auth;
  const attributes = { ...current.attributes, scheduledOccurrenceId: "run", eventRunId: "event", googleCommentFileId: "file" };
  await f.wait("comment", { ...f.ctx.session, auth: { ...f.ctx.session.auth, current: { ...current, authenticator: "waka-web", attributes } } });
  assert.deepEqual(await f.listed(), ["comment"]);
  const [row] = await db.select().from(cache).where(eq(cache.cacheKey, f.ctx.session.id + "/comment"));
  assert.ok(Math.abs(row.expiresAt!.getTime() - Date.now() - GOOGLE_COMMENT_HOLD_MS) < 60_000);
});

test("the longer a card has waited, the less often its session is read", async t => {
  const f = await fixture(t);
  const read = async (id: string, daysOld: number, minutesSinceCheck: number) => {
    await saveWaitingApproval({ orgId: f.orgId, userId: f.userId, sessionId: id, interactionId: "card", channel: "web", title: "Send?",
      at: new Date(Date.now() - daysOld * 86_400_000).toISOString(), direct: true, room: null, url: null });
    await db.update(cache).set({ updatedAt: new Date(Date.now() - minutesSinceCheck * 60_000) }).where(eq(cache.cacheKey, id + "/card"));
    // These cards come after new ones, so the batch has room for whatever other test files left behind.
    const read: string[] = [];
    await sweepWaitingApprovals(async card => { read.push(card.sessionId); return true; }, undefined, 10_000);
    return read.includes(id);
  };
  assert.deepEqual([await read(randomUUID(), 0, 11), await read(randomUUID(), 10, 60), await read(randomUUID(), 10, 25 * 60)], [true, false, true]);
});

test("a title is one readable line", () => {
  assert.equal(approvalTitle("**Send** `report.pdf`?\nBody"), "Send report.pdf?");
  assert.equal(approvalTitle("Use snake_case_name * 2"), "Use snake_case_name * 2");
  assert.equal(approvalTitle("x".repeat(300)).length, 200);
});

test("a Slack card links to its own message, or to Waka when Slack gives no link", async t => {
  const f = await fixture(t);
  const fetch = globalThis.fetch;
  let works = true;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!url.pathname.endsWith("/chat.getPermalink")) return fetch(input, init);
    const body = new URLSearchParams(String(init?.body));
    return Response.json(works ? { ok: true, permalink: `https://x.slack.com/archives/${body.get("channel")}/p${body.get("message_ts")}` } : { ok: false, error: "message_not_found" });
  });
  const team = f.ctx.channel.metadata.teamId;
  assert.deepEqual(await slackCardPlace(team, "CPUBLIC", { channelId: "DCREATOR", ts: "1.2" }),
    { direct: false, room: "partners", url: "https://x.slack.com/archives/DCREATOR/p1.2" });
  works = false;
  const place = await slackCardPlace(team, "DCREATOR", { channelId: "DCREATOR", ts: "1.2" });
  assert.deepEqual([place.direct, place.room], [true, null]);
  assert.match(place.url!, /^https:\/\/slack\.com\/app_redirect\?app=AAPP&team=T/);
});
