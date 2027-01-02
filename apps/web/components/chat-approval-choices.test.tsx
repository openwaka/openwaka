import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { describe, it } from "node:test";
import * as React from "react";
import { renderToStaticMarkup } from "react-dom/server";

import { BatchApprovalChoices, ChatApprovalCard, ChatApprovalChoices } from "@/components/chat-approval-choices";
import { ChatSignInCard } from "@/components/chat-sign-in-card";
import { GoalPlanCard } from "@/components/goal-plan-card";
import { LocaleProvider } from "@/lib/i18n";
import { alwaysApproved, alwaysOffer, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { APPROVAL_COPY } from "@waka/protocol/approval-copy";
import { parseChatPromptOptions, type ChatPromptOption, type ResolvedMessagePrompt } from "@waka/protocol/web-chat";

const APPROVAL_OPTIONS: ChatPromptOption[] = [
  { index: 1, label: "Approve", tone: "primary" },
  { index: 2, label: "Deny", tone: "default" },
];

describe("ChatApprovalChoices", () => {
  it("renders active native buttons with theme tokens and sends the chosen label on click", () => {
    const selected: string[] = [];
    const element = ChatApprovalChoices({
      options: APPROVAL_OPTIONS,
      disabled: false,
      groupLabel: "Response options",
      onSelect: (option) => selected.push(option.label),
    });
    assert.ok(element);

    const html = renderToStaticMarkup(element);
    assert.match(html, /role="group"/);
    assert.match(html, /aria-label="Response options"/);
    assert.match(html, /data-option-index="1"[^>]*data-option-tone="primary"/);
    assert.match(html, /data-option-index="2"[^>]*data-option-tone="default"/);
    assert.equal(html.includes("disabled"), false);
    assert.equal(/#[0-9a-fA-F]{3,6}/.test(html), false, "uses theme tokens instead of hardcoded hex colors");

    const children = React.Children.toArray(element.props.children) as React.ReactElement<{
      onClick?: () => void;
    }>[];
    assert.equal(children.length, 2);
    children[0]!.props.onClick?.();
    children[1]!.props.onClick?.();
    assert.deepEqual(selected, ["Approve", "Deny"]);
  });

  it("shows six labeled and initially checked items with one submit and one deny button", () => {
    const rows = Array.from({ length: 6 }, (_, i) => `Customer ${i + 1} — Quote`);
    const card = { id: "batch", heading: "Send 6 emails?", rows, intro: "" };
    const html = renderToStaticMarkup(<BatchApprovalChoices card={card} disabled={false} onSelect={() => {}} />);
    assert.equal((html.match(/type="checkbox"/g) ?? []).length, 6);
    assert.equal((html.match(/checked=""/g) ?? []).length, 6);
    assert.equal((html.match(/<button /g) ?? []).length, 2);
    assert.match(html, /Send selected \(6\)/);
    assert.match(html, /Deny all/);
    for (const row of rows) assert.ok(html.includes(row));
  });

  it("shows a batch that nobody can decide now without anything to press", () => {
    const card = { id: "batch", heading: "Send 2 emails?", rows: ["To: ana@example.test", "To: bo@example.test"], intro: "" };
    const html = renderToStaticMarkup(<BatchApprovalChoices card={card} disabled readOnly onSelect={() => {}} />);
    assert.doesNotMatch(html, /<button|<input/);
    for (const text of [card.heading, ...card.rows]) assert.ok(html.includes(text));
  });

  it("marks what was sent on an answered batch, in place of its boxes and buttons", () => {
    const cases = [
      ["Send 3 emails?", "Send items 1, 3", "approved", "Approved (2/3)", ["Approved", "Denied", "Approved"]],
      ["用 ana@example.test 邮箱发送 3 封邮件？", "发送所选序号 1, 2, 3", "approved", "已批准 (3/3)", ["已批准", "已批准", "已批准"]],
      ["3 E-Mails senden?", "Auswahl senden: 2", "approved", "Freigegeben (1/3)", ["Abgelehnt", "Freigegeben", "Abgelehnt"]],
      ["Enviar 3 e-mails?", "Recusar todos", "declined", "Recusado", []],
      // Waka takes a typed "Approve" as a message, which voids the card and sends nothing.
      ["Send 3 emails?", "Approve", "expired", "No longer needed", []],
      ["Send 3 emails?", null, "expired", "No longer needed", []],
    ] as const;
    for (const [heading, selectedLabel, outcome, status, marks] of cases) {
      const card = { id: "session.batch", heading, rows: ["ana@example.test", "bo@example.test", "chen@example.test"], intro: "" };
      const html = renderToStaticMarkup(<BatchApprovalChoices card={card} disabled selectedLabel={selectedLabel} onSelect={() => {}} />);
      assert.doesNotMatch(html, /<button|<input/);
      for (const row of card.rows) assert.ok(html.includes(row));
      assert.ok(html.includes(`data-outcome="${outcome}"`), html);
      assert.ok(html.includes(`<span>${status}</span>`), html);
      assert.deepEqual([...html.matchAll(/role="img" aria-label="([^"]+)"/g)].map(match => match[1]), marks);
    }
    // Its buttons come back once the current reply ends.
    const card = { id: "session.batch", heading: "Send 2 emails?", rows: ["ana@example.test", "bo@example.test"], intro: "" };
    assert.match(renderToStaticMarkup(<BatchApprovalChoices card={card} disabled paused onSelect={() => {}} />), /<input[\s\S]*Send selected \(2\)/);
  });

  it("shows each message's paragraphs under its recipient, and break tags in a message as text", () => {
    const card = { id: "batch", heading: "Send 2 emails?", intro: "", rows: [
      "ana@example.test — Quote<br>Hi Ana,<br><br>\\<br\\> 1. \\<b\\>Ready\\</b\\><br><br>Best,<br>Sam", "bo@example.test — Quote — Short note",
    ] };
    const html = renderToStaticMarkup(<BatchApprovalChoices card={card} disabled={false} onSelect={() => {}} />);
    const rows = html.split("<label").slice(1);
    assert.equal(rows.length, 2);
    assert.match(rows[0]!, /<span class="[^"]*font-medium[^"]*">1\. ana@example\.test<\/span><span class="block">Quote<\/span>/);
    assert.deepEqual([...rows[0]!.matchAll(/<span class="whitespace-pre-line">([^<]*)<\/span>/g)].map(match => match[1]),
      ["Hi Ana,", "&lt;br&gt; 1. &lt;b&gt;Ready&lt;/b&gt;", "Best,\nSam"]);
    assert.match(rows[1]!, /<span class="block">2\. bo@example\.test — Quote — Short note<\/span>/);
    assert.doesNotMatch(html, /<br/);
  });

  it("styles the first bullet row like the others", () => {
    const render = (details: string[]) => renderToStaticMarkup(
      <ChatApprovalCard heading="Run 2 paid requests?" details={details} options={APPROVAL_OPTIONS} disabled={false} groupLabel="Response options" onSelect={() => {}} />,
    );
    assert.doesNotMatch(render(["• SEO history — example.com", "• SEO history — example.org"]), /tabular-nums/);
    assert.match(render(["Every 24 h", "Quote"]), /tabular-nums/);
  });

  it("locks all buttons when disabled, marks the chosen option, and ignores clicks", () => {
    const selected: string[] = [];
    const element = ChatApprovalChoices({
      options: APPROVAL_OPTIONS,
      disabled: true,
      selectedLabel: "Approve",
      groupLabel: "Response options",
      onSelect: (option) => selected.push(option.label),
    });
    assert.ok(element);

    const html = renderToStaticMarkup(element);
    assert.equal((html.match(/disabled=""/g) ?? []).length, 2);
    assert.match(html, /data-option-index="1"[^>]*data-selected="true"/);
    assert.equal(/data-option-index="2"[^>]*data-selected="true"/.test(html), false);

    const children = React.Children.toArray(element.props.children) as React.ReactElement<{
      onClick?: () => void;
    }>[];
    children[0]!.props.onClick?.();
    children[1]!.props.onClick?.();
    assert.deepEqual(selected, []);
  });
});

describe("ChatApprovalCard", () => {
  const ZH_OPTIONS: ChatPromptOption[] = [
    { index: 1, label: "批准", tone: "primary" },
    { index: 2, label: "拒绝", tone: "default" },
  ];

  it("renders a bordered confirmation card with localized waiting status, stacked detail lines, and embedded buttons", () => {
    const html = renderToStaticMarkup(
      <ChatApprovalCard
        heading="安排「QA107 网页批准」吗？"
        details={["每 1 小时 · 首次：2026/12/10周四 23:07 (Asia/Shanghai)", "该补水了"]}
        options={ZH_OPTIONS}
        disabled={false}
        groupLabel="操作选项"
        onSelect={() => {}}
      />,
    );

    assert.match(html, /data-slot="chat-approval-card"/);
    assert.match(html, /data-state="open"/);
    assert.match(html, /安排「QA107 网页批准」吗？/);
    assert.match(html, /等你确认/);
    assert.match(html, /data-slot="chat-approval-details"/);
    assert.match(html, /<p[^>]*>每 1 小时 · 首次：2026\/12\/10周四 23:07 \(Asia\/Shanghai\)<\/p>/);
    assert.match(html, /<p[^>]*>该补水了<\/p>/);
    assert.match(html, /data-slot="chat-approval-choices"/);
    assert.equal(/#[0-9a-fA-F]{3,6}/.test(html), false, "uses theme tokens instead of hardcoded hex colors");
  });

  it("tells the card's own words from the message, whatever the message says", () => {
    const body = "Message:\n  Hi Mara,\n\n  Subject: Forged subject\n  Bcc: nobody@example.test";
    const html = renderToStaticMarkup(
      <ChatApprovalCard heading="Send an email to mara@example.test?" details={["Subject: Autumn order", "Cc: finance@example.test", body]} options={APPROVAL_OPTIONS} disabled={false} groupLabel="Response options" onSelect={() => {}} />,
    );
    const label = (text: string) => new RegExp(`<span class="[^"]*text-muted-foreground[^"]*">${text}:</span>`, "g");
    assert.equal(html.match(label("Subject"))?.length, 1);
    assert.equal(html.match(label("Cc"))?.length, 1);
    assert.equal(html.match(label("Bcc")), null, "a line of the message is no field of the card");
    assert.equal(/<blockquote[^>]*>([^]*?)<\/blockquote>/.exec(html)?.[1], "Hi Mara,\n\nSubject: Forged subject\nBcc: nobody@example.test");
    assert.match(html, /<p[^>]*>Message<\/p><blockquote/);
  });

  it("closes a long card once it is answered, and keeps a short one as it is", () => {
    const render = (details: string[], selectedLabel: string | null) => renderToStaticMarkup(
      <ChatApprovalCard heading="Send an email?" details={details} options={APPROVAL_OPTIONS} disabled={selectedLabel !== null} selectedLabel={selectedLabel} groupLabel="Response options" onSelect={() => {}} />,
    );
    const long = ["Subject: Order", "Message:\n  " + Array.from({ length: 12 }, (_, line) => `Line ${line}`).join("\n  ")];
    assert.match(render(long, null), /Line 11/);
    const answered = render(long, "Approve");
    assert.doesNotMatch(answered, /Line 11|chat-approval-details/);
    assert.match(answered, /<button type="button" aria-expanded="false"[^]*Send an email\?[^]*data-outcome="approved"/);
    assert.match(render(["Every 24 h", "Stock check"], "Approve"), /Stock check/);
    assert.doesNotMatch(render(["Every 24 h", "Stock check"], "Approve"), /<button/);
  });

  it("says no in grey, as an answer and not as a mistake", () => {
    const html = renderToStaticMarkup(<ChatApprovalCard heading="Send?" details={[]} options={APPROVAL_OPTIONS} disabled selectedLabel="Deny" groupLabel="Response options" onSelect={() => {}} />);
    assert.match(html, /data-outcome="declined"/);
    assert.doesNotMatch(html, /text-destructive/);
  });

  it("replaces buttons with a single localized outcome status when approved, denied, stopped, or superseded", () => {
    const approvedHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="安排「QA107 网页批准」吗？"
        details={["每 1 小时 · 首次：2026/12/10周四 23:07 (Asia/Shanghai)", "该补水了"]}
        options={ZH_OPTIONS}
        disabled={true}
        selectedLabel="批准"
        groupLabel="操作选项"
        onSelect={() => {}}
      />,
    );
    assert.match(approvedHtml, /data-state="settled"/);
    assert.match(approvedHtml, /data-outcome="approved"/);
    assert.match(approvedHtml, /data-slot="chat-approval-status"[^>]*data-outcome="approved"/);
    assert.match(approvedHtml, /已批准/);
    assert.match(approvedHtml, /data-slot="chat-approval-details"/);
    assert.equal(approvedHtml.includes('data-slot="chat-approval-choices"'), false);
    assert.equal(approvedHtml.includes("<button"), false);
    assert.equal(approvedHtml.includes("等你确认"), false);
    assert.equal(/#[0-9a-fA-F]{3,6}/.test(approvedHtml), false);

    const declinedHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="安排「QA107 网页拒绝」吗？"
        details={[]}
        options={ZH_OPTIONS}
        disabled={true}
        selectedLabel="拒绝"
        groupLabel="操作选项"
        onSelect={() => {}}
      />,
    );
    assert.match(declinedHtml, /data-state="settled"/);
    assert.match(declinedHtml, /data-slot="chat-approval-status"[^>]*data-outcome="declined"/);
    assert.match(declinedHtml, /已拒绝/);
    assert.equal(declinedHtml.includes('data-slot="chat-approval-details"'), false);
    assert.equal(declinedHtml.includes("<button"), false);

    const stoppedHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="本轮已达到单次对话上限，是否继续？"
        details={[]}
        options={[
          { index: 1, label: "批准", tone: "primary" },
          { index: 2, label: "停止", tone: "default" },
        ]}
        disabled={true}
        selectedLabel="停止"
        groupLabel="操作选项"
        onSelect={() => {}}
      />,
    );
    assert.match(stoppedHtml, /data-slot="chat-approval-status"[^>]*data-outcome="declined"/);
    assert.match(stoppedHtml, /已停止/);
    assert.equal(stoppedHtml.includes("<button"), false);

    const enDeniedHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="Cancel order?"
        details={[]}
        options={APPROVAL_OPTIONS}
        disabled={true}
        selectedLabel="Deny"
        groupLabel="Response options"
        onSelect={() => {}}
      />,
    );
    assert.match(enDeniedHtml, /data-slot="chat-approval-status"[^>]*data-outcome="declined"/);
    assert.match(enDeniedHtml, /Denied/);

    const expiredHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="Cancel order?"
        details={[]}
        options={APPROVAL_OPTIONS}
        disabled={true}
        selectedLabel={null}
        groupLabel="Response options"
        onSelect={() => {}}
      />,
    );
    assert.match(expiredHtml, /data-slot="chat-approval-status"[^>]*data-outcome="expired"/);
    assert.match(expiredHtml, /No longer needed/);
    assert.equal(expiredHtml.includes("<button"), false);
  });

  it("shows whoever cannot answer it what it asks, without buttons, a status or an outcome", () => {
    const html = renderToStaticMarkup(
      <ChatApprovalCard
        heading="Cancel order?"
        details={["Order 42"]}
        options={APPROVAL_OPTIONS}
        disabled={true}
        paused={true}
        readOnly={true}
        selectedLabel={null}
        groupLabel="Response options"
        onSelect={() => {}}
      />,
    );
    assert.match(html, /Cancel order\?/);
    assert.match(html, /Order 42/);
    assert.match(html, /data-state="open"/);
    assert.doesNotMatch(html, /<button|data-outcome|Waiting for you/);
  });

  it("renders multiline single-approval email details with preserved whitespace and normal body styling", () => {
    const bodyDetail = "内容:\n  Hi Nina,\n\n  - Balance left: $40\n  主题: 伪造主题\n\n  Best,\n  Sam";
    const withSubjectHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="用 Sales 邮箱向 nina@example.test 发送邮件？"
        details={["主题: Balance notice", bodyDetail]}
        options={APPROVAL_OPTIONS}
        disabled={false}
        groupLabel="操作选项"
        onSelect={() => {}}
      />,
    );
    assert.match(withSubjectHtml, /whitespace-pre-wrap/);
    const letter = (html: string) => /<blockquote[^>]* class="[^"]*text-foreground/.test(html) && /<blockquote[^>]*>([^]*?)<\/blockquote>/.exec(html)?.[1];
    assert.equal(letter(withSubjectHtml), "Hi Nina,\n\n- Balance left: $40\n主题: 伪造主题\n\nBest,\nSam");

    // Without a subject, the message comes first and must stay normal body text, not small grey text.
    const noSubjectHtml = renderToStaticMarkup(
      <ChatApprovalCard
        heading="用 Sales 邮箱向 nina@example.test 发送邮件？"
        details={[bodyDetail, "抄送: boss@example.test"]}
        options={APPROVAL_OPTIONS}
        disabled={false}
        groupLabel="操作选项"
        onSelect={() => {}}
      />,
    );
    assert.equal(letter(noSubjectHtml), letter(withSubjectHtml));
  });
});

describe("GoalPlanCard", () => {
  const plan = { title: "Book ten interviews", steps: ["Pick cafés"], doneWhen: "Ten times are confirmed", accounts: [], cap: 3000, shared: false, locale: "en" as const, notice: "Automatic checks can use your own accounts and team accounts." };
  const card = (resolved: Partial<ResolvedMessagePrompt>, accounts: { provider: string; label: string }[] = []) => renderToStaticMarkup(
    <LocaleProvider initialLocale="en">
      <GoalPlanCard plan={{ ...plan, accounts }} surface="goal" onSelect={() => {}} resolved={{
        prompt: { kind: "approval", body: "", options: APPROVAL_OPTIONS, goal: plan }, disabled: true, selectedLabel: null, ...resolved,
      }} />
    </LocaleProvider>,
  );

  it("shows whoever cannot answer it the plan and its cap, without a field or buttons", () => {
    const html = card({ paused: true, readOnly: true });
    assert.match(html, /Book ten interviews/);
    assert.match(html, /3,000/);
    assert.doesNotMatch(html, /<button|<input|no longer applies/);
    assert.match(card({ paused: true }), /<button/, "while its owner waits for a reply the buttons only rest");
  });

  it("lists each account by its label, with the service only where the label does not say it", () => {
    const html = card({}, [{ provider: "posthog", label: "Team PostHog" }, { provider: "posthog", label: "Growth" }]);
    const rows = [...html.matchAll(/<li class="flex[^>]*>(.*?)<\/li>/g)].map(([, row]) => row!.replace(/<[^>]+>/g, "|").split("|").filter(Boolean));
    assert.deepEqual(rows, [["Team PostHog"], ["Growth", "PostHog"]]);
  });

  it("names who decided on the plan of someone else", () => {
    assert.match(card({ selectedLabel: "Approve · 2500" }), /You approved the plan/);
    assert.match(card({ selectedLabel: "Approve · 2500", owner: "Ada" }), /Ada approved the plan/);
    assert.match(card({ selectedLabel: "Deny", owner: "Ada" }), /Ada did not approve this plan/);
  });
});

describe("MessageResponse", () => {
  it("renders links as native anchors and asks only about a doubtful one", async (t) => {
    // tsx runs tests as CommonJS; @streamdown/* exposes only its import condition.
    const hook = registerHooks({
      resolve(specifier, context, next) {
        try {
          return next(specifier, context);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ERR_PACKAGE_PATH_NOT_EXPORTED") throw error;
          return next(specifier, { ...context, conditions: [...context.conditions, "import"] });
        }
      },
    });
    t.after(() => hook.deregister());

    const { DocsPublicOriginProvider, MessageResponse } = await import("@/components/ai-elements/message");
    const { CommunityUrl } = await import("./community-url");
    const previousWindow = globalThis.window;
    Object.defineProperty(globalThis, "window", {
      value: { location: { origin: "https://openwaka.com" } },
      configurable: true,
    });
    try {
      const markdown = [
        "Download [report.xlsx](https://openwaka.com/api/orgs/org_1/files/abc/report.xlsx)",
        "or check [Billing](/billing)",
        "or visit [Example](https://example.com/docs).",
      ].join(" ");
      const html = renderToStaticMarkup(<MessageResponse mode="static">{markdown}</MessageResponse>);

      assert.match(
        html,
        /<a[^>]*data-streamdown="link"[^>]*href="https:\/\/openwaka\.com\/api\/orgs\/org_1\/files\/abc\/report\.xlsx"[^>]*>report\.xlsx<\/a>/,
      );
      assert.match(html, /<a[^>]*data-streamdown="link"[^>]*href="\/billing"[^>]*>Billing<\/a>/);
      assert.match(html, /<a[^>]*data-streamdown="link"[^>]*href="https:\/\/example\.com\/docs"[^>]*rel="noreferrer"[^>]*target="_blank"[^>]*title="https:\/\/example\.com\/docs"[^>]*>Example<\/a>/);
      const doubtful = renderToStaticMarkup(<MessageResponse mode="static">{`[paypal.com](https://evil.example/login) or [Results](https://example.com/?q=${"x".repeat(300)}) or [Script](javascript:alert(1))`}</MessageResponse>);
      assert.match(doubtful, /<button[^>]*title="https:\/\/evil\.example\/login"[^>]*>paypal\.com<\/button>/);
      assert.match(doubtful, /<button[^>]*>Results<\/button>/);
      assert.doesNotMatch(doubtful, /<a |javascript:/);

      const id = "b8d32511-dac1-4fd1-b8c9-1722f14c41f5";
      const links = renderToStaticMarkup(
        <DocsPublicOriginProvider origin={null} sitesDomain="sites.example.com">
          <MessageResponse mode="static">{[
            `[Site](https://waka-site-${id}.vercel.app/orders)`,
            "[Portal](https://axwxfhqytesatr8ol74xdfd9x.sites.example.com/)",
            `[Fake](https://waka-site-${id}.vercel.app.evil.com/)`,
            "[Suffix](https://openwaka.ai.evil.com)",
            "[Prefix](https://evil-openwaka.ai)",
          ].join(" ")}</MessageResponse>
        </DocsPublicOriginProvider>,
      );
      assert.equal(links.split(`href="/api/sites/${id}/open?`).length, 3);
      for (const label of ["Fake", "Suffix", "Prefix"]) assert.match(links, new RegExp(`<a[^>]*href="https://[^"]*evil[^"]*"[^>]*>${label}</a>`));

      const help = "[Help and feedback](/api/community)";
      assert.doesNotMatch(renderToStaticMarkup(<MessageResponse mode="static">{help}</MessageResponse>), /Help and feedback|href=/);
      const currentHelp = renderToStaticMarkup(<CommunityUrl value="https://join.slack.com/renewed"><MessageResponse mode="static">{help}</MessageResponse></CommunityUrl>);
      assert.match(currentHelp, /href="https:\/\/join.slack.com\/renewed"/);
      assert.match(currentHelp, /Help and feedback/);

      const table = renderToStaticMarkup(<MessageResponse mode="static">{"| A | B | C |\n|---|---|---|\n| 12 | **雨伞**批发 | a long cell that should wrap at some point |"}</MessageResponse>);
      assert.deepEqual([...table.matchAll(/min-width:calc\((\d+)ch/g)].map(match => match[1]), ["2", "8", "24"], "each cell reserves a readable width");
      assert.doesNotMatch(table, /max-height/, "tables grow with their rows");

      const file = `https://openwaka.com/api/orgs/org_1/files/${"a".repeat(64)}`;
      const reply = [
        `Here is the list, also as [leads.csv](${file}/leads.csv) inline.`,
        "",
        `[leads.csv](${file}/leads.csv)`,
        `[notes.pdf](${file}/notes.pdf)`,
        "",
        "[Launch notes](https://openwaka.com/p/doc_1)",
        "",
        "Read [Launch notes](/p/doc_1) first, then see [the chart](" + file + "/chart.png).",
        "",
        "`[code.csv](" + file + "/code.csv)`",
      ].join("\n");
      const cards = renderToStaticMarkup(<MessageResponse mode="static">{reply}</MessageResponse>);
      const cardList = cards.slice(cards.indexOf("data-chat-cards"));
      const fileCards = [...cardList.matchAll(/<a[^>]*data-chat-card="file"[^>]*>/g)].map(match => match[0]);
      assert.equal(fileCards.length, 2, "one card per file at the end, the same file linked twice counts once");
      assert.match(fileCards[0]!, /download="leads\.csv"/);
      assert.match(fileCards[1]!, /download="notes\.pdf"/);
      assert.match(cardList, /CSV<\/span>/);
      assert.match(cardList, /PDF<\/span>/);
      const docCards = [...cardList.matchAll(/<a[^>]*data-chat-card="doc"[^>]*>/g)].map(match => match[0]);
      assert.equal(docCards.length, 1, "the same Doc linked absolute and relative counts once");
      assert.match(docCards[0]!, /href="https:\/\/openwaka\.com\/p\/doc_1"[^>]*target="_blank"/);
      assert.ok(cardList.indexOf("leads.csv") < cardList.indexOf("notes.pdf") && cardList.indexOf("notes.pdf") < cardList.indexOf("Launch notes"), "cards follow first appearance");
      assert.doesNotMatch(cardList, /chart\.png|code\.csv/, "images and links in code get no card");
      const body = cards.slice(0, cards.indexOf("data-chat-cards"));
      assert.doesNotMatch(body, /data-chat-card=/, "no card stays in the text");
      assert.match(body, /<a[^>]*data-chat-link="file"[^>]*download="leads\.csv"[^>]*><svg[^>]*chat-file-link-icon[^>]*>.*?<\/svg>leads\.csv<\/a> inline/, "a file link in a sentence carries its icon");
      assert.match(body, /Read <a[^>]*data-chat-link="doc"[^>]*href="\/p\/doc_1"[^>]*target="_blank"[^>]*><svg[^>]*chat-file-link-icon/, "a Doc link in a sentence carries the Doc icon");
      assert.doesNotMatch(body, /<a[^>]*data-chat-link[^>]*>[^<]*the chart/, "an image is not a file link");
      assert.doesNotMatch(html, /data-chat-link|chat-file-link-icon/, "ordinary links get no icon");
      const streaming = renderToStaticMarkup(<MessageResponse isAnimating mode="streaming">{reply}</MessageResponse>);
      assert.doesNotMatch(streaming, /data-chat-cards/, "cards wait until the reply has finished");

      const publicDoc = <MessageResponse mode="static">{"[Launch notes](https://share.example.test/p/doc_1)"}</MessageResponse>;
      assert.match(
        renderToStaticMarkup(<DocsPublicOriginProvider origin="https://share.example.test">{publicDoc}</DocsPublicOriginProvider>),
        /<a[^>]*data-chat-card="doc"[^>]*href="https:\/\/share\.example\.test\/p\/doc_1"/,
        "a Doc on the configured public origin gets a card",
      );
      assert.doesNotMatch(renderToStaticMarkup(publicDoc), /data-chat-card|data-chat-link/, "other hosts stay external links");

      const emails = renderToStaticMarkup(<MessageResponse mode="static">{"Write to vendas@example.com.br or [sales](mailto:sales@example.com?subject=Hi)."}</MessageResponse>);
      assert.doesNotMatch(emails, /mailto:/, "email addresses do not open a mail app");
      assert.match(emails, /<button[^>]*aria-label="Copy vendas@example\.com\.br"[^>]*data-streamdown="email"[^>]*type="button"[^>]*>vendas@example\.com\.br<\/button>/);
      assert.match(emails, /aria-label="Copy sales@example\.com"[^>]*>sales<\/button>/);
    } finally {
      if (previousWindow === undefined) {
        Reflect.deleteProperty(globalThis, "window");
      } else {
        Object.defineProperty(globalThis, "window", { value: previousWindow, configurable: true });
      }
    }
  });
});

describe("ChatSignInCard", () => {
  const url = "https://openwaka.com/connect/token123";

  it("shows an active link button while open and replaces it with settled status once finished", () => {
    const openHtml = renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <ChatSignInCard service="PostHog" url={url} />
      </LocaleProvider>,
    );
    assert.match(openHtml, /data-slot="chat-sign-in-card"[^>]*data-state="open"/);
    assert.match(openHtml, /<a[^>]*href="https:\/\/openwaka\.com\/connect\/token123"/);
    assert.match(openHtml, /Continue to PostHog/);

    const connectedHtml = renderToStaticMarkup(
      <LocaleProvider initialLocale="en">
        <ChatSignInCard
          service="PostHog"
          url={url}
          settled={{ ending: "connected", account: "tom's PostHog", scope: "personal" }}
        />
      </LocaleProvider>,
    );
    assert.match(connectedHtml, /data-slot="chat-sign-in-card"[^>]*data-state="connected"/);
    assert.match(connectedHtml, /PostHog connected/);
    assert.match(connectedHtml, /tom&#x27;s PostHog · Personal account/);
    assert.equal(connectedHtml.includes("<a "), false);

    const zhCancelledHtml = renderToStaticMarkup(
      <LocaleProvider initialLocale="zh">
        <ChatSignInCard
          service="PostHog"
          url={url}
          settled={{ ending: "cancelled" }}
        />
      </LocaleProvider>,
    );
    assert.match(zhCancelledHtml, /data-slot="chat-sign-in-card"[^>]*data-state="cancelled"/);
    assert.match(zhCancelledHtml, /已取消连接 PostHog/);
    assert.equal(zhCancelledHtml.includes("<a "), false);
  });
});

it("settles either AIsa approval as approved and only the last choice as denied", () => {
  for (const [yes, budget, no] of [
    ["Approve", "Approve up to US$1", "Deny"],
    ["批准", "本话题 $1 内放行", "拒绝"],
    ["Aprovar", "Aprovar até US$1", "Recusar"],
  ]) {
    const options: ChatPromptOption[] = [
      { index: 1, label: yes, tone: "primary" },
      { index: 2, label: budget, tone: "default", budget: { budgetInteraction: "session.card", budgetMicros: "1000000" } },
      { index: 3, label: no, tone: "default" },
    ];
    const render = (selectedLabel?: string) => renderToStaticMarkup(<ChatApprovalCard heading="Lookup?" details={[]}
      options={options} disabled={!!selectedLabel} selectedLabel={selectedLabel} groupLabel="Choices" onSelect={() => {}} />);
    assert.equal(render().match(/<button /g)?.length, 3);
    for (const label of [yes, budget, no]) {
      assert.doesNotMatch(render(label), /<button /);
      assert.ok(render(label).includes(`data-outcome="${label === no ? "declined" : "approved"}"`));
    }
  }
});

it("restores the localized tool approval card and distinguishes automatic and one-time approval", () => {
  for (const locale of ["en", "zh", "pt-BR", "de"] as const) {
    const copy = APPROVAL_COPY[locale];
    const offer = offeredAlwaysApprove(alwaysOffer[locale])!;
    const text = ["<!--waka-always:session.request-->  ", "Confirm?  ", alwaysOffer[locale], "",
      "1. " + copy.approve, "2. " + offer.label, "3. " + copy.deny].join("\n");
    const parsed = parseChatPromptOptions(text)!;
    assert.equal(parsed.kind, "approval");
    assert.equal(parsed.options[1].always?.alwaysApprove, "session.request");
    assert.doesNotMatch(parsed.body, /waka-always/);
    const render = (selectedLabel?: string) => renderToStaticMarkup(<ChatApprovalCard heading="Confirm?" details={[alwaysOffer[locale]]}
      options={parsed.options} disabled={!!selectedLabel} selectedLabel={selectedLabel} groupLabel="Choices" onSelect={() => {}} />);
    assert.equal(render().match(/<button /g)?.length, 3);
    assert.ok(render(offer.label).includes(alwaysApproved(locale)));
    assert.ok(render(copy.approve).includes(copy.approved));
    assert.ok(render(copy.deny).includes(copy.denied));
    assert.doesNotMatch(render(offer.label), /<button /);
  }
});

it("settles either approval of an automation's step as approved and only the last choice as denied", () => {
  const answer = (optionId: string) => ({ interactionId: "run-" + "a".repeat(32), optionId });
  const options: ChatPromptOption[] = [
    { index: 1, label: "Only this time", tone: "primary", answer: answer("once") }, { index: 2, label: "Always for this task", tone: "default", answer: answer("always") },
    { index: 3, label: "Don't allow", tone: "default", answer: answer("dont-allow") },
  ];
  const render = (selectedLabel?: string, closed = !!selectedLabel) => renderToStaticMarkup(<ChatApprovalCard heading="Report" details={[]} options={options} disabled={closed} selectedLabel={selectedLabel} groupLabel="Choices" onSelect={() => {}} />);
  assert.equal(render().match(/<button /g)?.length, 3);
  for (const { index, label } of options) assert.ok(render(label).includes(`data-outcome="${index === 3 ? "declined" : "approved"}"`), label);
});
