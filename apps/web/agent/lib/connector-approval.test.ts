import assert from "node:assert/strict";
import { test } from "node:test";

import { connectorNeedsApproval, outgoingConnectorAction } from "./connector-approval";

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
