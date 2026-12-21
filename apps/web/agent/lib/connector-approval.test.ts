import assert from "node:assert/strict";
import { test } from "node:test";

import { isMoneyMovingConnectorAction, connectorNeedsApproval, outgoingConnectorAction } from "./connector-approval";

test("money movement covers provider names, resource paths, payment rails and catalog descriptions", () => {
  for (const [service, action] of [
    ["stripe", "stripe.paymentIntents.confirm"], ["stripe", "STRIPE_CREATE_CHARGE"], ["stripe", "refunds.create"],
    ["stripe", "stripe.issuing.cards.create"], ["paypal", "capture_order"], ["paypal", "createPayout"],
    ["square", "CreatePayment"], ["square", "refund_payment"], ["bank", "transfer"], ["wise", "create_transfer"],
    ["bank", "send_ach"], ["bank", "initiateWireTransfer"], ["finance", "enviar_pix"], ["wallet", "send"],
    ["coinbase", "send_crypto"], ["uniswap", "swapTokens"], ["crypto", "transfer_asset"], ["binance", "withdraw"],
    ["stripe", "cards.charge"], ["stripe", "cards.issue"], ["provider", "createACHTransfer"], ["provider", "transfer_between_accounts"],
    ["stripe", "create_refund"], ["bank", "create_card"], ["provider", "pix_transfer"], ["provider", "send_ach_transfer"],
    ["crypto", "send_transaction"], ["exchange", "swap_exact_tokens_for_tokens"], ["exchange", "transfer_crypto"],
    ["store", "pay_invoice"], ["bank", "issue_virtual_card"], ["service", "sendMoney"], ["service", "transfer_funds"],
  ]) assert.equal(isMoneyMovingConnectorAction({ service, action }), true, action);
  assert.ok(isMoneyMovingConnectorAction({ service: "service", action: "op_7", description: "Sends a payment to the recipient." }));
  for (const [service, action] of [
    ["stripe", "stripe.list_invoices"], ["paypal", "get_balance"], ["bank", "list_transactions"],
    ["stripe", "stripe.charges.retrieve"], ["stripe", "refunds.retrieve"], ["bank", "payouts.list"], ["bank", "transfers.search"],
    ["stripe", "payment_intents.retrieve"], ["stripe", "get_charge"], ["square", "list_refunds"],
    ["coinbase", "get_transfer_status"], ["bank", "transfer_history"], ["bank", "export_payment_report"],
    ["uniswap", "get_swap_quote"], ["bank", "list_wire_transfers"], ["store", "get_payment_status"],
    ["billing", "invoices.issue"], ["github", "transfer_repository"], ["drive", "transfer_file"], ["trello", "create_card"], ["mail", "send"],
  ]) assert.equal(isMoneyMovingConnectorAction({ service, action }), false, action);
  assert.equal(isMoneyMovingConnectorAction({ service: "bank", action: "list_transfers", description: "Returns a list of bank transfers." }), false);
  assert.equal(isMoneyMovingConnectorAction({ service: "stripe", action: "list_payouts", description: "Lists recent payouts." }), false);
  assert.equal(isMoneyMovingConnectorAction({ service: "stripe", action: "get_payment", description: "Retrieve a payment after you create a charge." }), false);
});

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
