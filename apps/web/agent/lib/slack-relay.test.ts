import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { setTimeout } from "node:timers/promises";
import { db, deleteUserDatabaseRecords, tables, transaction } from "@waka/db";
import { dropTestUsers, makeTestMember } from "@waka/db/testing";
import { and, eq } from "drizzle-orm";

import { captureProductEvents } from "../../lib/analytics/capture-fixture";
import { LOCALES } from "../../lib/locale";
import { invalidateSlackConnections } from "../../lib/slack-connection";
import relayNote from "../instructions/slack-relay";
import answerTool from "../tools/answer_slack_dm";
import { scriptedDecisions } from "./decision-fixture";
import { claimSlackRelay, openSlackRelays, readSlackRelay, rememberSlackRelay, type SlackRelay } from "./slack-proactive-cache";
import { deliverRelayAnswer, prepareRelayAnswer } from "./slack-relay";
import { relayMessage, relayQuestion, slackRelayCard, type RelayOption } from "./slack-relay-card";
import { slackWorkspace } from "./slack-room-fixture";
import { clearSlackThreadCache, pruneExpiredSlackThreadCache } from "./slack-thread-cache";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");
const { renderRequestCard } = requireEve("#channels/slack/request-card-render.js");
after(() => db.$client.end());

const ASKER = "UASKER0001", ORIGIN = "CORIGIN001", THREAD = "1798000000.000100";
const LINK = `https://example.slack.com/archives/${ORIGIN}/p1798000000000100`;
/** What must never reach the person who answers when they are not in the channel. */
const PRIVATE = new RegExp(`${ORIGIN}|secret-deal|${THREAD}|${LINK}`);
const BOTH = ["post_in_thread", "tell_privately"];

/** The person in the DM is USENDER, who was asked by ASKER from a thread in ORIGIN. */
async function setup(t: TestContext) {
  invalidateSlackConnections();
  const userId = randomUUID(), email = userId + "@example.test";
  const workspace = await slackWorkspace(t, { [ASKER]: email });
  await db.insert(tables.user).values({ id: userId, name: "Alex", email, emailVerified: true });
  await makeTestMember(workspace.orgId, userId);
  t.after(() => dropTestUsers([userId]));
  const askerId = `m-${workspace.orgId}-${userId}`;
  const ctx = workspace.makeContext("DDM");
  const auth = ctx.session.auth;
  const team = ctx.channel.metadata.teamId;
  const connection = (await db.query.slackConnection.findFirst({ where: { slackTeamId: team } }))!;
  const origin = {
    channel: { is_channel: true, is_private: false, is_shared: false, is_ext_shared: false, is_member: true, is_archived: false } as Record<string, unknown>,
    members: ["UBOT", "USENDER", ASKER], guests: [] as string[], error: "", limited: false,
    post: (): Response | Promise<Response> => Response.json({ ok: true, channel: ORIGIN, ts: "1798000001.000100" }),
  };
  const calls: { op: string; fields: Record<string, string> }[] = [];
  const previous = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "slack.com") return previous(input, init);
    const raw = String(init?.body), op = url.pathname.split("/").at(-1)!;
    const fields: Record<string, string> = raw.startsWith("{") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    calls.push({ op, fields });
    if (op === "chat.postMessage") return origin.post();
    if (op === "chat.getPermalink") return Response.json({ ok: true, permalink: LINK });
    if (op === "users.list") return Response.json(origin.limited ? { ok: false, error: "ratelimited" } : { ok: true, members: ["UBOT", "USENDER", ASKER, "UGUEST"].map(id => (
      { id, team_id: team, is_bot: id === "UBOT", is_restricted: origin.guests.includes(id) })) });
    if (op === "users.info" && origin.guests.includes(fields.user!)) {
      return Response.json({ ok: true, user: { id: fields.user, team_id: team, is_restricted: true, profile: { email } } });
    }
    if (fields.channel !== ORIGIN) return previous(input, init);
    if (origin.error) return Response.json({ ok: false, error: origin.error });
    if (op === "conversations.info") return Response.json({ ok: true, channel: { id: ORIGIN, name: "secret-deal", ...origin.channel } });
    if (op === "conversations.members") return Response.json({ ok: true, members: origin.members });
    return previous(input, init);
  });
  const relay: SlackRelay = {
    orgId: workspace.orgId, dmTs: "1798000000.000900", question: "Does Friday work?", locale: "en", recipientName: "Chen",
    asker: { memberId: askerId, slackUserId: ASKER, name: "Alex" }, origin: { channelId: ORIGIN, threadTs: THREAD },
  };
  const ask = async (extra: Partial<SlackRelay> = {}, expiresAt?: Date) => {
    const id = randomUUID();
    assert.ok(await rememberSlackRelay(connection.id, "USENDER", id, { ...relay, ...extra }, expiresAt));
    return id;
  };
  const posts = () => calls.filter(({ op }) => op === "chat.postMessage").map(({ fields }) => fields);
  const press = (id: string, option: RelayOption, answer = "Friday works.") => deliverRelayAnswer(auth, id, answer, option, randomUUID());
  return { ...workspace, ctx, auth, askerId, askerUserId: userId, connection, origin, calls, relay, ask, posts, press };
}

/** The tool as the agent runs it. `respond` stands for the person in front of the card. */
async function runTool(f: Awaited<ReturnType<typeof setup>>, relay: string, answer: string, respond: (card: { prompt: string }) => unknown, signal = f.ctx.abortSignal, sendTo?: RelayOption) {
  const tool = await dynamicEvaluate(answerTool)(f.ctx);
  return tool.execute({ relay, answer, sendTo }, { ...f.ctx, abortSignal: signal, callId: randomUUID(), ask: async (card: { prompt: string }) => respond(card) });
}

test("one press posts the approved answer in the original thread, once", async t => {
  const f = await setup(t);
  const events = captureProductEvents(t);
  const id = await f.ask();
  let prompt = "";
  const result = await runTool(f, id, "Friday works.\n\n<!channel> @here See you at 10.", card => {
    prompt = card.prompt;
    assert.deepEqual(f.posts(), [], "nothing is sent before the press");
    return { status: "answered", optionId: "post_in_thread" };
  });
  assert.equal(result.status, "sent");
  const [post, ...more] = f.posts();
  assert.deepEqual(more, []);
  assert.deepEqual([post.channel, post.thread_ts, post.markdown_text], [ORIGIN, THREAD, `<@${ASKER}> Chen says:\n\nFriday works.\n\n here See you at 10.`]);
  assert.ok(prompt.includes(post.markdown_text!.replace(`<@${ASKER}>`, "@Alex")), "the card shows what is posted");
  assert.doesNotMatch(prompt, new RegExp(ASKER), "the card does not notify the person who asked");
  const { event, properties } = await events.next();
  assert.deepEqual([event, properties.choice, properties.outcome], ["waka_slack_relay_finished", "thread", "sent"]);
  assert.doesNotMatch(JSON.stringify(properties), /Friday|Alex|Chen|secret-deal|CORIGIN/);
  assert.match((await f.press(id, "post_in_thread")).next, /^This question is closed/);
  assert.match((await runTool(f, id, "Again", () => assert.fail("no card"))).next, /^This question is closed/);
  assert.equal(f.posts().length, 1);
});

test("the answer is passed on without a card only where the person asked to send it", async t => {
  const f = await setup(t);
  const { say, model, states } = scriptedDecisions(t, f.userId);
  say("Tell Alex Friday works");
  // The outcome of one call: what was sent, or "card".
  const answer = async (sendTo?: RelayOption) => {
    const sent = f.posts().length;
    let card = false;
    const result = await runTool(f, await f.ask(), "Friday works.", () => { card = true; return { status: "cancelled" }; }, undefined, sendTo);
    assert.equal(result.status, card ? "not_sent" : "sent");
    const posts = f.posts().slice(sent);
    assert.equal(posts.length, card ? 0 : 1);
    return card ? "card" : posts[0]!.channel;
  };
  assert.equal(await answer("tell_privately"), ASKER);
  assert.match(states.at(-1)!, /Tell Alex Friday works[^]*Reaches: only Alex, a colleague[^]*Does Friday work\?[^]*privately to Alex/);
  assert.equal(await answer("post_in_thread"), ORIGIN);
  assert.match(states.at(-1)!, /as a reply in the original thread/);
  assert.doesNotMatch(states.join(), PRIVATE);

  const asked = states.length;
  assert.equal(await answer(), "card", "they only answered");
  Object.assign(f.origin.channel, { is_private: true });
  f.origin.members = ["UBOT", ASKER];
  assert.equal(await answer("post_in_thread"), "card", "the card says that they are not in the channel");
  assert.equal(states.length, asked);
  assert.equal(await answer("tell_privately"), ASKER);
  for (const doubt of [{ asked: 0.64 }, { outward: 0.51 }, { error: true }]) {
    const before = { ...model };
    Object.assign(model, doubt);
    assert.equal(await answer("tell_privately"), "card", JSON.stringify(doubt));
    Object.assign(model, before);
  }
});

test("with two open questions from one person, each card shows which one it answers", async t => {
  const f = await setup(t);
  const release = await f.ask({ question: "Can we release\non Friday? <!here>" });
  const review = await f.ask({ question: "Can we do the pay review on Friday? " + "Details. ".repeat(60) });
  const prompts = await Promise.all([release, review].map(async id => {
    const card = await prepareRelayAnswer(f.auth, id, "Yes, Friday works.");
    assert.ok("prompt" in card);
    return card.prompt.split("\n\n");
  }));
  assert.deepEqual(prompts[0], ["**Tell Alex this answer?**", "> Can we release on Friday?", "@Alex Chen says: Yes, Friday works."]);
  assert.match(prompts[1]![1]!, /^> Can we do the pay review on Friday\? .{1,180}…$/, "a long question is cut");
  assert.equal(prompts[1]![2], prompts[0]![2]);
});

test("the private choice reaches only the person who asked, with a link only while they can open the channel", async t => {
  const f = await setup(t);
  f.origin.members = ["UBOT", "USENDER"];
  assert.equal((await f.press(await f.ask(), "tell_privately")).status, "sent", "anyone can open a public channel");
  f.origin.channel.is_private = true;
  const unlinked = await f.ask({ locale: "zh" });
  const card = await prepareRelayAnswer(f.auth, unlinked, "周五可以");
  assert.ok("options" in card);
  assert.deepEqual(card.options.map(option => option.id), ["tell_privately"], "they left the private channel");
  assert.equal((await f.press(unlinked, "post_in_thread")).status, "not_sent");
  assert.equal((await f.press(unlinked, "tell_privately", "周五可以")).status, "sent");
  assert.deepEqual(f.posts().map(post => [post.channel, post.thread_ts, post.markdown_text]), [
    [ASKER, undefined, `Chen answered: Friday works.\n\n[Original thread](${LINK})`],
    [ASKER, undefined, "Chen 回复了：周五可以"],
  ]);
});

test("a colleague who is not in the private channel learns only that there is one", async t => {
  const f = await setup(t);
  f.origin.channel.is_private = true;
  f.origin.members = ["UBOT", ASKER];
  const id = await f.ask();
  const note = await dynamicEvaluate(relayNote)(f.ctx);
  let card: unknown;
  const result = await runTool(f, id, "Friday works.", asked => {
    card = asked;
    return { status: "answered", optionId: "post_in_thread" };
  });
  assert.match(JSON.stringify(card), /The original thread is in a channel you are not in\./);
  assert.equal(result.status, "sent");
  const again = await runTool(f, id, "Friday works.", () => assert.fail("no card"));
  assert.doesNotMatch(JSON.stringify([note, card, result, again]), PRIVATE);
  assert.deepEqual(f.posts().map(post => post.channel), [ORIGIN]);
  f.origin.members.push("USENDER");
  assert.doesNotMatch(JSON.stringify(await prepareRelayAnswer(f.auth, await f.ask(), "Yes")), /not in/);
});

test("a thread that others can read now takes nothing, and the question stays open for a private answer", async t => {
  const f = await setup(t);
  const id = await f.ask();
  const reset = structuredClone({ channel: f.origin.channel, members: f.origin.members, guests: f.origin.guests });
  for (const [name, change] of Object.entries({
    shared: { channel: { ...reset.channel, is_ext_shared: true } },
    guest: { members: [...reset.members, "UGUEST"], guests: ["UGUEST"] },
    archived: { channel: { ...reset.channel, is_archived: true } },
    removed: { channel: { ...reset.channel, is_member: false } },
    group: { channel: { ...reset.channel, is_mpim: true } },
  })) {
    Object.assign(f.origin, structuredClone({ ...reset, ...change }));
    const result = await f.press(id, "post_in_thread");
    assert.deepEqual([result.status, /private message instead/.test(result.next)], ["not_sent", true], name);
    const card = await prepareRelayAnswer(f.auth, id, "Yes");
    assert.deepEqual("options" in card && card.options.map(option => option.id), ["tell_privately"], name);
    assert.ok("prompt" in card && card.prompt.includes("Chen answered: Yes") && !/not in/.test(card.prompt), name);
  }
  assert.deepEqual(f.posts(), []);
  Object.assign(f.origin, reset, { channel: { ...reset.channel, is_private: true } });
  const card = await prepareRelayAnswer(f.auth, id, "Yes");
  assert.deepEqual("options" in card && card.options.map(option => option.id), BOTH);
  f.origin.channel.is_private = false;
  assert.equal((await f.press(id, "post_in_thread")).status, "sent", "a private channel that became public is still the team's");
});

test("a check that Slack does not answer keeps the question open", async t => {
  const f = await setup(t);
  const id = await f.ask();
  f.origin.error = "ratelimited";
  for (const result of [await prepareRelayAnswer(f.auth, id, "Yes"), await f.press(id, "post_in_thread")]) {
    assert.match("next" in result ? result.next : "", /Try again in a minute/);
  }
  assert.deepEqual(f.posts(), []);
  f.origin.error = "";
  f.room.unavailable = "ratelimited";
  assert.match((await f.press(id, "tell_privately")).next, /Try again in a minute/);
  f.room.unavailable = false;
  assert.equal((await f.press(id, "post_in_thread")).status, "sent");
});

test("a busy workspace whose members were just confirmed still gets the card", async t => {
  const f = await setup(t);
  const id = await f.ask();
  const options = async () => {
    const card = await prepareRelayAnswer(f.auth, id, "Yes");
    return "options" in card ? card.options.map(option => option.id) : card;
  };
  assert.deepEqual(await options(), BOTH);
  f.origin.limited = true;
  assert.deepEqual(await options(), BOTH);
  f.origin.members.push("UGUEST");
  assert.match(JSON.stringify(await options()), /Try again in a minute/, "someone who was not confirmed yet");
});

test("deleting an account takes its open questions with it, and no one else's", async t => {
  const f = await setup(t);
  await f.ask();
  const kept = await f.ask({ asker: { ...f.relay.asker, memberId: f.memberId } });
  const other = { keyPrefix: "relay-test", cacheKey: randomUUID(), value: "not JSON" };
  await db.insert(tables.chatStateCache).values(other);
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.cacheKey, other.cacheKey)));
  await deleteUserDatabaseRecords({
    userId: f.askerUserId, email: f.askerUserId + "@example.test", waUserIds: [],
    keptMemberships: [{ organizationId: f.orgId, memberIds: [f.askerId], waUserId: null }],
  });
  assert.deepEqual((await openSlackRelays(f.connection.id, "USENDER")).map(row => row.id), [kept]);
});

test("nothing is sent once either person is no longer a full member of the team", async t => {
  const f = await setup(t);
  const id = await f.ask();
  const refused = async (name: string) => {
    for (const option of BOTH) assert.equal((await f.press(id, option as RelayOption)).status, "not_sent", name);
    assert.ok(!("prompt" in await prepareRelayAnswer(f.auth, id, "Yes")), name);
  };
  f.room.senderGuest = true;
  await refused("the colleague is a guest");
  f.room.senderGuest = false;
  f.origin.guests = [ASKER];
  await refused("the asker is a guest");
  f.origin.guests = [];
  await db.update(tables.member).set({ id: "m-again-" + f.askerUserId }).where(eq(tables.member.id, f.askerId));
  await refused("the asker left and joined again");
  await db.delete(tables.member).where(eq(tables.member.userId, f.askerUserId));
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: f.orgId, email: f.askerUserId + "@example.test" });
  await refused("the asker was removed");
  assert.deepEqual(f.posts(), []);
  assert.ok(await readSlackRelay(f.connection.id, "USENDER", id));
});

test("only the person who was asked can use a question, and only until it expires or Slack is disconnected", async t => {
  const f = await setup(t);
  const id = await f.ask();
  for (const slackUserId of ["UOTHER", "USENDE", ASKER]) {
    assert.equal(await readSlackRelay(f.connection.id, slackUserId, id), null);
    assert.equal(await claimSlackRelay(f.connection.id, slackUserId, id), null);
    assert.deepEqual(await openSlackRelays(f.connection.id, slackUserId), []);
  }
  const foreign = await f.ask({ orgId: "another-team" });
  const expired = await f.ask({}, new Date(Date.now() - 1_000));
  for (const other of [foreign, expired, randomUUID()]) {
    assert.match((await f.press(other, "post_in_thread")).next, /^This question is closed/);
    assert.match((await runTool(f, other, "Yes", () => assert.fail("no card"))).next, /^This question is closed/);
  }
  // Expire and prune a fresh question in one transaction so another test cannot prune it first.
  const cacheKey = `${f.connection.id}:USENDER:${await f.ask()}`;
  await transaction(async tx => {
    const cache = tables.chatStateCache;
    const question = and(eq(cache.keyPrefix, "openwaka:slack-relay"), eq(cache.cacheKey, cacheKey));
    const updated = await tx.update(cache).set({ expiresAt: new Date(0) }).where(question).returning({ key: cache.cacheKey });
    assert.deepEqual(updated, [{ key: cacheKey }]);
    assert.ok(await pruneExpiredSlackThreadCache(tx) >= 1);
    assert.deepEqual(await tx.select({ key: cache.cacheKey }).from(cache).where(question), []);
  });
  assert.deepEqual((await openSlackRelays(f.connection.id, "USENDER")).map(row => row.id).sort(), [id, foreign].sort());
  assert.deepEqual(await clearSlackThreadCache(f.connection.id), []);
  assert.deepEqual(await openSlackRelays(f.connection.id, "USENDER"), []);
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.id, f.connection.id));
  assert.equal(await rememberSlackRelay(f.connection.id, "USENDER", randomUUID(), f.relay), false);
  assert.deepEqual(f.posts(), []);
});

test("two presses for one question send one answer", async t => {
  const f = await setup(t);
  const id = await f.ask();
  const results = await Promise.all([f.press(id, "post_in_thread"), f.press(id, "tell_privately", "Another answer")]);
  assert.deepEqual(results.map(result => result.status).sort(), ["not_sent", "sent"]);
  assert.equal(f.posts().length, 1);
});

test("a clear refusal reopens the question, an unknown result never does", async t => {
  const f = await setup(t);
  const expiresAt = new Date(Date.now() + 3 * 24 * 60 * 60_000);
  const id = await f.ask({}, expiresAt);
  const post = f.origin.post;
  f.origin.post = () => Response.json({ ok: false, error: "is_archived" });
  assert.match((await f.press(id, "post_in_thread")).next, /Slack refused the message/);
  const row = await db.query.chatStateCache.findFirst({ where: { cacheKey: { like: `%:${id}` } } });
  assert.equal(new Date(row!.expiresAt!).getTime(), expiresAt.getTime());
  assert.deepEqual(await readSlackRelay(f.connection.id, "USENDER", id), f.relay);
  const timeout = AbortSignal.timeout.bind(AbortSignal);
  const short = t.mock.method(AbortSignal, "timeout", (ms: number) => timeout(ms === 15_000 ? 20 : ms));
  const hanging = () => new Promise<Response>(() => {});
  const busy = (wait: string) => () => new Response(null, { status: 429, headers: { "retry-after": wait } });
  for (const [name, ...responses] of [
    ["lost", () => Promise.reject(new Error("socket hang up"))],
    ["unsure", () => Response.json({ ok: false, error: "internal_error" })],
    ["hanging", hanging],
    ["busy, then hanging", busy("0"), hanging],
    ["busy, then sent after the wait ended", busy("0.1"), post],
  ] as [string, ...(typeof post)[]][]) {
    const posts = responses.length;
    const unknown = await f.ask();
    f.origin.post = () => responses.shift()!();
    const before = f.posts().length;
    const result = await f.press(unknown, "post_in_thread");
    assert.deepEqual([result.status, result.next], ["unconfirmed", "Delivery could not be confirmed. Check with the asker before sending again."], name);
    assert.match((await f.press(unknown, "post_in_thread")).next, /^This question is closed/, name);
    for (let i = 0; responses.length && i < 400; i++) await setTimeout(5);
    assert.equal(f.posts().length, before + posts, name);
  }
  f.origin.post = post;
  short.mock.restore();
  assert.equal((await f.press(id, "post_in_thread")).status, "sent");
});

test("a new message withdraws the card, but does not stop a delivery that was already chosen", async t => {
  const f = await setup(t);
  const id = await f.ask();
  for (const status of ["cancelled", "unavailable"]) {
    assert.deepEqual(await runTool(f, id, "Yes", () => ({ status })), { status: "not_sent", next: "Nothing was sent." });
  }
  assert.match((await runTool(f, id, "<!here>", () => assert.fail("no card"))).next, /no text to send/);
  assert.deepEqual(f.posts(), []);
  const turn = new AbortController();
  const result = await runTool(f, id, "Yes", () => {
    turn.abort();
    return { status: "answered", optionId: "post_in_thread" };
  }, turn.signal);
  assert.equal(result.status, "sent");
  assert.equal(f.posts().length, 1);
});

test("the background note lists the question of this thread, or the newest three, only in the person's own DM", async t => {
  const f = await setup(t);
  const day = (days: number) => new Date(Date.now() + days * 24 * 60 * 60_000);
  assert.equal(await dynamicEvaluate(relayNote)(f.ctx), null);
  const ids = [];
  for (const days of [1, 2, 3, 4]) ids.push(await f.ask({ dmTs: `${days}.5`, question: `Question ${days}` + "?".repeat(400) }, day(days)));
  const note = async (thread: string) => {
    const ctx = f.makeContext(thread.split(":")[0]!);
    Object.assign(ctx.session.auth.current.attributes, { slackThreadId: thread });
    return dynamicEvaluate(relayNote)(ctx);
  };
  const threaded = await note("DDM:1.5");
  assert.equal(threaded.role, "user");
  assert.deepEqual(ids.filter(id => threaded.content.includes(id)), [ids[0]]);
  assert.ok(threaded.content.length < 800, "a long question is cut");
  assert.match(threaded.content, /\(background, not a request\):\n- [\w-]+: "Alex" asked "Question 1\?/);
  const { content } = await note("DDM:777.7");
  assert.deepEqual(ids.filter(id => content.includes(id)), ids.slice(1));
  assert.ok(content.indexOf(ids[3]) < content.indexOf(ids[1]), "newest first");
  assert.doesNotMatch(content, PRIVATE);
  assert.equal(await note("CROOM:1.5"), null);
});

const interaction = (locale: (typeof LOCALES)[number], options: RelayOption[], answer: string, relay: SlackRelay) => ({
  interactionId: "i", status: "open",
  request: { kind: "question" as const, display: "confirmation" as const, ...relayQuestion(relay, locale, options, relayMessage(relay, options[0]!, answer)!, false) },
});

test("Eve accepts the card with the whole answer and full button labels in every language", async t => {
  const relay = { ...(await setup(t)).relay, asker: { memberId: "m", slackUserId: ASKER, name: "*Al<ex>* _Kim_ @here" } };
  const answer = "Ship <b> & [docs](https://example.com/a) ".repeat(60).slice(0, 2_000);
  for (const locale of LOCALES) for (const options of [BOTH, ["tell_privately"]] as RelayOption[][]) {
    const card = interaction(locale, options, answer, { ...relay, locale });
    for (const { label } of card.request.options) assert.ok(label.length <= 24, `${label} gets a button`);
    const render = (rest: object) => renderRequestCard(
      (shown: { interaction: typeof card }, next: (shown: object) => never) => slackRelayCard(shown.interaction, next(shown)),
      { interaction: { ...card, ...rest } },
    ).parts.controls.blocks as { type: string; text: string; elements: { action_id: string; value: string; text: { text: string } }[] }[];
    const [message, buttons, ...rest] = render({});
    assert.deepEqual(rest, []);
    assert.equal(message.type, "markdown", "Eve did not fall back to its own card");
    assert.ok(message.text.includes(answer.trim()), "nothing of the answer is cut or escaped");
    assert.deepEqual(buttons.elements.map(({ value }) => value), options);
    for (const { text } of buttons.elements) assert.ok(text.text.length <= 75);
    assert.match(buttons.elements.at(-1)!.text.text, /Alex Kim here/);
    const [ended, ...more] = render({ status: "settled", answer: { optionId: "tell_privately" } });
    assert.deepEqual(more, []);
    assert.ok(ended.text.startsWith(message.text) && ended.text.includes("✅"));
    const [closed] = render({ status: "settled" });
    assert.equal(closed.text, message.text);
  }
  const other = { controls: { blocks: [{ type: "card" }], text: "Which one?" } };
  for (const options of [undefined, [], [{ id: "post_in_thread", label: "Yes" }], [{ id: "toString", label: "No" }]]) {
    assert.equal(slackRelayCard({ status: "open", request: { prompt: "Which one?", options } }, other), other);
  }
});
