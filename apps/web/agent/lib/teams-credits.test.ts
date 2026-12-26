import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { test, type TestContext } from "node:test";

import { budgetOffer } from "../../lib/aisa-choices";
import { LOCALES } from "../../lib/locale";
import teamsCredits from "../instructions/teams-credits";
import { budgetPromptLine, defaultBudgetPromptLine, quotePromptLine } from "../tools/reminders";
import { buildLocalizedChatSdkApproval } from "./approval-ux";
import { socialApprovalPrompt, type SocialPrice, type SocialPromptInput } from "./social-approval-copy";
import { approvalCard, goalCard, settledCard } from "./teams-approval-card";
import { currentBoard } from "./goals";
import { teamsPrompt } from "./teams-credits";
import { teamsDestination } from "./teams-scheduled";

const { dynamicEvaluate } = createRequire(createRequire(import.meta.url).resolve("eve/tools"))("#dynamic/definition.js");
const options = [{ id: "approve", label: "Yes" }, { id: "deny", label: "No" }];
const billing = (t: TestContext, on = "1", markup = "1") =>
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: on, WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: markup });
const texts = (card: unknown): string => JSON.stringify(card);

test("a scheduled task's budget and quote are in credits in Teams, in every language", t => {
  billing(t);
  const quote = { totalMicros: 73_400, callCount: 1 };
  for (const locale of LOCALES) {
    const lines = [
      budgetPromptLine[locale](0), budgetPromptLine[locale](500_000), defaultBudgetPromptLine[locale]("US$0.30"),
      quotePromptLine[locale]({ ...quote, mayExceedEstimate: true }), quotePromptLine[locale]({ ...quote, mayExceedEstimate: false }),
    ];
    const shown = teamsPrompt(["Title?", "Keep offers under US$5.", ...lines].join("\n")).split("\n");
    assert.equal(shown[1], "Keep offers under US$5.");
    for (const [i, amount] of ["0", "200", "120", "30", "30"].entries()) {
      assert.match(shown[i + 2]!, new RegExp(`(?<!\\d)${amount} (credits|积分|créditos|Credits)`), shown[i + 2]);
      assert.doesNotMatch(shown[i + 2]!, /\$/, locale);
    }
  }
});

test("a social card shows its price in credits in Teams, and the post keeps its own prices", t => {
  billing(t);
  const input = (language: typeof LOCALES[number], price: SocialPrice) => ({
    call: { operation: { summary: "Create a post" }, pathParams: {}, body: {}, post: { kind: "create", delivery: "publish" } },
    accounts: [{ id: "a", platform: "x", name: "acme" }], removed: [], postStatus: null, posts: [], price, language,
    plan: { title: null, text: "Only US$9.99 today, from US$20 · US$5", media: [], cleared: [], other: [], targets: [], scheduledFor: null, timezone: null },
  }) as unknown as SocialPromptInput;
  for (const language of LOCALES) for (const kind of ["per_post", "fixed", "removal"] as const) {
    // A goal's card comes from web chat, which writes the same prompt with its own line breaks.
    for (const channel of ["waka-teams", "waka-web"]) {
      const now = socialApprovalPrompt(input(language, { kind, micros: 15_000 }), channel);
      assert.match(now, /\b6 (credits|积分|créditos|Credits)/);
      assert.equal(teamsPrompt(now), now);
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

test("the budget button and the settled card are in credits, and Slack and web chat keep US$", t => {
  billing(t);
  for (const locale of LOCALES) {
    const prompt = "Create a video?\n" + budgetOffer(locale, 3_000_000);
    const card = approvalCard({ prompt, options }, { wakaCard: "id" }, locale)!;
    // The answer carries the same amount as in every other chat.
    assert.equal((card.actions as { data: { budget?: string } }[]).find(action => action.data.budget)?.data.budget, "3000000");
    const goal = goalCard({ title: "Video", url: "https://example.test" }, { kind: "approval", prompt, options }, {}, locale);
    for (const shown of [card, goal, settledCard(prompt, "Approved", locale)]) {
      assert.doesNotMatch(texts(shown), /\$/);
      assert.match(texts(shown), /1[.,]?200 (credits|积分|créditos|Credits)/);
    }
    assert.match(texts(buildLocalizedChatSdkApproval({ interactionId: "i", request: { kind: "approval", prompt, options } }, "waka", locale)), /\$3/);
    assert.match(prompt, /US\$3$/);
  }
});

test("credits include the markup and round up, and a deployment without billing keeps US$", t => {
  const line = budgetPromptLine.en(101_000);
  billing(t, "1", "1.5");
  assert.equal(teamsPrompt(line), "AIsa data budget: up to 61 credits per run");
  assert.equal(teamsPrompt(budgetPromptLine.en(100)), "AIsa data budget: up to <1 credit per run");
  t.mock.reset();
  billing(t, "");
  assert.equal(teamsPrompt(line), line);
  assert.match(texts(approvalCard({ prompt: budgetOffer("en", 3_000_000), options }, {}, "en")), /Approve up to US\$3/);
});

test("only the model in Teams is told to speak of credits", async t => {
  billing(t);
  const read = async (authenticator: string) => {
    return JSON.stringify(await dynamicEvaluate(teamsCredits)({ session: { auth: { current: { authenticator, attributes: {} } } } }) ?? null);
  };
  assert.match(await read("waka-teams"), /US\$1 is 400 credits/);
  for (const other of ["waka-slack", "waka-web", "waka-whatsapp", "waka-telegram", "waka-imessage"]) assert.equal(await read(other), "null");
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
  billing(t);
  const row = "• Create image generation — Summer sale · US$20";
  const single = ["Run this paid request for an estimated US$0.40?", row, budgetOffer("en", 1_000_000)].join("\n");
  assert.equal(teamsPrompt(single), ["Run this paid request for an estimated 160 credits?", row, "Optional conversation budget (7 days) · 400 credits"].join("\n"));
  const two = ["Run 2 paid requests for an estimated US$0.80?", row + " · US$0.40", row + " · US$0.40"].join("\n");
  assert.equal(teamsPrompt(two), ["Run 2 paid requests for an estimated 320 credits?", row + " · 160 credits", row + " · 160 credits"].join("\n"));
});
