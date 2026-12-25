import assert from "node:assert/strict";
import { test } from "node:test";

import { connectorNeedsApproval, outgoingConnectorAction, teamConnectorToolPolicy } from "./connector-approval";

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

test("Autonomous frees ordinary messages and invitations only", () => {
  const policy = (id: string, input: Record<string, unknown> = {}, action: Record<string, unknown> = {}, attended = true) =>
    teamConnectorToolPolicy("autonomous", attended, { ...write, service: id.split(".")[0], ...action }, id, input);
  const guest = "guest@example.test", many = Array.from({ length: 10 }, (_, i) => `guest${i}@example.test`);
  for (const [id, input] of [
    ["gmail.send_email", { to: guest, cc: "a@example.test, b@example.test", body: "One, two, three, four, five, six, seven, eight, nine, ten, eleven" }],
    ["gmail.send_draft", { draftId: "1" }], ["gmail.messages.send", { to: guest }], ["gmail.reply_to_email", { body: "Thanks" }],
    ["outlook.send_mail", { toRecipients: many.slice(0, 6).map(address => ({ emailAddress: { address } })) }],
    ["slack.send_message", { channel: "C1", text: "Done" }], ["slack.send_direct_message", { user: "U1" }], ["twilio.send_sms", { to: "+15555550100" }],
    ["github.create_issue_comment", { body: "Fixed" }], ["linear.create_comment", { body: "Fixed" }],
    ["googlecalendar.create_event", { attendees: many.slice(0, 6).map(email => ({ email })) }],
  ] as const) {
    assert.equal(connectorNeedsApproval({ ...write, service: id.split(".")[0] }, id, input), true, id);
    assert.equal(policy(id, input), "auto", id);
    assert.equal(policy(id, input, {}, false), "ask", id + " without a person");
  }
  for (const [id, input, action] of [
    ["gmail.send_email", { to: many }], ["gmail.send_email", { to: many.join(", ") }], ["gmail.send_email", { to: many.slice(0, 5), bcc: many.slice(5) }],
    ["gmail.send_email", { messages: many.map(to => ({ to })) }], ["googlecalendar.create_event", { attendees: many.map(email => ({ email })) }],
    ["slack.send_message", { text: "<!channel> Lunch" }], ["discord.send_message", { content: "Hi @everyone" }],
    ["mailchimp.send_campaign"], ["mail.send_newsletter"], ["mail.send_bulk_email"], ["mail.send_email_to_list"], ["mail.reply_all", { body: "Hi" }],
    ["slack.broadcast_message"], ["blog.publish_post"], ["blog.create_comment"], ["x.create_post"], ["linkedin.send_message", { to: "1" }], ["reddit.create_comment"],
    ["youtube.create_comment"], ["drive.share_file"], ["drive.permissions.create"], ["github.invite_member"], ["github.add_collaborator"],
    ["stripe.send_invoice"], ["stripe.create_payment_request"], ["paypal.send_payment"], ["omie.issue_nfe"], ["bling.nfe.enviar"], ["erp.faturar_pedido"],
    ["erp.send_message", {}, { description: "Sends the invoice to the customer." }], ["erp.send_message", {}, { name: "Transmit NF-e" }],
    ["erp.send_quote"], ["pagerduty.notify_oncall"], ["shop.dispatch_order"], ["gmail.send_email", { to: guest }, { operationType: "destructive" }],
    ["gmail.delete_message", {}, { operationType: "destructive" }],
  ] as [string, Record<string, unknown>?, Record<string, unknown>?][]) {
    assert.equal(policy(id, input, action), "ask", id + JSON.stringify(input ?? {}));
  }
  assert.equal(policy("crm.create_record"), "auto");
  const cyclic: Record<string, unknown> = { to: guest };
  cyclic.self = cyclic;
  assert.equal(policy("gmail.send_email", cyclic), "auto");
});

test("Strict and Manual ask before every write, and only Strict saves message drafts directly", () => {
  for (const mode of ["strict", "manual"] as const) for (const attended of [true, false]) {
    const policy = (id: string, action: Record<string, unknown> = write) => teamConnectorToolPolicy(mode, attended, { ...action, service: id.split(".")[0] }, id);
    for (const id of ["crm.create_record", "contaazul.create_draft_invoice", "gmail.send_email", "gmail.send_draft", "blog.publish_post"]) assert.equal(policy(id), "ask", id);
    for (const id of ["gmail.create_draft", "gmail.drafts.create", "outlook.update_email_draft"]) assert.equal(policy(id), mode === "strict" ? "auto" : "ask", id);
    assert.equal(policy("crm.delete_record", { operationType: "destructive" }), "ask");
    assert.equal(policy("crm.list_records", read), "auto");
  }
});
