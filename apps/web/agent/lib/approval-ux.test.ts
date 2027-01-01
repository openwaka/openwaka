import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import { answerFromSlackAction } from "eve/channels/slack";

import {
  APPROVAL_COPY,
  inferApprovalLocale,
  isApprovalOptionPair,
  localizeApprovalOptionLabel,
  localizeApprovalOutcome,
  SITE_APPROVAL_COPY,
} from "@waka/protocol/approval-copy";
import { parseApprovalCardContent, parseChatPromptOptions } from "@waka/protocol/web-chat";
import { LOCALES } from "../../lib/locale";
import { batchRows, ROW_BREAK, selectedIndices, webBatchCard } from "@waka/protocol/batch-selection";
import { alwaysApproved, alwaysOffer, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { shownPart, shownPartLine } from "@waka/protocol/shown-part";
import { slackAlwaysSelection, slackBudgetSelection, slackViewSelection, telegramAlwaysSelection, whatsappAlwaysSelection, slackBatchSelection, telegramBatchControls, telegramBudgetSelection, whatsappBudgetSelection } from "./batch-channel-controls";
import { DICTIONARY } from "../../lib/i18n";
import { batchPrompt, renamePrompt, sharePrompt, singlePrompt } from "./connector-approval-copy";
import { approvalCard, goalCard, settledCard } from "./teams-approval-card";
import { consentSection } from "./scheduled-consent-copy";
import { slackSessionAddress } from "./slack-auth";
import { slackButtonIds } from "./slack-button-fixture";
import { formatScheduleSummary } from "../tools/reminders";
import {
  buildLocalizedChatSdkApproval,
  buildLocalizedTelegramApproval,
  clearTrackedInteractions,
  extractChatSdkCardInteractionId,
  extractPlainMessageText,
  formatTelegramSettledApproval,
  isRedirectedSlackDecision,
  localizeSlackApprovalCard,
  resolveTypedApprovalInput,
  shouldKeepSlackInteractionOpen,
  stripSlackBotMention,
  trackOpenedInteraction,
  trackSettledInteraction,
  wrapChatSdkCommitted,
  type ApprovalUxState,
  type TelegramHitlState,
} from "./approval-ux";

const STD_OPTIONS = [
  { id: "approve", label: "Approve", style: "primary" as const },
  { id: "deny", label: "Deny", style: "default" as const },
];

describe("approval-copy", () => {
  it("infers locale from prompt text before falling back to account locale", () => {
    assert.equal(inferApprovalLocale("断开 Gmail 连接「tom's Gmail」（个人）？", "en"), "zh");
    assert.equal(inferApprovalLocale("Desconectar a conta pessoal do Gmail?", "en"), "pt-BR");
    assert.equal(inferApprovalLocale("Disconnect Gmail account?", "en"), "en");
    assert.equal(inferApprovalLocale("Run delete_record?", "zh"), "zh");
    for (const locale of LOCALES) {
      const { create, update, change, add, remove } = SITE_APPROVAL_COPY[locale];
      for (const heading of [create, update, change, add, remove]) assert.equal(inferApprovalLocale(heading + "\n客户门户 für você", "en"), locale);
    }
    assert.equal(inferApprovalLocale("Run this paid request for an estimated US$0.06?\n• Web search — 手机", "pt-BR"), "pt-BR");
    assert.equal(inferApprovalLocale("Run this data lookup for an estimated US$0.06?\n• Web search — 手机", "de"), "de");
    assert.equal(inferApprovalLocale("Executar esta chamada paga por cerca de US$0.06?\n• Web search — Berlin", "en"), "pt-BR");
    assert.equal(inferApprovalLocale("Executar 2 chamadas pagas por cerca de US$0.06?", "en"), "pt-BR");
    assert.equal(inferApprovalLocale("Diesen kostenpflichtigen Aufruf für voraussichtlich US$0.06 ausführen?\n• Web search — São Paulo", "en"), "de");
    assert.equal(inferApprovalLocale("2 kostenpflichtige Aufrufe für voraussichtlich US$0.06 ausführen?", "en"), "de");
  });

  it("recognizes localized confirmation button pairs", () => {
    assert.equal(isApprovalOptionPair(["Approve", "Deny"]), true);
    assert.equal(isApprovalOptionPair(["批准", "拒绝"]), true);
    assert.equal(isApprovalOptionPair(["Aprovar", "Recusar"]), true);
    assert.equal(isApprovalOptionPair(["批准", "停止"]), true);
    assert.equal(isApprovalOptionPair(["Option A", "Option B"]), false);
  });

  it("localizes option labels and outcomes", () => {
    assert.equal(localizeApprovalOptionLabel({ id: "approve", label: "Approve" }, "zh"), "批准");
    assert.equal(localizeApprovalOptionLabel({ id: "deny", label: "Deny" }, "zh"), "拒绝");
    assert.equal(localizeApprovalOptionLabel({ id: "approve", label: "Approve" }, "pt-BR"), "Aprovar");
    assert.equal(localizeApprovalOutcome("accepted", "zh"), "已批准");
    assert.equal(localizeApprovalOutcome("declined", "zh"), "已取消");
    assert.equal(localizeApprovalOutcome("withdrawn", "zh"), "无需再确认");
    // "Continue?" is a question, not a request for approval.
    assert.deepEqual(["accepted", "declined", "expired"].map(outcome => localizeApprovalOutcome(outcome, "zh", undefined, "scheduled")), 
      ["你选了继续，我接着做剩下的部分。", "到此为止，我先交付已完成的部分。", "没有收到回复，我先交付已完成的部分。"]);
    assert.equal(localizeApprovalOutcome("accepted", "zh", "<@U1>"), "已批准（<@U1>）");
    assert.equal(localizeApprovalOutcome("withdrawn", "pt-BR"), "Não é mais necessário");
  });
});

describe("approval-ux typed resolution", () => {
  it("answers only an exact option for the displayed locale or its number", () => {
    const state: ApprovalUxState = {};
    trackOpenedInteraction(
      state,
      { interactionId: "int_1", kind: "approval", prompt: "断开 Gmail 连接「tom's Gmail」（个人）？", options: STD_OPTIONS },
      "zh",
    );

    assert.deepEqual(resolveTypedApprovalInput(state, "批准"), {
      kind: "answer",
      answer: { interactionId: "int_1", optionId: "approve" },
      locale: "zh",
    });
    assert.deepEqual(resolveTypedApprovalInput(state, "2"), {
      kind: "answer",
      answer: { interactionId: "int_1", optionId: "deny" },
      locale: "zh",
    });
    assert.deepEqual(resolveTypedApprovalInput(state, "你好"), { kind: "passthrough" });

    for (const text of ["同意", "取消", "行，发吧", "批准！", "yes", "no", "sim", "ja", "01", "1,3", "Aprovar"]) {
      assert.deepEqual(resolveTypedApprovalInput(state, text), { kind: "passthrough" });
    }
    trackSettledInteraction(state, "int_1");
    assert.deepEqual(resolveTypedApprovalInput(state, "批准"), { kind: "passthrough" });
  });

  it("returns an ambiguous hint when two or more approvals are open", () => {
    const state: ApprovalUxState = {};
    trackOpenedInteraction(
      state,
      { interactionId: "int_1", kind: "approval", prompt: "断开 Gmail 连接？", options: STD_OPTIONS },
      "zh",
    );
    trackOpenedInteraction(
      state,
      { interactionId: "int_2", kind: "approval", prompt: "断开 Linear 连接？", options: STD_OPTIONS },
      "zh",
    );

    const res = resolveTypedApprovalInput(state, "批准");
    assert.equal(res.kind, "ambiguous");
    if (res.kind === "ambiguous") {
      assert.equal(res.locale, "zh");
      assert.match(res.hint, /多个待确认/);
    }

    // Unrelated message still passes through normally.
    assert.deepEqual(resolveTypedApprovalInput(state, "你好"), { kind: "passthrough" });
  });

  it("does not hijack typed text when a non-approval prompt (question) is open", () => {
    const state: ApprovalUxState = {};
    trackOpenedInteraction(
      state,
      { interactionId: "int_1", kind: "approval", prompt: "断开 Gmail 连接？", options: STD_OPTIONS },
      "zh",
    );
    trackOpenedInteraction(
      state,
      { interactionId: "q_1", kind: "question", prompt: "要继续吗？", options: [{ id: "a", label: "好" }] },
      "zh",
    );
    assert.deepEqual(resolveTypedApprovalInput(state, "好"), { kind: "passthrough" });

    clearTrackedInteractions(state);
    assert.equal(state.wakaPendingApprovals, undefined);
    assert.equal(state.wakaOpenOtherPrompts, undefined);
  });

  it("ignores messages containing file attachments and strips Slack bot mentions", () => {
    assert.equal(extractPlainMessageText("同意"), "同意");
    assert.equal(extractPlainMessageText([{ type: "text", text: "同意" }]), "同意");
    assert.equal(
      extractPlainMessageText([{ type: "text", text: "同意" }, { type: "file", url: "https://example.com/a.pdf" }]),
      null,
    );
    assert.equal(stripSlackBotMention("<@U01BOT> <@U01PEER> yes", "U01BOT"), "<@U01PEER> yes");
    assert.equal(stripSlackBotMention("<@U01BOT> 同意", "U01BOT"), "同意");
    assert.equal(stripSlackBotMention("<@U01BOT|waka>   取消！", "U01BOT"), "取消！");
    assert.equal(isRedirectedSlackDecision("<@W01PEER|colleague> sim"), true);
    assert.equal(isRedirectedSlackDecision("<@U01PEER> 取消"), true);
    assert.equal(isRedirectedSlackDecision("同意"), false);
    assert.equal(isRedirectedSlackDecision("Summarize <@U01PEER>'s comments"), false);
  });

  it("keeps Slack cards open for unmentioned options and messages addressed to others", () => {
    for (const text of [
      "<@UOTHER> check this", "Please ask <@W01PEER|colleague>", "<@UBOT> and <@UOTHER>",
      "<!here> look", "<!channel>", "<!everyone>", "<!subteam^S123|@eng>", "<!SUBTEAM^S123>", "<!HERE>",
      "1", "2", "approve", "拒绝", "批准", "Recusar", "Stoppen",
    ]) assert.equal(shouldKeepSlackInteractionOpen(text, "UBOT"), true, text);
    assert.equal(shouldKeepSlackInteractionOpen("<@UOTHER>"), true);
  });

  it("lets revisions, cancellations and attachment-only Slack replies reach the session", () => {
    for (const text of [
      "Shorten this email into bullet points", "请把这封邮件改成要点", "OK, make it shorter",
      "cancel", "never mind", "算了", "<@UBOT|waka> revise this", "Post to <#C123|sales>",
      "", "  ", null, undefined,
    ]) assert.equal(shouldKeepSlackInteractionOpen(text, "UBOT"), false, String(text));
  });
});

describe("connector approval text", () => {
  const item = { actionId: "mailbox.send_email", account: "Sales", input: { to: "nina@example.test", subject: "Desk lamps", body: "8 lamps at $45 each." } };

  it("shows the entire rename plan with localized headings, scopes and approval controls", () => {
    const changes = [{ from: "收件箱", scope: "personal" as const, to: "Orders" }, { from: "Staff", scope: "team" as const, to: "Sales" }];
    for (const locale of LOCALES) {
      const [single, batch, personal, team] = {
        en: ["Rename Gmail account?", "Rename 2 Gmail accounts?", "personal", "team"],
        zh: ["重命名 Gmail 账号？", "重命名 2 个 Gmail 账号？", "个人", "团队"],
        "pt-BR": ["Renomear a conta do Gmail?", "Renomear 2 contas do Gmail?", "pessoal", "equipe"],
        de: ["Gmail-Konto umbenennen?", "2 Gmail-Konten umbenennen?", "persönlich", "Team"],
      }[locale];
      const one = renamePrompt("Gmail", changes.slice(0, 1), locale, "waka-web");
      const prompt = renamePrompt("Gmail", changes, locale, "waka-slack");
      assert.equal(one, `${single}\n• 收件箱 (${personal}) → Orders`);
      const details = `• 收件箱 (${personal}) → Orders\n• Staff (${team}) → Sales`;
      assert.equal(prompt, batch + "\n" + details);
      for (const text of [one, prompt]) assert.equal(inferApprovalLocale(text, locale === "en" ? "zh" : "en"), locale);
      const interaction = { status: "open", call: { name: "connector_manage_account" }, request: { kind: "approval", prompt } };
      const blocks = [{ type: "container", child_blocks: [{ type: "rich_text", elements: [] }] }];
      const slack = localizeSlackApprovalCard({ interaction }, { controls: { text: prompt, blocks } });
      assert.deepEqual(slack.controls.blocks[0].title, { type: "plain_text", text: batch });
      assert.deepEqual(slack.controls.blocks[0].child_blocks, [{ type: "section", text: { type: "plain_text", text: details } }]);
    }
    const long = Array(20).fill({ from: "a".repeat(40), to: "b".repeat(40), scope: "team" });
    assert.throws(() => renamePrompt("Gmail", long, "en", "waka-whatsapp"), /fewer/);
    assert.equal(renamePrompt("Gmail", long, "en", "waka-web").split("\n").length, 21);
  });

  it("says on a sharing card what teammates can see, in full on the web, in Slack and in Teams", () => {
    const people = [{ name: "Blake Lee", email: "blake@example.test" }];
    for (const locale of LOCALES) {
      for (const notice of [DICTIONARY[locale].connectorAccessSeesAllMail, DICTIONARY[locale].connectorAccessSeesAll]) {
        const prompt = (channel: string) => sharePrompt(notice, "Work", "Inbox", people, [], locale, channel);
        assert.equal(parseApprovalCardContent(prompt("waka-web").split("\n").join("  \n")).details.at(-1), notice, locale);
        const interaction = { status: "open", call: { name: "connector_manage_account" }, request: { kind: "approval", prompt: prompt("waka-slack") } };
        const blocks = [{ type: "container", child_blocks: [{ type: "rich_text", elements: [] }] }];
        const slack = localizeSlackApprovalCard({ interaction }, { controls: { text: prompt("waka-slack"), blocks } });
        assert.ok(JSON.stringify(slack.controls.blocks).includes(`\\n${notice}"`), locale);
        const teams = JSON.stringify(approvalCard({ prompt: prompt("waka-teams"), options: STD_OPTIONS }, { key: "k" }, locale));
        assert.ok(teams.includes(`"text":${JSON.stringify(notice)}`) && !teams.includes("ToggleVisibility"), `${locale}: whole and not folded`);
      }
    }
  });

  it("names the action, recipient and mailbox, with separate subject and body lines", () => {
    assert.equal(singlePrompt(item, "waka-telegram"),
      "Send an email to nina@example.test from the Sales mailbox?\nSubject: Desk lamps\n8 lamps at $45 each.");
    assert.equal(singlePrompt(item, "waka-web").split("\n\n").length, 3);
    assert.match(singlePrompt({ ...item, language: "zh" }), /^用 Sales 邮箱向 nina@example.test 发送邮件？\n主题: Desk lamps/);
    assert.match(singlePrompt({ ...item, language: "pt-BR" }), /^Enviar um e-mail para nina@example.test pela caixa de e-mail Sales\?\nAssunto: Desk lamps/);
    assert.match(singlePrompt({ ...item, language: "de" }), /^E-Mail über das Postfach Sales an nina@example.test senden\?\nBetreff: Desk lamps/);
    assert.equal(
      singlePrompt({ actionId: "mail.forward_message", account: "Sales", language: "de", input: { to: "nina@example.test", body: "FYI" } }),
      "Diese Nachricht über das Konto Sales an nina@example.test weiterleiten?\nFYI",
    );
    assert.equal(inferApprovalLocale(singlePrompt({ ...item, input: { ...item.input, body: "中文" } }), "zh"), "en");
    assert.equal(inferApprovalLocale(singlePrompt({ ...item, language: "pt-BR", input: { ...item.input, body: "中文" } }), "en"), "pt-BR");
    assert.equal(inferApprovalLocale(singlePrompt({ ...item, language: "de", input: { ...item.input, body: "中文" } }), "en"), "de");
  });

  it("describes destructive and unknown operations without tool or action identifiers", () => {
    const opaque = { actionId: "store.operation_77", input: { id: "order-17" } };
    assert.equal(singlePrompt(opaque, "waka-slack", { name: "Delete order" }), "Delete this item?\nItem: order-17");
    assert.equal(singlePrompt(opaque), "Make this change?\nItem: order-17");
    assert.equal(singlePrompt({ ...opaque, language: "zh" }), "执行这项更改？\n项目: order-17");
    assert.equal(singlePrompt({ ...opaque, language: "pt-BR" }), "Fazer esta alteração?\nItem: order-17");
    assert.equal(singlePrompt({ ...opaque, language: "de" }, "waka-slack", { name: "Cancel order" }), "Dieses Element abbrechen?\nElement: order-17");
    const mixed = { service: "store", account: "Sales", scope: "team" as const,
      items: [opaque, { actionId: "store.share_file", input: { recipient: "Ada", file: "Prices" } }] };
    const prompt = batchPrompt(mixed);
    assert.equal(prompt, "Proceed with these 2 actions using the Sales account?\n• Make this change — Item: order-17\n• Share access — Ada — file: Prices");
    assert.doesNotMatch(prompt, /store|operation_77|share_file|connector_execute/);
    const mixedDe = batchPrompt({ ...mixed, language: "de" }, "waka-web");
    assert.ok(mixedDe.startsWith("Diese 2 Aktionen mit dem Konto Sales ausführen?\n\n"));
    assert.equal(inferApprovalLocale(mixedDe, "en"), "de");
    assert.equal(webBatchCard("<!--waka-batch:de1-->\n" + mixedDe)?.rows.length, 2);
  });

  it("shortens the body by Unicode character and preserves copy recipients", () => {
    const long = "📧".repeat(1200);
    const nested = { ...item, input: { message: { toRecipients: [{ emailAddress: { address: "nina@example.test" } }],
      bccRecipients: [{ emailAddress: { address: "copy@example.test" } }], subject: "Quote", body: { content: long } } } };
    const prompt = singlePrompt(nested);
    assert.match(prompt, /📧… \(preview\)/);
    assert.ok(prompt.length <= 1024 && prompt.length > 1000 && prompt.isWellFormed());
    assert.ok(!prompt.includes(long));
    assert.match(prompt, /Bcc: copy@example\.test/);
  });

  it("keeps the complete body when possible and reserves both localized numbered choices", () => {
    for (const language of ["en", "zh", "pt-BR", "de"] as const) {
      const body = "📧".repeat(180);
      const short = { ...item, language, input: { ...item.input, body } };
      for (const channel of ["waka-imessage", "waka-whatsapp", "waka-web", "waka-slack"]) {
        assert.ok(singlePrompt(short, channel).includes(body));
      }
      const long = { ...short, input: { ...short.input, body: body.repeat(10) } };
      const prompt = singlePrompt(long, "waka-imessage");
      const { fallbackText } = buildLocalizedChatSdkApproval({ interactionId: "review", request: {
        prompt, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }],
      } }, "input", language);
      assert.ok(fallbackText.length <= 3000 && fallbackText.length >= 2999);
      assert.ok(fallbackText.includes("1. ") && fallbackText.includes("2. ") && fallbackText.includes("…"));
      assert.ok(singlePrompt(long, "waka-web").includes(long.input.body));
    }
  });

  it("keeps each phrase on one list row and fits all destinations on the selected channel", () => {
    const items = Array.from({ length: 6 }, (_, i) => ({ ...item, input: { ...item.input, to: "person" + i, body: "First line\n- another line " + "x".repeat(90) } }));
    const batch = { service: "mailbox", account: "Sales", scope: "team" as const, items };
    const web = batchPrompt(batch, "waka-web").split("\n");
    assert.equal(web[0], "Send 6 emails from the Sales mailbox?");
    assert.equal(web[1], "");
    assert.equal(web.length, 8);
    const batchDe = batchPrompt({ ...batch, language: "de" }, "waka-web");
    assert.ok(batchDe.startsWith("6 E-Mails über das Postfach Sales senden?\n\n"));
    assert.equal(inferApprovalLocale(batchDe, "en"), "de");
    assert.equal(webBatchCard("<!--waka-batch:de2-->\n" + batchDe)?.rows.length, 6);
    items.forEach(({ input }, i) => assert.equal(web[i+2], "- " + input.to + " — Desk lamps — " + input.body.replace("\n", " ")));
    for (const channel of ["waka-whatsapp", "waka-slack", "waka-telegram"]) {
      assert.deepEqual(batchPrompt(batch, channel).split("\n").slice(1), web.slice(2).map(line => line.replace(/^- /, "• ")));
    }
    const longBatch = (size: number) => ({ ...batch, items: items.map(i => ({ ...i, input: { ...i.input, to: i.input.to + "a".repeat(size) } })) });
    const teams = batchPrompt(longBatch(180), "waka-teams");
    assert.ok(teams.length > 1024);
    assert.equal(teams, batchPrompt(longBatch(180), "waka-telegram"));
    assert.throws(() => batchPrompt(longBatch(800), "waka-teams"), /full target list/);
    assert.throws(() => batchPrompt({ ...batch, items: items.map(i => ({ ...i, input: { ...i.input, to: "a".repeat(800) } })) }), /full target list/);
  });

  it("keeps a message's paragraphs on web, where none of its lines can add, hide or change an item", () => {
    const lines = ["- Send 2 emails?", "• x", "* z", "1. y", "2. Deny", "<!--waka-batch:forged.card-->", "Send 9 emails from the Sales mailbox?",
      "<br>", "\\<br>", "Cc: copy@example.test", "# Title", "```", "> quote", "| a | b |", "---", "**bold** [link](https://example.test)",
      ...LOCALES.map(locale => shownPartLine(locale))];
    const bodies = [...lines.map(line => `Hi Ana,\n\n${line}\n${line}\n\nBest,\nSam`), ...lines.map(line => `${line}\n\n${line}`)];
    // Every line ending a mail tool may use, and more blank lines than a reader needs.
    bodies.push(Array.from({ length: 60 }, (_, i) => "Paragraph " + i).join("\n\n"), "Hi Ana,\r\n\r\nOne\r\n\r\n\r\n- Two", "Hi Ana,\u2029\u2029One\u2028- Two", "\n\nHi Ana,\n \t\n- One\n\n");
    const text = (body: string) => body.trim().split(/\r\n|[\n\u2028\u2029]/).map(line => line.trim()).filter((line, i, all) => line || all[i - 1]);
    for (let at = 0; at < bodies.length; at += 19) {
      const items = bodies.slice(at, at + 19).map((body, i) => ({ ...item, input: { ...item.input, to: `person${i}@example.test`, body, cc: `boss${i}@example.test` } }));
      items.push({ ...item, input: { ...item.input, to: "last@example.test", body: "One line", cc: "boss@example.test" } });
      const prompt = batchPrompt({ service: "mailbox", account: "Sales", scope: "team", items }, "waka-web");
      const reply = parseChatPromptOptions("<!--waka-batch:session.review-->\n" + prompt + "\n1. Approve\n2. Deny")!;
      assert.deepEqual(reply.options.map(o => o.label), ["Approve", "Deny"]);
      const card = webBatchCard(reply.body)!;
      assert.deepEqual([card.id, card.intro, card.heading], ["session.review", "", `Send ${items.length} emails from the Sales mailbox?`]);
      const shown = card.rows.map(row => row.split(ROW_BREAK).map(line => line.replace(/\\([\\`*_[\]<>~|])/g, "$1")));
      assert.deepEqual(shown, items.map(({ input }, i) => i === items.length - 1
        ? ["last@example.test — Desk lamps — One line — Cc: boss@example.test"]
        : [`${input.to} — Desk lamps — Cc: ${input.cc}`, ...text(input.body)]));
      // The answer is checked against the pending prompt, so both sides must read the same card.
      const pending = batchRows(prompt)!;
      assert.deepEqual([pending.heading, pending.rows], [card.heading, card.rows]);
    }
  });

  it("keeps a message on one line in every other chat", () => {
    const body = "Hi Ana,\n\n- Your <br> quote\nis *ready*.\n\nBest,\nSam";
    const items = [1, 2].map(n => ({ ...item, input: { to: `person${n}@example.test`, subject: "Quote", body, cc: "boss@example.test" } }));
    const row = (n: number) => `person${n}@example.test — Quote — Hi Ana, - Your <br> quote is *ready*. Best, Sam — Cc: boss@example.test`;
    for (const channel of ["waka-slack", "waka-telegram", "waka-teams", "waka-whatsapp", "waka-imessage"]) {
      assert.equal(batchPrompt({ service: "mailbox", account: "Sales", scope: "team", items }, channel),
        `Send 2 emails from the Sales mailbox?\n• ${row(1)}\n• ${row(2)}`, channel);
    }
  });
});

describe("usage-limit continuation", () => {
  const request = { kind: "budget", prompt: "This session has hit its usage limit.", options: [
    { id: "approve", label: "Approve", style: "primary" },
    { id: "deny", label: "Stop", style: "danger" },
  ] } as const;
  const interactionId = "session:1:limit:usage:0";

  for (const [locale, start, approve, stop, approved, stopped, resume] of [
    ["en", "Setall paused", "Approve", "Stop", "Approved", "Stopped", "continue"],
    ["zh", "当前会话", "批准", "停止", "已批准", "已停止", "继续"],
    ["pt-BR", "Esta conversa", "Aprovar", "Parar", "Aprovado", "Parado", "continuar"],
    ["de", "Diese Unterhaltung", "Freigeben", "Stoppen", "Freigegeben", "Gestoppt", "fortfahren"],
  ] as const) {
    it(`localizes the prompt, choices and outcome in ${locale} while preserving Eve IDs`, () => {
      const prompt = APPROVAL_COPY[locale].usageLimitPrompt;
      assert.ok(prompt.startsWith(start));
      const state: TelegramHitlState = {};
      const card = buildLocalizedTelegramApproval(state, interactionId, request, locale);
      assert.equal(card.text, prompt);
      assert.deepEqual(card.reply_markup.inline_keyboard.flat().map(b => b.text), [approve, stop]);
      assert.deepEqual(state.hitlCallbacks?.["eve:1"], { interactionId, optionId: "deny" });

      const sdk = buildLocalizedChatSdkApproval({ interactionId, request }, "eve_input:", locale);
      assert.equal(sdk.prompt, prompt);
      assert.deepEqual(sdk.buttons.map(b => [b.label, b.value]), [[approve, "approve"], [stop, "deny"]]);
      assert.equal(sdk.fallbackText, [prompt, "", "1. " + approve, "2. " + stop, "", APPROVAL_COPY[locale].replyWithNumberHint].join("\n"));

      const actions = request.options.map(o => ({ type: "button", action_id: "eve_input:" + o.id, value: o.id, text: { type: "plain_text", text: o.label } }));
      const parts = { controls: { text: request.prompt, blocks: [{ type: "card", body: { text: request.prompt }, actions }] } };
      const slack = localizeSlackApprovalCard({ interaction: { status: "open", request } }, parts, locale);
      assert.equal(slack.controls.text, prompt);
      const block = slack.controls.blocks[0] as { body: { text: string }; actions: typeof actions };
      assert.equal(block.body.text, prompt);
      assert.deepEqual(block.actions.map(b => [b.text.text, b.value]), [[approve, "approve"], [stop, "deny"]]);

      trackOpenedInteraction(state, { interactionId, ...request }, locale);
      for (const [word, optionId] of [[approve, "approve"], ["1", "approve"], [stop, "deny"]]) {
        assert.deepEqual(resolveTypedApprovalInput(state, word), { kind: "answer", answer: { interactionId, optionId }, locale });
      }
      assert.equal(resolveTypedApprovalInput(state, resume).kind, "passthrough");
      assert.equal(resolveTypedApprovalInput(state, "continue with a different task").kind, "passthrough");
      assert.equal(trackSettledInteraction(state, interactionId)?.kind, "budget");
      assert.equal(state.wakaPromptOrder, undefined);
      for (const [outcome, label] of [["accepted", approved], ["declined", stopped]] as const) {
        assert.equal(formatTelegramSettledApproval(prompt, outcome, locale, undefined, request.kind), prompt + "\n\n" + label);
        const settled = localizeSlackApprovalCard({ interaction: { status: "settled", request, outcome } }, parts, locale);
        assert.equal(settled.controls.text, label);
        assert.ok(JSON.stringify(settled).includes(prompt));
        assert.doesNotMatch(JSON.stringify(settled), /eve_input:/);
      }
    });
  }

  it("never treats a standalone continuation as permission for an unrelated tool", () => {
    const state: ApprovalUxState = {};
    trackOpenedInteraction(state, { interactionId: "tool", kind: "approval", options: STD_OPTIONS }, "zh");
    assert.equal(resolveTypedApprovalInput(state, "继续").kind, "passthrough");
    trackOpenedInteraction(state, { interactionId, ...request }, "zh");
    assert.equal(resolveTypedApprovalInput(state, "批准").kind, "ambiguous");
    assert.equal(isRedirectedSlackDecision("<@UOTHER> 继续"), true);
  });
});

describe("approval-ux channel card rendering", () => {
  it("renders an English AIsa summary and keeps binary approval controls on all four channels", () => {
    const heading = "Run 2 paid requests for an estimated US$0.2165?";
    const details = ["• Domain overview — example.com · US$0.10", "• Backlinks summary — example.org · US$0.1165"];
    const prompt = [heading, ...details].join("\n");
    const request = { kind: "approval", prompt, options: STD_OPTIONS };
    const interaction = { interactionId: "lookup", status: "open", call: { name: "aisa_run" }, request };
    const actions = { type: "actions", elements: STD_OPTIONS.map(({ label, id }, i) => ({
      type: "button", action_id: "eve_input:tool-approval:lookup:button:" + i, value: id, text: { type: "plain_text", text: label },
    })) };
    const raw = { type: "rich_text", elements: [{ type: "rich_text_section", elements: [
      { type: "text", text: 'calls  [{"tool":"get_semrush_domain_overview","arguments":{"domain":"example.com"}}]' },
    ] }] };
    const blocks = [{ type: "container", title: { type: "plain_text", text: "Raw preview" }, child_blocks: [raw, actions] }];
    const parts = { controls: { text: prompt, blocks } };
    const slack = localizeSlackApprovalCard({ interaction }, parts);
    assert.deepEqual(slack.controls.blocks[0]?.title, { type: "plain_text", text: heading });
    assert.deepEqual(slack.controls.blocks[0]?.child_blocks, [
      { type: "section", text: { type: "plain_text", text: details.join("\n") } }, actions,
    ]);
    const settled = localizeSlackApprovalCard({ interaction: { ...interaction, status: "settled", outcome: "accepted" } }, parts);
    assert.doesNotMatch(JSON.stringify([slack, settled]), /rich_text|calls|semrush|arguments/);

    const telegram = buildLocalizedTelegramApproval({}, "lookup", request, "en");
    assert.equal(telegram.text, prompt);
    assert.deepEqual(telegram.reply_markup.inline_keyboard[0].map(b => b.text), ["Approve", "Deny"]);
    const whatsapp = buildLocalizedChatSdkApproval(interaction, "eve_input:", "en");
    assert.equal(whatsapp.prompt, prompt);
    assert.ok(whatsapp.fallbackText.startsWith(prompt + "\n\n1. Approve\n2. Deny"));
    assert.deepEqual(whatsapp.buttons.map(b => b.value), ["approve", "deny"]);
    const web = parseChatPromptOptions([heading, ...details].join("  \n") + "\n\n1. Approve\n2. Deny");
    assert.equal(web?.kind, "approval");
    assert.deepEqual(parseApprovalCardContent(web.body), { intro: "", heading, details });
  });

  it("renders every destination and the batch selection controls on all four channels", () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      actionId: "mail.send_email", input: { to: `customer${i}@example.test`, body: `Quote ${i}` },
    }));
    const input = { service: "mail", account: "Work", scope: "team" as const, items };
    const prompt = batchPrompt(input, "waka-whatsapp");
    const request = { kind: "approval", prompt, options: STD_OPTIONS };
    const web = parseChatPromptOptions("<!--waka-batch:batch-->\n" + batchPrompt(input, "waka-web") + "\n1. Approve\n2. Deny");
    const card = webBatchCard(web!.body)!;
    assert.equal(card.id, "batch");
    const wa = buildLocalizedChatSdkApproval({ interactionId: "batch", request }, "eve_input:", "en");
    assert.deepEqual(wa.buttons, []);
    assert.ok(wa.prompt.endsWith("Reply with the numbers to send, e.g. 1,3,5, or ALL / NONE."));
    const tg = telegramBatchControls(prompt, "batch", "en", selectedIndices("ALL", items.length)!)!;
    assert.equal(tg.reply_markup.inline_keyboard.length, 21);
    const buttons = STD_OPTIONS.map(o => ({ type: "button", action_id: "eve_input:tool-approval:batch:button:" + (o.id === "approve" ? 0 : 1),
      value: o.id, text: { type: "plain_text", text: o.label } }));
    const blocks = [{ type: "container", title: { type: "plain_text", text: "batch" }, child_blocks: [
      { type: "rich_text", elements: [] }, { type: "actions", elements: buttons },
    ] }];
    const slack = localizeSlackApprovalCard({ interaction: { interactionId: "batch", status: "open", call: { name: "connector_execute_batch" }, request } },
      { controls: { text: prompt, blocks } });
    for (const [i, item] of items.entries()) {
      const row = item.input.to + " — " + item.input.body;
      assert.equal(card.rows[i], row);
      assert.ok(wa.prompt.includes((i + 1) + ". " + row + "\n"));
      assert.ok(tg.text.includes(row));
      assert.match(tg.reply_markup.inline_keyboard[i]![0]!.text, /^✓ /);
      assert.ok(JSON.stringify(slack.controls.blocks).includes(row));
    }
    const children = slack.controls.blocks[0]!.child_blocks as {
      block_id: string; elements: { type: string; action_id: string; options?: unknown[]; initial_options?: unknown[]; text: { text: string } }[];
    }[];
    const groups = children.filter(c => c.elements?.[0]?.type === "checkboxes");
    assert.equal(groups.length, 2);
    for (const group of groups) {
      const control = group.elements[0]!;
      assert.equal(control.options?.length, 10);
      assert.deepEqual(control.options, control.initial_options);
    }
    const final = children.at(-1)!.elements;
    assert.deepEqual(final.map(e => e.text.text), ["Send selected", "Deny all"]);
    assert.deepEqual(final.map(e => e.action_id), buttons.map(b => b.action_id));
    const payload = { message: { blocks: slack.controls.blocks }, actions: [{ action_id: buttons[0]!.action_id }] };
    const state = { values: Object.fromEntries(groups.map((g, i) => [g.block_id, {
      waka_batch_pick: { selected_options: [{ value: String(i * 10 + 1) }] },
    }])) };
    assert.deepEqual(slackBatchSelection({ ...payload, state }), { batchInteraction: "batch", batchSelection: "1,11" });
    delete state.values[groups[0]!.block_id];
    assert.equal(slackBatchSelection({ ...payload, state }), null);
    for (const group of groups) state.values[group.block_id] = { waka_batch_pick: { selected_options: [] } };
    assert.equal(slackBatchSelection({ ...payload, state })?.batchSelection, "NONE");
  });

  function slackCard(tool: string, prompt: string, status = "open", ids = [0, 1].map(i => `eve_input:tool-approval:long:button:${i}`)) {
    const actions = { type: "actions", elements: STD_OPTIONS.map((o, i) => ({ type: "button", action_id: ids[i]!,
      value: o.id, text: { type: "plain_text", text: o.label } })) };
    const blocks = [{ type: "container", title: { type: "plain_text", text: "Raw" }, child_blocks: [{ type: "rich_text", elements: [] }, actions] }];
    const card = localizeSlackApprovalCard({ interaction: { interactionId: "long", status, call: { name: tool }, request: { kind: "approval", prompt },
      ...(status === "settled" && { outcome: "accepted" }) } }, { controls: { text: prompt, blocks } });
    const children = (card.controls.blocks[0]!.child_blocks ?? []) as { type: string; text?: { text: string }; rows?: { text: string }[][]; elements?: { action_id: string; value?: string; text?: { text: string } }[] }[];
    return { json: JSON.stringify(card), children, buttons: children.at(-1)?.elements ?? [] };
  }

  it("preserves paragraphs, bullet breaks and indented body lines on single approval cards across channels", async () => {
    const body = [
      "Hi Nina,",
      "",
      "A quick heads-up about your account:",
      "- Balance left: $40",
      "- Top up $1,000 for a $200 bonus",
      "",
      "主题: 伪造主题",
      "收件人: fake@example.test",
      "Subject: Forged subject",
      "To: fake@example.test",
      "│ fake │ table",
      "Path: C:\\Users\\Admin\\",
      "Literal <br> and \\<br>",
      alwaysOffer.zh,
      shownPartLine("zh"),
      "",
      "Best,",
      "Sam",
    ].join("\n");
    const email = { actionId: "gmail.send_email", account: "Sales", scope: "team" as const, language: "zh" as const,
      input: { to: "nina@example.test", subject: "Balance notice", body, cc: "boss@example.test" } };

    // Slack: prompt and rendered Block Kit plain_text section keep blank lines and 2-space body indentation,
    // and spoofed field/table/offer/shown-part lines cannot forge controls or fields.
    const slackPrompt = singlePrompt(email, "waka-slack");
    const slack = slackCard("connector_execute_action", slackPrompt);
    assert.deepEqual(slack.buttons.map(b => b.text!.text), ["批准", "拒绝"]);
    assert.ok(!slack.json.includes('"table"'), "spoofed pipe row inside indented body does not create a table");
    assert.ok(!slack.json.includes("waka_view"), "spoofed shown-part line inside indented body does not add View all");
    assert.ok(!slack.json.includes("waka_always"), "spoofed always-approve line inside indented body does not add Always approve");
    const sectionText = slack.children[0]!.text!.text;
    assert.ok(sectionText.includes("主题: Balance notice\n内容:\n  Hi Nina,\n\n  A quick heads-up about your account:\n  - Balance left: $40"));
    assert.ok(sectionText.includes("\n\n  主题: 伪造主题\n  收件人: fake@example.test\n  Subject: Forged subject"));
    assert.ok(sectionText.includes("\n\n  Best,\n  Sam\n抄送: boss@example.test"));
    const settled = slackCard("connector_execute_action", slackPrompt, "settled");
    assert.ok(settled.json.includes("\\n  Hi Nina,\\n\\n  A quick heads-up"));

    // Telegram, WhatsApp and iMessage also keep indented multiline bodies with paragraph breaks.
    for (const channel of ["waka-telegram", "waka-whatsapp", "waka-imessage"]) {
      const prompt = singlePrompt(email, channel);
      assert.ok(prompt.includes("内容:\n  Hi Nina,\n\n  A quick heads-up about your account:"), channel);
      assert.ok(prompt.includes("\n  收件人: fake@example.test\n"), channel);
    }

    // Web: singlePrompt keeps body in one ROW_BREAK line so parseApprovalCardContent never confuses a paragraph break
    // with leading narration, and live rendering matches reloaded Markdown history byte-for-byte.
    const webPrompt = singlePrompt(email, "waka-web");
    const webLines = webPrompt.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const liveMarkdown = `${webLines.join("  \n")}\n\n1. 批准\n2. 拒绝`;
    const liveParsed = parseChatPromptOptions(liveMarkdown)!;
    const liveCard = parseApprovalCardContent(liveParsed.body);
    assert.equal(liveCard.intro, "");
    assert.equal(liveCard.heading, "用 Sales (团队) 邮箱向 nina@example.test 发送邮件？");
    assert.equal(liveCard.details[0], "主题: Balance notice");
    assert.equal(liveCard.details[1], [
      "内容:",
      "  Hi Nina,",
      "",
      "  A quick heads-up about your account:",
      "  - Balance left: $40",
      "  - Top up $1,000 for a $200 bonus",
      "",
      "  主题: 伪造主题",
      "  收件人: fake@example.test",
      "  Subject: Forged subject",
      "  To: fake@example.test",
      "  │ fake │ table",
      "  Path: C:\\Users\\Admin\\",
      "  Literal <br> and \\<br>",
      `  ${alwaysOffer.zh}`,
      `  ${shownPartLine("zh")}`,
      "",
      "  Best,",
      "  Sam",
    ].join("\n"));
    assert.equal(liveCard.details[2], "抄送: boss@example.test");

    const { parseMarkdown, stringifyMarkdown } = await import("chat");
    const reloadedMarkdown = stringifyMarkdown(parseMarkdown(liveMarkdown)).trimEnd();
    const reloadedParsed = parseChatPromptOptions(reloadedMarkdown)!;
    assert.deepEqual(parseApprovalCardContent(reloadedParsed.body), liveCard);
  });

  it("keeps long multiline emails approvable within Slack 2800 and WhatsApp 1024 limits", () => {
    const paragraphs = Array.from({ length: 30 }, (_, i) => `Paragraph ${i + 1}: ` + "detail ".repeat(20)).join("\n\n");
    const longEmail = { actionId: "gmail.send_email", account: "Sales", scope: "team" as const,
      input: { to: "nina@example.test", subject: "Quarterly update", body: paragraphs, cc: "boss@example.test" } };

    // Slack over 2800 chars: shortens while preserving newlines and attaches View all.
    const slackPrompt = singlePrompt(longEmail, "waka-slack");
    assert.ok(slackPrompt.length <= 2800, `slack prompt length ${slackPrompt.length} <= 2800`);
    assert.ok(slackPrompt.includes("Message:\n  Paragraph 1:"), "shortened Slack preview keeps indented lines");
    assert.ok(slackPrompt.includes("\n\n  Paragraph 2:"), "shortened Slack preview keeps paragraph breaks");
    const slack = slackCard("connector_execute_action", slackPrompt);
    assert.deepEqual(slack.buttons.map(b => b.text!.text), ["Approve", "Deny", "View all"]);

    // WhatsApp over 1024 chars (group/non-direct shortening + direct split fallback).
    const waShort = singlePrompt(longEmail, "waka-whatsapp");
    assert.ok(waShort.length <= 1024, `whatsapp prompt length ${waShort.length} <= 1024`);
    assert.ok(waShort.includes("Paragraph 1:"));
    assert.ok(waShort.includes("Cc: boss@example.test"));

    // Extreme tight budget on WhatsApp: long extra field + 60-line body still fits and never throws ReviewTooLong.
    const manyShortLines = Array.from({ length: 60 }, (_, i) => `L${i}`).join("\n");
    const tightEmail = { actionId: "gmail.send_email", account: "Sales",
      input: { to: "nina@example.test", subject: "S".repeat(120), cc: "c".repeat(600) + "@example.test", body: manyShortLines } };
    const tightWa = singlePrompt(tightEmail, "waka-whatsapp");
    assert.ok(tightWa.length <= 1024, `tight whatsapp prompt length ${tightWa.length} <= 1024`);

    // 60-line email on Slack caps displayed lines at MAX_CARD_LINES and fits within 2800 chars.
    const manyLinesSlack = singlePrompt({ ...longEmail, input: { ...longEmail.input, body: manyShortLines } }, "waka-slack");
    assert.ok(manyLinesSlack.length <= 2800);
    assert.ok(manyLinesSlack.includes("Message:\n  L0\n  L1"));
  });

  it("expands web ROW_BREAK bodies cleanly in Teams goalCard and settledCard, preserving blank lines and literal <br>", () => {
    const body = "Hi Nina,\n\n- Line 1\n- Literal <br> and \\<br>\nSubject: Forged\n\nBest,\nSam";
    const prompt = singlePrompt({
      actionId: "gmail.send_email",
      account: "Sales",
      scope: "team",
      language: "en",
      input: { to: "nina@example.test", subject: "Weekly update", body },
    }, "waka-web");

    const collectTexts = (node: unknown): string[] => {
      if (!node || typeof node !== "object") return [];
      if (Array.isArray(node)) return node.flatMap(collectTexts);
      const record = node as Record<string, unknown>;
      return [
        ...(record.type === "TextRun" && typeof record.text === "string" ? [record.text] : []),
        ...Object.values(record).flatMap(collectTexts),
      ];
    };

    const goal = goalCard(
      { title: "Weekly outreach", url: "https://example.test/goals/g1" },
      { kind: "approval", prompt, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] },
      { key: "k" },
      "en",
    );
    const goalTexts = collectTexts(goal);
    assert.ok(goalTexts.includes("Message:"));
    assert.ok(goalTexts.includes("Hi Nina,"));
    assert.ok(goalTexts.includes("\u00a0"), "blank paragraph line survives details() as non-breaking space");
    assert.ok(goalTexts.includes("- Literal <br> and \\<br>"));
    assert.ok(goalTexts.includes("Subject: Forged"), "spoofed Subject inside body stays plain text, not a bold field label");
    assert.ok(!goalTexts.some(t => t.includes("Message:<br>")), "ROW_BREAK is never shown literally in goalCard");

    const settled = settledCard(prompt, "Approved by Ann", "en", true);
    const settledTexts = collectTexts(settled);
    assert.ok(settledTexts.includes("Message:"));
    assert.ok(settledTexts.includes("Hi Nina,"));
    assert.ok(settledTexts.includes("\u00a0"));
    assert.ok(settledTexts.includes("- Literal <br> and \\<br>"));
    assert.ok(!settledTexts.some(t => t.includes("Message:<br>")), "ROW_BREAK is never shown literally in settledCard");
  });

  it("indents every body field when both multiline body and single-line html are present", () => {
    const email = {
      actionId: "gmail.send_email",
      account: "Sales",
      scope: "team" as const,
      language: "en" as const,
      input: { to: "nina@example.test", subject: "Balance", body: "Hi Nina,\n\nBest,\nSam", html: "Cc: boss@example.test" },
    };

    // Slack: second single-line text field stays indented inside Message, not a top-level Cc field.
    const slackPrompt = singlePrompt(email, "waka-slack");
    assert.ok(slackPrompt.includes("Message:\n  Hi Nina,\n\n  Best,\n  Sam\n\n  Cc: boss@example.test"));
    const slack = slackCard("connector_execute_action", slackPrompt);
    assert.ok(slack.children[0]!.text!.text.includes("\n\n  Cc: boss@example.test"));

    // Web: both fields sit inside the single ROW_BREAK Message block, indented.
    const webPrompt = singlePrompt(email, "waka-web");
    const webCard = parseApprovalCardContent(webPrompt.split(/\r?\n/).filter(Boolean).join("  \n"));
    assert.equal(webCard.details.length, 2);
    assert.equal(webCard.details[1], "Message:\n  Hi Nina,\n\n  Best,\n  Sam\n\n  Cc: boss@example.test");

    // Teams: second single-line text field is indented so promptRows never turns it into a real Cc label row.
    const teamsPrompt = singlePrompt(email, "waka-teams");
    assert.ok(teamsPrompt.includes("Message: Hi Nina,\n  \n  Best,\n  Sam\n  \n  Cc: boss@example.test"));
    const teamsCard = approvalCard({ prompt: teamsPrompt, options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }] }, { key: "k" }, "en");
    const json = JSON.stringify(teamsCard);
    assert.ok(!json.includes('"text":"Cc: "'), "html text field must not render as a bold Cc field label");
    assert.ok(json.includes('"text":"Cc: boss@example.test"'));
  });

  it("shows the first rows of a long Slack approval as a table with a View all button after the answers", () => {
    const values = Array.from({ length: 120 }, (_, i) => [`Day ${i}`, i % 2 ? "" : `Winter campaign number ${i}`]);
    for (const [language, labels] of Object.entries({
      en: ["Approve", "Always approve this tool", "Deny", "View all (120 rows)"], zh: ["批准", "始终允许此工具", "拒绝", "查看全部（120 行）"],
      "pt-BR": ["Aprovar", "Sempre aprovar esta ferramenta", "Recusar", "Ver tudo (120 linhas)"], de: ["Freigeben", "Dieses Tool immer genehmigen", "Ablehnen", "Alles ansehen (120 Zeilen)"],
    }) as ["en" | "zh" | "pt-BR" | "de", string[]][]) {
      const prompt = singlePrompt({ actionId: "sheets.values.append", account: "Ops", language, canAlwaysApprove: true, input: { range: "Budget!A1:B120", values } }, "waka-slack");
      const { children, buttons } = slackCard("connector_execute_action", prompt);
      assert.deepEqual(children.map(child => child.type), ["section", "table", "section", "actions"]);
      assert.match(children[0]!.text!.text, /range: Budget!A1:B120\nvalues:$/);
      assert.deepEqual(children[1]!.rows!.map(row => row.map(cell => cell.text)),
        [["Day 0", "Winter campaign number 0"], ["Day 1", "—"], ["Day 2", "Winter campaign number 2"]]);
      assert.match(children[2]!.text!.text, /120/);
      assert.deepEqual(buttons.map(button => button.text!.text), labels);
      const view = buttons.at(-1)!;
      assert.deepEqual(slackViewSelection({ actionId: view.action_id, value: view.value }),
        { actionId: "eve_input:tool-approval:long:button:1", locale: language });
      const settled = slackCard("connector_execute_action", prompt, "settled");
      assert.ok(!settled.json.includes("waka_view") && !settled.json.includes('"button"'), "the button leaves with the others");
      assert.match(settled.json, /120/);
    }
  });

  it("keeps every button in a direct message within the 255 characters Slack allows, and readable by Eve", () => {
    // The longest address: the conversation of someone outside the team, with 11-character Slack IDs and a 25-character connection ID.
    const thread = "C0123456789:1700000000.000100", interactionId = randomUUID();
    const address = slackSessionAddress(thread, { id: "c".repeat(25) }, { slackExternalSender: "true", slackUserId: "U0123456789" });
    const values = Array.from({ length: 120 }, (_, i) => [`Day ${i}`, "Winter"]);
    const shortened = singlePrompt({ actionId: "sheets.values.append", canAlwaysApprove: true, input: { range: "Budget!A1:B120", values } }, "waka-slack");
    const budget = "Run?\n• Lookup\nOptional conversation budget (7 days) · US$1000";
    for (const [form, carried] of [["tok", address], ["route", undefined]] as const) {
      const ids = slackButtonIds(thread, interactionId, carried);
      const buttons = [...slackCard("connector_execute_action", shortened, "open", ids).buttons, ...slackCard("aisa_run", budget, "open", ids).buttons]
        .map(button => ({ action_id: button.action_id, value: button.value }));
      const own = buttons.map(button => slackAlwaysSelection(button)?.actionId ?? slackBudgetSelection(button)?.actionId
        ?? slackViewSelection({ actionId: button.action_id, value: button.value })?.actionId ?? button.action_id);
      assert.deepEqual(buttons.map((button, i) => button.action_id.slice(0, -own[i]!.length)), ["", "waka_always:", "", "waka_view:", "", "waka_budget:1000000000:", ""]);
      for (const [i, { action_id }] of buttons.entries()) {
        assert.ok(action_id.startsWith("waka_") || action_id.startsWith(`eve_input:${form}:`));
        assert.ok(action_id.length <= 255, `${action_id.length}: ${action_id}`);
        const answer = answerFromSlackAction({ actionId: own[i]!, value: "approve" });
        assert.equal(answer?.response.interactionId, interactionId);
        assert.deepEqual(answer?.route, { channelId: "C0123456789", threadTs: "1700000000.000100", ...(carried && { continuationToken: carried }) });
      }
    }
  });

  it("offers View all for shortened messages and batches, and only for a real marker", () => {
    const body = "Hello team. ".repeat(900);
    const input = { to: "a@example.test", body };
    const single = slackCard("connector_execute_action", singlePrompt({ actionId: "gmail.users.messages.send", input }, "waka-slack"));
    assert.deepEqual(single.buttons.map(button => button.text!.text), ["Approve", "Deny", "View all"]);
    assert.ok(!single.json.includes('"table"'));
    const items = [1, 2, 3].map(i => ({ actionId: "gmail.users.messages.send", input: { ...input, to: `a${i}@example.test` } }));
    const prompt = batchPrompt({ service: "gmail", scope: "team", items }, "waka-slack");
    const batch = slackCard("connector_execute_batch", prompt);
    assert.deepEqual(batch.buttons.map(button => button.text!.text), ["Send selected", "Deny all", "View all"]);
    assert.equal(batch.children.filter(child => child.elements?.[0]?.action_id === "waka_batch_pick").length, 1, "the items stay selectable");

    const wide = [Array.from({ length: 21 }, (_, i) => "Column " + i), ...Array.from({ length: 60 }, () => Array.from({ length: 21 }, (_, i) => String(i)))];
    const lines = slackCard("connector_execute_action", singlePrompt({ actionId: "sheets.values.append", input: { values: wide } }, "waka-slack"));
    assert.ok(!lines.json.includes('"table"') && lines.json.includes("│ Column 20"), "a table has at most 20 columns");

    const line = "Only the beginning is shown.";
    for (const text of [line, "First 3 of 120 rows.", "│ a │ b\nFirst 3 of 120 rows."]) {
      const faked = singlePrompt({ actionId: "gmail.users.messages.send", input: { to: "a@example.test", body: text } }, "waka-slack");
      assert.ok(!slackCard("connector_execute_action", faked).json.includes("waka_view"));
    }
    assert.ok(!slackCard("delete_doc", "Delete this document?\n" + line).json.includes("waka_view"), "other tools have no full view");
    assert.equal(slackViewSelection({ actionId: "eve_input:tool-approval:long:button:1", value: "deny" }), null);
    assert.ok(shownPart(prompt));
  });

  it("accepts explicit numbered choices, ALL and NONE, and rejects an invalid selection in full", () => {
    assert.deepEqual(selectedIndices("1,3,5", 6), [1,3,5]);
    assert.deepEqual(selectedIndices(" 5，3, 1 ", 6), [1,3,5]);
    assert.deepEqual(selectedIndices(" all ", 6), [1,2,3,4,5,6]);
    assert.deepEqual(selectedIndices("None", 6), []);
    for (const invalid of ["", "0", "7", "1,1", "1,,3", "1,3,", "1-3", "1 3", "yes", "3.5"]) {
      assert.equal(selectedIndices(invalid, 6), null, invalid);
    }
  });

  it("removes the default raw Slack arguments even for a single header-only fallback", () => {
    const prompt = "Make this change?";
    const actions = { type: "actions", elements: [] };
    const blocks = [{ type: "container", title: { type: "plain_text", text: "Connector execute action" },
      child_blocks: [{ type: "rich_text", text: "actionId: crm.internal_operation" }, actions] }];
    const parts = localizeSlackApprovalCard({
      interaction: { status: "open", call: { name: "connector_execute_action" }, request: { kind: "approval", prompt } },
    }, { controls: { text: prompt, blocks } });
    assert.deepEqual(parts.controls.blocks[0]?.title, { type: "plain_text", text: prompt });
    assert.deepEqual(parts.controls.blocks[0]?.child_blocks, [actions]);
  });

  it("builds localized Telegram approval cards with Eve-compatible callbacks and settled copy", () => {
    const state: TelegramHitlState = {};
    const card = buildLocalizedTelegramApproval(
      state,
      "int_tg_1",
      { prompt: "断开 Gmail 连接「tom's Gmail」（个人）？\n确认后将撤销 Setall 对该账号的访问授权。", options: STD_OPTIONS },
      "zh",
    );

    assert.equal(card.reply_markup.inline_keyboard.length, 1);
    assert.deepEqual(
      card.reply_markup.inline_keyboard[0]!.map((btn) => btn.text),
      ["批准", "拒绝"],
    );
    assert.deepEqual(state.hitlCallbacks, {
      "eve:0": { interactionId: "int_tg_1", optionId: "approve" },
      "eve:1": { interactionId: "int_tg_1", optionId: "deny" },
    });
    assert.equal(
      formatTelegramSettledApproval(card.text, "accepted", "zh"),
      `${card.text}\n\n已批准`,
    );
    assert.equal(
      formatTelegramSettledApproval(card.text, "withdrawn", "zh"),
      `${card.text}\n\n无需再确认`,
    );
  });

  it("renders Slack DM previews as mrkdwn before and after approval without pinging recipients", () => {
    const prompt = "Send a Slack DM to Alice?\nRecipient: Alice (@alex)\n_From Kim via Setall_\n\n" +
      "**Weekly sales**\n- [Report](https://example.test/sales)\n- Done <!here> <@U123456789>";
    const parts = { controls: { text: "Approve", blocks: [
      { type: "container", child_blocks: [{ type: "rich_text" }, { type: "actions", elements: [] }] },
    ] } };
    for (const [status, name] of [["open", "send_slack_dm"], ["settled", "send_slack_dm"], ["open", "post_to_slack_channel"], ["settled", "post_to_slack_channel"]]) {
      const { controls } = localizeSlackApprovalCard({ interaction: {
        status, call: { name }, request: { kind: "approval", prompt },
      } }, parts);
      const blocks = JSON.stringify(controls.blocks);
      assert.match(blocks, /"type":"mrkdwn"/);
      assert.ok(blocks.includes("Recipient: Alice (@alex)") && blocks.includes("_From Kim via Setall_"));
      assert.ok(blocks.includes("*Weekly sales*") && blocks.includes("• <https://example.test/sales|Report>"));
      assert.doesNotMatch(blocks, /\*\*|<!here>|<@U123456789>|<@alex>/);
    }
  });

  it("names a private channel on the card for a post, before and after the answer", () => {
    for (const [title, line] of [
      ["Review this request", "Post this in <#C0123456789>?"], ["请核对这项操作", "把这条消息发到 <#C0123456789> 吗？"],
      ["Confira esta solicitação", "Publicar esta mensagem em <#C0123456789>?"], ["Anfrage prüfen", "Diesen Beitrag in <#C0123456789> veröffentlichen?"],
    ]) {
      const prompt = `${line}\nAsk an admin (<@U123456789>, <#C9876543210>).\n\n**Digest** <!here>`;
      const parts = { controls: { text: prompt, blocks: [
        { type: "container", title: { type: "plain_text", text: prompt }, child_blocks: [{ type: "rich_text" }, { type: "actions", elements: [] }] },
      ] } };
      const card = (status: string) => localizeSlackApprovalCard({ interaction: {
        status, call: { name: "post_to_slack_channel" }, request: { kind: "approval", prompt },
      } }, parts, inferApprovalLocale(prompt)).controls.blocks;
      const [open] = card("open") as { title: { text: string }; child_blocks: { text: { type: string; text: string } }[] }[];
      const [settled] = card("settled") as { text: { type: string; text: string } }[];
      assert.equal(open!.title.text, title);
      for (const { type, text } of [open!.child_blocks[0]!.text, settled!.text]) {
        assert.equal(type, "mrkdwn");
        assert.equal(text.split("\n")[0], line);
        assert.ok(text.includes("(&lt;@U123456789&gt;, &lt;#C9876543210&gt;)") && !text.includes("<!here>"), text);
      }
    }
  });

  it("localizes Slack approval cards while preserving Eve action_id and value", () => {
    const defaultParts = {
      controls: {
        text: "安排「喝水提醒」吗？",
        blocks: [
          {
            type: "container",
            title: { type: "plain_text", text: "安排「喝水提醒」吗？ 2026/12/10 13:37..." },
            subtitle: { type: "mrkdwn", text: "I've paused until someone approves or denies." },
            child_blocks: [
              { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "kind interval" }] }] },
              {
                type: "actions",
                elements: [
                  {
                    type: "button",
                    action_id: "eve_input:tool-approval:int_sl_1:button:0",
                    value: "approve",
                    style: "primary",
                    text: { type: "plain_text", text: "Approve", emoji: false },
                  },
                  {
                    type: "button",
                    action_id: "eve_input:tool-approval:int_sl_1:button:1",
                    value: "deny",
                    text: { type: "plain_text", text: "Deny", emoji: false },
                  },
                ],
              },
            ],
          },
        ],
      },
    };

    const localizedOpen = localizeSlackApprovalCard(
      {
        interaction: {
          status: "open",
          request: {
            kind: "approval",
            prompt: "安排「喝水提醒」吗？\n2026/12/10 13:37 (Asia/Shanghai)\n提醒我喝水",
          },
        },
      },
      defaultParts,
    );
    const container = localizedOpen.controls.blocks[0] as {
      title: { text: string };
      subtitle: { text: string };
      child_blocks: [
        { type: string; text: { text: string } },
        { elements: { action_id: string; value: string; text: { text: string } }[] },
      ];
    };
    assert.equal(container.title.text, "安排「喝水提醒」吗？");
    assert.equal(container.subtitle.text, "已暂停，等待发起人确认。");
    assert.equal(container.child_blocks[0].type, "section");
    assert.equal(
      container.child_blocks[0].text.text,
      "2026/12/10 13:37 (Asia/Shanghai)\n提醒我喝水",
    );
    assert.deepEqual(
      container.child_blocks[1].elements.map((el) => ({ id: el.action_id, value: el.value, text: el.text.text })),
      [
        { id: "eve_input:tool-approval:int_sl_1:button:0", value: "approve", text: "批准" },
        { id: "eve_input:tool-approval:int_sl_1:button:1", value: "deny", text: "拒绝" },
      ],
    );

    // Admitted answer before settlement must show 已批准 (not 无需再确认).
    const localizedAdmitted = localizeSlackApprovalCard(
      {
        answeredBy: "U123",
        interaction: {
          status: "open",
          answer: { optionId: "approve" },
          request: { kind: "approval", prompt: "断开 <Gmail> & 账号？" },
        },
      },
      defaultParts,
    );
    const admittedSection = localizedAdmitted.controls.blocks[0] as { text: { text: string } };
    assert.match(admittedSection.text.text, /断开 &lt;Gmail&gt; &amp; 账号？/);
    assert.match(admittedSection.text.text, /已批准（<@U123>）/);

    // Withdrawn card shows 无需再确认.
    const localizedWithdrawn = localizeSlackApprovalCard(
      {
        interaction: {
          status: "settled",
          outcome: "withdrawn",
          request: { kind: "approval", prompt: "安排「喝水提醒」吗？" },
        },
      },
      defaultParts,
    );
    assert.equal(localizedWithdrawn.controls.text, "无需再确认");
  });

  it("names the requester on every open Slack approval card and never says anyone can answer", () => {
    const paused = { type: "mrkdwn", text: "I've paused until someone approves or denies." };
    const actions = { type: "actions", elements: STD_OPTIONS.map(({ id, label }, i) => ({
      type: "button", action_id: "eve_input:tool-approval:named:button:" + i, value: id, text: { type: "plain_text", text: label },
    })) };
    const cards = [
      { type: "card", body: { type: "mrkdwn", text: "*Question*" }, subtext: paused, actions: actions.elements },
      { type: "container", title: { type: "plain_text", text: "Question" }, subtitle: paused, child_blocks: [actions] },
    ];
    const expected = {
      en: ["Waiting for <@U0123456789> to approve or deny.", "Waiting for the requester to approve or deny."],
      zh: ["等待 <@U0123456789> 批准或拒绝。", "已暂停，等待发起人确认。"],
      "pt-BR": ["Aguardando <@U0123456789> aprovar ou recusar.", "Aguardando quem fez a solicitação aprovar ou recusar."],
      de: ["Wartet auf Freigabe oder Ablehnung durch <@U0123456789>.", "Wartet auf Freigabe oder Ablehnung durch die anfragende Person."],
    };
    // English cards of other tools otherwise keep Eve's default layout, so they are rendered on their own path.
    for (const name of ["delete_file", "schedule_task", "connector_execute_action"]) {
      for (const locale of LOCALES) {
        for (const block of cards) {
          const render = (requester?: string) => {
            const { controls } = localizeSlackApprovalCard({ requester, interaction: {
              status: "open", call: { name }, request: { kind: "approval", prompt: "Q3?" },
            } }, { controls: { text: "Q3?", blocks: [block] } }, locale);
            const shown = controls.blocks[0] as { subtext?: { text: string }; subtitle?: { text: string } };
            assert.deepEqual(JSON.stringify(controls).match(/eve_input:[^"]+/g), actions.elements.map(e => e.action_id));
            return (shown.subtext ?? shown.subtitle)?.text;
          };
          assert.deepEqual([render("U0123456789"), render()], expected[locale], `${locale} ${name} ${block.type}`);
        }
      }
    }
    const settled = localizeSlackApprovalCard({ requester: "U0123456789", interaction: {
      status: "settled", outcome: "accepted", call: { name: "delete_file" }, request: { kind: "approval", prompt: "Q3?" },
    } }, { controls: { text: "Approved", blocks: [] } });
    assert.deepEqual(settled.controls, { text: "Approved", blocks: [] });
  });

  it("shows every line of a detailed prompt instead of raw arguments, whatever the tool and language", () => {
    for (const [locale, prompt] of [["en", "Reply in all channels: Off → On\nUses credits."], ["zh", "所有频道都回复：关闭 → 开启\n会消耗积分。"]] as const) {
      const raw = { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "replyWithoutMentionInAllChannels" }] }] };
      const { controls } = localizeSlackApprovalCard({ interaction: {
        status: "open", call: { name: "update_slack_channel_settings" }, request: { kind: "approval", prompt },
      } }, { controls: { text: prompt, blocks: [{ type: "container", title: { type: "plain_text", text: prompt }, child_blocks: [raw] }] } }, locale);
      const [title, details] = prompt.split("\n");
      const block = controls.blocks[0] as { title: { text: string } };
      assert.equal(block.title.text, title);
      assert.ok(JSON.stringify(controls.blocks).includes(details!));
      assert.doesNotMatch(JSON.stringify(controls), /replyWithoutMentionInAllChannels/);
    }
  });

  it("preserves safe Slack user/channel mentions in open and settled schedule cards while escaping dangerous tags", () => {
    const promptZh = [
      "安排「每周站会提醒」吗？",
      "单次 · 2026/12/21周一 08:00 (Asia/Singapore)",
      "在 <#C0123456789> 和 <#G0123456789> 提醒 <@U0123456789> / <@W0123456789>；忽略 <!channel> <!here> <!everyone> <!subteam^S12345> <https://evil.test|假链接> <@U0123456789|伪造> <#C0123456789|伪造> <Gmail> & 符号",
    ].join("\n");
    const defaultParts = {
      controls: {
        text: promptZh,
        blocks: [
          {
            type: "container",
            title: { type: "plain_text", text: "Schedule task" },
            subtitle: { type: "mrkdwn", text: "I've paused until someone approves or denies." },
            child_blocks: [
              { type: "rich_text", elements: [] },
              {
                type: "actions",
                elements: [
                  { type: "button", action_id: "eve_input:tool-approval:int_1:button:0", value: "approve", text: { type: "plain_text", text: "Approve" } },
                  { type: "button", action_id: "eve_input:tool-approval:int_1:button:1", value: "deny", text: { type: "plain_text", text: "Deny" } },
                ],
              },
            ],
          },
        ],
      },
    };

    const openZh = localizeSlackApprovalCard(
      {
        interaction: {
          status: "open",
          call: { name: "schedule_task" },
          request: { kind: "approval", prompt: promptZh },
        },
      },
      defaultParts,
    );
    const openDetail = (openZh.controls.blocks[0] as { child_blocks: [{ text: { text: string } }] }).child_blocks[0].text.text;
    assert.match(openDetail, /<#C0123456789> 和 <#G0123456789> 提醒 <@U0123456789> \/ <@W0123456789>/);
    assert.match(openDetail, /&lt;!channel&gt; &lt;!here&gt; &lt;!everyone&gt; &lt;!subteam\^S12345&gt;/);
    assert.match(openDetail, /&lt;https:\/\/evil\.test\|假链接&gt;/);
    assert.match(openDetail, /&lt;@U0123456789\|伪造&gt; &lt;#C0123456789\|伪造&gt; &lt;Gmail&gt; &amp; 符号/);

    const settledZh = localizeSlackApprovalCard(
      {
        answeredBy: "U0123456789",
        interaction: {
          status: "settled",
          outcome: "accepted",
          call: { name: "schedule_task" },
          request: { kind: "approval", prompt: promptZh },
        },
      },
      defaultParts,
    );
    assert.match(settledZh.controls.text, /<@U0123456789>/);
    const settledText = (settledZh.controls.blocks[0] as { text: { text: string } }).text.text;
    assert.match(settledText, /提醒 <@U0123456789> \/ <@W0123456789>/);
    assert.match(settledText, /&lt;!channel&gt;/);
    assert.match(settledText, /已批准（<@U0123456789>）/);

    // English schedule_task cards also format mrkdwn cleanly and preserve safe user/channel tags.
    const promptEn = "Schedule Weekly standup?\nEvery Mon 09:00\nRemind <@U0123456789> in <#C0123456789> (not <!here>)";
    const openEn = localizeSlackApprovalCard(
      {
        interaction: {
          status: "open",
          call: { name: "schedule_task" },
          request: { kind: "approval", prompt: promptEn },
        },
      },
      defaultParts,
      "en",
    );
    const openEnBlock = openEn.controls.blocks[0] as { title: { text: string }; subtitle: { text: string }; child_blocks: [{ type: string; text: { type: string; text: string } }] };
    assert.equal(openEnBlock.title.text, "Schedule Weekly standup?");
    assert.equal(openEnBlock.subtitle.text, "Waiting for the requester to approve or deny.");
    assert.equal(openEnBlock.child_blocks[0].type, "section");
    assert.equal(openEnBlock.child_blocks[0].text.type, "mrkdwn");
    assert.match(openEnBlock.child_blocks[0].text.text, /Remind <@U0123456789> in <#C0123456789> \(not &lt;!here&gt;\)/);

    // Truncation near 2900 chars never cuts a Slack mention tag or single leading `<`/`&` in half.
    for (const nearLimit of [`${"a".repeat(2895)}<@U0123456789> tail`, `${"a".repeat(2898)}<@U0123456789>`, `${"a".repeat(2898)}& tail`]) {
      const settledLong = localizeSlackApprovalCard(
        {
          answeredBy: "U0123456789",
          interaction: {
            status: "settled",
            outcome: "accepted",
            call: { name: "schedule_task" },
            request: { kind: "approval", prompt: nearLimit },
          },
        },
        defaultParts,
      );
      const longText = (settledLong.controls.blocks[0] as { text: { text: string } }).text.text;
      assert.doesNotMatch(longText, /(?:<[@#]?[A-Z0-9]*|&[a-z]*)…/);
    }
  });

  it("shows the actions a scheduled task may take in full and as plain text", () => {
    const actions = consentSection([{
      action: {}, actionId: "gmail.send_email", account: { provider: "gmail", label: "work@example.test", scope: "personal", sharedBy: null },
      fixed: { to: "boss@example.test", subject: "Report <!channel>" }, variable: ["body"],
    }], "en", "waka-slack");
    const prompt = ["Schedule Weekly report?", "Every Mon 09:00", "x".repeat(2000), "y".repeat(1500), ...actions].join("\n");
    const card = localizeSlackApprovalCard({ interaction: { status: "open", call: { name: "schedule_task" }, request: { kind: "approval", prompt } } }, { controls: { text: "", blocks: [{
      type: "container", title: { type: "plain_text", text: "" }, subtitle: { type: "mrkdwn", text: "" }, child_blocks: [{ type: "rich_text", elements: [] }],
    }] } }, "en");
    const text = JSON.stringify(card.controls.blocks);
    for (const line of actions.slice(0, 3)) assert.ok(text.includes(line), line);
    assert.match(text, /Setall fills in on each run: Message/);
    assert.doesNotMatch(text, /"mrkdwn"[^}]*Report <!channel>/);
  });

  it("builds localized WhatsApp Chat SDK approval cards with Eve action IDs", () => {
    const rendered = buildLocalizedChatSdkApproval(
      {
        interactionId: "int_wa_1",
        request: { prompt: "断开 Gmail 连接「tom's Gmail」（个人）？", options: STD_OPTIONS },
      },
      "eve_input:",
      "zh",
    );
    assert.deepEqual(
      rendered.buttons.map((button) => ({ id: button.id, label: button.label, value: button.value })),
      [
        { id: "eve_input:int_wa_1:approve", label: "批准", value: "approve" },
        { id: "eve_input:int_wa_1:deny", label: "拒绝", value: "deny" },
      ],
    );
    assert.match(rendered.fallbackText, /1\. 批准/);
    assert.match(rendered.fallbackText, /2\. 拒绝/);
    assert.match(rendered.fallbackText, /回复序号/);

    assert.equal(
      extractChatSdkCardInteractionId(
        {
          card: {
            type: "card",
            children: [
              { type: "text", content: "prompt" },
              { type: "actions", children: [{ type: "button", id: "eve_input:int_wa%3A1:approve" }] },
            ],
          },
        },
        "eve_input:",
      ),
      "int_wa:1",
    );
    assert.equal(extractChatSdkCardInteractionId({ markdown: "plain" }, "eve_input:"), null);
  });

  it("resolves FIFO head approval in Web mode even when multiple approvals are open, unless a non-approval prompt is ahead", () => {
    const state: ApprovalUxState = {};
    trackOpenedInteraction(state, { interactionId: "int_1", kind: "approval", prompt: "断开 Gmail？", options: STD_OPTIONS }, "zh");
    trackOpenedInteraction(state, { interactionId: "int_2", kind: "approval", prompt: "安排提醒？", options: STD_OPTIONS }, "zh");

    // Default mode (Telegram/Slack/WhatsApp) returns ambiguous so neither card is silently withdrawn.
    assert.equal(resolveTypedApprovalInput(state, "批准").kind, "ambiguous");

    // Web mode resolves the displayed FIFO head approval instead of deadlocking on button clicks.
    assert.deepEqual(resolveTypedApprovalInput(state, "批准", { multiApproval: "head" }), {
      kind: "answer",
      answer: { interactionId: "int_1", optionId: "approve" },
      locale: "zh",
    });

    // After head settles, next click resolves the second approval.
    trackSettledInteraction(state, "int_1");
    assert.deepEqual(resolveTypedApprovalInput(state, "拒绝", { multiApproval: "head" }), {
      kind: "answer",
      answer: { interactionId: "int_2", optionId: "deny" },
      locale: "zh",
    });

    // If a non-approval question is at the head, Web mode passes through; if an approval is ahead of a later question, Web resolves the head approval.
    const qFirst: ApprovalUxState = {};
    trackOpenedInteraction(qFirst, { interactionId: "q_1", kind: "question", prompt: "选哪个？" }, "zh");
    trackOpenedInteraction(qFirst, { interactionId: "a_1", kind: "approval", prompt: "断开 Gmail？", options: STD_OPTIONS }, "zh");
    assert.deepEqual(resolveTypedApprovalInput(qFirst, "同意", { multiApproval: "head" }), { kind: "passthrough" });

    const aFirst: ApprovalUxState = {};
    trackOpenedInteraction(aFirst, { interactionId: "a_1", kind: "approval", prompt: "断开 Gmail？", options: STD_OPTIONS }, "zh");
    trackOpenedInteraction(aFirst, { interactionId: "q_1", kind: "question", prompt: "选哪个？" }, "zh");
    assert.deepEqual(resolveTypedApprovalInput(aFirst, "批准", { multiApproval: "head" }), {
      kind: "answer",
      answer: { interactionId: "a_1", optionId: "approve" },
      locale: "zh",
    });
  });

  it("wraps compiled chatSdkChannel committed without touching raw projection tables and localizes only approvals", async () => {
    const posted: unknown[] = [];
    class FakeThread {
      #channel = "whatsapp:1";
      get id() {
        return this.#channel;
      }
      async post(payload: unknown) {
        posted.push({ id: this.#channel, payload });
        return { id: `msg_${posted.length}` };
      }
    }
    const rawThread = new FakeThread();
    const channelState: ApprovalUxState & { shownPromptId?: string } = {};
    trackOpenedInteraction(
      channelState,
      { interactionId: "int_wa_raw", kind: "approval", prompt: "断开 Gmail？", options: STD_OPTIONS },
      "zh",
    );

    // Simulate Eve's compiled adapter["committed"] which receives raw projection tables (NOT a SessionView)
    // and calls thread.post with Eve's default English Chat SDK card.
    const seenViews: unknown[] = [];
    const fakeCompiledCommitted = async (_event: unknown, ctx: { state: typeof channelState; thread?: FakeThread | null; view?: unknown }) => {
      seenViews.push(ctx.view);
      const raw = ctx.view as { interactions: Record<string, { interactionId: string; request: { kind: string; prompt: string; options: { id: string; label: string }[] } }> };
      const next = Object.values(raw.interactions)[0];
      if (!next || !ctx.thread) return;
      await ctx.thread.post({
        card: {
          type: "card",
          children: [
            { type: "text", content: next.request.prompt },
            {
              type: "actions",
              children: next.request.options.map((opt) => ({
                type: "button",
                id: `eve_input:${encodeURIComponent(next.interactionId)}:${encodeURIComponent(opt.id)}`,
                label: opt.label,
                value: opt.id,
              })),
            },
          ],
        },
        fallbackText: `${next.request.prompt}\n\n1. ${next.request.options[0]?.label ?? ""}`,
      });
      ctx.state.shownPromptId = next.interactionId;
    };

    const wrappedCommitted = wrapChatSdkCommitted(
      fakeCompiledCommitted,
      "eve_input:",
      (loc) => ({ localized: true, prompt: loc.prompt, buttons: loc.buttons, fallbackText: loc.fallbackText }),
    );

    const approvalRawView = {
      interactions: {
        int_wa_raw: {
          interactionId: "int_wa_raw",
          request: { kind: "approval", prompt: "断开 Gmail？", options: STD_OPTIONS },
        },
      },
    };
    await wrappedCommitted({ facts: [] }, { state: channelState, thread: rawThread, view: approvalRawView });
    assert.equal(seenViews[0], approvalRawView);
    assert.equal(posted.length, 1);
    assert.equal((posted[0] as { id: string }).id, "whatsapp:1");
    assert.deepEqual(
      ((posted[0] as { payload: { buttons: { label: string }[] } }).payload.buttons).map((b) => b.label),
      ["批准", "拒绝"],
    );
    assert.equal(channelState.shownPromptId, "int_wa_raw");

    // Non-approval question passes through untouched.
    const questionRawView = {
      interactions: {
        int_q_raw: {
          interactionId: "int_q_raw",
          request: { kind: "question", prompt: "Which account?", options: [{ id: "a", label: "Work" }] },
        },
      },
    };
    await wrappedCommitted({ facts: [] }, { state: channelState, thread: rawThread, view: questionRawView });
    assert.equal(seenViews[1], questionRawView);
    assert.equal(posted.length, 2);
    assert.equal((posted[1] as { payload: { localized?: boolean } }).payload.localized, undefined);
    assert.match((posted[1] as { payload: { fallbackText: string } }).payload.fallbackText, /Which account\?/);
    assert.equal(channelState.shownPromptId, "int_q_raw");

    const id = "session:1:limit:usage:0";
    const request = { kind: "budget", prompt: "Usage limit", options: [{ id: "approve", label: "Approve" }, { id: "deny", label: "Stop" }] };
    trackOpenedInteraction(channelState, { interactionId: id, ...request }, "de");
    const view = { interactions: { [id]: { interactionId: id, request } } };
    await wrappedCommitted({ facts: [] }, { state: channelState, thread: rawThread, view });
    const { payload } = posted[2] as { payload: { prompt: string; fallbackText: string } };
    assert.equal(payload.prompt, APPROVAL_COPY.de.usageLimitPrompt);
    assert.match(payload.fallbackText, /1\. Freigeben\n2\. Stoppen/);
  });

  it("formats readable schedule recurrence summaries in zh, en, and pt-BR for approval cards", () => {
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 60, start: "2026-12-10T16:00" }, "zh"), "每 1 小时");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 45, start: "2026-12-10T16:00" }, "zh"), "每 45 分钟");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 60, start: "2026-12-10T16:00" }, "en"), "Every 1 h");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 45, start: "2026-12-10T16:00" }, "en"), "Every 45 min");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 60, start: "2026-12-10T16:00" }, "pt-BR"), "A cada 1 h");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 45, start: "2026-12-10T16:00" }, "pt-BR"), "A cada 45 min");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 60, start: "2026-12-10T16:00" }, "de"), "Stündlich");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 120, start: "2026-12-10T16:00" }, "de"), "Alle 2 Std.");
    assert.equal(formatScheduleSummary({ kind: "interval", everyMinutes: 45, start: "2026-12-10T16:00" }, "de"), "Alle 45 Min.");

    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5, 6, 7] }, "zh"), "每天 09:00");
    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5] }, "zh"), "每个工作日 09:00");
    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [5, 1] }, "zh"), "每周一、周五 09:00");
    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5] }, "en"), "Every weekday 09:00");
    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 3] }, "pt-BR"), "Toda semana: seg., qua. às 09:00");
    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 2, 3, 4, 5] }, "de"), "Montag bis Freitag um 09:00 Uhr");
    assert.equal(formatScheduleSummary({ kind: "weekly", minuteOfDay: 540, weekdays: [1, 3] }, "de"), "Wöchentlich: Mo, Mi um 09:00 Uhr");

    assert.equal(formatScheduleSummary({ kind: "monthly", minuteOfDay: 570, dayOfMonth: 15 }, "zh"), "每月 15 日 09:30");
    assert.equal(formatScheduleSummary({ kind: "monthly", minuteOfDay: 570, dayOfMonth: 15 }, "en"), "Monthly on day 15 09:30");
    assert.equal(formatScheduleSummary({ kind: "monthly", minuteOfDay: 570, dayOfMonth: 15 }, "pt-BR"), "Todo mês no dia 15 às 09:30");
    assert.equal(formatScheduleSummary({ kind: "monthly", minuteOfDay: 570, dayOfMonth: 15 }, "de"), "Monatlich am 15. um 09:30 Uhr");

    assert.equal(formatScheduleSummary({ kind: "once", at: "2026-12-11T09:00" }, "zh"), "2026-12-11 09:00 一次");
    assert.equal(formatScheduleSummary({ kind: "once", at: "2026-12-11T09:00" }, "en"), "Once at 2026-12-11 09:00");
    assert.equal(formatScheduleSummary({ kind: "once", at: "2026-12-11T09:00" }, "pt-BR"), "Uma vez em 2026-12-11 09:00");
  });
});

it("shows localized three-way AIsa choices and maps the extra button to the same native approval", t => {
  const pricing = { WAKA_BILLING: "1", WAKA_CREDIT_USD: "0.0025", WAKA_CREDIT_MARKUP: "1.25" };
  // Without billing, with billing, and a card from before cards showed credits.
  for (const [env, locale, line, amount, labels, short] of [
    [{ WAKA_BILLING: "" }, "en", "Optional conversation budget (7 days)", "US$1", ["Approve", "Approve up to US$1", "Deny"]],
    [{ WAKA_BILLING: "" }, "zh", "可选话题预算（7 天）", "US$1", ["批准", "本话题 $1 内放行", "拒绝"]],
    [{ WAKA_BILLING: "" }, "pt-BR", "Orçamento opcional da conversa (7 dias)", "US$1", ["Aprovar", "Aprovar até US$1", "Recusar"]],
    [pricing, "en", "Optional conversation budget (7 days)", "500 credits", ["Approve", "Approve up to 500 credits", "Deny"], "Up to 500 credits"],
    [pricing, "zh", "可选话题预算（7 天）", "500 积分", ["批准", "本话题 500 积分内放行", "拒绝"]],
    [pricing, "pt-BR", "Orçamento opcional da conversa (7 dias)", "500 créditos", ["Aprovar", "Aprovar até 500 créditos", "Recusar"], "Até 500 créditos"],
    [pricing, "de", "Optionales Budget für die Unterhaltung (7 Tage)", "500 Credits", ["Freigeben", "Bis 500 Credits freigeben", "Ablehnen"], "Bis 500 Credits"],
    [pricing, "en", "Optional conversation budget (7 days)", "US$1", ["Approve", "Approve up to US$1", "Deny"]],
  ] as const) {
    t.mock.reset();
    t.mock.property(process, "env", { ...process.env, ...env });
    const prompt = "Run?\n• Lookup\n" + line + " · " + amount;
    const request = { kind: "approval", prompt, options: STD_OPTIONS };
    const interaction = { interactionId: "lookup", status: "open", call: { name: "aisa_run" }, request };
    const attrs = { budgetInteraction: "lookup", budgetMicros: "1000000" };
    const telegram = buildLocalizedTelegramApproval({}, "lookup", request, locale);
    const buttons = telegram.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map(button => button.text), labels);
    assert.deepEqual(telegramBudgetSelection(buttons[1].callback_data), attrs);
    assert.equal(telegramBudgetSelection(buttons[0].callback_data), null);
    const whatsapp = buildLocalizedChatSdkApproval(interaction, "eve_input:", locale);
    assert.deepEqual(whatsapp.buttons.map(button => button.label), [labels[0], short ?? labels[1], labels[2]]);
    assert.deepEqual(whatsappBudgetSelection(whatsapp.buttons[1].id, whatsapp.buttons[1].value), attrs);
    assert.equal(whatsappBudgetSelection(whatsapp.buttons[0].id, whatsapp.buttons[0].value), null);
    const actions = { type: "actions", elements: STD_OPTIONS.map(({ label, id }, i) => ({
      type: "button", action_id: "eve_input:tool-approval:lookup:button:" + i, value: id, text: { type: "plain_text", text: label },
    })) };
    const parts = { controls: { text: prompt, blocks: [{ type: "container", child_blocks: [actions] }] } };
    const slack = localizeSlackApprovalCard({ interaction }, parts, locale);
    const children = slack.controls.blocks[0].child_blocks as typeof actions[];
    assert.deepEqual(children[0].elements.map(button => button.text.text), labels);
    const compact = localizeSlackApprovalCard({ interaction }, { controls: {
      text: prompt, blocks: [{ type: "card", actions: actions.elements }],
    } }, locale);
    assert.deepEqual(compact.controls.blocks[0].actions, children[0].elements);
    const settled = localizeSlackApprovalCard({ interaction: { ...interaction, status: "settled", outcome: "accepted" } }, parts, locale);
    assert.doesNotMatch(JSON.stringify(settled), /action_id|waka_budget/);
  }
});

it("keeps the Always approve button on prompts stored with an earlier offer", () => {
  const earlier = {
    en: ["Always approve runs this tool automatically on this account, including automations.",
      "Always approve runs this tool automatically on this account, including scheduled tasks."],
    zh: ["始终允许后，此工具将在这个账号上自动运行，包括自动任务。", "始终允许后，此工具将在这个账号上自动运行，包括定时任务。"],
    "pt-BR": ["A aprovação automática vale para esta ferramenta nesta conta, inclusive em automações.",
      "A aprovação automática vale para esta ferramenta nesta conta, inclusive em tarefas agendadas."],
    de: ["Immer genehmigen gilt für dieses Tool auf diesem Konto, auch bei Automatisierungen.",
      "Immer genehmigen gilt für dieses Tool auf diesem Konto, auch bei geplanten Aufgaben."],
  };
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) for (const offer of earlier[locale]) {
    const prompt = singlePrompt({ actionId: "shop.send_email", input: { to: "shop@example.test" }, language: locale, canAlwaysApprove: true }, "waka-slack");
    const stored = prompt.replace(alwaysOffer[locale], offer);
    assert.notEqual(stored, prompt);
    assert.ok(offeredAlwaysApprove(stored), offer);
    assert.deepEqual(offeredAlwaysApprove(stored), offeredAlwaysApprove(prompt));
  }
});

it("binds localized persistent approvals to the original native card across channels", () => {
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    const item = { actionId: "shop.send_email", input: { to: "shop@example.test" }, language: locale };
    const prompt = singlePrompt({ ...item, canAlwaysApprove: true }, "waka-slack");
    const offer = offeredAlwaysApprove(prompt)!;
    assert.equal(offer.locale, locale);
    assert.equal(offeredAlwaysApprove(prompt + "!"), null);
    assert.equal(offeredAlwaysApprove(singlePrompt(item)), null);
    const request = { kind: "approval", prompt, options: STD_OPTIONS };
    const interaction = { interactionId: "order", status: "open", call: { name: "connector_execute_action" }, request };
    const attrs = { alwaysApprove: "order" };
    const expected = [APPROVAL_COPY[locale].approve, offer.label, APPROVAL_COPY[locale].deny];
    const telegram = buildLocalizedTelegramApproval({}, "order", request, locale);
    const buttons = telegram.reply_markup.inline_keyboard.flat();
    assert.deepEqual(buttons.map(button => button.text), expected);
    assert.deepEqual(telegramAlwaysSelection(buttons[1].callback_data), attrs);
    assert.equal(telegramAlwaysSelection(buttons[2].callback_data), null);
    assert.ok(formatTelegramSettledApproval(prompt, "accepted", locale, undefined, "approval", true).endsWith(alwaysApproved(locale)));
    const whatsapp = buildLocalizedChatSdkApproval(interaction, "eve_input:", locale);
    assert.deepEqual(whatsapp.buttons.map(button => button.label), expected);
    assert.deepEqual(whatsappAlwaysSelection(whatsapp.buttons[1].id, "approve"), attrs);
    assert.equal(whatsappAlwaysSelection(whatsapp.buttons[1].id, "deny"), null);
    const actions = { type: "actions", elements: STD_OPTIONS.map(({ label, id }, i) => ({
      type: "button", action_id: "eve_input:tool-approval:order:button:" + i, value: id, text: { type: "plain_text", text: label },
    })) };
    const parts = { controls: { text: prompt, blocks: [{ type: "container", child_blocks: [actions] }] } };
    const slack = localizeSlackApprovalCard({ interaction }, parts, locale);
    const children = slack.controls.blocks[0].child_blocks as typeof actions[];
    assert.deepEqual(children[0].elements.map(b => b.text.text), expected);
    assert.deepEqual(slackAlwaysSelection(children[0].elements[1]), { actionId: actions.elements[0].action_id, attributes: attrs });
    for (const name of ["connector_disconnect", "connector_manage_account", "connector_execute_batch"]) {
      const other = localizeSlackApprovalCard({ interaction: { ...interaction, call: { name } } }, parts, locale);
      assert.doesNotMatch(JSON.stringify(other), /waka_always/);
    }
    const settled = localizeSlackApprovalCard({ alwaysApproved: true, answeredBy: "U1",
      interaction: { ...interaction, status: "settled", outcome: "accepted" } }, parts, locale);
    assert.equal(settled.controls.text, alwaysApproved(locale, "<@U1>"));
    assert.doesNotMatch(JSON.stringify(settled), /action_id/);
    assert.ok(prompt.endsWith(alwaysOffer[locale]));
    assert.equal(offeredAlwaysApprove(singlePrompt({ ...item, input: { body: alwaysOffer[locale] } })), null);
    const lookup = singlePrompt({ ...item, actionId: "shop.list_orders" }, "waka-telegram", { operationType: "read" });
    assert.ok(lookup.includes("List orders"));
    assert.equal(inferApprovalLocale(lookup, "zh"), locale);
  }
});
