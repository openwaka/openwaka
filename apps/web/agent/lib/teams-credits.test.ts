import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";

import { budgetOffer, offeredBudget } from "../../lib/aisa-choices";
import { aisaPrice } from "../../lib/aisa-price";
import { LOCALES } from "../../lib/locale";
import credits from "../instructions/credits";
import { budgetPromptLine, defaultBudgetPromptLine, quotePromptLine } from "../tools/reminders";
import { buildLocalizedChatSdkApproval } from "./approval-ux";
import { socialApprovalPrompt, type SocialPrice, type SocialPromptInput } from "./social-approval-copy";
import { approvalCard, goalCard, settledCard } from "./teams-approval-card";
import { currentBoard } from "./goals";
import { teamsPrompt } from "./teams-credits";
import { teamsDestination } from "./teams-scheduled";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
const options = [{ id: "approve", label: "Yes" }, { id: "deny", label: "No" }];
const billing = (t: TestContext, on = "1", markup = "1") => {
  t.mock.reset();
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: on, WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: markup });
};
const texts = (card: unknown): string => JSON.stringify(card);

/** The same text as a card from before cards were written in credits. */
const older = <T>(t: TestContext, write: () => T, markup = "1") => {
  billing(t, "");
  const text = write();
  billing(t, "1", markup);
  return text;
};

test("a scheduled task's budget and quote are in credits, in every language, and older ones are rewritten for Teams", t => {
  const quote = { totalMicros: 73_400, callCount: 1 };
  for (const locale of LOCALES) {
    const write = () => [
      budgetPromptLine[locale](0), budgetPromptLine[locale](500_000), defaultBudgetPromptLine[locale](aisaPrice(300_000, locale)),
      quotePromptLine[locale]({ ...quote, mayExceedEstimate: true }), quotePromptLine[locale]({ ...quote, mayExceedEstimate: false }),
    ];
    const old = older(t, write), lines = write();
    for (const line of old) assert.match(line, /US\$0\./);
    for (const [i, amount] of ["0", "200", "120", "30", "30"].entries()) {
      assert.match(lines[i]!, new RegExp(`(?<!\\d)${amount} (credits|积分|créditos|Credits)`), lines[i]);
      assert.doesNotMatch(lines[i]!, /\$/, locale);
    }
    const task = ["Title?", "Keep offers under US$5."];
    assert.equal(teamsPrompt([...task, ...old].join("\n")), [...task, ...lines].join("\n"));
  }
});

test("a social card shows its price in credits, an older one is rewritten in Teams, and the post keeps its own prices", t => {
  billing(t);
  const input = (language: typeof LOCALES[number], price: SocialPrice) => ({
    call: { operation: { summary: "Create a post" }, pathParams: {}, body: {}, post: { kind: "create", delivery: "publish" } },
    accounts: [{ id: "a", platform: "x", name: "acme" }], removed: [], postStatus: null, posts: [], price, language,
    plan: { title: null, text: "Only US$9.99 today, from US$20 · US$5", media: [], cleared: [], other: [], targets: [], scheduledFor: null, timezone: null },
  }) as unknown as SocialPromptInput;
  for (const language of LOCALES) for (const kind of ["per_post", "fixed", "removal"] as const) {
    // A goal's card comes from web chat, which writes the same prompt with its own line breaks.
    for (const channel of ["waka-teams", "waka-web", "waka-slack", "waka-whatsapp"]) {
      const now = socialApprovalPrompt(input(language, { kind, micros: 15_000 }), channel);
      assert.match(now, /\b6 (credits|积分|créditos|Credits)/);
      assert.doesNotMatch(now, /US\$0/);
      assert.equal(teamsPrompt(now), now);
      if (channel !== "waka-teams" && channel !== "waka-web") continue;
      // A card from before teams paid for social posts can still be open.
      process.env.WAKA_BILLING = "0";
      const prompt = socialApprovalPrompt(input(language, { kind, micros: 15_000 }), channel);
      process.env.WAKA_BILLING = "1";
      assert.match(prompt, /US\$0\.015/);
      const shown = teamsPrompt(prompt);
      assert.doesNotMatch(shown, /US\$0\.015/);
      assert.match(shown, /\b6 (credits|积分|créditos|Credits)/);
      assert.ok(shown.includes("Only US$9.99 today, from US$20 · US$5"), shown);
    }
  }
});

test("the budget button names the exact amount in credits, also on a card that still says US$", t => {
  for (const markup of ["1", "1.25", "1.3", "3"]) for (const locale of LOCALES) for (const dollars of [1, 2, 5, 10, 20, 50, 60, 100, 250]) {
    const micros = dollars * 1_000_000, old = older(t, () => budgetOffer(locale, micros), markup), line = budgetOffer(locale, micros);
    assert.equal(old.split(" · ")[1], "US$" + dollars);
    assert.doesNotMatch(line, /\$/);
    const offer = offeredBudget("Create a video?\n" + line)!;
    assert.equal(offer.micros, micros);
    assert.ok(offer.label.includes(line.split(" · ")[1]!), offer.label);
    // A click sends back the words the card showed, so an open older card keeps them.
    assert.deepEqual([offeredBudget(old)?.micros, offeredBudget(old)?.label.includes("$" + dollars)], [micros, true]);
    // WhatsApp cuts a button off after 20 characters.
    const [, button] = buildLocalizedChatSdkApproval({ interactionId: "i", request: { kind: "approval", prompt: line, options } }, "waka", locale).buttons;
    assert.ok(button!.label.length <= 20 && button!.label.includes(line.split(" · ")[1]!.split(" ")[0]!), button!.label);
    assert.match(button!.id, new RegExp("budget-" + micros + "$"));
  }
  assert.equal(offeredBudget("Create a video?\nOptional conversation budget (7 days) · 401 credits"), null);
  assert.equal(offeredBudget("Create a video?\nOptional conversation budget (7 days) · 400 credits more"), null);
});

test("Teams shows credits on its cards, also for a request from before", t => {
  for (const locale of LOCALES) {
    const write = () => "Create a video?\n" + budgetOffer(locale, 3_000_000);
    for (const prompt of [older(t, write), write()]) {
      const card = approvalCard({ prompt, options }, { wakaCard: "id" }, locale)!;
      // The answer carries the same amount as in every other chat.
      assert.equal((card.actions as { data: { budget?: string } }[]).find(action => action.data.budget)?.data.budget, "3000000");
      const goal = goalCard({ title: "Video", url: "https://example.test" }, { kind: "approval", prompt, options }, {}, locale);
      for (const shown of [card, goal, settledCard(prompt, "Approved", locale)]) {
        assert.doesNotMatch(texts(shown), /\$/);
        assert.match(texts(shown), /1[.,]?200 (credits|积分|créditos|Credits)/);
      }
    }
  }
});

test("credits include the markup and round up, and a deployment without billing keeps US$", t => {
  const line = () => budgetPromptLine.en(101_000), old = older(t, line, "1.5");
  assert.equal(line(), "AIsa data budget: up to 61 credits per run");
  assert.equal(teamsPrompt(old), line());
  assert.equal(budgetPromptLine.en(100), "AIsa data budget: up to <1 credit per run");
  billing(t, "");
  assert.equal(line(), "AIsa data budget: up to US$0.101 per run");
  assert.equal(teamsPrompt(old), old);
  assert.match(texts(approvalCard({ prompt: budgetOffer("en", 3_000_000), options }, {}, "en")), /Approve up to US\$3/);
});

test("the model speaks of credits everywhere, and only in Teams it never names US$", async t => {
  billing(t);
  const read = async (authenticator: string) => {
    return JSON.stringify(await dynamicEvaluate(credits)({ session: { auth: { current: { authenticator, attributes: {} } } } }) ?? null);
  };
  assert.match(await read("waka-teams"), /never in US\$.*never give the rate.*US\$1 is 400 credits/);
  for (const other of ["waka-slack", "waka-web", "waka-whatsapp", "waka-telegram", "waka-imessage"])
    assert.match(await read(other), /in credits, not in US\$\. Give US\$ only when someone asks for it\..*US\$1 is 400 credits/);
  billing(t, "");
  for (const any of ["waka-teams", "waka-web"]) assert.equal(await read(any), "null");
});

test("a goal started in Teams follows the rules for Teams although it works in web chat, and other goals do not", t => {
  billing(t);
  const board = { plan: [], progress: "", log: [] } as unknown as Parameters<typeof currentBoard>[0] & object;
  const start = { teamsConnectionId: "c", teamsTenantId: "t", teamsUserId: "u", teamsAadObjectId: "o" };
  const places = [
    { ...start, teamsConversationId: "dm", teamsConversationType: "personal", teamsReplyToId: "" },
    { ...start, teamsConversationId: "group", teamsConversationType: "groupChat", teamsReplyToId: "1" },
  ];
  for (const place of places) {
    const postTo = teamsDestination(place)?.channelId;
    assert.ok(postTo);
    assert.match(currentBoard({ ...board, postTo })?.shownInTeams ?? "", /waitingFor and result are shown there.*Never ask anyone to pay.*US\$1 is 400 credits/);
  }
  assert.equal(currentBoard(board)?.shownInTeams, undefined);
});

test("a single lookup keeps a price that ends what it asks for", t => {
  const row = "• Create image generation — Summer sale · US$20", offer = older(t, () => budgetOffer("en", 1_000_000));
  const single = ["Run this paid request for an estimated US$0.40?", row, offer].join("\n");
  assert.equal(teamsPrompt(single), ["Run this paid request for an estimated 160 credits?", row, "Optional conversation budget (7 days) · 400 credits"].join("\n"));
  const two = ["Run 2 paid requests for an estimated US$0.80?", row + " · US$0.40", row + " · US$0.40"].join("\n");
  assert.equal(teamsPrompt(two), ["Run 2 paid requests for an estimated 320 credits?", row + " · 160 credits", row + " · 160 credits"].join("\n"));
});
