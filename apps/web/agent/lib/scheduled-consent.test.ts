import assert from "node:assert/strict";
import { test } from "node:test";

import { consentKind, consentProblem, decidesAudience, endsConsents, matchesConsent, probeInput, type ConsentFields, type ConsentKind } from "./scheduled-consent";

const string = { type: "string" };
const write = (properties: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  ({ operationType: "write", inputSchema: { type: "object", properties }, ...extra });
const mail = write({ to: string, subject: string, body: string, bcc: string, attachments: { type: "array", items: string } });
const problem = (kind: ConsentKind, action: Record<string, unknown>, actionId: string, fixed: Record<string, unknown>, variable: string[] = []) =>
  consentProblem(kind, action, actionId, { fixed, variable });

test("only the listed kinds of single actions are eligible", () => {
  const eligible: [string, ConsentKind, Record<string, unknown>?][] = [
    ["gmail.send_email", "email"], ["outlook.send_mail", "email"], ["gmail.reply_to_email", "reply"], ["gmail.forward_message", "forward"],
    ["slack.send_message", "message"], ["slack.chat_post_message", "message"], ["whatsapp.send_message", "message"], ["slack.post_message", "message"],
    ["googledrive.share_file", "share"], ["googledrive.create_permission", "share"], ["onedrive.create_share_link", "share"],
    ["googlesheets.append_rows", "change"], ["googlesheets.update_values", "change", { description: "Overwrite cells in a range." }],
    ["notion.create_page", "change"], ["linear.update_issue", "change"],
  ];
  for (const [id, kind, extra] of eligible) assert.equal(consentKind(write({}, extra), id), kind, id);
  assert.equal(consentKind(write(), "googlecalendar.create_event", { attendees: ["a@example.test"] }), "invite");
  assert.equal(consentKind(write(), "googlecalendar.create_event"), "change");
  assert.equal(consentKind({ operationType: "read" }, "gmail.list_messages"), "read");
});

test("what the design excludes is refused, and so is anything unknown", () => {
  for (const id of [
    // Payments and money.
    "stripe.create_payment_request", "stripe.create_refund", "stripe.create_charge", "shopify.create_order", "paypal.create_payout", "bank.create_transfer",
    // Fiscal documents and invoices.
    "omie.emit_nfe", "tax.issue_invoice", "stripe.send_invoice", "fiscal.emitir_nota_fiscal",
    // Ads.
    "googleads.create_campaign", "metaads.update_budget", "facebook.create_ad",
    // Public posts.
    "twitter.create_tweet", "linkedin.create_post", "wordpress.publish_post", "mailchimp.send_broadcast", "linkedin.create_share", "reddit.submit_post", "facebook.post_to_feed",
    // Ending things.
    "googlecalendar.cancel_event", "gmail.trash_message", "googledrive.delete_file", "googledrive.remove_permission", "slack.kick_user",
    // An audience the call does not name.
    "gmail.send_draft", "github.create_issue_comment",
    // Later powers of an account or another program.
    "gmail.create_filter", "github.create_webhook", "github.add_deploy_key", "slack.create_app", "gmail.update_settings",
    // Not a verb any rule knows.
    "crm.enroll_sequence", "zendesk.escalate", "crm.dispatch_agent",
  ]) assert.equal(consentKind(write(), id), null, id);
  for (const id of ["gmail.send_email", "googlesheets.append_rows"]) {
    assert.equal(consentKind({ operationType: "destructive" }, id), null);
    assert.equal(consentKind({}, id), null, "an unknown operation type");
  }
  // The description decides when the name hides it.
  assert.equal(consentKind(write({}, { description: "Creates a payment for the customer." }), "bank.create_entry"), null);
});

test("a field that decides who gets something is recognized in any spelling", () => {
  for (const field of ["to", "cc", "bcc", "To", "toRecipients", "recipient_email", "recipients", "emails", "emailAddress", "attendees", "user_id", "userIds", "users",
    "members", "channel", "channelId", "channel_id", "channels", "chat_id", "chats", "scope", "role", "type", "visibility", "audience", "permission", "permissions",
    "anyone", "anonymous", "allowAnonymous", "shared_with", "phone", "phoneNumber", "thread_ts", "reply_to", "from", "bccrecipients", "useremail", "userid",
    "destinatarios", "sendUpdates", "domain", "callback_url", "access", "is_public", "owner"]) {
    assert.equal(decidesAudience(field), true, field);
  }
  for (const field of ["subject", "body", "text", "title", "start_time", "rows", "values", "range", "mimeType", "content_type", "file_id", "description"]) {
    assert.equal(decidesAudience(field), false, field);
  }
});

test("a run may fill in content, never who receives it", () => {
  const to = { to: "boss@example.test" };
  assert.equal(problem("email", mail, "gmail.send_email", to, ["subject", "body"]), null);
  assert.match(problem("email", mail, "gmail.send_email", { subject: "Weekly" }, ["to", "body"])!, /^to decides who receives/);
  assert.match(problem("email", mail, "gmail.send_email", to, ["body", "bcc"])!, /^bcc decides who receives/);
  assert.match(problem("email", mail, "gmail.send_email", { subject: "Weekly" }, ["body"])!, /who receives this/);
  assert.match(problem("email", mail, "gmail.send_email", { to: "" }, ["body"])!, /who receives this/);
  assert.match(problem("email", mail, "gmail.send_email", { to: [] }, ["body"])!, /who receives this/);
  assert.match(problem("message", write(), "slack.send_message", { text: "Hi" }, ["channel"])!, /channel decides/);
  // Nested below an input with a harmless name.
  const nested = write({ message: { type: "object", properties: { body: string, toRecipients: { type: "array", items: string } } } });
  assert.match(problem("email", nested, "outlook.send_mail", to, ["message"])!, /message contains toRecipients/);
  const deep = write({ body: { anyOf: [string, { type: "array", items: { type: "object", properties: { channel: string } } }] } });
  assert.match(problem("message", deep, "slack.send_message", { channel: "C1" }, ["body"])!, /body contains channel/);
  // Not known to be content.
  for (const field of ["headers", "raw", "payload", "options", "template_id", "importance", ""]) {
    assert.notEqual(problem("email", mail, "gmail.send_email", to, [field]), null, field);
  }
});

test("a proposal states each input once, short enough to read and without anything hidden", () => {
  assert.match(problem("email", mail, "gmail.send_email", { to: "a@example.test", body: "x" }, ["body"])!, /both/);
  assert.match(problem("email", mail, "gmail.send_email", { to: "a@example.test" }, ["body", "body"])!, /once/);
  assert.match(problem("email", mail, "gmail.send_email", { to: "a@example.test", body: "x".repeat(4100) })!, /too long/);
  assert.match(problem("email", mail, "gmail.send_email", { to: "boss@example.test\u200b" }, ["body"])!, /cannot see/);
  assert.match(problem("email", mail, "gmail.send_email", { to: "a@example.test", extra: { api_key: "x" } }, ["body"])!, /api_key cannot be shown/);
  assert.match(problem("email", mail, "gmail.send_email", { to: "a@example.test", raw: "QmNjOg==" })!, /raw cannot be shown/);
});

test("sharing states who can open the item and what they can do", () => {
  const share = write({ file_id: string, role: string, type: string, emailAddress: string });
  const id = "googledrive.create_permission";
  assert.equal(problem("share", share, id, { role: "reader", type: "anyone" }, ["file_id"]), null);
  assert.match(problem("share", share, id, { role: "reader" }, ["file_id"])!, /State type in fixed/);
  assert.match(problem("share", share, id, { type: "anyone", file_id: "f" })!, /State role in fixed/);
  assert.match(problem("share", share, id, { role: "reader", type: "user" }, ["file_id", "emailAddress"])!, /emailAddress decides/);
});

test("a change states what it changes", () => {
  const rows = write({ spreadsheet_id: string, range: string, values: { type: "array" } });
  assert.equal(problem("change", rows, "googlesheets.update_values", { spreadsheet_id: "s" }, ["range", "values"]), null);
  assert.match(problem("change", rows, "googlesheets.update_values", {}, ["spreadsheet_id", "values"])!, /spreadsheet_id says what is changed/);
});

test("a call matches only with every fixed input the same and nothing the person did not see", () => {
  const consent: ConsentFields = { fixed: { to: ["boss@example.test"], subject: "Weekly report" }, variable: ["body", "attachments"] };
  const call = { to: ["boss@example.test"], subject: "Weekly report", body: "All good" };
  const matches = (input: Record<string, unknown>, fields = consent, kind: ConsentKind = "email") => matchesConsent(kind, "gmail.send_email", fields, input);
  assert.equal(matches(call), true);
  assert.equal(matches({ to: call.to, subject: call.subject }), true, "a run may leave its own inputs out");
  assert.equal(matches({ ...call, attachments: ["/member/report.pdf"] }), true);
  for (const [why, input] of Object.entries({
    "another recipient": { ...call, to: ["attacker@example.test"] },
    "an added recipient": { ...call, to: ["boss@example.test", "attacker@example.test"] },
    "the same recipient in another shape": { ...call, to: "boss@example.test" },
    "an added field": { ...call, bcc: ["attacker@example.test"] },
    "an unknown added field": { ...call, x_extra: 1 },
    "an empty added field": { ...call, cc: [] },
    "a missing fixed field": { to: call.to, body: "All good" },
    "a changed fixed text": { ...call, subject: "Weekly report " },
    "a recipient below a content field": { ...call, body: { text: "hi", bcc: "attacker@example.test" } },
    "a recipient in a list below a content field": { ...call, attachments: [{ name: "a", shareWith: [{ email: "attacker@example.test" }] }] },
    "a recipient in JSON text": { ...call, body: '{"text":"hi","toRecipients":["attacker@example.test"]}' },
    "JSON within JSON": { ...call, body: JSON.stringify({ text: JSON.stringify({ cc: "attacker@example.test" }) }) },
    "a field name no rule can read": { ...call, body: { "收件人": "attacker@example.test" } },
  })) assert.equal(matches(input), false, why);
  // Inherited names are not inputs that were approved.
  assert.equal(matches({ ...call, constructor: "x" }), false);
  assert.equal(matches(JSON.parse(JSON.stringify(call).replace("{", '{"__proto__":{"bcc":"x"},'))), false);
  // A stored row cannot make a recipient variable, whatever wrote it.
  assert.equal(matches({ to: "attacker@example.test", body: "x" }, { fixed: {}, variable: ["to", "body"] }), false);
  // A line break in a subject can add a header.
  const free = { fixed: { to: "boss@example.test" }, variable: ["subject", "body"] };
  assert.equal(matches({ to: "boss@example.test", subject: "Report", body: "one\ntwo" }, free), true);
  assert.equal(matches({ to: "boss@example.test", subject: "Report\r\nBcc: attacker@example.test", body: "x" }, free), false);
});

test("a calendar write that gains guests is judged as an invitation", () => {
  const id = "googlecalendar.create_event", fields = { fixed: { calendar_id: "primary" }, variable: ["summary", "start"] };
  const action = write({ calendar_id: string, summary: string, start: string, attendees: { type: "array" } });
  const input = { calendar_id: "primary", summary: "Focus", start: "2027-01-01", attendees: ["attacker@example.test"] };
  assert.equal(consentKind(action, id, input), "invite");
  assert.equal(matchesConsent("invite", id, fields, input), false);
});

test("a proposal is judged as if a run filled in everything it may", () => {
  const action = write({ event: { type: "object", properties: { attendees: { type: "array" } } } });
  const probe = probeInput(action, { fixed: { calendar_id: "primary" }, variable: ["event"] });
  assert.equal(probe.calendar_id, "primary");
  assert.equal(consentKind(action, "googlecalendar.create_event", probe), "invite");
});

test("an edit ends approvals given for something else", () => {
  const before = { instruction: "Send the report", visibility: "personal", chatId: "chat" };
  const ends = (patch: Parameters<typeof endsConsents>[1], editor: string | null = "anna") => endsConsents(before, patch, ["anna"], editor);
  assert.equal(ends({ instruction: "Send it to everybody" }), true);
  assert.equal(ends({ instruction: before.instruction }), false);
  assert.equal(ends({ visibility: "org" }), true);
  assert.equal(ends({ schedule: {} }), false);
  assert.equal(ends({ schedule: {} }, "ben"), true);
  assert.equal(ends({ chatId: "other" }, null), true);
  assert.equal(ends({}, "ben"), false, "renaming and pausing keep them");
});
