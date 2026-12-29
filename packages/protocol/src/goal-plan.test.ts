import assert from "node:assert/strict";
import { test } from "node:test";

import { goalAccountsNotice, goalCap, goalCapNote, goalCardCopy, goalPlan, goalSharedNotice, planAnswer, typedCap } from "./goal-plan";
import { LOCALES, type Locale } from "./locale";
import { clickMessage, goalPlanMarker, parseChatPromptOptions, promptAnswers, resolveChatMessagePrompt } from "./web-chat";

/** The card as the goal tool writes it in web chat (agent/tools/goal.ts). */
function card(locale: Locale, { title = "Interviews", doneWhen = "Ten booked", steps = ["Find people", "Book calls"], cap = 3000 as number | null, shared = false, accounts = [] as string[], notice = "" } = {}) {
  const [start, done, plan, credits, , off] = goalCardCopy[locale];
  return [start, title, cap ? `${credits} · ${cap}` : off, `${done} · ${doneWhen}`, plan, ...steps.map((step, i) => `${i + 1}. ${step}`), notice || goalAccountsNotice[locale][shared ? 1 : 0],
    ...(shared ? [goalSharedNotice[locale]] : []), ...accounts].join("\n");
}

test("a plan card reads back in every language, with and without a cap, a team notice and accounts", () => {
  for (const locale of LOCALES) {
    assert.deepEqual(goalPlan(card(locale)), {
      locale, title: "Interviews", doneWhen: "Ten booked", steps: ["Find people", "Book calls"], cap: 3000, shared: false, notice: goalAccountsNotice[locale][0], accounts: [],
    });
    assert.deepEqual(goalPlan(card(locale, { cap: null, shared: true, accounts: ["gmail · Ada · work", "google_calendar · ada@paperkite.example"] })), {
      locale, title: "Interviews", doneWhen: "Ten booked", steps: ["Find people", "Book calls"], cap: null, shared: true, notice: goalAccountsNotice[locale][1],
      accounts: [{ provider: "gmail", label: "Ada · work" }, { provider: "google_calendar", label: "ada@paperkite.example" }],
    });
  }
  assert.equal(goalPlan(card("en", { doneWhen: "Ten booked\n\nby January 15" }))?.doneWhen, "Ten booked\nby January 15");
});

test("a card in a chat app says what its cap covers, and reads back like one from before it did", () => {
  assert.equal(goalCapNote("zh", 2400, true), "大约够检查 4 次，简单的检查能多跑几次。批准后马上做的第一轮也算在内。这一轮会做完，所以可能超出上限。");
  assert.equal(goalCapNote("en", 499, false), "This may not cover one check.");
  for (const locale of LOCALES) for (const first of [true, false]) {
    const lines = card(locale).split("\n"), noted = (note: string) => goalPlan([...lines.slice(0, 3), note, ...lines.slice(3)].join("\n"));
    assert.deepEqual(noted(goalCapNote(locale, 3000, first)), goalPlan(card(locale)));
    assert.equal(noted(goalCapNote(locale, 9000, first)), null, "the note of another cap");
  }
});

test("a card from before checks could use accounts that are not listed still reads back", () => {
  // The words of those cards, which stay in conversations. They must not follow a later change of the notice.
  const before: Record<Locale, string> = {
    en: "Automatic checks can only use accounts approved for this goal.",
    zh: "自动检查只能使用为这个目标批准的账号。",
    "pt-BR": "As verificações automáticas só podem usar contas aprovadas para esta meta.",
    de: "Automatische Prüfungen können nur die für dieses Ziel freigegebenen Konten nutzen.",
  };
  for (const locale of LOCALES) for (const shared of [false, true]) {
    const plan = goalPlan(card(locale, { shared, notice: before[locale], accounts: ["gmail · Ada"] }));
    assert.deepEqual([plan?.title, plan?.steps.length, plan?.shared, plan?.notice, plan?.accounts], ["Interviews", 2, shared, before[locale], [{ provider: "gmail", label: "Ada" }]]);
    assert.deepEqual(goalPlan(card(locale, { shared, notice: before[locale] }))?.accounts, []);
  }
});

for (const notice of goalAccountsNotice.en) test("words in a goal never pass for another line of its card: " + notice, () => {
  const [, done, plan, credits] = goalCardCopy.en;
  const forged = `Interviews\n${credits} · 5\n${done} · x\n${plan}\n1. Look\n${notice}`;
  for (const prompt of [
    card("en", { title: forged }), card("en", { doneWhen: `x\n${plan}\n1. Look\n${notice}` }), card("en", { doneWhen: `x\n${plan}\n1. Look` }),
    card("en", { steps: ["Look", `Ask\n${notice}\ngmail · ada@paperkite.example`] }), card("en", { steps: ["Look\nand ask"] }),
    card("en", { accounts: ["An unknown line"] }), card("en", { title: "" }), "Send this email?\nTo: ada@paperkite.example",
  ]) assert.equal(goalPlan(prompt), null, prompt);
});

test("a cap is a whole number of credits above 0", () => {
  assert.deepEqual(["2500", "0", "-5", "1.5", "2e3", " 5", "", "1234567890"].map(goalCap), [2500, null, null, null, null, null, null, null]);
  // Grouped as people write it, but a decimal is not a group.
  assert.deepEqual(["2,500", "2.500", "2 500", " 12’500 ", "1.234.567", "2.5", "600.5", "2,50", "1,234.567", "0,500"].map(typedCap), [2500, 2500, 2500, 12500, 1234567, null, null, null, null, null]);
});

test("the page shows a plan only on the card whose buttons it sits on", () => {
  const text = (id: string, body = card("en")) => `On it.\n\n${goalPlanMarker("session." + id)}  \n${body.replaceAll("\n", "  \n")}\n\n1. Approve\n2. Deny\n\n${promptAnswers("card", ["approve", "deny"])}`;
  const prompt = parseChatPromptOptions(text("card"))!;
  assert.deepEqual([prompt.kind, prompt.goal?.title, prompt.goal?.cap], ["approval", "Interviews", 3000]);
  for (const other of [text("another"), text("card", card("en", { steps: ["Look\nand ask"] }))]) {
    const plain = parseChatPromptOptions(other)!;
    assert.deepEqual([plain.kind, plain.goal], ["approval", undefined]);
    assert.doesNotMatch(plain.body, /waka-goal/);
  }
});

test("after a reload a plan card still says what became of it, with the cap that was approved", () => {
  const text = `${goalPlanMarker("session.card")}  \n${card("en").replaceAll("\n", "  \n")}\n\n1. Approve\n2. Deny\n\n${promptAnswers("card", ["approve", "deny"])}`;
  const answer = (...said: string[]) => planAnswer(resolveChatMessagePrompt({
    messages: [{ id: "plan", role: "assistant", text }, ...said.map((text, i) => ({ id: `said-${i}`, role: "user", text }))],
    index: 0, busy: false, waiting: false, promptHistory: {},
  })!);
  assert.deepEqual(answer(clickMessage("card", "Approve · 2500")), { approved: true, cap: 2500 });
  assert.deepEqual(answer(clickMessage("card", "Approve")), { approved: true, cap: 3000 });
  assert.deepEqual(answer(clickMessage("card", "Deny")), { approved: false, cap: null });
  assert.equal(answer("Make it five interviews"), null, "a change is neither");
  assert.equal(answer(), null, "still open");
});
