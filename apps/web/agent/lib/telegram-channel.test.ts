import { db, startTelegramBinding, tables, telegramMemberOf } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { after, before, beforeEach, test } from "node:test";

import { telegramWebhookSecret } from "../../lib/telegram-bot";
import telegram from "../channels/telegram";
import { linkedWelcome } from "./chat-link-copy";

const savedEnv = { ...process.env };
const savedFetch = globalThis.fetch;
const teams = ["Shop", "Cafe"].map((name) => ({ id: randomUUID(), name }));
const [shop, cafe] = teams as [typeof teams[number], typeof teams[number]];
const used = "That question was already answered or is no longer saved. If you still need it, please send it again.";
const question = "Which orders to Lisbon are late?";

type Button = { text: string; callback_data: string };
type Call = { method: string; chat_id?: string; text?: string; show_alert?: boolean; reply_markup?: { inline_keyboard: Button[][] } };
const calls: Call[] = [];
type Turn = { address: string; text: string; key?: string };
const turns: Turn[] = [];
const started = () => turns.length;
let failTurn = false;
let refuse = "";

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
    if (refuse && body.text?.startsWith(refuse)) return Response.json({ ok: false, error_code: 400, description: "Refused" }, { status: 400 });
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
    from: (address: string) => ({ send: async (message: unknown, options: { idempotencyKey?: string }) => {
      if (failTurn) throw new Error("Eve is down");
      turns.push({ address, text: typeof message === "string" ? message : JSON.stringify(message), key: options.idempotencyKey });
      return {};
    } }),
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
  const press = (button: Button, updateId?: number) => deliver({ callback_query: {
    id: "press", from, data: button.callback_data, message: { message_id: 77, date: 1, chat: { id, type: "private" }, text: "card" },
  } }, updateId);
  const link = async (team = shop) => say("/start " + (await startTelegramBinding(team.id)).code);
  const posts = () => calls.filter((call) => call.method === "sendMessage" && call.chat_id === String(id));
  const buttons = () => posts().at(-1)?.reply_markup?.inline_keyboard[0] ?? [];
  return { id, say, press, link, posts, buttons };
}

test("a question asked before linking runs once when its button is pressed", async () => {
  const { id, say, press, link, posts, buttons } = person();
  await say("What sold best?");
  await say(question);
  assert.match(posts().at(-1)!.text!, /link your Telegram account/);
  await link();
  assert.equal(posts().at(-1)!.text, `Linked to Shop. You wrote: "${question}". Shall I go on with it now?`);
  const [yes, no] = buttons();
  assert.deepEqual([yes!.text, no!.text], ["Do it now", "Not now"]);
  assert.ok([yes!, no!].every(({ callback_data }) => Buffer.byteLength(callback_data) <= 64));
  assert.equal(started(), 0);
  calls.length = 0;
  await press(yes!, 9_001);
  assert.equal(turns.length, 1);
  assert.match(turns[0]!.text, /Which orders to Lisbon are late\?/);
  assert.equal(turns[0]!.key, "9001");
  assert.ok(turns[0]!.address.includes(shop.id));
  assert.ok(calls.some(({ method, text }) => method === "answerCallbackQuery" && !text) && calls.some(({ method }) => method === "editMessageReplyMarkup"));
  // Telegram delivers the press again, or the person presses the other button.
  for (const button of [yes!, no!]) {
    calls.length = 0;
    await press(button, 9_001);
    assert.deepEqual(calls.filter(({ method }) => method === "answerCallbackQuery").map(({ text, show_alert }) => [text, show_alert]), [[used, true]]);
  }
  assert.equal(turns.length, 1);
  assert.equal((await telegramMemberOf(String(id)))?.memberId, shop.id);
});

test("a typed yes runs the question, also as a reply to the card, and Not now drops it", async () => {
  const typed = person();
  await typed.say(question);
  await typed.link();
  await typed.say("Yes!", { date: Math.floor(Date.now() / 1_000) - 60 });
  assert.equal(started(), 0, "a yes from before the offer is ignored");
  await typed.say("Yes!", { reply_to_message: { message_id: 1, date: 1, chat: { id: typed.id, type: "private" }, text: "Linked to Shop" } });
  assert.equal(turns.length, 1);
  assert.ok(turns[0]!.text.includes(question) && !/yes|Linked to/i.test(turns[0]!.text), turns[0]!.text);
  await typed.say("yes");
  assert.match(turns[1]!.text, /yes/);

  turns.length = 0;
  const declined = person();
  await declined.say(question);
  await declined.link();
  const [yes, no] = declined.buttons();
  await declined.press(no!);
  assert.equal(declined.posts().at(-1)!.text, "Okay. Send me a message whenever you need something.");
  await declined.press(yes!);
  assert.equal(started(), 0);
});

test("another message or a photo drops the question and runs as itself", async () => {
  for (const [text, over] of [["What can you do?", {}], ["", { text: undefined, caption: "yes", photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] }]] as const) {
    turns.length = 0;
    const { say, press, link, buttons } = person();
    await say(question);
    await link();
    const [yes] = buttons();
    await say(text, over);
    assert.equal(turns.length, 1);
    await press(yes!);
    assert.ok(turns.length === 1 && !turns[0]!.text.includes(question));
  }
});

test("the question follows a move, and the first team's buttons stop working", async () => {
  const { say, press, link, posts, buttons } = person();
  await say(question);
  await say("/start");
  await link(shop);
  const [first] = buttons();
  await link(cafe);
  assert.match(posts().at(-1)!.text!, /\/confirm_move/);
  await press(first!);
  await say("/confirm_move");
  assert.match(posts().at(-1)!.text!, /^Linked to Cafe\. You wrote: "Which orders to Lisbon are late\?"/);
  const [second] = buttons();
  await press(first!);
  assert.equal(started(), 0);
  await press(second!);
  assert.ok(turns.length === 1 && turns[0]!.address.includes(cafe.id) && turns[0]!.text.includes(question));
});

test("nobody else, no group and no unlinked sender can run the question", async () => {
  const asker = person();
  await asker.say(question);
  await asker.link();
  const [yes] = asker.buttons();
  const other = person();
  await other.say("Something else");
  await other.link(cafe);
  await other.press(yes!);
  await asker.say("yes", { chat: { id: -100, type: "supergroup" } });
  assert.equal(started(), 0);
  await db.delete(tables.telegramBinding).where(eq(tables.telegramBinding.memberId, shop.id));
  await asker.press(yes!);
  await asker.say("yes");
  assert.match(asker.posts().at(-1)!.text!, /link your Telegram account/);
  assert.equal(started(), 0);
});

test("a question that cannot start is not saved any more, and an offer that cannot be sent is closed", async () => {
  const failed = person();
  await failed.say(question);
  await failed.link();
  const [yes] = failed.buttons();
  failTurn = true;
  await failed.press(yes!).finally(() => { failTurn = false; });
  assert.equal(failed.posts().filter(({ text }) => text === used).length, 1);
  await failed.press(yes!);
  assert.equal(started(), 0);

  const unsent = person();
  await unsent.say(question);
  refuse = "Linked to";
  await unsent.link().finally(() => { refuse = ""; });
  await unsent.say("yes");
  assert.ok(turns.length === 1 && !turns[0]!.text.includes(question));
});

test("someone whose yes meets a database error before the hand-over is asked once to send the question again", async (t) => {
  for (const answer of ["press", "type"] as const) {
    const { say, press, link, posts, buttons } = person();
    await say(question);
    await link();
    const [yes] = buttons();
    const before = posts().length;
    // The member is found while the answer is read. The lookup Eve waits for, after the question is deleted, fails.
    let taken = false;
    const query = db.$client.query.bind(db.$client) as (...args: unknown[]) => Promise<unknown>;
    const down = t.mock.method(db.$client, "query", ((...args: unknown[]) => {
      const text = typeof args[0] === "string" ? args[0] : (args[0] as { text: string }).text;
      if (/^delete from "chat_state_cache"/i.test(text)) taken = true;
      else if (taken && text.includes('"telegram_binding"')) return Promise.reject(new Error("The database is down"));
      return query(...args);
    }) as never);
    await (answer === "press" ? press(yes!) : say("yes")).finally(() => down.mock.restore());
    assert.ok(taken);
    assert.equal(started(), 0);
    assert.deepEqual(posts().slice(before).map(({ text }) => text), [used], answer);
  }
});

test("without a question the welcome is unchanged, and a photo is asked for again", async () => {
  const quiet = person();
  await quiet.link();
  assert.equal(quiet.posts().at(-1)!.text, linkedWelcome.en("Shop"));
  const photo = person();
  await photo.say("", { text: undefined, photo: [{ file_id: "p", file_unique_id: "p", width: 1, height: 1 }] });
  await photo.link();
  assert.equal(photo.posts().at(-1)!.text, linkedWelcome.en("Shop") +
    "\nI couldn't keep your last message because it had a file or was too long. Please send it again.");
});
