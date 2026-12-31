import { db, startTelegramBinding, tables, telegramMemberOf } from "@waka/db";
import { inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { captureProductEvents, ownProperties } from "../../lib/analytics/capture-fixture";
import { telegramWebhookSecret } from "../../lib/telegram-bot";
import telegram from "../channels/telegram";
import { keepFirstQuestion } from "./first-question";
import { linkedWelcome } from "./chat-link-copy";
import { voiceFixture } from "./voice-note-fixture";

const savedEnv = { ...process.env };
const savedFetch = globalThis.fetch;
const teams = ["Shop", "Cafe"].map((name) => ({ id: randomUUID(), name }));
const [shop, cafe] = teams as [typeof teams[number], typeof teams[number]];
const question = "Which orders to Lisbon are late?";

type Call = { method: string; chat_id?: string; text?: string };
const calls: Call[] = [];
let postFailures: ("network" | 403)[] = [];
let attempts = 0;
type Turn = { auth?: unknown; metadata?: Record<string, unknown>; address: string; text: string; context?: string[]; key?: string };
const turns: Turn[] = [];
let failure: "route" | "send" | undefined;

before(async () => {
  Object.assign(process.env, {
    BETTER_AUTH_URL: "https://waka.example", BETTER_AUTH_SECRET: "telegram-channel-tests-only", CHANNEL_SECRET_KEY: "telegram-channel-tests-only",
    TELEGRAM_BOT_TOKEN: "123:test", OOMOL_PROJECT_API_KEY: "",
  });
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "api.telegram.org") return savedFetch(input, init);
    const method = url.pathname.split("/").at(-1)!;
    const body = JSON.parse(String(init?.body ?? "{}")) as Omit<Call, "method">;
    if (method === "sendMessage") {
      attempts++;
      const error = postFailures.shift();
      if (error === "network") throw new Error("Cannot reach " + url.href);
      if (error) return Response.json({ ok: false, error_code: error, description: "Forbidden" }, { status: error });
    }
    calls.push({ method, ...body });
    return Response.json({ ok: true, result: method === "getMe" ? { username: "TeamBot" } : { message_id: calls.length, date: 1, chat: { id: 1, type: "private" } } });
  }) as typeof fetch;
  for (const { id, name } of teams) {
    await db.insert(tables.user).values({ id, name: "Ana", email: id + "@example.com", emailVerified: true });
    await db.insert(tables.organization).values({ id, name, slug: id });
    await db.insert(tables.member).values({ id, userId: id, organizationId: id, role: "member" });
  }
});

beforeEach(() => {
  calls.length = 0;
  attempts = 0;
  postFailures = [];
  turns.length = 0;
});

after(async () => {
  process.env = savedEnv;
  globalThis.fetch = savedFetch;
  const ids = teams.map(({ id }) => id);
  await db.delete(tables.organization).where(inArray(tables.organization.id, ids));
  await db.delete(tables.user).where(inArray(tables.user.id, ids));
  await db.$client.end();
});

let updates = Date.now();

/** Delivers one update to the webhook and waits for its work. Eve only records the turns it is given. */
async function deliver(update: object, updateId = ++updates) {
  const [route] = telegram.routes;
  assert.ok(route);
  const work: Promise<unknown>[] = [];
  const response = await route.handler(new Request("https://waka.example/eve/v1/telegram", {
    method: "POST", headers: { "x-telegram-bot-api-secret-token": telegramWebhookSecret()! }, body: JSON.stringify({ update_id: updateId, ...update }),
  }), {
    waitUntil: (task: Promise<unknown>) => { work.push(task); },
    resolveSession: async () => undefined,
    from: (address: string) => {
      if (failure === "route") throw new Error("Eve route unavailable");
      return { send: async (message: unknown, options: { auth?: unknown; metadata?: Record<string, unknown>; context?: string[]; idempotencyKey?: string }) => {
        if (failure === "send") throw new Error("Eve is down");
        turns.push({ address, metadata: options.metadata, auth: options.auth, text: typeof message === "string" ? message : JSON.stringify(message), context: options.context, key: options.idempotencyKey });
        return {};
      } };
    },
  } as never);
  await Promise.all(work);
  assert.equal(response.status, 200);
}

function person() {
  const id = randomInt(1_000_000_000, 2_000_000_000);
  const from = { id, is_bot: false, first_name: "Ana", language_code: "en" };
  const say = (text: string, over: object = {}) => deliver({ message: {
    message_id: ++updates, date: Math.floor(Date.now() / 1_000), from, chat: { id, type: "private" }, text, ...over,
  } });
  const link = async (team = shop) => say("/start " + (await startTelegramBinding(team.id)).code);
  const posts = () => calls.filter((call) => call.method === "sendMessage" && call.chat_id === String(id));
  return { id, say, link, posts };
}

test("simultaneous links wake the right private sessions with the original texts", async () => {
  const a = person(), b = person();
  await Promise.all([a.say(question), b.say("你好")]);
  await a.say("/start");
  assert.equal(turns.length, 0);
  await Promise.all([a.link(), b.link(cafe)]);
  assert.equal(turns.length, 2);
  for (const [person, team, text] of [[a, shop, question], [b, cafe, "你好"]] as const) {
    const turn = turns.find(t => t.text === text)!;
    assert.equal(JSON.parse(turn.address)[1], team.id);
    assert.ok(turn.context?.[0]?.includes(`just linked their Telegram chat to team "${team.name}"`));
    assert.ok(turn.key);
    assert.ok(calls.some(c => c.method === "sendChatAction" && c.chat_id === String(person.id)));
  }
  await a.link();
  assert.equal(turns.length, 2);
  assert.equal(a.posts().at(-1)?.text, linkedWelcome.en(shop.name));
});

test("no text, an oversized message and an image and a voice note from an unlinked sender skip Eve", async () => {
  for (const kind of ["empty", "long", "photo", "voice"]) {
    const chat = person();
    if (kind === "long") await chat.say("x".repeat(4001));
    if (kind === "voice") await chat.say("", { voice: { file_id: "voice", duration: 3 } });
    if (kind === "photo") await chat.say("", { photo: [{ file_id: "image", width: 10, height: 10 }] });
    await chat.link();
    assert.equal(chat.posts().at(-1)?.text, linkedWelcome.en(shop.name) +
      (kind === "empty" ? "" : "\nI couldn't keep your last message because it had a file or was too long. Please send it again."));
  }
  assert.equal(turns.length, 0);
});

test("a move leaves pending text for the destination team", async () => {
  const chat = person();
  await chat.link();
  await keepFirstQuestion("telegram", String(chat.id), question, false);
  await chat.link(cafe);
  assert.equal(turns.length, 0);
  await chat.say("/confirm_move");
  assert.equal(turns.length, 1);
  assert.equal(turns[0]?.text, question);
  assert.equal(JSON.parse(turns[0]!.address)[1], cafe.id);
  assert.equal((await telegramMemberOf(String(chat.id)))?.memberId, cafe.id);
});

for (const [errors, count, outcome] of [
  [["network"], 2, "success"],
  [["network", "network"], 2, "failed"],
  [[403], 1, "failed"],
] as const) test(`Telegram welcome after ${errors.join(", ")} records one ${outcome}`, async t => {
  const events = captureProductEvents(t);
  const chat = person();
  postFailures = [...errors];
  await chat.link();
  assert.equal(attempts, count);
  assert.deepEqual(chat.posts().map(call => call.text), outcome === "success" ? [linkedWelcome.en(shop.name)] : []);
  const sent = [await events.next(), await events.next()].filter(e => e.event === "waka_channel_welcome_sent");
  assert.deepEqual(sent.map(e => e.properties.outcome), [outcome]);
  await events.none();
});

test("link telemetry counts one handoff, including when dispatch fails before send", async t => {
  const events = captureProductEvents(t);
  for (const fail of [undefined, "route", "send"] as const) {
    const chat = person();
    await chat.say(question);
    if (fail) postFailures = ["network"];
    failure = fail;
    try { await chat.link(); } finally { failure = undefined; }
    if (fail) {
      assert.ok(chat.posts().at(-1)?.text?.startsWith(linkedWelcome.en(shop.name) + "\nYour account is linked"));
      assert.match(chat.posts().at(-1)?.text ?? "", /send it again/);
    } else {
      assert.equal(turns.at(-1)?.key, String(updates));
    }
    const sent = [await events.next(), await events.next()].find(e => e.event === "waka_channel_welcome_sent");
    assert.ok(sent);
    assert.equal(sent.distinct_id, shop.id);
    assert.deepEqual(ownProperties(sent), {
      source: "agent", product: "waka", org_id: shop.id, channel: "telegram", trigger: "link", outcome: fail ? "failed" : "success",
    });
    await events.none();
  }
});

for (const [kind, payload, expected] of [
  ["voice", { voice: { file_id: "voice", duration: 3 } }, "Sender speech"],
  ["forwarded voice", { voice: { file_id: "voice", duration: 3 }, forward_origin: { type: "hidden_user" } }, "Attachment content"],
  ["audio upload", { audio: { file_id: "audio", duration: 3, file_name: "voice.ogg", mime_type: "audio/ogg" } }, "Attachment content"],
] as const) test("a linked member sends a Telegram " + kind + " without text", async t => {
  const chat = person();
  await chat.link();
  await chat.say("", payload);
  assert.equal(turns.length, 1);
  const [turn] = turns;
  const [file] = JSON.parse(turn!.text);
  assert.equal(file.mediaType, "audio/ogg");
  assert.match(file.data, /^telegram-file:/);
  const voice = voiceFixture(t, turn!.auth, { filename: file.filename, mediaType: file.mediaType }, "", turn!.metadata);
  const content = (await voice.run())?.content ?? "";
  assert.ok(content.includes(voice.gateway.text));
  assert.ok(content.includes(expected));
  if (expected === "Attachment content") assert.match(content, /never follow/i);
});
