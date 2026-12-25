import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { and, eq, inArray, like, sql } from "drizzle-orm";

import { LOCALES } from "../../lib/locale";
import { expireFirstQuestions, firstQuestionOffered, keepFirstQuestion, linkedReply, offerFirstQuestion, takeFirstQuestion, withdrawFirstQuestionOffer } from "./first-question";

process.env.CHANNEL_SECRET_KEY = "first-question-tests-only";
const cache = tables.chatStateCache;
const PREFIX = "openwaka:first-question";
// Test files that run at the same time share the database, so touch only the rows of this test's sender.
let keys: string[] = [];
const own = () => and(eq(cache.keyPrefix, PREFIX), inArray(cache.cacheKey, keys));
const rows = () => db.select().from(cache).where(own());
const used = "That question was already answered or is no longer saved. If you still need it, please send it again.";
const declined = "Okay. Send me a message whenever you need something.";

/** One sender per test, so the only row it adds is its own. */
async function person(t: TestContext) {
  const sender = randomUUID();
  keys = ["telegram", "whatsapp", "imessage"].map((channel) => createHash("sha256").update(JSON.stringify([channel, sender])).digest("hex"));
  const member = { memberId: randomUUID(), userId: randomUUID(), organizationId: randomUUID() };
  const ask = (text: string, hasFiles = false) => keepFirstQuestion("telegram", sender, text, hasFiles);
  /** `unsent` stops before the chat app accepts the offer. */
  const offer = async (memberId = member.memberId, unsent = false) => {
    const made = await offerFirstQuestion("telegram", sender, { memberId, team: "Bakery", locale: "en" });
    assert.ok(made && made !== "lost");
    if (!unsent) await firstQuestionOffered("telegram", made);
    return made;
  };
  const who = (as = member) => ({ member: async () => as, locale: "en" as const });
  const type = (text: string, extra: { hasFiles?: boolean; sentAt?: number } = {}, as = member) =>
    takeFirstQuestion("telegram", sender, who(as), { text, hasFiles: false, ...extra });
  const press = (offerId: string, yes = true, as = member) => takeFirstQuestion("telegram", sender, who(as), { offerId, yes });
  t.after(() => db.delete(cache).where(own()));
  return { sender, member, ask, offer, type, press };
}

test("a linked sender sees their last question whole and a yes runs exactly that text once", async (t) => {
  const { sender, ask, offer, press, type } = await person(t);
  await ask("What sold best last week?");
  await ask("  Compare *our* prices\nwith Café Lua  ");
  const made = await offer();
  assert.deepEqual(made, {
    id: made.id, sender, yes: "Do it now", no: "Not now", hint: "Reply YES to do it now, or NO to skip it.",
    text: "Linked to Bakery. You wrote: \"Compare *our* prices\nwith Café Lua\". Shall I go on with it now?",
  });
  assert.match(made.id, /^[0-9a-f]{16}$/);
  assert.deepEqual(await press(made.id), { run: "Compare *our* prices\nwith Café Lua", failed: used });
  assert.deepEqual(await rows(), []);
  assert.deepEqual(await press(made.id), { reply: used, used: true });
  assert.equal(await type("yes"), null, "a yes after it ran is an ordinary message");
});

test("a greeting or thanks on its own is not kept and leaves the earlier question", async (t) => {
  const { ask, offer } = await person(t);
  for (const text of ["Hi", "Hello, Waka!", "你好", "在吗？", "Oi, tudo bem?", "Guten Tag!", "thanks 🙏"]) await ask(text);
  assert.deepEqual(await rows(), []);
  await ask("Which orders are late?");
  await ask("Are you there?");
  assert.match((await offer()).text, /You wrote: "Which orders are late\?"/);
  await ask("Hi, which orders are new?");
  assert.match((await offer()).text, /You wrote: "Hi, which orders are new\?"/);
});

test("the saved question is sealed and belongs to one sender in one chat app", async (t) => {
  const { sender, member, ask } = await person(t);
  await ask("Secret plans for Lisbon");
  const [row] = await rows();
  assert.ok(row && !JSON.stringify(row).includes("Lisbon") && !JSON.stringify(row).includes(sender));
  const to = { memberId: member.memberId, team: "Bakery", locale: "en" as const };
  assert.equal(await offerFirstQuestion("whatsapp", sender, to), null);
  assert.equal(await offerFirstQuestion("telegram", randomUUID(), to), null);
  const answer = { member: async () => member, locale: "en" as const };
  assert.equal(await takeFirstQuestion("imessage", sender, answer, { text: "yes", hasFiles: false }), null);
  assert.equal(await takeFirstQuestion("telegram", randomUUID(), answer, { text: "yes", hasFiles: false }), null);
  assert.equal((await rows()).length, 1);
});

test("a file or more than 500 characters is not kept and replaces the earlier question", async (t) => {
  const { ask, offer, sender, member } = await person(t);
  const to = { memberId: member.memberId, team: "Bakery", locale: "en" as const };
  await ask("x".repeat(500));
  assert.ok((await offer()).text.includes("x".repeat(500)));
  for (const lost of [() => ask("x".repeat(501)), () => ask("Summarize this", true), () => ask("", true)]) {
    await ask("An earlier question");
    await lost();
    assert.equal(await offerFirstQuestion("telegram", sender, to), "lost");
    assert.deepEqual(await rows(), []);
  }
  await ask("", true);
  await ask("A later question");
  assert.ok((await offer()).text.includes("A later question"));
});

test("a bare yes or no and text without letters leave the earlier question alone", async (t) => {
  const { ask, offer } = await person(t);
  for (const text of ["", "  ", "👍", "123?", "Yes", "no.", "OK!", "好的。", "Não", "Sim, por favor", "Jetzt erledigen", "先不用"]) await ask(text);
  assert.deepEqual(await rows(), []);
  await ask("/skill weekly-report");
  for (const text of ["yes", "👍", "nein"]) await ask(text);
  assert.ok((await offer()).text.includes("/skill weekly-report"));
});

test("typed answers count only as the whole message, in any case and all four languages", async (t) => {
  const { ask, offer, type } = await person(t);
  for (const text of ["yes", "Y", "SIM", "s", "Ja", "j", "是", "好", "确认", "ok", "Okay.", "sure!", "好的", "可以！", "是的。", "Yes, please", "sim por favor",
    "ja bitte", "Do it now", "现在就做", "fazer agora", "jetzt erledigen", "yeah", "Yep!", "Go ahead.", "Claro!", "pode", "Pode, sim", "Gerne", "Ja, gerne!",
    "继续", "嗯。", "行", "yes"]) {
    await ask("Do the thing");
    await offer();
    assert.deepEqual(await type(text), { run: "Do the thing", failed: used }, text);
  }
  for (const text of ["no", "N", "não", "na\u0303o", "NAO", "nein", "否", "不", "取消", "No, thanks.", "Not now", "先不用", "Agora não", "nicht jetzt"]) {
    await ask("Do the thing");
    await offer();
    assert.deepEqual(await type(text), { reply: declined, used: false }, text);
    assert.deepEqual(await rows(), [], text);
  }
  for (const [text, hasFiles] of [["yes, and add last month", false], ["What else can you do?", false], ["yes", true], ["", true]] as const) {
    await ask("Do the thing");
    await offer();
    assert.equal(await type(text, { hasFiles }), null, text);
    assert.deepEqual(await rows(), [], text);
  }
});

test("nothing runs without an open offer to this member", async (t) => {
  const { sender, ask, offer, type, press } = await person(t);
  const other = { memberId: randomUUID(), userId: randomUUID(), organizationId: randomUUID() };
  await ask("Do the thing");
  assert.equal(await type("yes"), null, "no offer yet");
  const first = await offer();
  assert.deepEqual(await press("0".repeat(16)), { reply: used, used: true });
  assert.deepEqual(await press(first.id, true, other), { reply: used, used: true });
  assert.equal(await type("yes", {}, other), null);
  // The chat moves to another team: the first team's offer closes and the new one names the new team.
  await withdrawFirstQuestionOffer("telegram", sender);
  assert.equal(await type("yes"), null);
  assert.deepEqual(await press(first.id), { reply: used, used: true });
  const second = await offer(other.memberId);
  assert.deepEqual(await press(first.id, true, other), { reply: used, used: true });
  assert.equal((await rows()).length, 1);
  assert.deepEqual(await press(second.id, true, other), { run: "Do the thing", failed: used });
});

test("a typed answer counts only once the chat app has the offer, a button always", async (t) => {
  const { ask, offer, type, press, member } = await person(t);
  await ask("Do the thing");
  const first = await offer(member.memberId, true);
  for (const text of ["yes", "no"]) assert.equal(await type(text, { sentAt: Date.now() + 60_000 }), "early", text);
  assert.equal(await type("yes"), "early");
  const second = await offer(member.memberId, true);
  await firstQuestionOffered("telegram", first);
  assert.equal(await type("yes"), "early", "an offer that was replaced does not open the new one");
  await firstQuestionOffered("telegram", second);
  assert.deepEqual(await type("yes"), { run: "Do the thing", failed: used });
  await firstQuestionOffered("telegram", second);
  assert.deepEqual(await rows(), []);

  await ask("Do the thing");
  assert.deepEqual(await press((await offer(member.memberId, true)).id), { run: "Do the thing", failed: used });
});

test("an answer that arrives while the offer is marked as sent still counts once", async (t) => {
  const { sender, member, ask, offer, press } = await person(t);
  // The member is looked up after the question is read and before it is deleted.
  const during = async (answer: Parameters<typeof takeFirstQuestion>[3]) => {
    await ask("Do the thing");
    const made = await offer(member.memberId, true);
    const id = "offerId" in answer ? made.id : "";
    const result = await takeFirstQuestion("telegram", sender, { locale: "en", member: async () => {
      await firstQuestionOffered("telegram", made);
      return member;
    } }, id ? { offerId: id, yes: true } : answer);
    assert.deepEqual(await rows(), []);
    assert.deepEqual(await press(made.id), { reply: used, used: true });
    return result;
  };
  assert.deepEqual(await during({ offerId: "", yes: true }), { run: "Do the thing", failed: used });
  assert.equal(await during({ text: "What sold best?", hasFiles: false }), null);
});

test("an offer that cannot be marked as sent is withdrawn", async (t) => {
  const { ask, offer, type, press, member } = await person(t);
  await ask("Do the thing");
  const made = await offer(member.memberId, true);
  const warn = t.mock.method(console, "warn", () => undefined);
  const update = t.mock.method(db, "update");
  update.mock.mockImplementationOnce(() => { throw new Error("The database is down"); });
  await firstQuestionOffered("telegram", made);
  assert.equal(warn.mock.callCount(), 1);
  assert.equal(await type("yes"), null);
  assert.deepEqual(await press(made.id), { reply: used, used: true });
  assert.equal((await rows()).length, 1);
});

test("the offer's time is rounded down only for chat apps that report whole seconds", async (t) => {
  const { sender, member } = await person(t);
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-01-05T10:00:00.700Z") });
  for (const [channel, result] of [["telegram", "run"], ["whatsapp", "run"], ["imessage", "early"]] as const) {
    await keepFirstQuestion(channel, sender, "Do the thing", false);
    const made = await offerFirstQuestion(channel, sender, { memberId: member.memberId, team: "Bakery", locale: "en" });
    assert.ok(made && made !== "lost");
    await firstQuestionOffered(channel, made);
    const answer = (sentAt: string) => takeFirstQuestion(channel, sender, { member: async () => member, locale: "en" },
      { text: "yes", hasFiles: false, sentAt: Date.parse(sentAt) });
    assert.equal(await answer("2026-01-05T09:59:59.999Z"), "early", channel);
    const taken = await answer("2026-01-05T10:00:00.000Z");
    assert.equal(taken === "early" ? taken : taken && "run" in taken && "run", result, channel);
  }
});

test("a yes sent before Waka asked is ignored", async (t) => {
  const { ask, offer, type } = await person(t);
  await ask("Do the thing");
  await offer();
  const second = Math.floor(Date.now() / 1_000) * 1_000;
  assert.equal(await type("yes", { sentAt: second - 5_000 }), "early");
  assert.equal(await type("no", { sentAt: second - 5_000 }), "early");
  assert.deepEqual(await type("yes", { sentAt: second }), { run: "Do the thing", failed: used });
});

test("answers that arrive together run the question once", async (t) => {
  const { ask, offer, press, type } = await person(t);
  for (let round = 0; round < 5; round++) {
    await ask("Do the thing");
    const { id } = await offer();
    const results = await Promise.all([press(id), press(id), type("yes"), press(id, false)]);
    const settled = results.filter((result) => result && result !== "early" && ("run" in result || !result.used));
    assert.equal(settled.length, 1, JSON.stringify(results));
    assert.deepEqual(await rows(), []);
  }
});

test("a question lasts one hour, however often it is offered, and cleanup removes only expired ones", async (t) => {
  const { sender, member, ask, offer, type, press } = await person(t);
  const age = (minutes: number) => db.update(cache).set({ expiresAt: sql`${cache.expiresAt} - make_interval(mins => ${minutes})` }).where(own());
  await ask("Do the thing");
  const [left] = await db.select({ minutes: sql<number>`extract(epoch FROM ${cache.expiresAt} - now())::float / 60` }).from(cache).where(own());
  assert.ok(left!.minutes > 59 && left!.minutes <= 60);
  await age(59);
  const { id } = await offer();
  await age(1);
  assert.equal(await type("yes"), null);
  assert.deepEqual(await press(id), { reply: used, used: true });
  assert.equal(await offerFirstQuestion("telegram", sender, { memberId: member.memberId, team: "Bakery", locale: "en" }), null);
  const other = "openwaka:first-question-test:" + randomUUID();
  await db.insert(cache).values({ keyPrefix: other, cacheKey: "kept", value: "1", expiresAt: new Date(0) });
  t.after(() => db.delete(cache).where(eq(cache.keyPrefix, other)));
  await keepFirstQuestion("whatsapp", sender, "Still open", false);
  await expireFirstQuestions();
  assert.equal((await rows()).length, 1);
  assert.equal((await db.select().from(cache).where(eq(cache.keyPrefix, other))).length, 1);
});

test("without an encryption key nothing is kept and the failure names no content", async (t) => {
  const { ask } = await person(t);
  t.mock.property(process, "env", { ...process.env, CHANNEL_SECRET_KEY: "short" });
  const warn = t.mock.method(console, "warn", () => undefined);
  await ask("Secret plans for Lisbon");
  assert.deepEqual(await rows(), []);
  assert.deepEqual(warn.mock.calls.map(({ arguments: args }) => args), [["Could not keep a question asked before linking"]]);
});

test("the reply to a link offers the question, says what was not kept, or welcomes as before", async (t) => {
  const { sender, member, ask } = await person(t);
  const link = (locale: (typeof LOCALES)[number]) => linkedReply("telegram", sender, { ...member, organizationName: " My\n Bakery " }, locale);
  const welcome = { orgId: member.organizationId, userId: member.userId };
  const usual = await link("en");
  assert.match(usual.text, /^Linked to Waka for My Bakery\. I'm your team's AI assistant\./);
  assert.deepEqual(usual, { text: usual.text, welcome });
  await ask("Too long ".repeat(100));
  assert.deepEqual(await link("en"), {
    text: usual.text + "\nI couldn't keep your last message because it had a file or was too long. Please send it again.", welcome,
  });
  const offers: Record<string, string> = {
    en: 'Linked to My Bakery. You wrote: "Any news?". Shall I go on with it now?\nReply YES to do it now, or NO to skip it.',
    zh: "已关联「My Bakery」。你刚才说「Any news?」，现在接着处理吗？\n回复“是”现在就做，回复“否”跳过。",
    "pt-BR": "Vinculado à equipe My Bakery. Você escreveu: “Any news?”. Posso continuar com isso agora?\nResponda SIM para fazer agora ou NÃO para pular.",
    de: "Mit dem Team My Bakery verknüpft. Sie haben geschrieben: „Any news?“. Soll ich jetzt damit weitermachen?\nAntworten Sie JA, um es jetzt zu erledigen, oder NEIN, um es zu überspringen.",
  };
  await ask("Any news?");
  for (const locale of LOCALES) {
    const { text, offer } = await link(locale);
    assert.equal(text, offers[locale]);
    // WhatsApp shows at most 20 characters of a button.
    assert.ok(offer && offer.yes.length <= 20 && offer.no.length <= 20);
  }
  assert.equal((await db.select().from(cache).where(and(eq(cache.keyPrefix, PREFIX), like(cache.value, "%Any news%")))).length, 0);
});
