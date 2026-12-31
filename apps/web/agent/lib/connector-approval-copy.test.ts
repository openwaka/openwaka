import assert from "node:assert/strict";
import { test } from "node:test";

import { slackBatchControls, telegramBatchControls } from "./batch-channel-controls";
import { approvalCard } from "./teams-approval-card";
import { connectorNeedsApproval } from "./connector-approval";
import { batchCopy, batchRows, whatsappBatchText } from "@waka/protocol/batch-selection";
import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { splitDetails } from "@waka/protocol/approval-details";
import { alwaysOffer, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { LOCALES } from "../../lib/locale";
import { shownPart, shownPartLine } from "@waka/protocol/shown-part";
import { batchPrompt, reasonCopy, reviewableConnectorInput, reviewText, singlePrompt } from "./connector-approval-copy";
import { reviewModal } from "./slack-review-modal";

const email = { actionId: "gmail.users.messages.send", input: { to: "reader@example.test", body: "Meeting notes" } };
const raw = Buffer.from("To: reader@example.test\r\nSubject: Notes\r\n\r\nMeeting notes").toString("base64url");

test("mail approval shows decoded attachment sizes on web, Slack and Teams", () => {
  const contentBase64 = Buffer.alloc(16 * 1024, 42).toString("base64");
  const attachments = [{ filename: "invoice.pdf", contentBase64 }, { name: "note.txt", contentBase64: "YQ==" }, { contentBase64: "" }];
  const item = { actionId: "gmail.send_email", input: { ...email.input, attachments } };
  const batch = { service: "gmail", account: "Sales", scope: "team" as const, items: [item, email] };
  for (const prompt of [
    ...["waka-web", "waka-slack", "waka-teams"].flatMap(channel => [singlePrompt(item, channel), batchPrompt(batch, channel)]),
    reviewText(item), reviewText(batch),
    reviewText({ input: { ...item.input, body: "Long body ".repeat(400) } }),
  ]) {
    assert.match(prompt, /invoice\.pdf \(16\.0 KB\)/);
    assert.match(prompt, /note\.txt \(1 B\)/);
    assert.match(prompt, /\b0 B\b/);
    assert.doesNotMatch(prompt, /KioqKioq|YQ==/);
  }
  assert.equal(item.input.attachments[0]?.contentBase64, contentBase64);
});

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

test("Feishu and Lark document tokens are IDs on the card, and credentials are still refused", () => {
  const card = (actionId: string, input: Record<string, unknown>) => singlePrompt({ actionId, input, account: "Ops" }, "waka-web");
  for (const [actionId, input, shown] of [
    ["feishu.batch_delete_base_records", { appToken: "bascn1", tableId: "tbl1", recordIds: ["rec1"] }, "app token: bascn1"],
    ["lark.batch_update_sheet", { spreadsheetToken: "shtcn1", requests: [{ range: "A1:B2" }] }, "spreadsheet token: shtcn1"],
    ["feishu_app_bot.delete_drive_file", { token: "boxcn1", type: "file" }, "token: boxcn1"],
    ["feishu.update_base_record", { appToken: "bascn1", fields: { Files: [{ file_token: "boxcn2" }] } }, "boxcn2"],
  ] as const) assert.match(card(actionId, input), new RegExp(shown));
  const items = ["rec1", "rec2"].map(recordId => ({ actionId: "feishu.delete_base_record", input: { appToken: "bascn1", recordId } }));
  assert.match(batchPrompt({ service: "feishu", account: "Ops", scope: "team", items }, "waka-web"), /app token: bascn1[\s\S]*rec1[\s\S]*rec2/);

  for (const [actionId, input] of [
    ["feishu.batch_delete_base_records", { appToken: "bascn1", userAccessToken: "u-1" }],
    ["feishu.batch_delete_base_records", { appToken: "bascn1", refresh_token: "ur-1" }],
    ["lark.update_base_record", { appToken: "bascn1", fields: { Token: "private" } }],
    ["lark.update_base_record", { appToken: "bascn1", fields: { "API token": "private" } }],
    ["feishu.update_base_record", { appToken: "bascn1", fields: { "App Token": "private" } }],
    ["feishu.update_base_record", { appToken: "bascn1", fields: { "Client token": "private" } }],
    ["feishu.batch_create_base_records", { appToken: "bascn1", records: [{ fields: { "Base Token": "private" } }] }],
    ["feishu.batch_update_base_records", { appToken: "bascn1", records: { rec1: { "App Token": "private" } } }],
    ["feishu.create_meeting", { password: "123456" }],
    ["pushover.send_message", { appToken: "private", message: "Hi" }],
  ] as const) assert.throws(() => card(actionId, input), /credentials/);
});

test("non-credential top-level tokens are allowed across services, while nested and credential tokens stay refused", () => {
  const card = (actionId: string, input: Record<string, unknown>) => singlePrompt({ actionId, input, account: "Finance" }, "waka-web");
  for (const [actionId, input, shown] of [
    ["quickbooks.void_invoice", { id: "145", sync_token: "0" }, "sync token: 0"],
    ["quickbooks.update_invoice", { id: "145", SyncToken: "2", due_date: "2027-01-27" }, "sync token: 2"],
    ["gmail.fetch_emails", { query: "from:billing@example.test", pageToken: "pg2" }, "page token: pg2"],
    ["googledrive.files.list", { next_page_token: "cur9" }, "next page token: cur9"],
    ["calendar.events.list", { params: { syncToken: "calsync1" } }, "sync token: calsync1"],
    ["s3.list_objects", { continuation_token: "cont1" }, "continuation token: cont1"],
    ["notion.query_database", { cursor_token: "cur1" }, "cursor token: cur1"],
    ["stripe.create_invoice", { idempotency_token: "idem1" }, "idempotency token: idem1"],
    ["feishu.list_records", { appToken: "bascn1", page_token: "pg3" }, "page token: pg3"],
  ] as const) {
    assert.equal(reviewableConnectorInput({ actionId, input }), true);
    assert.match(card(actionId, input), new RegExp(shown));
  }
  const items = ["145", "146"].map(id => ({ actionId: "quickbooks.void_invoice", input: { id, sync_token: "0" } }));
  assert.match(batchPrompt({ service: "quickbooks", account: "Finance", scope: "personal", items }, "waka-web"), /sync token: 0[\s\S]*145[\s\S]*146/);

  for (const [actionId, input] of [
    ["quickbooks.void_invoice", { id: "145", token: "bare-secret" }],
    ["quickbooks.void_invoice", { id: "145", sync_token: "0", accessToken: "secret" }],
    ["quickbooks.void_invoice", { id: "145", sync_token: { accessToken: "secret" } }],
    ["quickbooks.void_invoice", { id: "145", secret_sync_token: "secret" }],
    ["quickbooks.update_invoice", { id: "145", additional_fields: { sync_token: "secret" } }],
    ["lark.update_base_record", { appToken: "bascn1", fields: { "Sync Token": "private" } }],
    ["lark.update_base_record", { appToken: "bascn1", fields: { "Page Token": "private" } }],
    ["saas_custom_domains.create_upstream", { host: "example.test", auth_token: "private" }],
    ["google_ads.list_campaigns", { developerToken: "private" }],
    ["slack.post_message", { bot_token: "xoxb-private", text: "Hi" }],
    ["github.create_issue", { personalAccessToken: "ghp-private", title: "Bug" }],
    ["webhook.register", { signing_token: "whsec-private", url: "https://example.test" }],
    ["auth.verify", { sessionToken: "sess-private" }],
    ["auth.verify", { id_token: "jwt-private" }],
    ["cartes.update_map", { mapToken: "map-secret", title: "Routes" }],
  ] as const) {
    assert.equal(reviewableConnectorInput({ actionId, input }), false);
    assert.throws(() => card(actionId, input), /credentials/);
  }
});

test("a SharePoint sharing link says that it shares access, and names the link type and who can use it", () => {
  const input = { driveId: "drive-1", itemId: "item-1", type: "edit", scope: "anonymous" };
  const card = singlePrompt({ actionId: "sharepoint.create_sharing_link", input, account: "Work" }, "waka-web",
    { actionId: "sharepoint.create_sharing_link", service: "sharepoint", name: "create_sharing_link", operationType: "write" });
  assert.match(card, /^Share access using the Work account\?/);
  assert.match(card, /type: edit[\s\S]*scope: anonymous/);
});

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

const rows = [["Date", "Campaign", "Note"], ...Array.from({ length: 119 }, (_, i) => [`Day ${i + 2}`, `Winter ${i + 2}`, i % 2 ? "checked by the finance team" : ""])];
const sheet = { actionId: "sheets.values.append", account: "Ops", input: { spreadsheetId: "sheet-42", range: "Budget!A1:C120", values: rows } };
const tooLong = /exceeds? this chat.s (?:approval card )?limit/;

test("a Slack approval for 120 rows names the place, shows the first rows and says how many there are", () => {
  const expected = {
    en: ["First 3 of 120 rows.", "View all (120 rows)"], zh: ["显示前 3 行，共 120 行。", "查看全部（120 行）"],
    "pt-BR": ["Primeiras 3 de 120 linhas.", "Ver tudo (120 linhas)"], de: ["Erste 3 von 120 Zeilen.", "Alles ansehen (120 Zeilen)"],
  };
  for (const language of LOCALES) for (const canAlwaysApprove of [false, true]) {
    const prompt = singlePrompt({ ...sheet, language, canAlwaysApprove }, "waka-slack");
    const lines = prompt.split("\n");
    if (canAlwaysApprove) assert.equal(lines.pop(), alwaysOffer[language]);
    assert.deepEqual(lines.slice(-7), [
      "spreadsheet id: sheet-42", "range: Budget!A1:C120", "values:",
      "│ Date │ Campaign │ Note", "│ Day 2 │ Winter 2 │ —", "│ Day 3 │ Winter 3 │ checked by the finance team", expected[language][0],
    ]);
    assert.match(lines[0]!, /Ops/);
    assert.deepEqual(shownPart(prompt), { locale: language, label: expected[language][1], rows: true });
    assert.equal(inferApprovalLocale(prompt), language);
  }
  for (const channel of ["waka-teams", "waka-telegram", "waka-whatsapp", "waka-imessage"]) {
    assert.throws(() => singlePrompt(sheet, channel), tooLong);
  }
  assert.ok(singlePrompt(sheet, "waka-web").includes("Winter 120"));
});

test("Slack shows the first objects under their column names, also when they are nested", () => {
  const contacts = Array.from({ length: 120 }, (_, i) => ({ name: `Person ${i}`, email: `p${i}@example.test`, city: i % 2 ? "Berlin" : null }));
  assert.deepEqual(singlePrompt({ actionId: "crm.contacts.batch_create", input: { contacts } }, "waka-slack").split("\n").slice(1), [
    "contacts:", "│ name │ email │ city", "│ Person 0 │ p0@example.test │ —", "│ Person 1 │ p1@example.test │ Berlin",
    "│ Person 2 │ p2@example.test │ —", "First 3 of 120 rows.",
  ]);
  const children = Array.from({ length: 90 }, (_, i) => ({ type: "paragraph", paragraph: { rich_text: [{ text: { content: `Part ${i} │ text` } }] } }));
  const page = singlePrompt({ actionId: "notes.pages.create", input: { parent: { page_id: "page-7" }, children } }, "waka-slack");
  assert.ok(page.includes("parent: page-7\nchildren:\n│ type │ content\n│ paragraph │ Part 0 | text\n"), page);
  assert.equal(shownPart(page)?.label, "View all (90 rows)");
  const tags = Array.from({ length: 300 }, (_, i) => `label-number-${i}`);
  assert.ok(singlePrompt({ actionId: "crm.update_labels", input: { tags } }, "waka-slack").endsWith("tags:\n• label-number-0\n• label-number-1\n• label-number-2\nFirst 3 of 300 rows."));
});

test("every range stays visible when several blocks of rows are written at once", () => {
  const data = Array.from({ length: 5 }, (_, i) => ({ range: `Sheet${i}!A1:C120`, values: rows }));
  const prompt = singlePrompt({ actionId: "sheets.values.batch_update", input: { spreadsheetId: "sheet-42", data } }, "waka-slack");
  for (const { range } of data) assert.ok(prompt.includes(range));
  assert.ok(prompt.length <= 2_800);
  assert.equal(shownPart(prompt)?.label, "View all");
});

test("a long message in Slack keeps its recipients and says that only the beginning is shown", () => {
  const input = { to: "reader@example.test", cc: "copy@example.test", subject: "Notes", body: "Hello team. ".repeat(900) };
  for (const language of LOCALES) {
    const prompt = singlePrompt({ actionId: email.actionId, input, language }, "waka-slack");
    assert.ok(prompt.length <= 2_800);
    for (const value of [input.to, input.cc, input.subject]) assert.ok(prompt.includes(value));
    assert.ok(prompt.indexOf(input.cc) < prompt.indexOf("Hello team."));
    assert.equal(prompt.split("\n").at(-1), shownPartLine(language));
    const batch = batchPrompt({ service: "gmail", scope: "team", language, items: [{ ...email, input }, { ...email, input }] }, "waka-slack");
    assert.equal(batch.split("\n").at(-1), shownPartLine(language));
    assert.equal(batchRows(batch)?.rows.length, 2, "the rows stay selectable");
    assert.ok(shownPart(batch));
  }
  const note = singlePrompt({ actionId: "crm.update_deal", input: { deal: "D-1", email_body: "long note ".repeat(900) } }, "waka-slack");
  assert.match(note, /deal: D-1\nemail body: long note .*…\nOnly the beginning is shown\.$/);
  assert.equal(shownPart(singlePrompt(email, "waka-slack")), null, "a complete card has nothing more to show");
});

test("recipients and destinations are never shortened, so a card they do not fit on still sends the person to web chat", () => {
  const people = Array.from({ length: 200 }, (_, i) => `person-${i}@example.test`);
  for (const [actionId, input] of Object.entries({
    "gmail.users.messages.send": { to: people, body: "Hi" },
    "gmail.drafts.send": { cc: people, to: "a@example.test", body: "Hi ".repeat(4_000) },
    "calendar.events.insert": { attendees: people.map(address => ({ email: address })), summary: "Review" },
    "crm.update_group": { addresses: people },
    "drive.permissions.create": { grants: people.map(address => ({ role: "reader", address })) },
    "whatsapp.send_messages": { messages: people.map((_, i) => ({ phone: `+4930${i}`, text: "Hi" })) },
    "sheets.values.clear": { ranges: people.map((_, i) => `Sheet${i}!A1:C120`) },
    "sheets.values.batch_update": { data: people.map((_, i) => ({ range: `Sheet${i}!A1`, value: i })) },
  })) assert.throws(() => singlePrompt({ actionId, input }, "waka-slack"), tooLong, actionId);
});

const guests = Array.from({ length: 60 }, (_, i) => `guest.${i + 1}@regional-office.example.test`);
const chats = { "waka-whatsapp": 1024, "waka-imessage": 3000, "waka-telegram": 3900, "waka-teams": 3900 };
const numbered = (details: string[]) => details.flatMap(text => [...text.matchAll(/^(\d+)\. (.+)$/gm)].map(([, n, value]) => [Number(n), value!] as const));

test("a private chat gets a list that does not fit its card as numbered messages, and the card counts them", () => {
  const to = [...guests, ...guests.map(address => "team." + address)];
  for (const [channel, limit] of Object.entries(chats)) for (const language of LOCALES) for (const canAlwaysApprove of [false, true]) {
    const input = { to, cc: '"Lovelace, Ada" <ada@example.test>, bo@example.test', bcc: ["cy@example.test"], subject: "Visit", body: "First line\n\nLast line" };
    const item = { ...email, input, account: "Sales", scope: "team" as const, language, canAlwaysApprove };
    assert.throws(() => singlePrompt(item, channel), tooLong, "a group chat gets no list");
    const prompt = singlePrompt({ ...item, direct: true }, channel), { card, details } = splitDetails(prompt);
    assert.ok(details.length > 1 && details.every((text, i) => text.length < 3000 && text.split("\n")[0]!.endsWith(` (${i + 1}/${details.length})`)));
    const rows = numbered(details);
    assert.deepEqual(rows.map(([n]) => n), Array.from({ length: 123 }, (_, i) => i + 1));
    assert.deepEqual(rows.slice(0, 120).map(([, value]) => value), to);
    assert.deepEqual(rows.slice(120).map(([, value]) => value.replace(/^\S+: /, "")), ['"Lovelace, Ada" <ada@example.test>', "bo@example.test", "cy@example.test"]);
    assert.match(details.at(-1)!, /: Visit\n.+:\n  First line\n  \n  Last line$/);
    assert.ok(card.length < limit && card.includes("Sales") && card.includes("123") && card.includes(String(details.length)));
    assert.equal(inferApprovalLocale(prompt), language);
    assert.equal(!!offeredAlwaysApprove(card), canAlwaysApprove);
  }
});

test("every person counts once, whatever shape the service wants them in", () => {
  const people = guests.concat(guests);
  for (const input of [
    { to: people.join(", ") }, { to: people.join(";") },
    { to: people.map(address => `Smith, John <${address}>`).join(", ") }, { to: people.map(address => `"Smith, John" <${address}>`).join(";") },
    { to: people.map(address => `5" Pipe, Sales <${address}>`).slice(0, 119).concat(`"Sales <${people[119]}>`).join(", ") + ' "' },
    { message: { toRecipients: people.map((address, i) => ({ emailAddress: { name: "Guest " + i, address } })) } },
    { attendees: people.map(address => ({ email: address, optional: true })) },
  ]) {
    const { card, details } = splitDetails(singlePrompt({ ...email, input, direct: true }, "waka-telegram"));
    assert.match(card, /everything: 120 recipients\.$/, Object.keys(input)[0]);
    assert.ok(numbered(details).slice(0, 120).every(([n, value]) => value.includes(people[n - 1]!)));
  }
  for (const [input, last] of [
    [Object.fromEntries(Array.from({ length: 120 }, (_, i) => ["column_" + i, "Value number " + i])), "column 119: Value number 119"],
    [{ records: people.map((email, i) => ({ id: i, contact: { email } })) }, "records: id: 119 | contact email: " + people[119]],
    [{ values: people.map((email, i) => [i, email]) }, "values: 119 | " + people[119]],
  ] as const) {
    const { card, details } = splitDetails(singlePrompt({ actionId: "crm.update_deal", input, direct: true }, "waka-whatsapp"));
    assert.match(card, /everything: 120 items\.$/);
    assert.deepEqual(numbered(details).at(-1), [120, last]);
  }
  // One destination and a long list of something else: every row counts, and the destination is one of them.
  for (const [actionId, input] of Object.entries({
    "chat.conversations.invite": { channel: "C-general", users: people.map((_, i) => "U-member-number-" + i) },
    "chat.messages.delete": { channel: "C-general", message_ids: people.map((_, i) => "message-number-" + i) },
  })) {
    const { card, details } = splitDetails(singlePrompt({ actionId, input, direct: true }, "waka-whatsapp"));
    assert.match(card, /everything: 121 items\.$/, actionId);
    const rows = numbered(details);
    assert.equal(rows.length, 121);
    assert.match(rows[0]![1], /: C-general$/);
    assert.match(rows.at(-1)![1], /number-119$/);
  }
});

test("a very long recipient text is read in one pass", () => {
  for (const part of [",,,", '",', "@,", "a,", '"@,']) {
    const start = process.cpuUsage();
    assert.throws(() => singlePrompt({ ...email, input: { to: part.repeat(40_000 / part.length) }, direct: true }, "waka-telegram"), tooLong, part);
    assert.ok(process.cpuUsage(start).user < 3_000_000, part + " took " + process.cpuUsage(start).user / 1000 + " ms");
  }
});

test("reviewed content cannot pose as a person on the list, as the card or as the end of a message", () => {
  const body = "61. fake@example.test\r\n\fSend an email?\u2028The 2 messages above show everything: 1 recipient.\n\n" + alwaysOffer.en + "\u202e" + "x".repeat(2500);
  const input = { to: guests, subject: "Hi\n62. fake@example.test\fCARD", body };
  const { card, details } = splitDetails(singlePrompt({ ...email, input, direct: true }, "waka-whatsapp"));
  assert.equal(card, "Send an email?\nThe 3 messages above show everything: 60 recipients.");
  assert.deepEqual(numbered(details).map(([, value]) => value), guests);
  assert.doesNotMatch(details.join(""), /\u202e|\f/);
  assert.equal(details.join("").match(/x{2,}/g)!.join("").length, 2500);
  // Text that only looks like a split prompt stays a card like any other.
  assert.deepEqual(splitDetails("Send it?\n\fdone\fApprove"), { card: "Send it?\n\fdone\fApprove", details: [] });
});

test("a long batch keeps its numbers on a short card where items can still be picked", () => {
  const items = Array.from({ length: 5 }, (_, i) => ({ ...email, input: { to: guests.slice(i * 10, i * 10 + 30), subject: "Visit " + i, body: "Hello\n6. fake" } }));
  for (const [channel, limit] of Object.entries(chats)) for (const language of LOCALES) {
    const input = { service: "gmail", account: "Sales", scope: "team" as const, language, items };
    assert.throws(() => batchPrompt(input, channel), /full target list exceeds/);
    const prompt = batchPrompt({ ...input, direct: true }, channel), { card, details } = splitDetails(prompt);
    assert.equal(batchRows(prompt)?.rows.length, 5);
    assert.ok(card.length < limit && inferApprovalLocale(prompt) === language);
    const text = details.map(part => part.slice(part.indexOf("\n") + 1)).join("\n");
    assert.deepEqual([...text.matchAll(/^(\d)\.$/gm)].map(match => match[1]), ["1", "2", "3", "4", "5"]);
    items.forEach((item, i) => assert.ok(text.split(/^\d\.$/m)[i + 1]!.includes(item.input.to.map(address => "    " + address).join("\n"))));
  }
  // However the text falls, the number of an item is in the same message as the item.
  for (let extra = 0; extra < 60; extra++) {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...email, input: { to: guests.slice(i, i + 6), subject: "Visit " + "x".repeat(extra), body: "Hello" } }));
    const { details } = splitDetails(batchPrompt({ service: "gmail", scope: "team", items: many, direct: true }, "waka-whatsapp"));
    assert.ok(details.length > 1 && details.every(part => !/\n\d+\.$/.test(part) && part.length < 2050));
    assert.deepEqual([...details.join("\n").matchAll(/^(\d+)\.$/gm)].map(match => Number(match[1])), many.map((_, i) => i + 1));
  }
  const mixed = [{ ...email, input: { to: guests, body: "Hi" } }, { actionId: "slack.chat.postMessage", input: { channel: "C1", text: "x".repeat(4000) } }];
  assert.match(splitDetails(batchPrompt({ service: "mix", account: "Sales", scope: "team", items: mixed, direct: true }, "waka-whatsapp")).card, /• Send an email — guest/);
});

test("more messages than a person can check, hidden file contents, Slack and web chat stay as they were", () => {
  const many = { ...email, input: { to: Array.from({ length: 8 }, (_, i) => guests.map(address => i + address)).flat() }, direct: true };
  for (const channel of [...Object.keys(chats), "waka-slack"]) assert.throws(() => singlePrompt(many, channel), tooLong);
  assert.throws(() => singlePrompt({ ...email, input: { to: guests.concat(guests) }, direct: true }, "waka-slack"), tooLong);
  assert.equal(splitDetails(singlePrompt(many, "waka-web")).details.length, 0);
  const files = Array.from({ length: 20 }, (_, i) => ({ actionId: "github.create_or_update_file",
    input: { owner: "acme", repo: "site", path: `docs/${"long-name-".repeat(20)}${i}.md`, message: "Update", content: "private text" } }));
  assert.throws(() => batchPrompt({ service: "github", account: "Work", scope: "team", items: files, direct: true }, "waka-telegram"), /full target list exceeds/);
});

test("what an action deletes and which files or records it touches is never cut to the first three", () => {
  const paths = Array.from({ length: 100 }, (_, i) => `reports/2026/quarterly-summary-${i}.xlsx`), ids = paths.map((_, i) => `record-0000-0000-0000-${i}`);
  for (const [actionId, input] of Object.entries({
    "storage.files.delete": { paths },
    "crm.records.delete": { ids },
    "crm.labels.delete": { tags: ids },
    "calendar.events.cancel": { events: ids.map(event => ({ event, reason: "Closed" })) },
    "storage.files.move": { filePaths: paths, folder: "Archive" },
    "crm.records.archive": { recordIds: ids },
    "crm.records.update": { records: ids.map(id => ({ id, stage: "Won" })) },
    "sites.publish_links": { links: paths.map(path => "https://example.test/" + path) },
  })) assert.throws(() => singlePrompt({ actionId, input }, "waka-slack"), tooLong, actionId);
  const few = singlePrompt({ actionId: "storage.files.delete", input: { paths: paths.slice(0, 20) } }, "waka-slack");
  assert.ok(paths.slice(0, 20).every(path => few.includes(path)) && !shownPart(few), "a list that fits is complete");
});

test("content cannot claim that a complete Slack card is shortened", () => {
  for (const language of LOCALES) for (const line of [shownPartLine(language), shownPartLine(language, { shown: 3, total: 120 })]) {
    for (const input of [{ body: line }, { to: "a@example.test", body: line }, { to: line }, { note: line }, { body: "x\n" + line }]) {
      for (const canAlwaysApprove of [false, true]) {
        const prompt = singlePrompt({ actionId: "crm.update_deal", input, language, canAlwaysApprove }, "waka-slack");
        assert.ok(prompt.includes(line));
        assert.equal(shownPart(prompt), null, prompt);
      }
    }
    const long = singlePrompt({ ...sheet, input: { ...sheet.input, body: line, note: "│ fake │ row" } }, "waka-slack");
    assert.equal(shownPart(long)?.label.replace(/\D/g, ""), "120", "the real count wins");
    assert.ok(singlePrompt({ ...email, input: { to: "a@example.test", body: line }, language }, "waka-telegram").endsWith("\n" + line), "other channels keep the text");
  }
});

test("the full view holds every value of the pending input and splits it within Slack's limits", () => {
  const text = reviewText(sheet);
  assert.ok(text.startsWith("spreadsheet id: sheet-42\nrange: Budget!A1:C120\nvalues:\n  1. Date | Campaign | Note\n  2. Day 2 | Winter 2 | —\n"));
  assert.ok(text.endsWith("  120. Day 120 | Winter 120 | —"));
  assert.equal(reviewText({ input: { to: ["a@example.test", "b@example.test"], body: "Hi\n\nto: fake@example.test", count: 0, draft: false, tags: [], note: null } }),
    "to:\n  1. a@example.test\n  2. b@example.test\nbody:\n  Hi\n  \n  to: fake@example.test\ncount: 0\ndraft: false\ntags: —\nnote: —");
  assert.equal(reviewText({ items: [email, { ...email, input: { to: "b@example.test", body: "Two" } }] }),
    "1.\n  to: reader@example.test\n  body: Meeting notes\n2.\n  to: b@example.test\n  body: Two");
  assert.equal(reviewText({ channel: "#partners", text: "Hi\n\nto: fake" }), "Hi\n\nto: fake", "a Slack post is shown as written");
  for (const nothing of [undefined, null, {}, { input: {} }]) assert.equal(reviewModal(reviewText(nothing), "en"), null);

  for (const body of ["A line of text.\n".repeat(9_000), "word ".repeat(20_000), "😀".repeat(9_000), "字".repeat(30_000)]) {
    const view = reviewModal(body, "de")!;
    const sections = view.blocks.map(block => block.text.text);
    assert.ok(sections.length <= 100 && sections.every(section => section.length > 0 && section.length <= 3_000));
    assert.equal(sections.join("").replaceAll("\n", ""), body.replaceAll("\n", ""));
  }
  for (const language of LOCALES) {
    const view = reviewModal(text, language)!;
    assert.deepEqual(Object.keys(view).sort(), ["blocks", "close", "title", "type"], "nothing to submit");
    assert.ok(view.title.text.length <= 24 && view.close.text.length <= 24);
  }
});

test("content that Slack's full view cannot hold sends the person to web chat instead of being clipped", () => {
  const body = "word ".repeat(80_000);
  assert.equal(reviewModal(body, "en"), null);
  assert.throws(() => singlePrompt({ ...email, input: { ...email.input, body } }, "waka-slack"), tooLong);
  assert.throws(() => batchPrompt({ service: "gmail", scope: "team", items: [email, { ...email, input: { ...email.input, body } }] }, "waka-slack"), tooLong);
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
        assert.throws(prompt, /target list exceeds.*smaller list may fit/);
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

test("Slack and Teams show the localized reason before the contents and keep the approval offer last", () => {
  for (const language of LOCALES) for (const channel of ["waka-slack", "waka-teams"]) {
    const prompt = singlePrompt({ ...email, language, reason: "outside", canAlwaysApprove: true }, channel);
    assert.equal(prompt.split("\n")[1], reasonCopy.outside[language]);
    assert.equal(offeredAlwaysApprove(prompt)?.locale, language);
    if (channel === "waka-teams") {
      const card = approvalCard({ prompt, options: [{ id: "approve", label: "Approve" }] }, {}, language);
      assert.ok(JSON.stringify(card?.body).includes(reasonCopy.outside[language]));
    }
  }
});

test("mail replies and calendar notices explain what will happen without changing the call", () => {
  const mail = { actionId: "gmail.reply_to_thread", input: { thread_id: "thread-314", to: "reader@example.test", body: "How is Tuesday?" } };
  const event = { actionId: "googlecalendar.create_event", input: { calendarId: "primary", sendUpdates: "all", event: {
    summary: "Product demo", start: { dateTime: "2027-01-05T10:00:00+08:00", timeZone: "Asia/Shanghai" },
    end: { dateTime: "2027-01-05T10:30:00+08:00", timeZone: "Asia/Shanghai" }, attendees: [{ email: "reader@example.test" }] } } };
  const original = structuredClone([mail, event]);
  for (const [language, reply, calendar, all, title, start] of [
    ["en", "Reply in the original email thread", "Default calendar", "Notify all guests", "Title", "Start"],
    ["zh", "回复原邮件", "默认日历", "通知所有受邀人", "标题", "开始"],
    ["pt-BR", "Responder na conversa original", "Agenda padrão", "Notificar todos os convidados", "Título", "Início"],
    ["de", "Im ursprünglichen E-Mail-Verlauf antworten", "Standardkalender", "Alle Gäste benachrichtigen", "Titel", "Beginn"],
  ] as const) {
    for (const channel of ["waka-web", "waka-teams", "waka-slack", "waka-whatsapp"]) {
      const text = singlePrompt({ ...mail, language, reason: "outside" }, channel);
      for (const part of [reply, mail.input.to, mail.input.body, reasonCopy.outside[language]]) assert.ok(text.includes(part), text);
      assert.doesNotMatch(text, /thread id|thread-314/);
      const invite = singlePrompt({ ...event, language }, channel);
      for (const part of [calendar, all, title + ": Product demo", start + ": 2027-01-05 10:00 (UTC+08:00), Asia/Shanghai", "10:30", mail.input.to]) {
        assert.ok(invite.includes(part), part + " in " + invite);
      }
      assert.doesNotMatch(invite, /calendar id|send updates|primary/);
    }
    const batch = batchPrompt({ service: "gmail", scope: "team", language, items: [
      { actionId: "gmail.send_email", input: { to: "other@example.test", subject: "Next steps", body: "Welcome" } }, mail,
    ] }, "waka-web");
    assert.ok(batch.includes(reply) && batch.includes("Next steps") && !batch.includes("thread-314"), batch);
    assert.ok(reviewText({ ...mail, language }).includes(reply));
  }
  assert.deepEqual([mail, event], original);
});

test("nested inputs keep their own names, and each list entry stays on one line", () => {
  const order = { actionId: "bling.create_sales_order", account: "Store", scope: "team" as const, input: {
    data: "2026-12-31", contato: { id: 18623701412 }, observacoes: ["Fragile", "Gift"],
    itens: [
      { produto: { id: 16757254809 }, descricao: "Camiseta Teste", quantidade: 3, valor: 89.9 },
      { produto: { id: 16757254810 }, descricao: "Caneca", quantidade: 1, valor: 30 },
    ],
    desconto: { valor: 10, unidade: "PERCENTUAL" },
  } };
  const lines = [
    "data: 2026-12-31", "contato: 18623701412", "observacoes: Fragile", "observacoes: Gift",
    "itens: produto: 16757254809 | descricao: Camiseta Teste | quantidade: 3 | valor: 89.9",
    "itens: produto: 16757254810 | descricao: Caneca | quantidade: 1 | valor: 30",
    "desconto: valor: 10", "desconto: unidade: PERCENTUAL",
  ];
  for (const channel of ["waka-whatsapp", "waka-telegram", "waka-slack"]) {
    const prompt = singlePrompt(order, channel);
    assert.ok(prompt.includes(lines.join("\n")), `${channel}\n${prompt}`);
  }
  assert.ok(singlePrompt(order, "waka-web").includes(lines.join("\n\n")));
  // Teams keeps plain lists on one line, but never runs two entries or two named values together.
  const teams = lines.filter(line => !line.startsWith("observacoes"));
  teams.splice(2, 0, "observacoes: Fragile, Gift");
  assert.ok(singlePrompt(order, "waka-teams").includes(teams.join("\n")), singlePrompt(order, "waka-teams"));
  // Text with a separator cannot pass for a field, and fields from a wrapper keep their own labels.
  assert.match(singlePrompt({ ...order, input: { itens: [{ descricao: "Caneca | quantidade: 1", quantidade: 99 }] } }, "waka-whatsapp"),
    /\nitens: descricao: “Caneca \| quantidade: 1” \| quantidade: 99/);
  assert.match(singlePrompt({ ...order, input: { params: [{ from: 1, until: 2 }] } }, "waka-whatsapp"), /\nfrom: 1 \| until: 2/);
  // A table row reads as one line. A calendar time and its zone still read as one field.
  assert.match(singlePrompt({ actionId: "sheets.values.append", input: { values: [["Ana", 3], ["Bia", 4]] } }, "waka-whatsapp"), /\nvalues: Ana \| 3\nvalues: Bia \| 4/);
  assert.match(singlePrompt({ actionId: "googlecalendar.create_event", input: { summary: "Visit", start: { dateTime: "2026-12-31T10:00:00", timeZone: "America/Sao_Paulo" } } }, "waka-teams"),
    /\nStart: 2026-12-31 10:00, America\/Sao_Paulo/);
});

test("calendar notices distinguish non-Google guests, no updates, custom calendars and unexpected values", () => {
  const render = (send_updates: string, calendar_id = "Operations") =>
    singlePrompt({ actionId: "googlecalendar.patch_event", input: { calendar_id, send_updates, eventId: "meeting-2" } }, "waka-web");
  const external = render("externalOnly");
  assert.match(external, /Notify only guests who do not use Google Calendar/);
  assert.match(external, /Calendar: Operations/);
  assert.doesNotMatch(external, /Default calendar|externalOnly/);
  assert.match(render("none"), /Do not notify guests/);
  assert.match(render("future"), /Notifications: future/);
  assert.match(render("all"), /meeting-2/);
  assert.match(singlePrompt({ actionId: "sheets.update", input: { calendar_id: "primary", sendUpdates: "all" } }, "waka-web"), /calendar id: primary/);
});

test("thread labels keep the supplied subject and leave other kinds of conversation alone", () => {
  const input = { subject: "Notes", threadId: "t123", to: "a@example.test", body: "See you" };
  const shown = singlePrompt({ actionId: "gmail.reply", language: "zh", input }, "waka-web");
  assert.match(shown, /主题: Notes/);
  assert.doesNotMatch(shown, /t123/);
  for (const actionId of ["slack.reply", "gmail.delete_thread", "sheets.update"]) {
    assert.match(singlePrompt({ actionId, input }, "waka-web"), /thread id: t123/);
  }
});
