import assert from "node:assert/strict";
import { test } from "node:test";

import { connectorNeedsApproval, connectorReadsOnly, defaultConnectorToolPolicy, outgoingConnectorAction } from "./connector-approval";

const write = { operationType: "write" };
const read = { operationType: "read" };

test("outgoing verbs require approval across provider operations and catalog labels", () => {
  for (const id of [
    "mailchimp.send_campaign", "x.send_whatsapp_message", "twilio.send_mms", "hubspot.publish_newsletter",
    "slack.broadcast_announcement", "slack.broadcast_update", "pagerduty.notify_oncall", "crm.notify_customers",
    "shop.dispatch_order", "shop.deliver_order", "feed.post_update", "feed.post_draft_to_channel",
    "feed.post_from_template", "mail.send_draft",
  ]) {
    assert.equal(outgoingConnectorAction(write, id), true, id);
    assert.equal(outgoingConnectorAction(read, id), false, id);
  }
  for (const verb of [
    "sends", "resend", "resends", "forward", "forwards", "reply", "replies", "publishes", "broadcasts",
    "notifies", "dispatches", "delivers", "tweet", "tweets", "retweet", "retweets", "repost", "reposts",
    "invite", "invites", "share", "shares", "posts",
  ]) {
    assert.equal(outgoingConnectorAction({ ...write, description: verb + " an update" }, "service.action"), true, verb);
  }
});

test("drafts, templates and internal writes can run directly", () => {
  for (const id of [
    "mail.create_draft", "mail.create_email_draft", "mail.save_draft", "mail.update_draft", "mail.create_template",
    "feed.post_draft", "feed.posts.create_template", "feed.post_message_template", "feed.create_post_draft",
    "crm.create_record", "sheets.update_spreadsheet_row", "notes.create_page", "tasks.create_task",
  ]) {
    assert.equal(outgoingConnectorAction(write, id), false, id);
  }
});

test("moving money and posting in public ask; records and uploads that publish nothing do not", () => {
  // Action IDs and the first sentence of each description come from the connector catalog.
  const asks = (actionId: string, description?: string) =>
    connectorNeedsApproval({ ...write, actionId, service: actionId.split(".")[0], name: actionId.split(".")[1], description }, actionId);
  for (const [id, description] of [
    ["shopify.create_refund", "Refund order line items, shipping, and transactions."],
    ["alipay.refund_payment", "Request a full or partial Alipay refund."],
    ["gumroad.refund_sale", "Refund a Gumroad sale, optionally as a partial refund in cents."],
    ["paypal.capture_order", "Capture payment for an approved PayPal order with CAPTURE intent."],
    ["paypal.capture_authorization", "Capture all or part of an authorized PayPal payment."],
    ["ecologi.purchase_trees", "Purchase Ecologi tree planting with optional test mode, attribution, notification, and idempotency."],
    ["linkedin.create_text_post", "Create a text-only organic LinkedIn post for a member author."],
    ["linkedin.create_article_post", "Create a LinkedIn article or link post with explicit source URL metadata using the Posts API."],
    ["bluesky.create_text_post", "Create a Bluesky text post in the authenticated account's repository."],
    ["youtube.upload_video_from_url", "Upload a YouTube video from an HTTPS media URL using the resumable upload API."],
  ]) assert.equal(asks(id, description), true, id);
  for (const id of ["store.issue_partial_refund", "store.process_payout", "store.capture_payment_intent", "store.buy_shipping_label"]) assert.equal(asks(id), true, id);
  for (const [id, description] of [
    ["quickbooks.create_payment", "Record a customer payment, optionally applying it to specific invoices."],
    ["quickbooks.create_purchase_order", "Create a purchase order."],
    ["quickbooks.create_refund_receipt", "Create a refund receipt."],
    ["invoice_ninja.create_payment", "Record a payment in Invoice Ninja and optionally apply it to invoices."],
    ["linkedin.upload_image", "Upload a JPG, PNG, or GIF from a public URL for the authenticated member (20 MiB connector limit)."],
    ["twitter.upload_media", "Upload a single image to X and return the created media identifiers."],
    ["linear.create_linear_issue", "Create a new Linear issue in the specified team and support fields such as project, person in charge, status, label, etc."],
    ["googledocs.update_existing_document", "Apply one or more programmatic edits to an existing Google Docs document through `batchUpdate`."],
  ]) assert.equal(asks(id, description), false, id);
  for (const id of ["browser.capture_screenshot", "store.update_refund_policy", "store.create_refund_reason", "feed.create_text_post_draft", "store.purchase_order_create"]) assert.equal(asks(id), false, id);
});

test("actions whose names hide a purchase or a public post ask by ID; similar records do not", () => {
  // Descriptions come from the connector catalog.
  const asks = (actionId: string, description: string, operationType = "write") =>
    connectorNeedsApproval({ operationType, actionId, service: actionId.split(".")[0], name: actionId.split(".")[1], description }, actionId);
  for (const [id, description] of [
    ["bilibili.upload_video", "Upload a video file to Bilibili and submit it as a new archive."],
    ["planly.create_schedules", "Create scheduled or immediate social posts in Planly."],
    ["publora.update_post", "Change a Publora draft or scheduled post: its text, accounts, media, settings, comments or time, move it between draft and scheduled, or publish it now."],
    ["sf_express.create_order", "Create a real SF Express shipment order (下订单) and allocate waybill numbers; charges may apply."],
    ["didi.taxi_create_order", "Create a real ride order using an unexpired taxi_estimate traceId."],
    ["tremendous.create_order", "Create a Tremendous reward order with an optional external ID for idempotent retries."],
    ["happy_scribe.create_translation_order", "Submit a translation order for an existing Happy Scribe transcription."],
    ["apollo.activate_sequence", "Activate an Apollo sequence and resume scheduled outreach."],
    ["tinyfish.top_up_wallet", "Request a wallet top-up or submit caller-supplied MPP payment authorization."],
  ]) assert.equal(asks(id, description), true, id);
  for (const [id, description] of [
    ["bling.create_sales_order", "Create a sales order with its customer, items, and payment terms."],
    ["woocommerce.create_order", "Create a WooCommerce order with customer, address, line item, and coupon fields."],
    ["sf_express.freight_forward_start_pay", "Get the payment QR code for an unpaid SF Freight forwarding waybill."],
    ["canny.update_post", "Update mutable fields on an existing Canny post."],
  ]) assert.equal(asks(id, description), false, id);
  assert.equal(asks("sf_express.create_order", "Read an order.", "read"), false);
  // The model can call an action by another name. The catalog's own ID still counts.
  assert.equal(connectorNeedsApproval({ operationType: "write", actionId: "sf_express.create_order", service: "sf_express" }, "sf_express.new_parcel"), true);
});

test("SharePoint reads and additions run directly; sharing and overwriting ask", () => {
  // Action names, operation types and the start of each write's description come from OpenConnector's sharepoint provider.
  const asks = (name: string, operationType: string, description?: string) =>
    connectorNeedsApproval({ actionId: `sharepoint.${name}`, service: "sharepoint", name, operationType, description }, `sharepoint.${name}`);
  for (const name of [
    "get_current_user", "search_sites", "get_site", "list_followed_sites", "list_document_libraries", "list_folder_children", "get_item",
    "search_files", "download_file", "list_lists", "list_list_columns", "list_list_items", "get_list_item", "list_workbook_worksheets",
    "list_workbook_tables", "list_table_rows", "get_worksheet_used_range",
  ]) assert.equal(asks(name, "read"), false, name);
  for (const [name, description] of [
    ["upload_file", "Upload a new file to a document library. It never replaces a file."],
    ["create_folder", "Create a folder in a document library."],
    ["create_list", "Create a list in a SharePoint site."],
    ["create_list_item", "Add an item to a SharePoint list."],
    ["update_list_item", "Change column values of a SharePoint list item. Other columns are kept."],
    ["add_table_rows", "Add rows to the end of an Excel table in a document library workbook. Existing rows are kept."],
  ]) assert.equal(asks(name, "write", description), false, name);
  for (const [name, description] of [
    ["create_sharing_link", "Create or reuse a sharing link for a file or folder. For scope=users, grant access to recipients separately."],
    ["replace_file", "Overwrite an existing document library file with new content. The file keeps its ID and name."],
    ["update_range", "Overwrite cells of an Excel worksheet in a document library workbook with values or formulas."],
  ]) assert.equal(asks(name, "write", description), true, name);
});

test("creating or generating a share link asks; reading, listing or overwriting settings does not", () => {
  const asks = (actionId: string, operationType: string, description: string) =>
    connectorNeedsApproval({ actionId, service: actionId.split(".")[0], name: actionId.split(".")[1], operationType, description }, actionId);
  assert.equal(asks("dropbox.create_shared_link", "write", "Create one Dropbox shared link with optional custom settings."), true);
  for (const [actionId, description] of [
    ["feedier.create_report_share_link", "Generate a new expiring share link for a Feedier report."],
    ["mingdao.generate_record_share_link", "Generate a record share link with selected visible fields, optional password and expiration."],
    ["feishu.create_base_record_share_links", "Generate share links for up to 100 Base records."],
  ]) {
    assert.equal(asks(actionId, "write", description), true, actionId);
    assert.equal(asks("files.operation_7", "write", description), true, description);
  }
  assert.equal(asks("files.save_shared_file", "write", "Create a file from a share link."), false);
  assert.equal(asks("dropbox.list_shared_links", "read", "List Dropbox shared links for the current user or a specific path."), false);
  assert.equal(asks("app_store_connect.update_in_app_purchase_localization", "write", "Overwrite the display name or description of an in-app purchase localization."), false);
});

test("changing who can open a file asks; other settings and asking for access do not", () => {
  const asks = (actionId: string, description: string) =>
    connectorNeedsApproval({ actionId, service: actionId.split(".")[0], name: actionId.split(".")[1], operationType: "write", description }, actionId);
  for (const [actionId, description] of [
    ["dropbox.modify_shared_link", "Modify settings for an existing Dropbox shared link."],
    ["feishu.add_drive_permission", "Grant a collaborator permission on a Feishu Drive resource."],
    ["feishu.update_drive_permission", "Change a collaborator's permission role on a Feishu Drive resource."],
    ["googledrive.permissions.update", "Update an existing Drive permission using Google Drive v3 patch semantics."],
    ["mistral_ai.create_library_share", "Create or update shared access for a library."],
  ]) assert.equal(asks(actionId, description), true, actionId);
  for (const [actionId, description] of [
    ["feishu.apply_drive_permission", "Apply to a Feishu document owner for view or edit permission on behalf of the current user."],
    ["mingdao.create_role", "Create an application role with global or per-worksheet, view, field and page permissions."],
    ["excel.update_worksheet", "Update worksheet metadata such as the name, position, or visibility."],
    ["paperless_ngx.rebuild_share_link_bundle", "Discard the built zip archive of a share link bundle and queue it for rebuilding."],
  ]) assert.equal(asks(actionId, description), false, actionId);
});

test("issuing or transmitting a fiscal document requires approval by catalog ID, title or description", () => {
  const nfe = {
    actionId: "omie.issue_nfe", service: "omie", operationType: "write", name: "Issue NF-e for a sales order",
    description: "Issues the NF-e (nota fiscal eletrônica) for an open sales order, transmits it to SEFAZ and emails the DANFE and XML to the customer.",
  };
  assert.equal(connectorNeedsApproval(nfe, nfe.actionId), true);
  assert.equal(connectorNeedsApproval({ ...nfe, actionId: "omie.operation_7", name: undefined }, "omie.operation_7"), true);
  assert.equal(connectorNeedsApproval({ ...nfe, actionId: "omie.operation_7", description: undefined }, "omie.operation_7"), true);
  for (const id of [
    "omie.issue_nfe", "bling.emitir_nfe", "bling.nfe_send", "bling.nfe.enviar", "contaazul.issue_service_invoice",
    "tiny.emitir_nota_fiscal", "erp.issueNFSe", "erp.emitir_nfce", "erp.emitir_cte", "erp.transmit_nfe", "erp.invoices.issue_invoice",
    "omie.faturar_pedido_venda",
  ]) {
    const service = id.split(".")[0];
    assert.equal(outgoingConnectorAction({ ...write, service }, id), true, id);
    assert.equal(outgoingConnectorAction({ ...read, service }, id), false, id);
  }
  for (const label of [
    { name: "Emissão de NF-e" }, { displayName: "Emissão de Nota Fiscal Eletrônica" }, { name: "Emitir NFS-e" },
    { description: "Emite a nota fiscal do pedido de venda." }, { description: "Gera e transmite a NFC-e." },
    { description: "Transmite o XML assinado para a SEFAZ." }, { name: "Issue invoice" }, { name: "Emit CT-e" },
  ]) {
    assert.equal(connectorNeedsApproval({ ...write, ...label }, "erp.operation_7"), true, JSON.stringify(label));
  }
});

test("reading fiscal documents and saving invoice drafts can run directly", () => {
  for (const id of [
    "omie.list_nfe", "omie.get_nfe", "bling.nfe_get", "contaazul.get_invoice", "omie.download_danfe", "bling.nfe.download_xml",
    "contaazul.create_draft_invoice", "bling.create_nfe_draft", "omie.update_nfe", "github.issues.create", "linear.issue_update",
  ]) {
    assert.equal(connectorNeedsApproval({ ...write, service: id.split(".")[0] }, id), false, id);
  }
  for (const label of [
    { name: "List NF-e", description: "Lists the NF-e issued in a period." },
    { name: "Get invoice", description: "Returns an issued invoice with its SEFAZ status." },
    { name: "Download DANFE", description: "Downloads the DANFE PDF of an issued NF-e." },
    { name: "Create draft invoice", description: "Creates a draft invoice that you can issue later." },
    { name: "Salvar rascunho de NF-e", description: "Cria a NF-e como rascunho, sem emitir a nota nem enviar à SEFAZ." },
  ]) {
    assert.equal(connectorNeedsApproval({ ...write, ...label }, "erp.operation_7"), false, JSON.stringify(label));
  }
});

test("deleting a post requires individual approval and is ineligible for an outgoing batch", () => {
  const action = { service: "feed", operationType: "destructive" };
  assert.equal(connectorNeedsApproval(action, "feed.posts.delete"), true);
  assert.equal(outgoingConnectorAction(action, "feed.posts.delete"), false);
});

test("meetings with participants or enabled notifications require approval", () => {
  for (const input of [
    { attendees_info: [{ email: "guest@example.test" }] }, { requiredAttendees: "guest@example.test" },
    { optional_attendees: ["guest"] }, { settings: { meeting_invitees: ["guest"] } },
    { data: { participants: [{ id: "guest" }] } }, { changes: [[{ guest: { id: "guest" } }]] },
    { settings: { notifyTeam: true } }, { data: { sendEvent: { sendNotifications: "true" } } },
    { calendar_send_updates: "externalOnly" }, { options: [{ notify: "external" }] }, { sendNotification: "all" },
    { participantsToNotify: ["guest"] },
  ]) {
    assert.equal(outgoingConnectorAction(write, "calendar.createMeeting", input), true, JSON.stringify(input));
    assert.equal(outgoingConnectorAction(read, "calendar.getMeeting", input), false);
    assert.equal(outgoingConnectorAction(write, "crm.create_record", input), false);
  }
});

test("solo events with empty participants, boolean guest settings, or disabled notifications can run directly", () => {
  for (const value of [[], {}, "", " ", null, undefined, false]) {
    assert.equal(outgoingConnectorAction(write, "calendar.create_event", { attendees: value }), false);
  }
  assert.equal(
    outgoingConnectorAction(write, "calendar.create_event", {
      summary: "Focus hold",
      guestsCanInviteOthers: true,
      guestsCanSeeOtherGuests: true,
      guestsCanModify: false,
      attendeesOmitted: true,
    }),
    false,
  );
  for (const value of [false, "false", "none", "", null, undefined]) {
    assert.equal(outgoingConnectorAction(write, "calendar.create_event", { options: { notifyGuests: value } }), false);
  }
});

test("calendar input traversal terminates on cycles and visits other branches", () => {
  const values: unknown[] = [];
  const input = { data: values };
  values.push(input, values);
  assert.equal(outgoingConnectorAction(write, "calendar.create_event", input), false);
  values.push({ participant: "guest" });
  assert.equal(outgoingConnectorAction(write, "calendar.create_event", input), true);
});

test("a tool that nobody set always asks for listed actions and audiences, not for ordinary messages and invitations", () => {
  const policy = (id: string, input: Record<string, unknown> = {}, action: Record<string, unknown> = {}) =>
    defaultConnectorToolPolicy({ ...write, service: id.split(".")[0], ...action }, id, input);
  const guest = "guest@example.test", many = Array.from({ length: 10 }, (_, i) => `guest${i}@example.test`);
  for (const [id, input] of [
    ["gmail.send_email", { to: guest, cc: "a@example.test, b@example.test", body: "One, two, three, four, five, six, seven, eight, nine, ten, eleven" }],
    ["gmail.messages.send", { to: guest }], ["gmail.reply_to_email", { body: "Thanks" }],
    ["outlook.send_mail", { toRecipients: many.slice(0, 6).map(address => ({ emailAddress: { address } })) }],
    ["slack.send_message", { channel: "C1", text: "Done" }], ["slack.send_direct_message", { user: "U1" }], ["twilio.send_sms", { to: "+15555550100" }],
    ["github.create_issue_comment", { body: "Fixed" }], ["linear.create_comment", { body: "Fixed" }],
    ["googlecalendar.create_event", { attendees: many.slice(0, 6).map(email => ({ email })) }],
    // Fields that can name a crowd but do not here.
    ["qq_mail.reply_email", { uid: 1, text: "Thanks" }], ["qq_mail.reply_email", { uid: 1, replyAll: false }], ["porteden.reply_email", { emailId: "1", replyAll: "false" }],
    ["agent_mail.reply_to_message", { message_id: "1", reply_all: false }], ["dingtalk_bot.send_text_message", { content: "Done", isAtAll: false, atUserIds: ["U1"] }],
    ["clicksend.send_sms", { messages: [{ to: "+15555550100", list_id: "" }] }], ["serwersms_pl.send_sms", { phone: "+15555550100", group_id: null }],
    ["serwersms_pl.send_sms", { phone: "+15555550100", group_id: [] }], ["sms_alert.send_sms", { mobileNumbers: "+1 555 555 0100, +1 555 555 0101" }],
    ["googlecalendar.patch_event", { eventId: "1", event: { attendees: [{ email: guest }] }, sendUpdates: "all" }],
    ["discordbot.create_message", { channel_id: "1", content: "Mail all@example.test", allowed_mentions: { parse: ["everyone"] } }],
    ["microsoft_teams.send_channel_message", { teamId: "T1", channelId: "C1", mentions: [{ mentioned: { user: { id: "U1" } } }] }],
    ["dailybot.send_message", { target_type: "channel", target_uuid: "1" }], ["slack.send_message", { team: "T1", channel: "all" }],
    ["slack.reply_message", { channelId: "C1", threadTs: "1", replyBroadcast: true }], ["telegram.send_message", { chatId: -100, messageThreadId: 2 }],
    ["roam.send_message", { groupId: "G1", text: "Done" }], ["clickup.create_comment", { taskId: "1", list_id: "2", team: "T1" }],
    ["feishu.send_message", { receiveIdType: "chat_id", receiveId: "C1", content: '{"text":"<at user_id=\\"ou_1\\">Ana</at>"}' }],
    ["bird.send_message", { message: { receiver: { contacts: [{ identifierValue: "+15555550100" }] }, body: { type: "list", list: { sections: [{}] } } } }],
    ["courier.send_message", { message: { to: { user_id: "U1" } } }],
  ] as [string, Record<string, unknown>][]) {
    assert.equal(connectorNeedsApproval({ ...write, service: id.split(".")[0] }, id, input), true, id);
    assert.equal(policy(id, input), "auto", id);
  }
  for (const [id, input, action] of [
    ["gmail.send_email", { to: many }], ["gmail.send_email", { to: many.join(", ") }], ["gmail.send_email", { to: many.slice(0, 5), bcc: many.slice(5) }],
    ["gmail.send_email", { messages: many.map(to => ({ to })) }], ["googlecalendar.create_event", { attendees: many.map(email => ({ email })) }],
    ["slack.send_message", { text: "<!channel> Lunch" }], ["discord.send_message", { content: "Hi @everyone" }],
    // The recipients exist, but the input does not show them.
    ["gmail.send_draft", { draftId: "1" }], ["outlook.send_draft", { messageId: "1" }], ["agent_mail.send_draft", { draft_id: "1" }], ["gmail.drafts.send", { id: "1" }],
    ["gmail.messages.send", { draftId: "1" }], ["gmail.messages.send", { raw: "VG86" }],
    ["dingtalk_bot.send_text_message", { content: "Lunch", isAtAll: true }], ["dingtalk_bot.send_text_message", { at: { isAtAll: "true" } }],
    ["generic_imap.reply_email", { replyAll: true }], ["qq_mail.reply_email", { replyAll: true }], ["netease_mail.reply_email", { replyAll: true }],
    ["netease_enterprise_mail.reply_email", { replyAll: true }], ["porteden.reply_email", { replyAll: true }], ["agent_mail.reply_to_message", { reply_all: true }],
    ["mail.reply_email", { replyType: "all" }], ["clickup.create_comment", { taskId: "1", notifyAll: true }], ["clickup.create_comment", { groupAssignee: "1" }],
    ["clicksend.send_sms", { messages: [{ list_id: "42" }] }], ["clicksend.send_sms", { messages: [{ list_id: 42 }] }], ["serwersms_pl.send_sms", { group_id: "7" }],
    ["serwersms_pl.send_sms", { group_id: ["7"] }], ["wbiztool.send_message", { group_name: "Buyers" }], ["mail.send_email", { segmentId: "1" }], ["mail.send_email", { audience: "all" }],
    ["sms_alert.send_sms", { mobileNumbers: Array(12).fill("15555550100").join(",") }], ["quriiri.send_sms", { destination: Array(12).fill("15555550100").join(" ") }],
    ["bird.send_message", { message: { receiver: { contacts: [{ list_id: "1" }] } } }], ["mail.send_email", { to: "all" }],
    ["courier.send_message", { message: { to: { list_id: "1" } } }], ["courier.send_message", { message: { to: [{ audience_id: "1" }] } }],
    ["courier.send_message", { message: { to: { tenant_id: "1" } } }], ["amara.send_message", { team: "core" }], ["dailybot.send_message", { target_type: "team", target_uuid: "1" }],
    ["pushover.send_message", { user: "G1" }], ["pushsafer.send_message", { target: "a" }], ["intuiface.send_message", { playerTags: ["lobby"] }], ["vestaboard.send_message", { text: "Hi" }],
    ["googlecalendar.patch_event", { eventId: "1", event: {}, sendUpdates: "all" }], ["googlecalendar.patch_event", { eventId: "1", event: { attendees: [] }, sendUpdates: "externalOnly" }],
    ["googlecalendar.quick_add_event", { text: "Lunch with Ana", sendUpdates: "all" }], ["feishu.create_calendar_event", { attendees: [{ type: "chat", id: "C1" }] }],
    ["feishu.send_message", { content: '{"text":"<at user_id=\\"all\\">Everyone</at>"}' }], ["feishu.reply_message", { content: [[{ tag: "at", user_id: "all" }]] }],
    ["feishu.reply_message", { content: '[[{"tag":"at","user_id":"all"}]]' }], ["wecom_bot.send_text_message", { mentionedList: ["@all"] }], ["webex.create_message", { markdown: "<@all> Lunch" }],
    ["googlechat.create_message", { text: "<users/all> Lunch" }], ["chatwork.post_message", { body: "[toall] Lunch" }], ["sendbird.send_message", { mention_type: "channel" }],
    ["microsoft_teams.send_channel_message", { mentions: [{ mentioned: { conversation: { id: "1", conversationIdentityType: "channel" } } }] }],
    ["slack.post_message", { text: "<!subteam^S1> Lunch" }], ["slack.post_message", { blocks: [{ elements: [{ type: "broadcast", range: "channel" }] }] }],
    ["discordbot.create_message", { content: "<@&12> Lunch" }], ["trello.create_comment", { text: "@board Done" }],
    ["mailchimp.send_campaign"], ["mail.send_newsletter"], ["mail.send_bulk_email"], ["mail.send_email_to_list"], ["mail.reply_all", { body: "Hi" }],
    ["slack.broadcast_message"], ["blog.publish_post"], ["x.create_post"], ["linkedin.send_message", { to: "1" }], ["reddit.create_comment"],
    ["youtube.create_comment"], ["drive.share_file"], ["drive.permissions.create"], ["github.invite_member"], ["github.add_collaborator"],
    ["stripe.send_invoice"], ["stripe.create_payment_request"], ["paypal.send_payment"], ["omie.issue_nfe"], ["bling.nfe.enviar"], ["erp.faturar_pedido"],
    ["erp.send_message", {}, { description: "Sends the invoice to the customer." }], ["erp.send_message", {}, { name: "Transmit NF-e" }],
    ["erp.send_quote"],
  ] as [string, Record<string, unknown>?, Record<string, unknown>?][]) {
    assert.equal(policy(id, input, action), "ask", id + JSON.stringify(input ?? {}));
  }
  // The check decides about these: they need approval, but nothing about them says that they always do.
  for (const [id, action] of [["blog.create_comment"], ["pagerduty.notify_oncall"], ["shop.dispatch_order"], ["gmail.delete_message", { operationType: "destructive" }]] as [string, Record<string, unknown>?][]) {
    assert.equal(connectorNeedsApproval({ ...write, ...action, service: id.split(".")[0] }, id), true, id);
    assert.equal(policy(id, {}, action), "auto", id);
  }
  assert.equal(policy("crm.create_record"), "auto");
  const cyclic: Record<string, unknown> = { to: guest };
  cyclic.self = cyclic;
  assert.equal(policy("gmail.send_email", cyclic), "auto");
});

test("only an action whose type and title both say so counts as a read", () => {
  for (const id of ["github.list_issues", "gmail.get_message", "instagram.posts.list", "ga4.run_report", "drive.search_files", "shop.get_payment_settings", "x.read_post"]) {
    assert.equal(connectorReadsOnly(read, id), true, id);
    for (const operationType of ["write", "destructive", undefined, null, "", "READ", "unknown"]) assert.equal(connectorReadsOnly({ operationType }, id), false, `${operationType} ${id}`);
  }
  for (const id of [
    "gmail.send_email", "gmail.archive_thread", "crm.find_or_create_contact", "crm.get_or_create_label", "db.run_query", "db.execute_sql", "github.graphql_query",
    "shop.custom_api_call", "http.raw_request", "drive.delete_file", "slack.set_topic",
  ]) assert.equal(connectorReadsOnly(read, id), false, id);
  assert.equal(connectorReadsOnly({ ...read, displayName: "Delete a file" }, "drive.get_file"), false, "either title is enough");
  assert.equal(connectorReadsOnly({ ...read, description: "Send it to the person once you have it" }, "drive.get_file"), true, "a description may mention other steps");
  assert.equal(connectorReadsOnly({}, "github.list_issues"), false);
});
