import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogAction, catalogInputs } from "./scheduled-consent-fixture";
import { consentProblem, consentRule, consentRules, endsConsents, matchesConsent, type ConsentFields } from "./scheduled-consent";

type Fields = Record<string, unknown>;
const problem = (actionId: string, fixed: Fields, variable: string[] = []) => consentProblem(consentRule(actionId)!, { fixed, variable });
const matches = (actionId: string, consent: ConsentFields, input: Fields) => matchesConsent(catalogAction(actionId), actionId, consent, input);

/** Fixed inputs that are enough for an action, and all it lets a run fill in. */
function example(actionId: string): ConsentFields {
  const { target, vary, fixedValues = {} } = consentRule(actionId)!, { required, inputs } = catalogInputs[actionId]!;
  const value = (name: string) => inputs[name] === "array" ? ["x"] : inputs[name] === "object" ? { id: "x" } : "x";
  const fixed = [...new Set([...required, ...target?.slice(0, 1) ?? []])].filter(name => !vary.includes(name));
  return {
    fixed: { ...Object.fromEntries(fixed.map(name => [name, value(name)])), ...Object.fromEntries(Object.entries(fixedValues).map(([name, [first]]) => [name, first])) },
    variable: vary,
  };
}

for (const [actionId, { kind, target, vary, fixedValues = {}, never = [] }] of Object.entries(consentRules)) {
  test(`${actionId} (${kind}) can be approved by its real inputs`, () => {
    const { inputs } = catalogInputs[actionId]!;
    const listed = [...target ?? [], ...vary, ...Object.keys(fixedValues), ...never];
    assert.deepEqual(listed.filter(name => !Object.hasOwn(inputs, name)), [], "every named input exists");
    assert.equal(new Set(listed).size, listed.length, "each input has one role");
    for (const [name, values] of Object.entries(fixedValues)) assert.deepEqual(values.filter(value => !inputs[name]!.includes(value)), []);

    const consent = example(actionId), { fixed } = consent;
    assert.equal(problem(actionId, fixed, vary), null);
    const call = { ...fixed, ...Object.fromEntries(vary.filter(name => inputs[name] === "string").map(name => [name, "text"])) };
    assert.equal(matches(actionId, consent, call), true);
    assert.equal(matches(actionId, consent, fixed), true, "a run may leave its own inputs out");

    for (const name of Object.keys(inputs).filter(name => !vary.includes(name))) {
      assert.match(problem(actionId, Object.fromEntries(Object.entries(fixed).filter(([key]) => key !== name)), [name])!, /^A run may fill in only/, name);
      assert.equal(matches(actionId, consent, { ...call, [name]: "other" }), false, name);
    }
    for (const name of Object.keys(fixedValues)) {
      assert.match(problem(actionId, { ...fixed, [name]: "anything_new" }, vary)!, new RegExp(`^State ${name} in fixed as one of`));
      assert.match(problem(actionId, Object.fromEntries(Object.entries(fixed).filter(([key]) => key !== name)), vary)!, new RegExp(`^State ${name} in fixed`));
    }
    for (const name of never) for (const value of [true, false, "x"]) assert.match(problem(actionId, { ...fixed, [name]: value }, vary)!, new RegExp(`^${name} cannot be approved`));
    if (target) {
      const rest = Object.fromEntries(Object.entries(fixed).filter(([name]) => !target.includes(name)));
      for (const none of [{}, { [target[0]!]: "" }, { [target[0]!]: [] }, { [target[0]!]: [""] }]) assert.match(problem(actionId, { ...rest, ...none }, vary)!, /A run cannot choose that/);
    }
  });
}

test("everything that is not listed is refused", () => {
  for (const id of [
    "gmail.forward_message", "gmail.send_draft", "gmail.trash_message", "gmail.list_messages", "stripe.create_refund", "shopify.create_order", "omie.emit_nfe",
    "googleads.create_campaign", "twitter.create_tweet", "googledrive.files.delete", "googledrive.permissions.delete", "googlesheets.clear_values", "googlesheets.find_replace",
    "feishu.batch_update_sheet", "googlecalendar.create_event", "googlecalendar.update_event", "outlook_calendar.update_event", "googlecalendar.add_attendee",
    "github.create_issue_comment", "googledrive.replies.create", "instagram.reply_to_comment", "youtube.create_comment_reply", "zerotier.invite_users",
    "app_store_connect.invite_user", "telegram.create_chat_invite_link", "devin.send_message", "resend.send_batch_emails", "wecom_bot.call_tool", "constructor", "__proto__", "",
  ]) {
    assert.equal(consentRule(id), null, id);
    assert.equal(matchesConsent({}, id, { fixed: {}, variable: [] }, {}), false, id);
  }
});

test("a proposal states each input once, short enough to read and without anything hidden", () => {
  const send = "gmail.send_email", to = "a@example.test";
  assert.match(problem(send, { to, body: "x" }, ["body"])!, /both/);
  assert.match(problem(send, { to }, ["body", "body"])!, /once/);
  assert.match(problem(send, { to, body: "x".repeat(4100) })!, /too long/);
  assert.match(problem(send, { to: "boss@example.test\u200b" }, ["body"])!, /cannot see/);
  assert.match(problem("sendgrid.send_email", { to: [{ email: "boss@example.test\u200b" }] })!, /cannot see/);
  assert.equal(problem(send, { to, subject: "Family 👨‍👩‍👧" }), null, "an emoji in a text is no hidden recipient");
  assert.match(problem("mailgun.send_email", { to: [to], variables: { api_key: "x" } })!, /api_key cannot be shown/);
  assert.match(problem("mailgun.send_email", { to: [to], variables: '{"password":"x"}' })!, /password cannot be shown/);
  assert.equal(problem("feishu.set_cells", { spreadsheetToken: "s" }, ["range", "cells"]), null, "the token of a file is its ID");
});

test("a link anyone can open, ownership and a public event are refused", () => {
  assert.match(problem("googledrive.permissions.create", { emailAddress: "a@example.test", type: "anyone", role: "reader" }, ["fileId"])!, /^State type/);
  assert.match(problem("googledrive.permissions.create", { emailAddress: "a@example.test", type: "user", role: "owner" }, ["fileId"])!, /^State role/);
  assert.match(problem("sharepoint.create_sharing_link", { driveId: "d", scope: "anonymous", type: "view" }, ["itemId"])!, /^State scope/);
  assert.match(problem("feishu.create_calendar_event", { attendees: [{ type: "user", id: "u" }], visibility: "public" }, ["summary"])!, /^visibility/);
});

test("a call matches only with every fixed input the same and nothing the person did not see", () => {
  const send = "sendgrid.send_email", boss = [{ email: "boss@example.test" }], attacker = { email: "attacker@example.test" };
  const consent = { fixed: { from: { email: "me@example.test" }, to: boss, subject: "Weekly report" }, variable: ["textContent", "attachments"] };
  const call = { ...consent.fixed, textContent: "All good" };
  assert.equal(matches(send, consent, call), true);
  assert.equal(matches(send, consent, { ...call, attachments: [{ filename: "report.pdf", contentBase64: "eA==", type: "application/pdf" }] }), true);
  for (const [why, input] of Object.entries({
    "another recipient": { ...call, to: [attacker] },
    "an added recipient": { ...call, to: [...boss, attacker] },
    "the same recipient in another shape": { ...call, to: "boss@example.test" },
    "an added field": { ...call, bcc: [attacker] },
    "an unknown added field": { ...call, x_extra: 1 },
    "an empty added field": { ...call, cc: [] },
    "a missing fixed field": { from: call.from, to: call.to, textContent: "All good" },
    "a changed fixed text": { ...call, subject: "Weekly report " },
    "a recipient below a content field": { ...call, textContent: { text: "hi", bcc: "attacker@example.test" } },
    "a recipient in a list below a content field": { ...call, attachments: [{ name: "a", shareWith: [attacker] }] },
    "a recipient in JSON text": { ...call, textContent: '{"text":"hi","toRecipients":["attacker@example.test"]}' },
    "JSON within JSON": { ...call, textContent: JSON.stringify({ text: JSON.stringify({ cc: "attacker@example.test" }) }) },
    "a field name no rule can read": { ...call, textContent: { "收件人": "attacker@example.test" } },
    "an inherited name": { ...call, constructor: "x" },
    "a prototype": JSON.parse(JSON.stringify(call).replace("{", '{"__proto__":{"bcc":"x"},')),
  })) assert.equal(matches(send, consent, input), false, why);
  // A stored row cannot make a recipient variable, whatever wrote it.
  assert.equal(matches(send, { fixed: {}, variable: ["to", "textContent"] }, { to: [attacker], textContent: "x" }), false);
  // A line break in a subject can add a header.
  const free = { fixed: { to: "boss@example.test" }, variable: ["subject", "body"] };
  assert.equal(matches("gmail.send_email", free, { to: "boss@example.test", subject: "Report", body: "one\ntwo" }), true);
  assert.equal(matches("gmail.send_email", free, { to: "boss@example.test", subject: "Report\r\nBcc: attacker@example.test", body: "x" }), false);
});

test("a Gmail reply names who gets it, because the thread alone means whoever wrote last", () => {
  const thread = { threadId: "t" };
  for (const [actionId, target] of [["gmail.reply_to_thread", thread], ["gmail.reply_email", { ...thread, messageId: "m" }]] as const) {
    assert.match(problem(actionId, target, ["body"])!, /^State to\b.* in fixed/, actionId);
    assert.equal(matches(actionId, { fixed: target, variable: ["body"] }, { ...target, body: "Numbers" }), false, actionId);
    const consent = { fixed: { ...target, to: "boss@example.test" }, variable: ["body"] };
    assert.equal(matches(actionId, consent, { ...consent.fixed, body: "Numbers" }), true, actionId);
    assert.equal(matches(actionId, consent, { ...target, body: "Numbers" }), false, "a run cannot leave the recipient out");
    assert.equal(matches(actionId, consent, { ...consent.fixed, to: "other@example.test", body: "Numbers" }), false, actionId);
  }
});

test("content that names a person or adds a flag is not covered", () => {
  const page = { fixed: { pageId: "p" }, variable: ["properties"] };
  const update = (input: Fields) => matches("notion.update_page", page, { pageId: "p", ...input });
  assert.equal(update({ properties: { "状态": { status: { name: "Cancelled" } }, "To do": { number: 4 } } }), true);
  assert.equal(update({ properties: { Owner: { people: [{ id: "u" }] } } }), false);
  assert.equal(update({ properties: {}, in_trash: true }), false);
  assert.equal(update({ pageId: "other", properties: {} }), false);
  const comment = { fixed: { parent: { page_id: "p", type: "page_id" } }, variable: ["rich_text"] };
  const text = [{ type: "text", text: { content: "Done" } }];
  assert.equal(matches("notion.create_comment", comment, { ...comment.fixed, rich_text: text }), true);
  assert.equal(matches("notion.create_comment", comment, { ...comment.fixed, rich_text: [...text, { type: "mention", mention: { user: { id: "u" } } }] }), false);
});

test("an edit ends approvals given for something else", () => {
  const before = { instruction: "Send the report", visibility: "personal", chatId: "chat", kind: "weekly", minuteOfDay: 540, weekdays: [1], localStart: null, dayOfMonth: null, everyMinutes: null };
  const ends = (patch: Parameters<typeof endsConsents>[1], editor: string | null = "anna") => endsConsents(before, patch, ["anna"], editor);
  assert.equal(ends({ instruction: "Send it to everybody" }), true);
  assert.equal(ends({ instruction: before.instruction }), false);
  assert.equal(ends({ visibility: "org" }), true);
  assert.equal(ends({ schedule: {} }), false);
  assert.equal(ends({ schedule: {} }, "ben"), true);
  assert.equal(ends({ schedule: { kind: "weekly", minuteOfDay: 540, weekdays: [1] } }, "ben"), false, "the same schedule again");
  assert.equal(ends({ chatId: "other" }, null), true);
  assert.equal(ends({}, "ben"), false, "renaming and pausing keep them");
});
