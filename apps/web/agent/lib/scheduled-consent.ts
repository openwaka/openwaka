import { isDeepStrictEqual } from "node:util";
import { scheduleFromColumns } from "@waka/db/reminder-schedule";

import { words } from "./connector-approval";
import { sensitive } from "./connector-approval-copy";

/**
 * What a person can approve once for every run of one scheduled task, and whether a run's call is what they approved.
 * A run reads untrusted pages and emails, so only the actions and inputs listed here are covered. Any other step keeps
 * asking in chat.
 */

export const MAX_TASK_ACTIONS = 10;
const MAX_FIXED_CHARS = 4000;

/** `fixed` holds the inputs that are the same in every run, `variable` names the ones a run fills in. */
export type ConsentFields = { fixed: Record<string, unknown>; variable: string[] };

type ConsentRule = {
  kind: "email" | "reply" | "message" | "share" | "invite" | "comment" | "change";
  /** Who gets it or what is changed. One of these must be fixed. Null when the account itself is one chat, or a draft goes nowhere. */
  target: string[] | null;
  /** The only inputs a run may fill in. Every other input is fixed or absent. */
  vary: string[];
  /** Inputs that must be fixed to one of these values. */
  fixedValues?: Record<string, string[]>;
  /** Inputs that would remove, move, publish or open something, or that a person cannot review. */
  never?: string[];
};

const email = (target: string[], vary: string[], never?: string[]): ConsentRule => ({ kind: "email", target, vary, never });
const reply = (target: string[], vary: string[]): ConsentRule => ({ kind: "reply", target, vary });
const message = (target: string[] | null, vary: string[], fixedValues?: Record<string, string[]>): ConsentRule => ({ kind: "message", target, vary, fixedValues });
const change = (target: string[] | null, vary: string[], never?: string[]): ConsentRule => ({ kind: "change", target, vary, never });
/** Feishu and Lark are one product with the same actions. */
const feishuAndLark = (name: string, rule: ConsentRule) => ({ ["feishu." + name]: rule, ["lark." + name]: rule });

const smtpEmail = email(["to"], ["subject", "text", "html", "attachments"]);
const teamsText = ["body", "subject", "summary"];

/** Every action that can be approved with a task, by the catalog's own ID. Check the action's schema before adding one. */
export const consentRules: Record<string, ConsentRule> = {
  "gmail.send_email": email(["to", "recipientEmail"], ["subject", "body", "messageBody", "attachments"]),
  "outlook.send_email": email(["toRecipients"], ["subject", "body"]),
  "sendgrid.send_email": email(["to"], ["subject", "htmlContent", "textContent", "attachments"]),
  "resend.send_email": email(["to"], ["subject", "html", "text"]),
  "mailgun.send_email": email(["to"], ["subject", "text", "html"], ["headers", "recipientVariables"]),
  "postmark.send_email": email(["To"], ["Subject", "HtmlBody", "TextBody", "Attachments"], ["Headers"]),
  "qq_mail.send_email": smtpEmail,
  "netease_mail.send_email": smtpEmail,
  "netease_enterprise_mail.send_email": smtpEmail,
  "generic_imap.send_email": smtpEmail,
  ...feishuAndLark("send_mail", smtpEmail),
  "zoho_mail.send_message": email(["toAddress"], ["subject", "content", "attachments"]),

  // Without a recipient, Gmail answers whoever wrote last in the thread, so the card has to name one.
  "gmail.reply_email": reply(["to"], ["body", "attachments"]),
  "gmail.reply_to_thread": reply(["to", "recipientEmail"], ["body", "messageBody", "attachments"]),
  "outlook.reply_email": reply(["messageId"], ["comment", "body"]),
  "slack.reply_message": reply(["channelId"], ["text"]),
  "slackbot.reply_message": reply(["channelId"], ["text"]),
  "microsoft_teams.reply_to_channel_message": reply(["channelId"], teamsText),

  "slack.post_message": message(["channelId"], ["text"]),
  "slackbot.post_message": message(["channelId"], ["text"]),
  "microsoft_teams.send_channel_message": message(["channelId"], teamsText),
  "microsoft_teams.send_chat_message": message(["chatId"], teamsText),
  "telegram.send_message": message(["chatId"], ["text"]),
  "whatsapp.send_message": message(["to_number"], ["text"]),
  "whatsapp.send_template_message": message(["to_number"], ["components"]),
  ...feishuAndLark("send_rich_message", message(["receiveId"], ["text", "markdown", "imageUrl", "fileUrl", "fileName"], { contentKind: ["text", "markdown", "image", "file"] })),
  "feishu_app_bot.send_message": message(["receiveId"], ["content"], { msgType: ["text", "post"] }),
  "wecom_bot.send_message": message(["chatId"], ["content"]),
  "twilio.send_message": message(["to"], ["body"]),
  // The webhook of these accounts belongs to one group chat, and no input can name another.
  "dingtalk_bot.send_text_message": message(null, ["content"]),
  "dingtalk_bot.send_markdown_message": message(null, ["title", "text"]),
  "feishu_custom_bot.send_text_message": message(null, ["text"]),
  "wecom_bot.send_text_message": message(null, ["content"]),
  "wecom_bot.send_markdown_message": message(null, ["content"]),
  "wecom_bot.send_markdown_v2_message": message(null, ["content"]),

  // A run may choose the item, so a link that anyone can open is not in the list.
  "googledrive.permissions.create": {
    kind: "share", target: ["emailAddress", "domain"], vary: ["fileId", "email_message"],
    fixedValues: { type: ["user", "group", "domain"], role: ["reader", "commenter", "writer"] },
    never: ["transfer_ownership", "move_to_new_owners_root", "allow_file_discovery", "useDomainAdminAccess"],
  },
  "sharepoint.create_sharing_link": { kind: "share", target: ["driveId"], vary: ["itemId"], fixedValues: { scope: ["organization", "users"], type: ["view", "edit"] } },
  ...feishuAndLark("create_calendar_event", { kind: "invite", target: ["attendees"], vary: ["summary", "description", "startTime", "endTime"], never: ["visibility"] }),

  "googlesheets.values_update": change(["spreadsheetId"], ["range", "values"]),
  "googlesheets.update_values_batch": change(["spreadsheetId"], ["data"]),
  "sharepoint.update_range": change(["itemId"], ["worksheet", "address", "values", "formulas"]),
  "sharepoint.replace_file": change(["itemId", "itemPath"], ["file", "contentBase64", "text"]),
  "excel.update_range": change(["itemId"], ["worksheetId", "address", "values", "formulas", "formulasLocal", "formulasR1C1"]),
  "one_drive.update_file_content": change(["itemId"], ["file", "contentBase64", "text"], ["driveItemSource", "mediaSource"]),
  "googledrive.files.update": change(["fileId"], ["text", "contentBase64", "description"], ["trashed", "addParents", "removeParents"]),
  "notion.update_page": change(["pageId"], ["title", "properties"], ["in_trash", "erase_content", "template"]),
  ...feishuAndLark("set_cells", change(["spreadsheetToken"], ["sheetId", "sheetName", "range", "cells"])),
  ...feishuAndLark("overwrite_markdown_file", change(["fileToken"], ["markdown"])),
  ...feishuAndLark("update_document", { kind: "change", target: ["documentId"], vary: ["content"], fixedValues: { command: ["append", "insert_after", "replace_block"] } }),
  "linear.update_linear_project": change(["project_id"], ["description"], ["state", "status_id"]),

  // Only people in the workspace can read these.
  "linear.create_linear_comment": { kind: "comment", target: ["issueId"], vary: ["body"] },
  "notion.create_comment": { kind: "comment", target: ["parent", "discussion_id"], vary: ["rich_text"] },

  // These ask only when somebody set them to Ask.
  "googlesheets.spreadsheets_values_append": change(["spreadsheetId"], ["range", "values"]),
  "gmail.create_email_draft": change(null, ["subject", "body", "messageBody", "attachments"]),
  "linear.create_linear_issue": change(["team_id"], ["title", "description"]),
};

/** What Waka reads when an action has no rule. */
export const notAheadOfTime = (actionId: string) =>
  `${actionId} cannot be approved ahead of time for a task. Remove it from actions and tell the person that this step needs them in chat each time.`;

/** What Waka reads when the team's approval mode is Manual. */
export const notInManualMode = (actionId: string) =>
  `${actionId} was not approved: the team's approval mode is Manual, so Waka asks a person every time and nothing can be approved ahead of time. Tell the person that they can set this tool to Auto on the account, or leave the action out, and then runs skip that step.`;

/** Null when the action cannot be approved ahead of time. */
export function consentRule(actionId: string): ConsentRule | null {
  return Object.hasOwn(consentRules, actionId) ? consentRules[actionId]! : null;
}

/** Every field below a value with what it holds, also inside a text that holds JSON. */
function* entriesOf(value: unknown): Generator<[string, unknown]> {
  const pending: unknown[] = [value];
  while (pending.length) {
    let next = pending.pop();
    if (typeof next === "string" && /^\s*[[{]/.test(next)) {
      try { next = JSON.parse(next); } catch { continue; }
    }
    if (next === null || typeof next !== "object") continue;
    if (!Array.isArray(next)) yield* Object.entries(next);
    pending.push(...Object.values(next));
  }
}

/** In an attachment, a Notion property or a cell, these would name a person who is told about it. */
const person = /^(?:to|cc|bcc)$|\b(?:recipients?|attendees?|people|persons?|users?|members?|mention(?:s|ed)?|e ?mails?|phones?|share with|permissions?)\b/;
/** A line break in a one-line field can smuggle in another header, such as Bcc. */
const oneLine = /\b(?:subject|title|name|summary)\b/;
/** A reviewer cannot see these, so a name with one is not the name on the card. */
const invisible = /\p{Cf}/u;

const hasValue = (value: unknown): boolean => Array.isArray(value) ? value.some(hasValue)
  : value !== null && value !== undefined && value !== "" && (typeof value !== "object" || Object.values(value).some(hasValue));
const hasInvisible = (value: unknown): boolean => typeof value === "string" ? invisible.test(value)
  : value !== null && typeof value === "object" && Object.values(value).some(hasInvisible);

/** Why these fields cannot be approved ahead of time, in words the model can act on. Null when they can. */
export function consentProblem({ target, vary, fixedValues = {}, never = [] }: ConsentRule, { fixed, variable }: ConsentFields): string | null {
  const names = Object.keys(fixed);
  const both = variable.find(name => Object.hasOwn(fixed, name));
  if (both) return `${both} is in both fixed and variable. List it once.`;
  if (new Set(variable).size !== variable.length) return "List each variable input once.";
  if (JSON.stringify(fixed).length > MAX_FIXED_CHARS) return "The fixed inputs are too long to review.";
  const free = variable.find(name => !vary.includes(name));
  if (free) return `A run may fill in only ${vary.join(", ")}. Put ${free} in fixed with its exact value, or leave it out.`;
  const barred = names.find(name => never.includes(name));
  if (barred) return `${barred} cannot be approved ahead of time. Leave it out.`;
  for (const [name, values] of Object.entries(fixedValues)) {
    if (!values.some(value => value === fixed[name])) return `State ${name} in fixed as one of: ${values.join(", ")}. Another value cannot be approved ahead of time.`;
  }
  if (target && !target.some(name => Object.hasOwn(fixed, name) && hasValue(fixed[name]))) return `State ${target.join(" or ")} in fixed. A run cannot choose that.`;
  // Feishu and Lark call the ID of a file a token.
  const secret = Array.from(entriesOf(fixed), ([name]) => name).find(name => sensitive.test(words(name)) && !target?.includes(name));
  if (secret) return `${secret} cannot be shown for review. Leave it out.`;
  const unclear = names.find(name => !vary.includes(name) && hasInvisible(fixed[name]));
  return unclear ? `${unclear} contains characters that a person cannot see. Pass it without them.` : null;
}

/** Whether a run's call is one the person approved. */
export function matchesConsent(action: Record<string, unknown>, actionId: string, consent: ConsentFields, input: Record<string, unknown>) {
  const { fixed, variable } = consent, rule = consentRule(actionId);
  if (!rule || consentProblem(rule, consent) || Object.keys(fixed).some(name => !Object.hasOwn(input, name))) return false;
  const schema = action.inputSchema as { properties?: Record<string, { type?: unknown }> } | undefined;
  return Object.entries(input).every(([name, value]) => {
    if (Object.hasOwn(fixed, name)) return isDeepStrictEqual(value, fixed[name]);
    return variable.includes(name) && (typeof value === "string" || schema?.properties?.[name]?.type !== "string") && !entriesOf(value).some(([field]) => person.test(words(field)))
      && !(typeof value === "string" && oneLine.test(words(name)) && /[\r\n]/.test(value));
  });
}

/** An edit that ends the task's approvals: they were given for that instruction, those readers and that person's schedule. */
export function endsConsents(
  before: Parameters<typeof scheduleFromColumns>[0] & { instruction: string; visibility: string; chatId: string | null },
  patch: { instruction?: string; visibility?: string; chatId?: string | null; schedule?: unknown },
  approverIds: readonly string[], editorId: string | null,
) {
  if (patch.instruction !== undefined && patch.instruction !== before.instruction) return true;
  if (patch.visibility !== undefined && patch.visibility !== before.visibility) return true;
  // The console's form sends the schedule with every save.
  const rescheduled = (patch.schedule !== undefined && !isDeepStrictEqual(patch.schedule, scheduleFromColumns(before))) || (patch.chatId !== undefined && patch.chatId !== before.chatId);
  return rescheduled && approverIds.some(id => id !== editorId);
}
