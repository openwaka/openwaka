import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { APPROVAL_COPY } from "./approval-copy";
import { LOCALES } from "./locale";
import {
  AUTOMATION_HEADING,
  answeredElsewhere,
  continuesElsewhere,
  answersPrompt,
  canRestoreDraft,
  stopWebSend,
  chatSignInMarkdown,
  clickMessage,
  chatSignInSettledMarkdown,
  isSameOriginUrl,
  loadContinuedRun,
  matchTypedPromptOption,
  browserMarker,
  narrationEnd,
  narrationStart,
  parseApprovalCardContent,
  parseChatSignIn,
  parseChatPromptOptions,
  choiceDetails,
  promptAnswers,
  promptInteraction,
  resolveChatMessagePrompt,
  connectedAccountMarker,
  connectedAccountOf,
  scheduledReply,
  splitLeadingSkillCommand,
  usageLimitText,
  withAsides,
  withoutNarration,
  withoutPromptAnswers,
  COMMENT_HEADING,
  commentCardForPage,
  docAccessMarker,
  docAccessMessage,
  isPostedCard,
  skillReviewMarker,
  workingBrowser,
} from "./web-chat";

it("restores a rejected message only into an empty composer", () => {
  assert.ok(canRestoreDraft("", 0, 0));
  assert.ok(!canRestoreDraft("new", 0, 0));
  assert.ok(!canRestoreDraft("", 1, 0));
  assert.ok(!canRestoreDraft("", 0, 1));
});

it("retries only a conflict while the same Stop target is current", async () => {
  const urls: string[] = [];
  assert.ok(await stopWebSend("first", () => true, async url => {
    urls.push(String(url));
    return new Response(null, { status: urls.length === 1 ? 409 : 202 });
  }));
  assert.deepEqual(urls, Array(2).fill("/eve/v1/web?messageId=first"));
  const id = "goal-" + "a".repeat(32);
  assert.ok(await stopWebSend("second", () => true, async url => { urls.push(String(url)); return new Response(null, { status: 202 }); }, id));
  assert.equal(urls.at(-1), `/eve/v1/web?messageId=second&conversation=${id}`, "stopping in a goal stops only that goal");
  let attempts = 0;
  assert.equal(await stopWebSend("old", () => attempts === 0, async () => {
    attempts++;
    return new Response(null, { status: 409 });
  }), false);
  assert.equal(attempts, 1);
  await assert.rejects(stopWebSend("unknown", () => true, async () => { attempts++; throw new Error("offline"); }));
  assert.equal(attempts, 2);
});

/** The reply as the history returns it: heading paragraph first, through markdown (agent/channels/web.ts). */
async function stored(heading: string, reply: string) {
  // The chat package is ESM only; tsx runs these tests as CommonJS.
  const { parseMarkdown, stringifyMarkdown } = await import("chat");
  const formatted = parseMarkdown(reply);
  formatted.children.unshift({ type: "paragraph", children: [{ type: "text", value: heading }] });
  return stringifyMarkdown(formatted).trimEnd();
}

describe("scheduledReply", () => {
  it("finds the heading in every language and keeps the reply under it", async () => {
    for (const heading of Object.values(AUTOMATION_HEADING)) {
      const text = await stored(heading("Stock *check* [v2]"), "One item is **backordered**.\n\n* SKU 17");
      assert.deepEqual(scheduledReply(text), {
        heading: heading("Stock *check* [v2]"),
        body: "One item is **backordered**.\n\n* SKU 17",
      });
    }
  });

  it("still finds the headings saved before scheduled tasks and event handlers had one name", async () => {
    for (const heading of [
      "Scheduled task “Stock *check*”", "定时任务「Stock *check*」", "Tarefa agendada “Stock *check*”", "Geplante Aufgabe „Stock *check*“",
      "Event handler “Stock *check*”", "事件处理器「Stock *check*」", "Resposta a evento “Stock *check*”", "Ereignisaktion „Stock *check*“",
    ]) {
      assert.deepEqual(scheduledReply(await stored(heading, "Proceed?")), { heading, body: "Proceed?" });
    }
  });

  it("leaves other replies alone", () => {
    assert.equal(scheduledReply("Automation “Morning check” is set up for 9:00."), null);
    assert.equal(scheduledReply("Scheduled task “Morning check” is set up for 9:00."), null);
    assert.equal(scheduledReply("Hello from **Setall**."), null);
    assert.equal(scheduledReply(""), null);
  });
});

describe("admin cards", () => {
  it("reads the account from a notice that opens with its marker", () => {
    const text = `${connectedAccountMarker("ads", "adc_A1")}\n\nLin connected an account`;
    assert.deepEqual(connectedAccountOf(text), { kind: "ads", id: "adc_A1" });
    assert.equal(connectedAccountOf(`Lin said: ${text}`), undefined);
    assert.equal(connectedAccountOf("<!--waka-connected-account:billing:x-->"), undefined);
    assert.deepEqual([text, skillReviewMarker("s1"), "Hello"].map(isPostedCard), [true, true, false]);
  });
});

describe("splitLeadingSkillCommand", () => {
  const known = ["ad-library-spy", "aisa", "b2b-lead-finder", "v2-sales"] as const;
  const knownSet = new Set<string>(known);

  it("matches a known leading skill command and preserves the exact remainder", () => {
    assert.deepEqual(splitLeadingSkillCommand("/ad-library-spy Audit Meta ads", knownSet), {
      command: "/ad-library-spy",
      name: "ad-library-spy",
      rest: " Audit Meta ads",
    });
    assert.deepEqual(splitLeadingSkillCommand("/ad-library-spy", known), {
      command: "/ad-library-spy",
      name: "ad-library-spy",
      rest: "",
    });
    assert.deepEqual(splitLeadingSkillCommand("/b2b-lead-finder\nFind 20 distributors", knownSet), {
      command: "/b2b-lead-finder",
      name: "b2b-lead-finder",
      rest: "\nFind 20 distributors",
    });
    assert.deepEqual(splitLeadingSkillCommand("/v2-sales\t  Q4 summary", knownSet), {
      command: "/v2-sales",
      name: "v2-sales",
      rest: "\t  Q4 summary",
    });
    assert.deepEqual(splitLeadingSkillCommand("/ad-library-spy 拆解竞品广告", knownSet), {
      command: "/ad-library-spy",
      name: "ad-library-spy",
      rest: " 拆解竞品广告",
    });
  });

  it("ignores unknown commands, prefixes, and extended hyphenated names", () => {
    for (const text of [
      "/unknown Audit",
      "/ad-library Audit",
      "/ad-library-spy-extra Audit",
      "/ad-library-spy.md",
      "/ad-library-spy/sub",
      "/ad-library-spy拆解",
      "/",
      "/ ",
      "",
    ]) {
      assert.equal(splitLeadingSkillCommand(text, knownSet), null, text);
    }
    assert.equal(splitLeadingSkillCommand("/ad-library-spy Audit", []), null);
  });

  it("only matches at the start of the message", () => {
    for (const text of [
      "Please run /ad-library-spy Audit",
      " /ad-library-spy Audit",
      "\n/ad-library-spy Audit",
      "Use /aisa then /ad-library-spy",
    ]) {
      assert.equal(splitLeadingSkillCommand(text, knownSet), null, text);
    }
  });

  it("matches only known namespaced plugin commands", () => {
    assert.deepEqual(splitLeadingSkillCommand("/shop_co--count today", ["shop_co--count"]),
      { command: "/shop_co--count", name: "shop_co--count", rest: " today" });
    assert.equal(splitLeadingSkillCommand("/shop_co--count", ["count"]), null);
  });

  it("enforces lowercase skill-name syntax and rejects uppercase or malformed hyphens", () => {
    const looseList = ["ad-library-spy", "AD-LIBRARY-SPY", "-bad", "bad-", "bad---name"];
    for (const text of [
      "/AD-LIBRARY-SPY Audit",
      "/Ad-Library-Spy Audit",
      "/-bad test",
      "/bad- test",
      "/bad---name test",
    ]) {
      assert.equal(splitLeadingSkillCommand(text, looseList), null, text);
    }
  });
});

describe("parseChatPromptOptions", () => {
  it("keeps localized usage approvals and the chosen answer after a Markdown reload", async () => {
    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Stop" }];
    for (const locale of LOCALES) {
      const copy = APPROVAL_COPY[locale];
      const live = usageLimitText(options, locale);
      const reloaded = stringifyMarkdown(parseMarkdown(live)).trimEnd();
      assert.deepEqual(parseChatPromptOptions(live), {
        kind: "approval", body: copy.usageLimitPrompt,
        options: [
          { index: 1, label: copy.approve, tone: "primary" },
          { index: 2, label: copy.stop, tone: "default" },
        ],
      });
      assert.deepEqual(parseChatPromptOptions(reloaded), parseChatPromptOptions(live));
      for (const label of [copy.approve, copy.stop]) {
        const messages = [{ id: "1", role: "assistant", text: reloaded }, { id: "2", role: "user", text: label }];
        const resolved = resolveChatMessagePrompt({ messages, index: 0, busy: false, waiting: false, promptHistory: {} });
        assert.equal(resolved?.selectedLabel, label);
        assert.equal(resolved.disabled, true);
      }
    }
    assert.equal(matchTypedPromptOption("继续", parseChatPromptOptions(usageLimitText(options, "zh"))!.options), null);
  });

  it("reads what each option of a question means, and leaves it out of the question", async () => {
    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const question = "Which region do you mean?\n1. Europe\n2. Asia\n\n" + promptAnswers("i1", ["Europe", "Asia"]);
    const live = `${choiceDetails(["European sales -->.", "亚洲的销售额"])}\n\n${question}`;
    for (const text of [live, stringifyMarkdown(parseMarkdown(live)).trimEnd()]) {
      const prompt = parseChatPromptOptions(text);
      assert.equal(prompt?.kind, "choice");
      assert.equal(prompt.body, "Which region do you mean?");
      assert.deepEqual(prompt.options.map(({ label, description }) => [label, description]), [["Europe", "European sales -->."], ["Asia", "亚洲的销售额"]]);
    }
    // Something Setall said first stays, and texts that do not fit the options are left out.
    assert.equal(parseChatPromptOptions(`Two teams use that name.\n\n${live}`)?.body, "Two teams use that name.\n\nWhich region do you mean?");
    for (const wrong of [choiceDetails(["one"]), "<!--waka-choices:%-->"]) {
      const prompt = parseChatPromptOptions(`${wrong}\n\n${question}`);
      assert.deepEqual([prompt?.body, prompt?.options.some((option) => "description" in option)], ["Which region do you mean?", false]);
    }
  });

  it("parses AIsa approval prompts", () => {
    const aisaWithNarration =
      "I quoted the batch at US$0.3600.\n\nRun these AIsa requests for an estimated US$0.3600?\n1. Approve\n2. Deny";
    assert.deepEqual(parseChatPromptOptions(aisaWithNarration), {
      kind: "approval",
      body: "I quoted the batch at US$0.3600.\n\nRun these AIsa requests for an estimated US$0.3600?",
      options: [
        { index: 1, label: "Approve", tone: "primary" },
        { index: 2, label: "Deny", tone: "default" },
      ],
    });
  });

  it("parses multi-line scheduled task approvals in multiple languages", () => {
    const schedulePrompt = [
      "安排「每日库存检查」吗？",
      "每天 09:00 · 首次：2026/12/07周一 09:00 (Asia/Shanghai)",
      "检查库存",
      "",
      "1. 批准",
      "2. 拒绝",
    ].join("\n");
    assert.deepEqual(parseChatPromptOptions(schedulePrompt), {
      kind: "approval",
      body: [
        "安排「每日库存检查」吗？",
        "每天 09:00 · 首次：2026/12/07周一 09:00 (Asia/Shanghai)",
        "检查库存",
      ].join("\n"),
      options: [
        { index: 1, label: "批准", tone: "primary" },
        { index: 2, label: "拒绝", tone: "default" },
      ],
    });
  });

  it("parses question prompts with concise choices and unescapes reloaded markdown punctuation", async () => {
    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const raw = [
      "Which format would you prefer?",
      "1. Excel [v2] (Recommended)",
      "2. PDF report",
      "3. Both",
    ].join("\n");
    const reloaded = stringifyMarkdown(parseMarkdown(raw)).trimEnd();
    assert.deepEqual(parseChatPromptOptions(reloaded), {
      kind: "choice",
      body: "Which format would you prefer?",
      options: [
        { index: 1, label: "Excel [v2] (Recommended)", tone: "recommended" },
        { index: 2, label: "PDF report", tone: "default" },
        { index: 3, label: "Both", tone: "default" },
      ],
    });

    const zhChoice = "你希望先看哪一部分？\n1. 竞品广告拆解（推荐）\n2. 受众画像分析";
    assert.deepEqual(parseChatPromptOptions(zhChoice), {
      kind: "choice",
      body: "你希望先看哪一部分？",
      options: [
        { index: 1, label: "竞品广告拆解（推荐）", tone: "recommended" },
        { index: 2, label: "受众画像分析", tone: "default" },
      ],
    });
  });

  it("ignores ordinary numbered lists, code blocks, non-trailing lists, and formatted prose lists", () => {
    for (const text of [
      "Here are 3 things I can help you with:\n1. Researching competitors\n2. Building spreadsheets\n3. Scheduling weekly checks",
      "Run these AIsa requests?\n1. Approve\n2. Deny\n\nActually, cancelled.",
      "Example:\n```\nRun these AIsa requests?\n1. Approve\n2. Deny\n```",
      "Confirm?\n1. Approve",
      "1. Approve\n2. Deny",
      "Which one?\n1. First\n3. Third",
      "Want to improve conversion?\n1. **Tighten the headline**: make the benefit clearer\n2. **Simplify checkout**: remove optional fields",
      "Which doc should I open?\n1. [Q3 Report](https://openwaka.com/docs/1)\n2. [Q4 Report](https://openwaka.com/docs/2)",
      "",
    ]) {
      assert.equal(parseChatPromptOptions(text), null, text);
    }
  });
});

describe("parseApprovalCardContent", () => {
  it("displays history autolinks as plain URLs only inside the card", () => {
    const intro = "See <https://example.com/info>";
    const url = "https://example.com/a_b?one=1&two=2";
    assert.deepEqual(parseApprovalCardContent(`${intro}\n\nSend?\nPUT <${url}> and <http://example.com> <item>`), {
      intro, heading: "Send?", details: [`PUT ${url} and http://example.com <item>`],
    });
  });

  it("keeps email addresses and bare www links unchanged after a card reload", async () => {
    const heading = "Send an email to qa+test@example.com from me";
    const details = ["Cc: a_b@example.org", "Body: contact help@example.net or visit www.example.com/a"];
    const live = [heading, ...details].join("  \n");
    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const reloaded = stringifyMarkdown(parseMarkdown(live));
    for (const body of [live, reloaded]) {
      assert.deepEqual(parseApprovalCardContent(body), { intro: "", heading, details });
    }
    const links = "[www.example.com/a](http://www.example.com/b) [docs](https://example.com) ![www.example.org](http://www.example.org)";
    assert.equal(parseApprovalCardContent(links).heading, links);
  });

  it("splits hard-break approval lines cleanly both live and after markdown history roundtrip", async () => {
    const live = [
      "安排「QA107 网页批准」吗？  ",
      "每 1 小时 · 首次：2026/12/10周四 23:07 (Asia/Shanghai)  ",
      "提醒我喝水 [v2]",
    ].join("\n");
    assert.deepEqual(parseApprovalCardContent(live), {
      intro: "",
      heading: "安排「QA107 网页批准」吗？",
      details: ["每 1 小时 · 首次：2026/12/10周四 23:07 (Asia/Shanghai)", "提醒我喝水 [v2]"],
    });

    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const reloaded = stringifyMarkdown(parseMarkdown(`${live}\n\n1. 批准\n2. 拒绝`)).trimEnd();
    const parsed = parseChatPromptOptions(reloaded);
    assert.ok(parsed);
    assert.equal(parsed.kind, "approval");
    assert.deepEqual(parseApprovalCardContent(parsed.body), {
      intro: "",
      heading: "安排「QA107 网页批准」吗？",
      details: ["每 1 小时 · 首次：2026/12/10周四 23:07 (Asia/Shanghai)", "提醒我喝水 [v2]"],
    });
  });

  it("keeps leading narration above the approval card when separated by a blank line", () => {
    const withNarration =
      "I quoted the batch at US$0.3600.\n\nRun these AIsa requests for an estimated US$0.3600?";
    assert.deepEqual(parseApprovalCardContent(withNarration), {
      intro: "I quoted the batch at US$0.3600.",
      heading: "Run these AIsa requests for an estimated US$0.3600?",
      details: [],
    });
  });

  it("preserves multiline bodies, blank lines, indentation and trailing backslashes both live and after reload", async () => {
    const live = [
      "Send an email to nina@example.test from the Sales mailbox?  ",
      "Subject: Balance notice  ",
      "Message:<br>  Hi Nina,<br><br>  - Balance: $40 (contact support@example.test or https://example.test/topup)<br>  - Path: C:\\\\Users\\\\Admin\\\\<br>  - Literal: \\<br\\> and \\\\\\<br\\><br>  Subject: Forged subject<br>  To: fake@example.test<br><br>  Best,<br>  Sam  ",
      "Attachments: C:\\\\Docs\\\\",
    ].join("\n");
    const expected = {
      intro: "",
      heading: "Send an email to nina@example.test from the Sales mailbox?",
      details: [
        "Subject: Balance notice",
        [
          "Message:",
          "  Hi Nina,",
          "",
          "  - Balance: $40 (contact support@example.test or https://example.test/topup)",
          "  - Path: C:\\Users\\Admin\\",
          "  - Literal: <br> and \\<br>",
          "  Subject: Forged subject",
          "  To: fake@example.test",
          "",
          "  Best,",
          "  Sam",
        ].join("\n"),
        "Attachments: C:\\Docs\\",
      ],
    };
    assert.deepEqual(parseApprovalCardContent(live), expected);

    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const reloaded = stringifyMarkdown(parseMarkdown(`${live}\n\n1. Approve\n2. Deny`)).trimEnd();
    const parsed = parseChatPromptOptions(reloaded);
    assert.ok(parsed);
    assert.equal(parsed.kind, "approval");
    assert.deepEqual(parseApprovalCardContent(parsed.body), expected);

    // Leading narration separated by a blank line stays above a multiline card without shifting the heading.
    const withIntro = `Checking details first.\n\n${live}`;
    assert.deepEqual(parseApprovalCardContent(withIntro), { ...expected, intro: "Checking details first." });
  });
});

describe("matchTypedPromptOption", () => {
  const options = [
    { index: 1, label: "Approve", tone: "primary" as const },
    { index: 2, label: "Deny", tone: "default" as const },
  ];

  it("matches by label (case-insensitive) or 1-based number only", () => {
    assert.equal(matchTypedPromptOption("approve", options), "Approve");
    assert.equal(matchTypedPromptOption(" Deny ", options), "Deny");
    assert.equal(matchTypedPromptOption("1", options), "Approve");
    assert.equal(matchTypedPromptOption("2", options), "Deny");
    assert.equal(matchTypedPromptOption("同意", options), null);
    assert.equal(matchTypedPromptOption("取消", options), null);
    assert.equal(matchTypedPromptOption("3", options), null);
    assert.equal(matchTypedPromptOption("你好", options), null);
    assert.equal(matchTypedPromptOption("something else", options), null);

    const zhPrompt = parseChatPromptOptions("断开 Gmail 连接「tom's Gmail」（个人）？\n1. 批准\n2. 拒绝");
    assert.ok(zhPrompt);
    assert.deepEqual(zhPrompt.options, [
      { index: 1, label: "批准", tone: "primary" },
      { index: 2, label: "拒绝", tone: "default" },
    ]);
    assert.equal(matchTypedPromptOption("批准", zhPrompt.options), "批准");
    assert.equal(matchTypedPromptOption("不要", zhPrompt.options), null);
    assert.equal(matchTypedPromptOption("你好", zhPrompt.options), null);
  });
});

describe("answersPrompt", () => {
  const options = (text: string, ids: string[]) => parseChatPromptOptions(text + "\n\n" + promptAnswers("i", ids))!.options;

  it("is true only for text that picks an option", () => {
    const approval = options("断开 Gmail 连接？\n1. 批准\n2. 拒绝", ["approve", "deny"]);
    for (const text of ["批准", " 2 ", "Approve", "deny", "1.", "01"]) assert.ok(answersPrompt(text, approval), text);
    for (const text of ["Go ahead and update the page now", "3", "1.5", "0", ""]) assert.ok(!answersPrompt(text, approval), text);
    const question = options("Which format?\n1. PDF\n2. CSV", ["PDF", "CSV"]);
    assert.ok(answersPrompt("2", question));
    assert.ok(!answersPrompt("Go ahead and update the page now", question));
  });

  it("recognizes an open question by its marker, whatever its punctuation", () => {
    for (const text of ["Pick the format you want.\n1. PDF\n2. CSV", "请选择要用的格式：\n1. PDF\n2. CSV"]) {
      assert.ok(answersPrompt("1", options(text, ["PDF", "CSV"])), text);
      // Without the marker, or with one for other options, it is a plain list.
      assert.equal(parseChatPromptOptions(text), null);
      assert.equal(parseChatPromptOptions(text + "\n\n" + promptAnswers("i", ["PDF"])), null);
    }
  });
});

it("gives up a run to continue only when the server says there is none", async () => {
  const load = (request: () => Promise<Response>) => loadContinuedRun("org", "run", new AbortController().signal, request);
  assert.deepEqual(await load(async () => Response.json({ title: "Report", continuedAt: null })), { title: "Report", continuedAt: null });
  assert.equal(await load(async () => Response.json({ error: "not_found" }, { status: 404 })), null);
  assert.deepEqual(await load(async () => new Response("down", { status: 500 })), {});
  assert.deepEqual(await load(async () => { throw new TypeError("offline"); }), {});
});

describe("resolveChatMessagePrompt", () => {
  const approval = "Run these AIsa requests for an estimated US$0.3600?\n1. Approve\n2. Deny";

  it("keeps settled binary approval cards rendered in history while leaving older choice prompts as markdown", () => {
    const messages = [
      { id: "m1", role: "assistant", text: approval },
      { id: "m2", role: "user", text: "Approve" },
      { id: "m3", role: "assistant", text: "Done." },
    ];
    const settledFromHistory = resolveChatMessagePrompt({ messages, index: 0, busy: false, waiting: false, promptHistory: {} });
    assert.ok(settledFromHistory);
    assert.equal(settledFromHistory.disabled, true);
    assert.equal(settledFromHistory.selectedLabel, "Approve");

    // Reloaded Chinese denial and intervening scheduled replies still resolve to the chosen outcome.
    const zhApproval = "安排「QA107 网页拒绝」吗？  \n每 1 小时  \n该补水了\n\n1. 批准\n2. 拒绝";
    const withScheduled = [
      { id: "h1", role: "assistant", text: zhApproval },
      { id: "h2", role: "assistant", text: `${AUTOMATION_HEADING.zh("早报")}\n今天晴。` },
      { id: "h3", role: "user", text: "拒绝" },
      { id: "h4", role: "assistant", text: "好的，未创建定时任务。" },
    ];
    const settledZh = resolveChatMessagePrompt({ messages: withScheduled, index: 0, busy: false, waiting: false, promptHistory: {} });
    assert.ok(settledZh);
    assert.equal(settledZh.disabled, true);
    assert.equal(settledZh.selectedLabel, "拒绝");

    // General multi-choice questions in older loaded history still stay plain markdown.
    const choiceMessages = [
      { id: "c1", role: "assistant", text: "Which report format?\n1. PDF (recommended)\n2. CSV" },
      { id: "c2", role: "user", text: "PDF" },
      { id: "c3", role: "assistant", text: "Generated PDF." },
    ];
    assert.equal(
      resolveChatMessagePrompt({ messages: choiceMessages, index: 0, busy: false, waiting: false, promptHistory: {} }),
      null,
    );
    const batchHistory = [
      { id: "b1", role: "assistant", text: "<!--waka-batch:session.b-1-->\nSend 2 emails?\n- A\n- B\n\n1. Approve\n2. Deny" },
      { id: "b2", role: "user", text: clickMessage("b-1", "Send items 1, 2") },
    ];
    const settledBatch = resolveChatMessagePrompt({ messages: batchHistory, index: 0, busy: false, waiting: false, promptHistory: {} });
    assert.equal(settledBatch?.disabled, true, "an answered batch stays a card, with nothing to press");
    assert.equal(settledBatch?.selectedLabel, "Send items 1, 2");

    const awaiting = [{ id: "m4", role: "assistant", text: approval }];
    const active = resolveChatMessagePrompt({ messages: awaiting, index: 0, busy: false, waiting: false, promptHistory: {} });
    assert.ok(active);
    assert.equal(active.disabled, false);
    assert.equal(active.selectedLabel, null);
    assert.deepEqual(active.prompt.options.map((o) => o.label), ["Approve", "Deny"]);

    // Never shows buttons or flashes a settled card while the last message is still streaming or waiting.
    assert.equal(
      resolveChatMessagePrompt({ messages: awaiting, index: 0, busy: true, waiting: false, promptHistory: {} }),
      null,
    );
    assert.equal(
      resolveChatMessagePrompt({ messages: awaiting, index: 0, busy: false, waiting: true, promptHistory: {} }),
      null,
    );
  });

  it("locks buttons once clicked or once the conversation moves on, and re-enables after send error rollback", () => {
    const awaiting = [{ id: "m1", role: "assistant", text: approval }];

    // Immediately locked on click even before the user bubble arrives.
    const clicked = resolveChatMessagePrompt({
      messages: awaiting,
      index: 0,
      busy: false,
      waiting: false,
      promptHistory: { m1: { selectedLabel: "Approve" } },
    });
    assert.ok(clicked);
    assert.equal(clicked.disabled, true);
    assert.equal(clicked.selectedLabel, "Approve");

    // Conversation moved on via typed reply ("1"): locked with inferred selection.
    const movedOn = [
      { id: "m1", role: "assistant", text: approval },
      { id: "m2", role: "user", text: "1" },
    ];
    const typedAnswer = resolveChatMessagePrompt({
      messages: movedOn,
      index: 0,
      busy: false,
      waiting: false,
      promptHistory: { m1: { selectedLabel: null } },
    });
    assert.ok(typedAnswer);
    assert.equal(typedAnswer.disabled, true);
    assert.equal(typedAnswer.selectedLabel, "Approve");

    // Conversation moved on via unrelated user text: locked with no selected option.
    const superseded = [
      { id: "m1", role: "assistant", text: approval },
      { id: "m2", role: "user", text: "Never mind, do something else" },
    ];
    const locked = resolveChatMessagePrompt({
      messages: superseded,
      index: 0,
      busy: false,
      waiting: false,
      promptHistory: { m1: { selectedLabel: null } },
    });
    assert.ok(locked);
    assert.equal(locked.disabled, true);
    assert.equal(locked.selectedLabel, null);

    // Send failure rolled back user bubble and cleared selectedLabel: re-enabled.
    const rolledBack = resolveChatMessagePrompt({
      messages: awaiting,
      index: 0,
      busy: false,
      waiting: false,
      promptHistory: { m1: { selectedLabel: null } },
    });
    assert.ok(rolledBack);
    assert.equal(rolledBack.disabled, false);
    assert.equal(rolledBack.selectedLabel, null);
  });

  it("never activates buttons on automation replies", () => {
    const scheduled = `${AUTOMATION_HEADING.en("Daily check")}\nProceed?\n1. Approve\n2. Deny`;
    assert.equal(
      resolveChatMessagePrompt({
        messages: [{ id: "s1", role: "assistant", text: scheduled }],
        index: 0,
        busy: false,
        waiting: false,
        promptHistory: {},
      }),
      null,
    );
  });
});

describe("isSameOriginUrl", () => {
  const origin = "https://openwaka.com";

  it("accepts same-origin download paths, console pages, and normalized absolute URLs", () => {
    for (const href of [
      "/billing",
      "/p/doc_123",
      "/api/orgs/org_1/files/abcd1234/report.xlsx",
      "/api/docs/doc_123/pdf?version=1",
      "#section",
      "https://openwaka.com/api/orgs/org_1/files/abcd1234/report.xlsx",
      "https://openwaka.com:443/p/doc_123",
    ]) {
      assert.equal(isSameOriginUrl(href, origin), true, href);
    }
    // Relative paths are recognized even without a browser origin (SSR/Node).
    assert.equal(isSameOriginUrl("/api/orgs/org_1/files/abcd1234/report.xlsx"), true);
    assert.equal(isSameOriginUrl("/billing"), true);
  });

  it("rejects external origins, spoofed prefixes, protocol-relative URLs, scheme mismatches, and unsafe schemes", () => {
    for (const href of [
      "https://example.com/report.xlsx",
      "https://openwaka.com.evil.com/api/orgs/org_1/files/abcd1234/report.xlsx",
      "https://docs.openwaka.com/report.xlsx",
      "http://openwaka.com/api/orgs/org_1/files/abcd1234/report.xlsx",
      "https://openwaka.com:8443/billing",
      "//evil.com/report.xlsx",
      "/\\evil.com/report.xlsx",
      "javascript:alert(1)",
      "data:text/html,hi",
      "mailto:hi@openwaka.com",
      "streamdown:incomplete-link",
      "",
    ]) {
      assert.equal(isSameOriginUrl(href, origin), false, href);
    }
    // Without a browser origin, absolute URLs safely default to external.
    assert.equal(isSameOriginUrl("https://openwaka.com/report.xlsx"), false);
  });
});

describe("chat sign-in link", () => {
  const url = "https://openwaka.com/connect/m7cDKLTXud-Mk_jF";
  const origin = "https://openwaka.com";

  it("round-trips the instructions, the service and the link", () => {
    const text = chatSignInMarkdown("打开链接，连接你自己的 GitHub 账号。", "GitHub", url);
    assert.deepEqual(parseChatSignIn(text, origin), { body: "打开链接，连接你自己的 GitHub 账号。", service: "GitHub", url, settled: null });
    // The history returns the reply through markdown, with a trailing newline.
    assert.deepEqual(parseChatSignIn(`${text}\n`, origin), { body: "打开链接，连接你自己的 GitHub 账号。", service: "GitHub", url, settled: null });
  });

  it("knows which replies the person answers on another page", () => {
    const open = chatSignInMarkdown("Open the link.", "GitHub", url);
    assert.equal(answeredElsewhere(open, origin), true);
    assert.equal(answeredElsewhere(chatSignInSettledMarkdown(open, { ending: "cancelled" }), origin), false);
    const options = "Are you done?\n\n1. Done\n2. Skip";
    assert.equal(answeredElsewhere(`[Open the browser](${origin}/browser/session_1) and do it there yourself.\n\n${options}`, origin), true);
    assert.equal(answeredElsewhere(options, origin), false, "answered right here");
    assert.equal(answeredElsewhere("The orders are ready.", origin), false);
    const settled = chatSignInSettledMarkdown(open, { ending: "cancelled" });
    for (const [text, more] of [[open, true], [settled, true], [options, false], ["The orders are ready.", false]] as const) assert.equal(continuesElsewhere(text, origin), more, text);
  });

  it("round-trips settled sign-in states alongside the service link", () => {
    const open = chatSignInMarkdown("打开链接，连接你自己的 PostHog 账号。", "PostHog", url);
    const connected = chatSignInSettledMarkdown(open, { ending: "connected", account: "tom's PostHog", scope: "personal" });
    assert.deepEqual(parseChatSignIn(connected, origin), {
      body: "打开链接，连接你自己的 PostHog 账号。",
      service: "PostHog",
      url,
      settled: { ending: "connected", account: "tom's PostHog", scope: "personal" },
    });
    const cancelled = chatSignInSettledMarkdown(connected, { ending: "cancelled" });
    assert.deepEqual(parseChatSignIn(cancelled, origin), {
      body: "打开链接，连接你自己的 PostHog 账号。",
      service: "PostHog",
      url,
      settled: { ending: "cancelled" },
    });
  });

  it("keeps brackets in a service name", () => {
    const text = chatSignInMarkdown("Open the link.", "Acme [EU]", url);
    assert.equal(parseChatSignIn(text, origin)?.service, "Acme [EU]");
  });

  it("ignores other links and replies", () => {
    for (const text of [
      "Here is the report.",
      "[GitHub](https://openwaka.com/integrations)",
      "[GitHub](https://openwaka.com/connect/abc?x=1)",
      "[GitHub](javascript:alert(1))",
      "See [GitHub](https://openwaka.com/connect/abc) for details.",
      "[GitHub](https://openwaka.com/connect/abc)\n\nMore text after the link.",
      // Another site's /connect/ page stays an ordinary external link.
      "[Gmail](https://evil.example/connect/abc123)",
      "[Gmail](https://openwaka.com.evil.example/connect/abc123)",
    ]) {
      assert.equal(parseChatSignIn(text, origin), null, text);
    }
  });
});

it("keeps conversation approvals bound to the displayed session, interaction and amount after history reload", () => {
  for (const [offer, yes, tier, no] of [
    ["Optional conversation budget (7 days)", "Approve", "Approve up to US$1", "Deny"],
    ["可选话题预算（7 天）", "批准", "本话题 $1 内放行", "拒绝"],
    ["Orçamento opcional da conversa (7 dias)", "Aprovar", "Aprovar até US$1", "Recusar"],
  ]) {
    const text = `<!--waka-aisa:session.card-->  \nLookup?  \n${offer} · US$1\n\n1. ${yes}\n2. ${tier}\n3. ${no}`;
    const prompt = parseChatPromptOptions(text);
    assert.equal(prompt?.kind, "approval");
    assert.deepEqual(prompt.options.map(o => o.budget), [undefined, { budgetInteraction: "session.card", budgetMicros: "1000000" }, undefined]);
    assert.doesNotMatch(prompt.body, /waka-aisa/);
    assert.equal(matchTypedPromptOption(no, prompt.options), no);
    assert.equal(parseChatPromptOptions(text.replace(tier, tier + "0")), null);
    const settled = resolveChatMessagePrompt({
      messages: [{ id: "a", role: "assistant", text }, { id: "b", role: "user", text: tier }],
      index: 0, busy: false, waiting: false, promptHistory: {},
    });
    assert.equal(settled?.disabled, true);
    assert.equal(settled?.selectedLabel, tier);
  }
});

it("reads the exact amount of a budget in credits from the card's marker", () => {
  const text = `<!--waka-aisa:session.card=1000000-->  \nLookup?  \nOptional conversation budget (7 days) · 400 credits\n\n1. Approve\n2. Approve up to 400 credits\n3. Deny`;
  const prompt = parseChatPromptOptions(text)!;
  assert.deepEqual(prompt.options.map(o => o.budget), [undefined, { budgetInteraction: "session.card", budgetMicros: "1000000" }, undefined]);
  assert.doesNotMatch(prompt.body, /waka-aisa/);
});

it("lets a click name the exact request and option, and shows the choice after a reload", () => {
  const card = `发送？  \n给商店\n\n1. 批准\n2. 拒绝\n\n${promptAnswers("ask_1", ["approve", "deny"])}`;
  const prompt = parseChatPromptOptions(card)!;
  assert.equal(prompt.kind, "approval");
  assert.deepEqual(prompt.options.map(option => option.answer), [
    { interactionId: "ask_1", optionId: "approve" }, { interactionId: "ask_1", optionId: "deny" },
  ]);
  // A click counts for its own card only.
  for (const [clicked, label] of [["ask_1", "拒绝"], ["ask_0", null]] as const) {
    assert.equal(resolveChatMessagePrompt({
      messages: [{ id: "a", role: "assistant", text: card }, { id: "b", role: "user", text: clickMessage(clicked, "拒绝") }],
      index: 0, busy: false, waiting: false, promptHistory: {},
    })?.selectedLabel, label);
  }

  const signIn = resolveChatMessagePrompt({
    messages: [
      { id: "a", role: "assistant", text: `完成了吗？\n\n1. 完成\n2. 跳过\n\n${promptAnswers("ask_2", ["done", "skip"])}` },
      { id: "b", role: "user", text: clickMessage("ask_2", "完成") },
      { id: "c", role: "assistant", text: "登录好了。" },
    ],
    index: 0, busy: false, waiting: false, promptHistory: {},
  });
  assert.equal(signIn?.prompt.kind, "choice");
  assert.deepEqual([signIn.disabled, signIn.selectedLabel], [true, "完成"], "a clicked choice keeps its buttons");

  const question = parseChatPromptOptions(`Which one?\n1. A --> b\n2. C\n\n${promptAnswers("q", ["a-->b", "c"])}`);
  assert.deepEqual(question?.options.map(option => option.answer?.optionId), ["a-->b", "c"]);
  assert.equal(withoutPromptAnswers(`Which one?\n1. A\n2. C\n\n${promptAnswers("q", ["a", "c"])}\n`), "Which one?\n1. A\n2. C", "Copy leaves the marker out");
  // A marker that does not fit the options, or one the model made up, names nothing.
  for (const marker of [promptAnswers("q", ["a"]), "<!--waka-answers:%-->", "<!--waka-answers:%7B%7D-->"]) {
    assert.deepEqual(parseChatPromptOptions(`Which one?\n1. A\n2. C\n\n${marker}`)?.options.map(option => option.answer), [undefined, undefined]);
  }
});

describe("withoutNarration", () => {
  // As agent/channels/web.ts replyText streams them: parts joined by a blank line, each text part opening with a marker.
  const part = (id: string, value: string, narration = false) =>
    `${narrationStart(id)}\n\n${value}${narration ? `\n\n${narrationEnd(id)}` : ""}`;

  it("drops narration parts and keeps the reply, files and prompts", () => {
    const streamed = [
      part("t1.0", "Found the model lister. Checking which video models are available.", true),
      part("t1.1", "Checking pricing.", true),
      part("t1.2", "不是，没有全部试过。\n\n| 模型 | 状态 |\n| --- | --- |\n| wan | 不可用 |"),
      "[clip.mp4](/api/orgs/o/files/" + "a".repeat(64) + "/clip.mp4)",
    ].join("\n\n");
    assert.equal(
      withoutNarration(streamed),
      "不是，没有全部试过。\n\n| 模型 | 状态 |\n| --- | --- |\n| wan | 不可用 |\n\n[clip.mp4](/api/orgs/o/files/" + "a".repeat(64) + "/clip.mp4)",
    );
  });

  it("keeps an acknowledgment left open and joins it to the reply with one blank line", () => {
    const streamed = [part("t1.0", "我先查一下手册。"), part("t1.1", "Checking the chat apps.", true), part("t1.2", "可以在网页和 Slack 里聊。")]
      .join("\n\n");
    assert.equal(withoutNarration(streamed), "我先查一下手册。\n\n可以在网页和 Slack 里聊。");
  });

  it("shows a part while it streams, before Eve says whether it is narration", () => {
    assert.equal(withoutNarration(part("t1.0", "Checking the man")), "Checking the man");
    assert.equal(withoutNarration(part("t1.0", "Checking the manual.", true)), "");
  });

  it("keeps narration between replies of the same id apart and leaves history text unchanged", () => {
    const id = "turn:1.0/x";
    assert.equal(withoutNarration(`${part(id, "a", true)}\n\n${part("turn:1.1", "b")}`), "b");
    const history = "Plain reply\n\n<!--waka-batch:abc-->\nrows  ";
    assert.equal(withoutNarration(history), history);
  });

  it("drops a narrated Python example before ordinary approvals, choices and scripts", () => {
    const example = ["Checking", "```python", "print(1)", "```"].join("\n");
    const progress = [part("a", example, true), part("b", "Reading", true) + browserMarker("view")].join("\n\n");
    const options = ["Approve?", "1. Approve\n2. Deny", promptAnswers("review", ["approve", "deny"])].join("\n\n");
    const question = ["Which?", "1. A\n2. B", promptAnswers("pick", ["a", "b"])].join("\n\n");
    const source = ["````python", "print(2)", part("line", "```python\nprint(3)\n```", true), "````"].join("\n");
    for (const card of [options, question, source + "\n\n" + options]) {
      assert.equal(withoutNarration(progress + "\n\n" + card), card);
      assert.equal(withoutNarration(part("a", example, true) + "\n\n" + card), card);
    }
  });

  it("leaves historical approval scripts intact and still handles progress before the card", () => {
    const source = ["```python", "print('notes')", part("line", "print('details')", true), "```"].join("\n");
    const request = [source, "Review script?", "1. Approve\n2. Deny", promptAnswers("review", ["approve", "deny"])].join("\n\n");
    assert.equal(withoutNarration(request), request);
    assert.equal(withoutNarration([part("a", "Checking", true), request].join("\n\n")), request);
    const windows = request.replaceAll("\n", "\r\n");
    assert.equal(withoutNarration(windows), windows);
  });
  it("links to a working browser until more text follows, and never shows the marker", () => {
    const streamed = part("t1.0", "Looking at the shop.") + browserMarker("session_1");
    assert.equal(workingBrowser(streamed), "session_1");
    assert.equal(withoutNarration(streamed), "Looking at the shop.");
    assert.equal(withoutNarration(browserMarker("session_1")), "", "without a text the page still shows that Setall works");
    const done = `${streamed}\n\n${part("t1.1", "Three offers.")}`;
    assert.equal(workingBrowser(done), undefined);
    assert.equal(withoutNarration(done), "Looking at the shop.\n\nThree offers.");
  });
});

it("a later scheduled occurrence does not close an earlier continuation or answer it by accident", () => {
  const card = (id: string) => ({ id, role: "assistant" as const,
    text: "Weekly check\n1. Continue\n2. Stop here\n\n" + promptAnswers(id, ["continue", "stop-here"]) });
  const messages = [card("run-first"), card("run-second"), { id: "click", role: "user" as const, text: clickMessage("run-second", "Stop here") }];
  const view = (index: number) => resolveChatMessagePrompt({ messages, index, busy: false, waiting: false, promptHistory: {} });
  assert.equal(view(0)?.disabled, false);
  assert.equal(view(1)?.disabled, true);
  assert.equal(view(1)?.selectedLabel, "Stop here");
});
it("the card of a comment stays open until its own click, whatever comes after it", () => {
  const card = (id: string, file: string) => ({ id, role: "assistant", text: `${COMMENT_HEADING.en(file)}\n\nI need your approval to go on.\n\nRename the file  \nNew name: Final\n\n1. Approve\n2. Deny\n\n` +
    promptAnswers(id, ["approve", "deny"], "comment-card") });
  const said = (role: string, text: string) => ({ id: text, role, text });
  type Item = ReturnType<typeof said>;
  const resolve = (messages: Item[], index: number, open: string[], busy = false) => resolveChatMessagePrompt({
    messages: messages.map(message => ({ ...message, text: commentCardForPage(message.text, id => open.includes(id)) })), index, busy, waiting: false, promptHistory: {},
  })!;
  const doc = card("doc", "Q4 plan"), sheet = card("sheet", "Budget");
  // Two cards wait at once, and each has its own buttons.
  for (const index of [0, 1]) assert.equal(resolve([doc, sheet], index, ["doc", "sheet"]).disabled, false);
  assert.match(resolve([doc, sheet], 0, ["doc"]).prompt.body, /^I need your approval[\s\S]*New name: Final$/);
  const clicked = [doc, sheet, said("user", clickMessage("doc", "Approve"))];
  assert.deepEqual([resolve(clicked, 0, ["sheet"]).selectedLabel, resolve(clicked, 1, ["sheet"]).disabled], ["Approve", false]);
  // The person talks about something else, or types the answer. Neither reaches the comment.
  for (const text of ["What is new?", "Approve", "1"]) {
    const chat = [doc, said("user", text), said("assistant", "Sure.")];
    assert.deepEqual([resolve(chat, 0, ["doc"]).disabled, resolve(chat, 0, ["doc"]).selectedLabel], [false, null], text);
    assert.deepEqual([resolve(chat, 0, ["doc"], true).disabled, resolve(chat, 0, ["doc"], true).paused], [true, true], "open, but off while Setall replies");
    assert.deepEqual([resolve(chat, 0, []).disabled, resolve(chat, 0, []).selectedLabel], [true, null], "an expired card does not look approved");
  }
  assert.equal(resolve([doc], 0, []).disabled, true, "an expired card is closed even as the last message");
  // A card in the chat itself stays open when a comment's card or a scheduled result arrives under it.
  const own = said("assistant", "Send it?\n\n1. Approve\n2. Deny");
  assert.equal(resolve([own, doc, said("assistant", AUTOMATION_HEADING.en("News") + "\nNothing new.")], 0, ["doc"]).disabled, false);
  assert.equal(resolve([own, said("assistant", `${skillReviewMarker("s1")}\n\nLin submitted a skill`)], 0, []).disabled, false, "nor when a skill to review arrives");
  for (const request of [{ docId: "d1", memberId: "m-1" }, undefined]) {
    const text = `${docAccessMarker(request)}\n\nLin wants to see “Plan”`;
    assert.equal(resolve([own, said("assistant", text)], 0, []).disabled, false, "nor when someone asks to open a Doc or may open one now");
    assert.deepEqual([docAccessMessage(text), isPostedCard(text), isPostedCard("Lin wants to see “Plan”")], [{ body: "Lin wants to see “Plan”", ...(request && { request }) }, true, false]);
  }
  const answered = [own, doc, said("user", clickMessage("doc", "Approve")), said("assistant", "Renamed.")];
  assert.deepEqual([resolve(answered, 0, []).disabled, resolve(answered, 1, []).selectedLabel], [false, "Approve"], "nor does the answer to that card close it");
  assert.equal(resolve(answered.slice(0, 3), 0, [], true).paused, true);
  assert.equal(resolve([...answered, said("user", "Thanks"), said("assistant", "Sure.")], 0, []).disabled, true);
});
it("a message settles a scheduled card without a click", () => {
  const card = (...ids: string[]) => ({ id: "run-a", role: "assistant", text: "Digest\nTime is up. Continue?\n\n1. Continue\n2. Stop here\n\n" + promptAnswers("run-a", ids) });
  const later = { id: "m2", role: "user", text: "What is new?" };
  const resolve = (first: ReturnType<typeof card>) => resolveChatMessagePrompt({ messages: [first, later], index: 0, busy: false, waiting: false, promptHistory: {} });
  assert.equal(resolve(card("continue", "stop-here"))?.disabled, false, "an open card stays clickable below later messages");
  for (const [choice, label] of [["continue", "Continue"], ["stop-here", "Stop here"]] as const) {
    const settled = resolve(card("continue", "stop-here", choice));
    assert.deepEqual([settled?.disabled, settled?.selectedLabel], [true, label]);
  }
});

it("keeps a card open under the words of someone who cannot answer it", () => {
  const card = { id: "card", role: "assistant", text: "Send this email?\n\n1. Approve\n2. Deny\n\n" + promptAnswers("mail", ["approve", "deny"]) };
  const colleague = { id: "theirs", role: "user", text: "Approve", aside: true };
  const resolve = (...messages: { id: string; role: string; text: string; aside?: boolean }[]) =>
    resolveChatMessagePrompt({ messages, index: 0, busy: false, waiting: false, promptHistory: {} });
  assert.deepEqual([resolve(card, colleague)?.disabled, resolve(card, colleague)?.selectedLabel], [false, null]);
  assert.deepEqual([resolve(card, { ...colleague, aside: false })?.disabled, resolve(card, { ...colleague, aside: false })?.selectedLabel], [true, "Approve"]);
  // The owner's own words count, whoever wrote in between.
  assert.equal(resolve(card, colleague, { id: "mine", role: "user", text: "2" })?.selectedLabel, "Deny");
});

it("takes a colleague's words as the answer to a question, never to an approval", () => {
  const colleague = { id: "theirs", role: "user", text: "Saturday", colleague: true };
  const asked = (id: string, options: string[]) => ({
    id, role: "assistant", colleague: false,
    text: `Which day?\n\n${options.map((option, i) => `${i + 1}. ${option}`).join("\n")}\n\n` + promptAnswers("day", options),
  });
  const aside = (...messages: Parameters<typeof withAsides>[0]) => withAsides(messages).map((message) => message.aside);
  const days = ["Friday", "Saturday"], decide = ["Approve", "Deny"];
  assert.deepEqual(aside(asked("reply::check:1", days), colleague), [false, false]);
  assert.deepEqual(aside(asked("reply::check:1", decide), colleague), [false, true], "an approval waits for the owner");
  assert.deepEqual(aside(asked("reply:own-message:1", days), colleague), [false, false], "Setall also reads them when it asked the owner in their own turn");
  assert.deepEqual(aside(asked("reply::check:1", days), colleague, asked("reply::check:2", decide), colleague), [false, false, false, true]);
});

it("names the request a prompt asks about, on every kind of card", () => {
  const plain = parseChatPromptOptions("Send this email?\n\n1. Approve\n2. Deny\n\n" + promptAnswers("mail", ["approve", "deny"]));
  assert.equal(promptInteraction(plain!), "mail");
  // The channel writes the request of a batch card only into the card's own marker, after the session.
  const batch = parseChatPromptOptions("<!--waka-batch:session-1.request-2-->\nSend 2 emails?\n- A\n- B\n\n1. Approve\n2. Deny");
  assert.equal(promptInteraction(batch!), "request-2");
});
