import assert from "node:assert/strict";
import { test } from "node:test";

import { connectorNeedsApproval } from "./connector-approval";
import { batchRows } from "../../lib/batch-selection";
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
