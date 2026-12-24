import assert from "node:assert/strict";
import { test } from "node:test";

import { slackBatchControls, telegramBatchControls } from "./batch-channel-controls";
import { approvalCard } from "./teams-approval-card";
import { connectorNeedsApproval } from "./connector-approval";
import { batchCopy, batchRows, whatsappBatchText } from "../../lib/batch-selection";
import { inferApprovalLocale } from "../../lib/approval-copy";
import { alwaysOffer, offeredAlwaysApprove } from "../../lib/connector-always-approve";
import { batchPrompt, singlePrompt } from "./connector-approval-copy";

const email = { actionId: "gmail.users.messages.send", input: { to: "reader@example.test", body: "Meeting notes" } };
const raw = Buffer.from("To: reader@example.test\r\nSubject: Notes\r\n\r\nMeeting notes").toString("base64url");

for (const [field, input] of Object.entries({
  raw: { raw },
  headers: { ...email.input, headers: { Bcc: "copy@example.test" } },
  credentials: { ...email.input, request: [{ accessToken: "test-token" }] },
})) {
  test(`single and batch approvals refuse inputs containing ${field}`, () => {
    const item = { actionId: email.actionId, input };
    const reason = /explicit destination.*content.*raw encoded payloads.*headers.*credentials/i;
    assert.throws(() => singlePrompt({ ...item, account: "Sales" }), reason);
    assert.throws(() => batchPrompt({ service: "gmail", account: "Sales", scope: "team", items: [email, item] }), reason);
  });
}

test("sending an existing draft has the same explicit policy and wording in both verb orders", () => {
  const write = { operationType: "write" };
  for (const [language, label] of [["en", "Send this draft"], ["zh", "发送这份草稿"], ["pt-BR", "Enviar este rascunho"], ["de", "Diesen Entwurf"]] as const) {
    for (const actionId of ["mail.send_draft", "mail.drafts.send", "mail.users.drafts.send"]) {
      assert.ok(connectorNeedsApproval(write, actionId));
      assert.ok(singlePrompt({ ...email, actionId, language }, "waka-web", write).includes(label));
    }
    assert.equal(connectorNeedsApproval(write, "mail.save_draft"), false);
    assert.ok(!singlePrompt({ ...email, actionId: "mail.save_draft", language }).includes(label));
  }
});

test("Teams prompts name every reviewed field on its own line in each language", () => {
  const input = { to: ["a@example.test", "b@example.test"], cc: "c@example.test", subject: "Notes\nTo: x@example.test", body: "Hi Ana,\r\n\r\n\r\nTo: fake@example.test\nBye" };
  const item = { actionId: "gmail.users.messages.send", input, account: "Sales", scope: "team" as const };
  assert.equal(singlePrompt(item, "waka-teams", { name: "Send email" }), [
    "Send an email?", "Action: Send email", "From: Sales (team)", "To: a@example.test, b@example.test", "Cc: c@example.test",
    "Subject: Notes To: x@example.test", "Message: Hi Ana,", "  ", "  To: fake@example.test", "  Bye",
  ].join("\n"));
  for (const language of ["en", "zh", "pt-BR", "de"] as const) {
    const prompt = singlePrompt({ ...item, language, canAlwaysApprove: true, input: { ...input, body: alwaysOffer.en } }, "waka-teams");
    assert.equal(inferApprovalLocale(prompt, language === "en" ? "zh" : "en"), language);
    assert.equal(offeredAlwaysApprove(prompt)?.locale, language);
  }
  assert.equal(offeredAlwaysApprove(singlePrompt({ ...item, input: { body: "Hi\n" + alwaysOffer.en } }, "waka-teams")), null);
});

test("Teams prompts label calendar fields and keep long text within the card", () => {
  const event = { actionId: "calendar.create_event", language: "zh" as const, account: "Me", input: {
    summary: "周会", start: { dateTime: "2027-01-05T10:00", timeZone: "Asia/Shanghai" }, end: { dateTime: "2027-01-05T11:00" },
    attendees: [{ email: "ana@example.test" }, { email: "bo@example.test" }], location: "三楼" } };
  const prompt = singlePrompt(event, "waka-teams", { name: "Create event" });
  for (const line of ["操作: Create event", "账号: Me", "标题: 周会", "开始: 2027-01-05 10:00, Asia/Shanghai", "结束: 2027-01-05 11:00", "参与者: ana@example.test, bo@example.test", "地点: 三楼"]) {
    assert.ok(prompt.split("\n").includes(line), line + " in\n" + prompt);
  }
  for (const [time, shown] of [["02:00:00Z", "02:00 UTC"], ["10:00:00.000+08:00", "10:00 (UTC+08:00)"], ["10:00:30-0300", "10:00:30 (UTC-0300)"], ["10:00:00.5Z", null]] as const) {
    const start = singlePrompt({ ...event, input: { start: "2027-01-05T" + time } }, "waka-teams");
    assert.ok(start.includes("开始: 2027-01-05" + (shown ? " " + shown : "T" + time)), start);
  }
  const body = Array.from({ length: 200 }, (_, i) => "Line " + i).join("\n");
  const long = singlePrompt({ ...email, input: { to: "a@example.test", body } }, "waka-teams");
  assert.ok(long.split("\n").length < 50);
  assert.ok(long.includes("Line 199"));
  const cut = singlePrompt({ ...email, input: { to: "a@example.test", body: "word ".repeat(2_000) } }, "waka-teams");
  assert.ok(cut.length <= 3_900);
  assert.match(cut, /… \(preview\)/);
});

test("Slack personal approvals keep the visibility notice and selectable rows without an account label", () => {
  for (const [language, warning] of [["en", "Everyone in this channel"], ["zh", "频道里的所有人"], ["de", "Alle in diesem Kanal"], ["pt-BR", "Todos neste canal"]] as const) {
    const target = { language, scope: "personal" as const, account: "hidden@example.test", channelService: "Gmail" };
    const single = singlePrompt({ ...target, ...email }, "waka-slack");
    const change = { actionId: "gmail.update_filter", input: { id: "42" } };
    const catalog = { displayName: "Update filter" };
    assert.match(singlePrompt({ ...target, ...change }, "waka-slack", catalog), /Update filter/);
    assert.match(batchPrompt({ ...target, service: "gmail", items: [email, change] }, "waka-slack",
      new Map([[change.actionId, catalog]])), /Update filter/);
    const batch = batchPrompt({ ...target, sharedBy: "Anna", service: "gmail", items: [email, email] }, "waka-slack");
    for (const prompt of [single, batch]) {
      assert.ok(prompt.includes(warning) && prompt.includes("Gmail"));
      assert.doesNotMatch(prompt, /hidden@example/);
    }
    assert.equal(batchRows(batch)?.rows.length, 2);
    assert.match(batch, /Anna/);
  }
});

const site = {
  service: "github", account: "acme", scope: "team" as const,
  items: Array.from({ length: 8 }, (_, i) => ({
    actionId: "github.create_or_update_file",
    input: { owner: "acme", repo: "website", branch: "main", message: "Add pages", path: i + ".html",
      ...(i % 2 ? { content: "Page " + i } : { contentBase64: "YWJj".repeat(1000) }) },
  })),
};

test("one repository review shows eight paths and localized selection controls without file bodies", () => {
  for (const [language, title, shared, write] of [
    ["en", "Write 8 files to acme/website using the acme account?", "Create · Branch: main · Commit message: Add pages · File contents hidden", "Write selected files"],
    ["zh", "用 acme 账号向 acme/website 写入 8 个文件？", "新建 · 分支: main · 提交说明: Add pages · 未显示文件内容", "写入所选文件"],
    ["pt-BR", "Gravar 8 arquivos em acme/website usando a conta acme?", "Criar · Branch: main · Mensagem do commit: Add pages · Conteúdo dos arquivos oculto", "Gravar arquivos selecionados"],
    ["de", "8 Dateien in acme/website mit dem Konto acme schreiben?", "Erstellen · Branch: main · Commit-Nachricht: Add pages · Dateiinhalte ausgeblendet", "Ausgewählte Dateien schreiben"],
  ] as const) {
    for (const channel of ["waka-web", "waka-slack", "waka-teams", "waka-whatsapp", "waka-imessage", "waka-telegram"]) {
      const prompt = batchPrompt({ ...site, language }, channel);
      const card = batchRows(prompt)!;
      assert.equal(inferApprovalLocale(prompt, language === "en" ? "zh" : "en"), language);
      assert.equal(card.heading, title + "\n" + shared);
      assert.deepEqual(card.rows, site.items.map(i => i.input.path));
      assert.equal(batchCopy(card.heading, language).send, write);
      assert.doesNotMatch(whatsappBatchText(card.heading, card.rows, language), /numbers to send|要发送|a enviar|gesendet/);
    }
  }
  const personal = batchRows(batchPrompt({ ...site, channelService: "GitHub" }, "waka-slack"))!;
  assert.match(personal.heading, /your own GitHub account.*\nCreate/);
  assert.doesNotMatch(personal.heading, /using the acme account/);
  assert.equal(personal.rows.length, 8);
});

test("file selection starts checked and offers write or deny on interactive channels", () => {
  const prompt = batchPrompt(site);
  const options = [{ id: "approve", label: "Approve" }, { id: "deny", label: "Deny" }];
  const expected = ["Write selected files", "Deny all"];
  const teams = approvalCard({ prompt, options }, {}, "en")!;
  assert.equal(teams.body[1]!.value, "1,2,3,4,5,6,7,8");
  assert.deepEqual(teams.actions.map(button => button.title), expected);
  const buttons = options.map(({ id }) => ({ type: "button", value: id }));
  const slack = slackBatchControls([{ type: "container", child_blocks: [{ type: "actions", elements: buttons }] }], prompt, "files", "en");
  const [picker, actions] = slack[0]!.child_blocks as { elements: { text: { text: string }; options: unknown[]; initial_options: unknown[] }[] }[];
  assert.equal(picker.elements[0].options.length, 8);
  assert.deepEqual(picker.elements[0].initial_options, picker.elements[0].options);
  assert.deepEqual(actions.elements.map(button => button.text.text), expected);
  const section = (text: string) => ({ type: "section", text: { type: "mrkdwn", text } });
  const reviewed = (value: string) => slackBatchControls([{ type: "container", child_blocks: [
    section("Create · Branch: main\n" + batchRows(value)!.rows.map(row => "- " + row).join("\n")), { type: "actions", elements: buttons },
  ] }], value, "files", "en")[0]!.child_blocks as { type: string; text?: { text: string } }[];
  assert.equal(reviewed(prompt)[0]!.text!.text, "Create · Branch: main", "checkboxes that name every file replace the list");
  const long = { ...site, items: site.items.map((item, i) => i ? item : { ...item, input: { ...item.input, path: "a/".repeat(60) + "page.html" } }) };
  assert.match(reviewed(batchPrompt(long))[0]!.text!.text, /page\.html/, "a file too long for its checkbox stays readable in full");
  const keyboard = telegramBatchControls(prompt, "files", "en", [1, 2, 3, 4, 5, 6, 7, 8])!.reply_markup.inline_keyboard;
  assert.ok(keyboard.slice(0, 8).every(row => row[0].text.startsWith("✓ ")));
  assert.deepEqual(keyboard[8].map(button => button.text), ["Write selected files (8)", "Deny all"]);
});

test("file changes distinguish creates, overwrites and deletes and preserve routing differences", () => {
  const first = site.items[0]!;
  const { owner, repo } = first.input;
  const items = [first, { ...first, input: { ...first.input, path: "other.html", branch: "preview", sha: "abc" } },
    { actionId: "github.delete_file", input: { owner, repo, path: "old.html", sha: "def", message: "Remove page" } }];
  const card = batchRows(batchPrompt({ ...site, items }))!;
  assert.deepEqual(card.rows, [
    "0.html — Create — Branch: main — Commit message: Add pages",
    "other.html — Overwrite — Branch: preview — Commit message: Add pages",
    "old.html — Delete — repository default — Commit message: Remove page",
  ]);
  for (const language of ["en", "zh", "de", "pt-BR"] as const) {
    const heading = batchRows(batchPrompt({ ...site, items, language }))!.heading;
    assert.equal(inferApprovalLocale(heading), language);
    assert.notEqual(batchCopy(heading, language).send, batchCopy(batchPrompt({ ...site, language }), language).send);
  }
  for (const edit of [{ repo: "elsewhere" }, { raw: "opaque" }, { content: { accessToken: "secret" } }, { path: "a\nb" }]) {
    assert.throws(() => batchPrompt({ ...site, items: [first, { ...first, input: { ...first.input, ...edit } }] }), /repository/);
  }
});

test("twenty file targets fit with controls or fail before review without clipping any path", () => {
  for (const [channel, limit] of Object.entries({ "waka-web": Infinity, "waka-slack": 2800, "waka-telegram": 3900,
    "waka-teams": 3900, "waka-whatsapp": 4096, "waka-imessage": 3000 })) {
    for (const size of [80, 220]) {
      const items = Array.from({ length: 20 }, (_, i) => ({ ...site.items[0]!,
        input: { ...site.items[0]!.input, path: "x".repeat(size) + i + ".html" } }));
      const prompt = () => batchPrompt({ ...site, items }, channel);
      if (size === 220 && Number.isFinite(limit)) {
        assert.throws(prompt, /target list exceeds.*smaller list or use web chat/);
        continue;
      }
      const card = batchRows(prompt())!;
      assert.deepEqual(card.rows, items.map(item => item.input.path));
      const displayed = ["waka-whatsapp", "waka-imessage"].includes(channel) ? whatsappBatchText(card.heading, card.rows, "en") : prompt();
      assert.ok(displayed.length <= limit);
    }
  }
});

test("shared fields move above non-message rows only", () => {
  const items = ["A", "B"].map(file => ({ actionId: "store.share_file", input: { file, permission: "View" } }));
  const card = batchRows(batchPrompt({ ...site, service: "store", items }))!;
  assert.match(card.heading, /\npermission: View$/);
  assert.deepEqual(card.rows, ["Share access — file: A", "Share access — file: B"]);
  assert.equal(batchPrompt({ ...site, service: "gmail", items: [email, email] }),
    "Send 2 emails from the acme mailbox?\n• reader@example.test — Meeting notes\n• reader@example.test — Meeting notes");
});
