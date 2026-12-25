import assert from "node:assert/strict";
import { test } from "node:test";

import { catalogAction } from "./scheduled-consent-fixture";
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
    ["googlesheets.append_rows", "change"], ["googlesheets.update_values", "update", { description: "Overwrite cells in a range." }],
    ["notion.create_page", "change"], ["linear.update_issue", "change"],
  ];
  for (const [id, kind, extra] of eligible) assert.equal(consentKind(write({ to: string, channel: string, type: string }, extra), id), kind, id);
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
    // Rights of people and roles, also when somebody set the tool to Ask.
    "auth.add_permissions_to_role", "telegram.set_chat_permissions", "webex.create_team_membership", "workos.update_organization_membership",
  ]) assert.equal(consentKind(write({ to: string, channel: string, type: string }), id), null, id);
  for (const id of ["gmail.send_email", "googlesheets.append_rows"]) {
    assert.equal(consentKind({ operationType: "destructive" }, id), null, "neither names one thing to update");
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
  assert.equal(problem("share", share, id, { role: "reader", type: "user", emailAddress: "a@example.test" }, ["file_id"]), null);
  assert.match(problem("share", share, id, { role: "reader" }, ["file_id"])!, /State type in fixed/);
  assert.match(problem("share", share, id, { type: "anyone", file_id: "f" })!, /State role in fixed/);
  assert.match(problem("share", share, id, { role: "reader", type: "user" }, ["file_id", "emailAddress"])!, /emailAddress decides/);
});

test("a change states what it changes", () => {
  const rows = write({ spreadsheet_id: string, range: string, values: { type: "array" } });
  assert.equal(problem("change", rows, "googlesheets.append_values", { spreadsheet_id: "s" }, ["range", "values"]), null);
  assert.match(problem("change", rows, "googlesheets.append_values", {}, ["spreadsheet_id", "values"])!, /spreadsheet_id says what is changed/);
});

test("a call matches only with every fixed input the same and nothing the person did not see", () => {
  const consent: ConsentFields = { fixed: { to: ["boss@example.test"], subject: "Weekly report" }, variable: ["body", "attachments"] };
  const call = { to: ["boss@example.test"], subject: "Weekly report", body: "All good" };
  const matches = (input: Record<string, unknown>, fields = consent, kind: ConsentKind = "email") => matchesConsent(kind, mail, "gmail.send_email", fields, input);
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
  assert.equal(matchesConsent("invite", action, id, fields, input), false);
});

/** What the server says about a proposal for an operation of the real catalog. */
function propose(actionId: string, fixed: Record<string, unknown>, variable: string[] = []) {
  const action = catalogAction(actionId), kind = consentKind(action, actionId, probeInput(action, { fixed, variable }));
  return kind ? { kind, problem: consentProblem(kind, action, actionId, { fixed, variable }) } : null;
}
const accepts = (kind: ConsentKind, actionId: string, fixed: Record<string, unknown>, variable: string[] = []) =>
  assert.deepEqual(propose(actionId, fixed, variable), { kind, problem: null }, actionId);
const rejects = (actionId: string, fixed: Record<string, unknown>, variable: string[], why: RegExp) =>
  assert.match(propose(actionId, fixed, variable)?.problem ?? "", why, actionId + " " + JSON.stringify(fixed));

test("an update of one named thing is eligible, although the catalog calls it destructive", () => {
  accepts("update", "googlesheets.values_update", { spreadsheetId: "s", valueInputOption: "RAW" }, ["range", "values"]);
  accepts("update", "googlesheets.update_values_batch", { spreadsheetId: "s", valueInputOption: "RAW" }, ["data"]);
  accepts("update", "notion.update_page", { pageId: "p" }, ["title", "properties"]);
  accepts("update", "notion.update_page", { pageId: "p", in_trash: false }, ["title"]);
  accepts("update", "notion.update_block", { blockId: "b" }, ["paragraph"]);
  accepts("update", "googledrive.files.update", { fileId: "f" }, ["text"]);
  accepts("update", "linear.update_linear_project", { project_id: "p", state: "started" }, ["description"]);
  accepts("update", "feishu.set_cells", { spreadsheetToken: "s", sheetId: "a" }, ["range", "cells"]);
  accepts("update", "feishu.update_document", { documentId: "d", command: "append" }, ["content"]);
  accepts("update", "sharepoint.update_range", { driveId: "d", itemId: "i" }, ["worksheet", "address", "values"]);
  accepts("update", "googlecalendar.update_event", { eventId: "e", event: { summary: "Focus", status: "confirmed" } });
});

test("the target of an update and every setting beside its content is fixed", () => {
  rejects("googlesheets.values_update", { valueInputOption: "RAW" }, ["spreadsheetId", "values"], /^spreadsheetId is not known to be only content/);
  rejects("googlesheets.values_update", { spreadsheetId: "s" }, ["values", "valueInputOption"], /^valueInputOption/);
  rejects("notion.update_page", { title: "x" }, ["pageId"], /^pageId/);
  rejects("notion.update_page", { pageId: "p" }, ["icon"], /^icon/);
  rejects("feishu.set_cells", { spreadsheetToken: "s", sheetId: "a" }, ["cells", "copyToRange"], /^copyToRange/);
  rejects("linear.update_linear_project", { project_id: "p" }, ["lead_id"], /^lead_id/);
  rejects("googledrive.files.update", {}, ["text"], /State in fixed the ID of what is updated/);
  rejects("sharepoint.update_range", { driveId: "d" }, ["itemId", "values"], /^itemId/);
});

test("an update that would also remove, move, replace by search or open something is refused", () => {
  for (const id of ["googlesheets.find_replace", "feishu.batch_update_sheet", "feishu.replace_cells", "feishu.patch_markdown_file", "dynalist.edit_document"]) {
    assert.equal(propose(id, {}), null, id);
  }
  for (const [id, fixed, field] of [
    ["notion.update_page", { pageId: "p", in_trash: true }, "in_trash"], ["notion.update_page", { pageId: "p", erase_content: true }, "erase_content"],
    ["notion.update_block", { blockId: "b", archived: true }, "archived"],
    ["googledrive.files.update", { fileId: "f", trashed: true }, "trashed"], ["googledrive.files.update", { fileId: "f", addParents: "x" }, "addParents"],
    ["googledrive.files.update", { fileId: "f", removeParents: "x" }, "removeParents"], ["eraser.update_file", { fileId: "f", folderId: "x" }, "folderId"],
    ["linear.update_linear_project", { project_id: "p", state: "canceled" }, "state"],
    ["googlecalendar.update_event", { eventId: "e", event: { status: "cancelled" } }, "status"],
    ...["delete_blocks", "overwrite", "move_after", "replace_text", "anything_new"].map(command => ["feishu.update_document", { documentId: "d", command }, "command"] as const),
    ["feishu.update_document", { documentId: "d", command: "append", pattern: "x" }, "pattern"],
  ] as const) rejects(id, fixed, [], new RegExp(`^${field} would do more than update`));
  for (const [id, field] of [["notion.update_page", "in_trash"], ["notion.update_page", "erase_content"], ["googledrive.files.update", "trashed"]] as const) {
    rejects(id, { pageId: "p", fileId: "p" }, [field], new RegExp("^" + field));
  }
  rejects("feishu.update_document", { documentId: "d" }, ["command", "content"], /^command/);
  rejects("feishu.update_document", { documentId: "d" }, ["content"], /State command in fixed/);
  // A run that adds the flag itself does not match either.
  const page = catalogAction("notion.update_page"), consent = { fixed: { pageId: "p" }, variable: ["properties"] };
  const run = (input: Record<string, unknown>) => matchesConsent("update", page, "notion.update_page", consent, { pageId: "p", ...input });
  assert.equal(run({ properties: { Status: { status: { name: "Cancelled" } }, Total: { number: 4 } } }), true);
  assert.equal(run({ properties: { Total: { number: 4 } }, in_trash: true }), false);
  assert.equal(run({ properties: { in_trash: true } }), false);
  assert.equal(run({ pageId: "other", properties: {} }), false);
  assert.equal(run({ properties: { Owner: { people: [{ id: "u" }] } } }), false);
});

test("an event update with guests keeps the rules of an invitation", () => {
  accepts("invite", "googlecalendar.update_event", { eventId: "e", event: { summary: "Review", attendees: [{ email: "a@example.test" }] } });
  accepts("invite", "feishu.update_calendar_event", { calendarId: "c", eventId: "e", addAttendees: [{ type: "user", id: "u" }] }, ["summary", "startTime"]);
  rejects("feishu.update_calendar_event", { calendarId: "c", eventId: "e" }, ["summary", "addAttendees"], /^addAttendees decides who receives/);
  rejects("feishu.update_calendar_event", { calendarId: "c", eventId: "e", notifyAttendees: true }, ["summary"], /who receives this/);
  rejects("feishu.update_calendar_event", { calendarId: "c", eventId: "e", addAttendees: [{ type: "user", id: "u" }], removeAttendeeIds: ["x"] }, [], /^removeAttendeeIds would do more/);
});

test("only an answer in a mail or chat conversation is a reply that can be approved", () => {
  accepts("reply", "gmail.reply_email", { threadId: "t", messageId: "m" }, ["body"]);
  accepts("reply", "slack.reply_message", { channelId: "C1", threadTs: "1.1" }, ["text"]);
  for (const id of ["instagram.reply_to_comment", "youtube.create_comment_reply", "googledrive.replies.create", "github.reply_pull_request_review_comment",
    "zendesk.reply_to_ticket", "feishu.reply_calendar_event"]) assert.equal(propose(id, {}), null, id);
});

test("only guests of an event or booking can be invited ahead of time", () => {
  accepts("invite", "cal.add_attendee", { bookingUid: "b", name: "Ana", timeZone: "UTC", email: "a@example.test" });
  accepts("invite", "googlecalendar.add_attendee", { eventId: "e", attendeeEmail: "a@example.test" });
  for (const id of ["app_store_connect.invite_user", "zerotier.invite_users", "zerotier.create_invitation", "smarthr.invite_employee", "saperly.send_workspace_invitation",
    "telegram.create_chat_invite_link", "linguapop.send_invitation", "weixin_store.invite_league_promoter"]) assert.equal(propose(id, {}), null, id);
});

test("which item is shared may vary only while few people can open it", () => {
  const drive = "googledrive.permissions.create", link = "sharepoint.create_sharing_link";
  accepts("share", link, { type: "view", scope: "organization" }, ["driveId", "itemId"]);
  accepts("share", drive, { fileId: "f", role: "reader", type: "anyone" });
  rejects(link, { type: "view", scope: "anonymous" }, ["driveId", "itemId"], /^driveId says what is opened/);
  rejects(link, { type: "view", scope: "everyone_new" }, ["driveId", "itemId"], /^driveId says what is opened/);
  const share = write({ file_id: string, role: string, type: string, emailAddress: string, visibility: string }), id = "drive.share_file";
  const vary = (fixed: Record<string, unknown>) => problem("share", share, id, { role: "reader", emailAddress: "a@example.test", ...fixed }, ["file_id"]);
  assert.equal(vary({ type: "user", visibility: "organization" }), null);
  assert.match(vary({ type: "anyone", visibility: "organization" })!, /^file_id says what is opened/);
  assert.match(vary({ type: "user", visibility: "public" })!, /^file_id says what is opened/);
  // No input says who can open these links.
  for (const none of ["paperless_ngx.create_share_link", "baidu_netdisk.create_share_link"]) assert.equal(propose(none, {}), null, none);
});

test("lists of messages, unnamed audiences and programs that act are refused", () => {
  for (const id of ["resend.send_batch_emails", "telegram.forward_messages", "feishu.send_mail_draft", "dingtalk_bot.send_text_message", "devin.send_message"]) assert.equal(propose(id, {}), null, id);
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
