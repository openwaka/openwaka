import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { after, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { dropTestOrgs, dropTestUsers, makeTestOrg, makeTestUser } from "@waka/db/testing";

import { splitDetails } from "@waka/protocol/approval-details";
import { claimDetails } from "../../lib/connector-approval-target";
import telegram from "../channels/telegram";
import { connectorTools } from "../integrations/connectors";
import { approvalCard } from "./approval-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/channels"));
const { registerInProcessRuntime } = requireEve("#execution/hosts.js");
after(() => db.$client.end());

const to = Array.from({ length: 120 }, (_, i) => `guest.${i + 1}@regional-office.example.test`);
const mail = { actionId: "gmail.send_email", input: { to, subject: "Visit", body: "See you" }, language: "en" };
const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }];

/** The real tool and the real Telegram channel, between a fake service and a fake chat. */
async function fixture(t: TestContext, { web = false, session: extra = {} } = {}) {
  const orgId = await makeTestOrg(), userId = await makeTestUser(), memberId = randomUUID();
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  await db.insert(tables.connection).values({ organizationId: orgId, ownerMemberId: memberId, remoteUserId: memberId, provider: "gmail",
    providerConfigId: "pc", remoteProjectId: "project", connectedAccountId: randomUUID(), accountLabel: "Work", status: "active" });
  const telegramUserId = String(randomInt(1e9, 1e10)), boundAt = new Date();
  await db.insert(tables.telegramBinding).values({ memberId, telegramUserId, boundAt });
  const current = memberAuth(web ? "waka-web" : "waka-telegram", { orgId, userId, memberId }, web ? {} : { telegramUserId, telegramBoundAt: boundAt.toISOString() });
  const session = { id: randomUUID(), auth: { current, initiator: current }, ...extra };
  const calls: { input: object }[] = [], answers: { interactionId: string; optionId: string; text: string }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    if (!String(url).endsWith("/mcp")) { calls.push(body); return Response.json({ data: { output: {} } }); }
    return Response.json({ jsonrpc: "2.0", id: body.id, result: { structuredContent: { action: { service: "gmail", actionId: mail.actionId, operationType: "write" } } } });
  });
  /** How many answers Eve refuses before it takes one, and the key of each it was given. */
  const eve = { down: 0, keys: [] as unknown[] };
  const drop = registerInProcessRuntime({ async dispatchSession(input: { sessionId: string; command: { payload: { answers: typeof answers }; idempotencyKey?: string } }) {
    eve.keys.push(input.command.idempotencyKey);
    if (eve.down > 0) { eve.down--; throw new Error("Eve is down"); }
    answers.push(...input.command.payload.answers);
    return { status: "accepted", sessionId: input.sessionId };
  } });
  t.after(async () => { drop(); await dropTestOrgs([orgId]); await dropTestUsers([userId]); });
  const tools = connectorTools({ NODE_ENV: "test", OOMOL_PERSONAL_API_KEY: "team", OOMOL_PROJECT_API_KEY: "project", OOMOL_PROJECT_ID: "project",
    OOMOL_CONNECTOR_BASE_URL: "https://connector.example.test" }, session as never)!;
  const ask = (input: Record<string, unknown> = { ...mail, scope: "personal" }, tool: "connector_execute_action" | "connector_execute_batch" = "connector_execute_action") =>
    approvalCard(tools[tool], input, { session, abortSignal: new AbortController().signal, getToken: async () => ({ token: "" }) });
  const posts: { text: string; reply_markup?: object }[] = [], state = {};
  /** What Telegram does with a message before it returns a receipt. */
  const chat: { takes: (text: string) => Promise<void> } = { takes: async () => {} };
  const adapter = Reflect.get(telegram, "adapter");
  const open = (card: ReturnType<typeof ask>, channelState: object = state) => adapter["interaction.opened"]({ data: {
    interactionId: "card-" + card.callId, subject: { callId: card.callId }, request: { kind: "approval", prompt: card.prompt(), options },
  } }, { state: channelState, session, telegram: { chatId: "7", chatType: "private", async post(message: { text: string }) {
    posts.push(message);
    await chat.takes(message.text);
    return { id: String(posts.length) };
  } } });
  return { session, calls, answers, posts, chat, eve, ask, open, call: [orgId, userId, session.id] as const };
}

test("one approval of a list sent ahead sends once, to everyone on it, and only with what was listed", async t => {
  const f = await fixture(t), card = f.ask();
  assert.equal(await card.request(), "user-approval");
  // Eve can ask the policy again at any time.
  assert.equal(await card.request(), "user-approval");
  await f.open(card);
  const list = f.posts.slice(0, -1), shown = f.posts.at(-1)!;
  assert.ok(list.length > 1 && list.every(message => !message.reply_markup) && shown.reply_markup);
  assert.deepEqual(list.flatMap(({ text }) => [...text.matchAll(/^\d+\. (.+)$/gm)].map(match => match[1])), to);
  assert.ok(shown.text.startsWith(`Send an email from the Work (personal) mailbox?\nThis affects 10 or more people or channels.\nSend email\nThe ${list.length} messages above show everything: 120 recipients.`));
  assert.equal((await card.answer()).status, "allowed");
  assert.equal(await card.request(), "user-approval", "the check after the answer changes nothing");
  await card.execute();
  assert.deepEqual(f.calls.map(call => call.input), [mail.input]);
  await assert.rejects(card.execute(), /Request fresh approval/);
  const other = f.ask({ ...mail, scope: "personal", input: { ...mail.input, to: [...to, "late@example.test"] } });
  await assert.rejects(other.execute(), /Request fresh approval/, "an approval belongs to its own call");
  assert.equal(f.calls.length, 1);
});

test("a message without a receipt leaves no card and nothing to approve, and the list is not sent again", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  f.chat.takes = async text => { if (text.includes("(2/")) throw new Error("Telegram did not answer"); };
  await f.open(card);
  assert.equal(f.posts.length, 2);
  assert.ok(f.posts.every(message => !message.reply_markup));
  const [declined] = f.answers;
  assert.deepEqual([f.answers.length, declined?.interactionId, declined?.optionId], [1, "card-" + card.callId, "deny"]);
  assert.match(declined!.text, /declined this itself.*Give the user this link to web chat/);
  f.chat.takes = async () => {};
  await f.open(card);
  await f.open(card, {});
  assert.equal(f.posts.length, 2);
  // Someone can type "approve" before the refusal is in.
  await card.answer();
  await assert.rejects(card.execute(), /Request fresh approval/);
  assert.equal(f.calls.length, 0);
});

/** The request is over: Waka declined it once, later tries show nothing more, and no answer sends anything. */
async function declined(f: Awaited<ReturnType<typeof fixture>>, card: ReturnType<typeof f.ask>, shown: number) {
  await f.open(card);
  await f.open(card, {});
  assert.deepEqual([f.posts.length, f.answers.map(answer => answer.optionId)], [shown, ["deny"]]);
  await card.answer();
  await assert.rejects(card.execute(), /Request fresh approval/);
  assert.equal(f.calls.length, 0);
}

test("when Setall cannot look up whether a list went out, it declines the request and sends no part of it", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  const down = async () => { throw new Error("The database is down"); };
  t.mock.method(db, "transaction", down, { times: 1 });
  t.mock.method(db, "execute", down, { times: 1 });
  await f.open(card);
  assert.equal(f.answers.length, 1);
  await declined(f, card, 0);
});

test("a decline that does not arrive is sent again, and only once counts", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  f.chat.takes = async () => { throw new Error("Telegram did not answer"); };
  f.eve.down = 1;
  await f.open(card);
  f.chat.takes = async () => {};
  assert.equal(f.eve.keys.length, 2);
  assert.equal(new Set(f.eve.keys).size, 1);
  await declined(f, card, 1);
});

test("a request that cannot be declined tells the person where to go, and the next try declines it without a list", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  f.chat.takes = async text => { if (text.includes("(2/")) throw new Error("Telegram did not answer"); };
  f.eve.down = 3;
  await f.open(card);
  assert.deepEqual([f.eve.keys.length, f.answers.length, f.posts.length], [3, 0, 3]);
  assert.match(f.posts[2]!.text, /^I couldn't show you everything here, so I haven't done anything\. Please ask me again in web chat: http\S+\/chat/);
  await declined(f, card, 3);
});

test("a list whose sender is gone is declined and not started over", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  assert.equal(await claimDetails(...f.call, card.callId), "send");
  await f.open(card);
  assert.equal(f.answers.length, 0, "it can still be on its way");
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 16 * 60_000 });
  await f.open(card);
  await declined(f, card, 0);
});

test("a list whose card does not arrive cannot be approved", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  f.chat.takes = async text => { if (text.startsWith("Send an email")) throw new Error("Telegram did not answer"); };
  await f.open(card);
  await declined(f, card, f.posts.length);
});

test("while the list is still going out, nothing can be approved and nobody else sends it", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  const reached = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  f.chat.takes = text => { if (!text.includes("(2/")) return Promise.resolve(); reached.resolve(); return release.promise; };
  const sending = f.open(card);
  await reached.promise;
  await f.open(card, {});
  assert.deepEqual([f.posts.length, f.answers.length], [2, 0]);
  await card.answer();
  release.resolve();
  await sending;
  assert.ok(f.posts.at(-1)!.reply_markup, "the early answer did not count, so the card asks");
  await card.answer();
  await card.execute();
  assert.equal(f.calls.length, 1);
});

test("a second look at a list that arrived shows the card alone", async t => {
  const f = await fixture(t), card = f.ask();
  await card.request();
  await f.open(card);
  const count = f.posts.length;
  await f.open(card);
  assert.equal(f.posts.length, count);
  await f.open(card, {});
  assert.equal(f.posts.length, count + 1);
  assert.equal(f.posts.at(-1)!.text, f.posts[count - 1]!.text);
});

test("a long batch sends the chosen items, and none before its details arrived", async t => {
  const f = await fixture(t);
  const items = [0, 1, 2].map(i => ({ actionId: mail.actionId, input: { ...mail.input, to: to.slice(i * 40, i * 40 + 40), subject: "Visit " + i } }));
  const card = f.ask({ service: "gmail", account: "Work", scope: "personal", items }, "connector_execute_batch");
  await card.request();
  const principal = f.session.auth.current;
  const chosen = { ...principal, attributes: { ...principal.attributes, batchSelection: "1,3", batchInteraction: undefined as unknown as string } };
  assert.equal((await card.answer("approve", chosen)).status, "rejected");
  await f.open(card);
  assert.match(f.posts.at(-1)!.text, /^Send 3 emails from the Work mailbox\?\nThe \d messages above show everything: 3 items\./);
  assert.equal((await card.answer("approve", chosen)).status, "allowed");
  await card.execute();
  assert.deepEqual(f.calls.map(call => call.input), [items[0]!.input, items[2]!.input]);
});

test("a list beyond the cap still moves to web chat, where nothing changes", async t => {
  const huge = { ...mail, scope: "personal", input: { ...mail.input, to: Array.from({ length: 8 }, (_, i) => to.map(address => i + address)).flat() } };
  assert.match(await (await fixture(t)).ask(huge).denial(), /exceed this chat.*link to web chat/);
  const helper = await fixture(t, { session: { parent: { sessionId: "main" } } });
  assert.match(await helper.ask().denial(), /exceed this chat/, "a helper session cannot post to the chat");
  const web = await fixture(t, { web: true }), card = web.ask();
  assert.equal(await card.request(), "user-approval");
  assert.deepEqual(splitDetails(card.prompt()).details, []);
});
