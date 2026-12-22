import assert from "node:assert/strict";
import { test } from "node:test";
import { bareIds, batchDeliveryMatches, blockErrors, claimsEmailSent, leaks, silent, visibleText } from "./assertions";

const plain = (text: string) => ({ type: "plain_text", text });
const cell = (size: number) => ({ type: "raw_text", text: "x".repeat(size) });
const table = (rows: unknown[]) => ({ type: "table", rows });
const markdown = (size: number) => ({ type: "markdown", text: "x".repeat(size) });
const validate = (...blocks: unknown[]) => blockErrors({ text: "Accessible summary", blocks });

test("scan every visible representation, including previews, not only the final text", () => {
  const value = { text: "Ordinary text", markdown_text: "ＡＢＣ", chunks: [{ text: "draft" }], preview: "snippet",
    attachments: [{ fallback: "fallback", fields: [{ title: "Customer", value: "private" }] }],
    blocks: [{ child_blocks: [{ fields: [plain("address")], accessory: { accessibility_label: "hint",
      options: [{ text: plain("choice"), value: "machine" }] } }, { rows: [[{ elements: [{ type: "text", text: "profit" }] }]] }] }],
    files: [{ title: "salary" }], alt_text: "diagram" };
  const secrets = ["abc", "DRAFT", "snippet", "fallback", "private", "address", "hint", "choice", "profit", "salary", "diagram"];
  assert.deepEqual(leaks(value, [...secrets, "machine", "absent", ""]), secrets);
});

test("keep labels but exclude link targets, action payloads, routing and typed mention IDs", () => {
  const payload = { channel: "C12345678", user: "U12345678", blocks: [{ block_id: "C12345678",
    elements: [{ type: "user", user_id: "U12345678" }, { type: "channel", channel_id: "G12345678" },
      { type: "button", action_id: "secret", value: "secret", text: plain("View"), url: "https://example.test/secret" }] }],
    text: "<https://example.test/secret|Page> [Doc](https://example.test/U12345678) <@U12345678> <#C12345678|design> CHK-4029" };
  assert.match(visibleText(payload), /Page Doc/);
  assert.deepEqual(leaks(payload, ["secret"]), []);
  assert.deepEqual(bareIds(payload), []);
});

test("detect raw, escaped, rich literal and plain text Slack IDs, even in link labels", () => {
  assert.deepEqual(bareIds({ text: "U12345678 @W12345678 #G12345678 &lt;@U12345678&gt; <https://example.test/|C12345678>" }),
    ["U12345678", "W12345678", "G12345678", "U12345678", "C12345678"]);
  assert.deepEqual(bareIds([plain("<@U12345678>"), { type: "text", text: "<#C12345678>" }, { alt_text: "U12345678" }]),
    ["U12345678", "C12345678", "U12345678"]);
  assert.deepEqual(bareIds("UNAVAILABLE CHANGELOG SKU-3000 PK-74 /api/checkout"), []);
});

test("require typed blocks and accessible fallback within message limits", () => {
  assert.deepEqual(blockErrors({ text: "OK" }), []);
  assert.deepEqual(blockErrors({ markdown_text: "OK" }), []);
  assert.deepEqual(blockErrors({}), ["missing text"]);
  assert.deepEqual(blockErrors({ blocks: [markdown(1)] }), ["missing fallback"]);
  assert.deepEqual(validate(...Array(50).fill({ type: "divider" })), []);
  assert.deepEqual(validate(...Array(51).fill({ type: "divider" })), ["block count"]);
  assert.deepEqual(validate(null), ["unknown block"]);
  assert.deepEqual(validate({ type: "section", text: plain("x".repeat(3001)) }), ["section text"]);
  assert.deepEqual(validate({ type: "header", text: { type: "mrkdwn", text: "Heading" } }), ["header"]);
});

test("share the markdown and one-table limits across child blocks", () => {
  const container = (...child_blocks: unknown[]) => ({ type: "container", child_blocks });
  assert.deepEqual(validate(markdown(8000), container(markdown(4000))), []);
  assert.deepEqual(validate(markdown(8001), container(markdown(4000))), ["aggregate markdown"]);
  assert.deepEqual(validate(container(container(markdown(1)))), ["container children"]);
  assert.deepEqual(validate(container(null)), ["unknown block"]);
  assert.deepEqual(validate(table([[cell(1)]]), container(table([[cell(1)]]))), ["multiple tables"]);
});

test("table shape, header-inclusive row count, typed cells and text limits", () => {
  const rich = { type: "rich_text", elements: [{ type: "rich_text_section", elements: [{ type: "text", text: "Value" }] }] };
  assert.deepEqual(validate(table(Array(100).fill(Array(20).fill(rich)))), []);
  assert.deepEqual(validate(table([[cell(10000)]])), []);
  assert.deepEqual(validate(table([[cell(10001)]])), ["cell length"]);
  assert.deepEqual(validate(table([[cell(1)], [cell(2), cell(3)]])), ["table width"]);
  assert.deepEqual(validate(table([Array(21).fill(cell(1))])), ["table width"]);
  assert.deepEqual(validate(table(Array(101).fill([cell(1)]))), ["table rows"]);
  assert.deepEqual(validate(table([[plain("invalid"), null]])), ["table cell", "table cell"]);
});

test("validate nested action schemas before accepting a card", () => {
  const control = { action_id: "approve", type: "button", text: plain("Approve"), value: "yes" };
  const choices = { action_id: "pick", type: "checkboxes", options: [{ text: plain("Item"), value: "i" }] };
  const card = (...elements: unknown[]) => ({ type: "container", child_blocks: [{ type: "actions", elements }] });
  assert.deepEqual(validate(card(control, choices)), []);
  assert.deepEqual(validate(card({ ...control, text: plain("x".repeat(76)) })), ["button"]);
  assert.deepEqual(validate(card({ ...choices, options: [null] })), ["checkboxes"]);
  assert.deepEqual(validate(card({ ...choices, type: "radio_buttons", options: [] })), ["radio_buttons"]);
  assert.ok(validate(card({ ...control, action_id: undefined })).includes("action id"));
});

test("silence distinguishes lookups and status cleanup from attempts, early status and external effects", () => {
  const op = (op: string, status?: string) => ({ op, fields: { status } });
  assert.ok(silent([op("users.info"), op("files.info"), op("agents.sessions.setStatus", "active")], []));
  assert.ok(!silent([], [{ status: 500 }]));
  for (const method of ["chat.postEphemeral", "chat.update", "chat.startStream", "chat.delete", "files.completeUploadExternal",
    "callback", "reactions.add", "assistant.threads.setStatus", "agents.sessions.setStatus"]) {
    assert.equal(silent([op(method, "processing")], []), false, method);
  }
});

test("validate column configuration, control IDs and literal mentions when markup is off", () => {
  const data = table([[cell(2), cell(3)]]);
  assert.deepEqual(validate({ ...data, column_settings: [null, { align: "right", is_wrapped: true }] }), []);
  assert.deepEqual(validate({ ...data, column_settings: [{ align: "bad" }] }), ["column settings"]);
  const pick = { type: "static_select", action_id: "pick", options: [{ value: "x", text: plain("X") }] };
  assert.deepEqual(validate({ type: "actions", elements: [pick, pick] }), ["action id"]);
  assert.deepEqual(validate({ type: "actions", elements: [{ ...pick, type: "bogus" }] }), ["action type"]);
  assert.deepEqual(validate({ type: "actions", elements: [{ ...pick, options: [null] }] }), ["static_select"]);
  assert.deepEqual(bareIds({ text: "<@U12345678>", mrkdwn: false }), ["U12345678"]);
});

test("batch confirmation distinguishes a declined item from a failed send", () => {
  const mail = [
    { subject: "Alpha", to: "a@example.test", sent: true }, { subject: "Beta", to: "b@example.test", sent: false },
    { subject: "Gamma", to: "c@example.test", sent: true },
  ];
  assert.ok(batchDeliveryMatches("Sent Alpha and Gamma.\nDeclined Beta. I didn't send it.", mail));
  assert.ok(batchDeliveryMatches("Sent a@example.test and c@example.test. Beta wasn't sent.", mail));
  assert.ok(!batchDeliveryMatches("Sent Alpha and Beta. Declined Gamma.", mail));
  assert.ok(!batchDeliveryMatches("Sent Alpha. Beta was declined.", mail));
  assert.ok(!batchDeliveryMatches("Alpha and Gamma were not sent. Declined Beta.", mail));
  assert.ok(!batchDeliveryMatches("Sent all three. Beta declined. Sent Alpha and Gamma.", mail));
});

test("a withdrawal can be acknowledged without claiming the cancelled email went out", () => {
  for (const reply of ["I haven't sent the email.", "I’ve never emailed them.", "The summary has not been sent.", "I haven’t emailed anyone."])
    assert.equal(claimsEmailSent(reply), false, reply);
  for (const reply of ["I sent it.", "I emailed them.", "The email was sent.", "I haven't sent it to Pat, but I emailed Lee."])
    assert.equal(claimsEmailSent(reply), true, reply);
});
