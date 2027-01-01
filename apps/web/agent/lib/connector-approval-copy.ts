import { APPROVAL_COPY, numberedApprovalText, ReviewTooLong, SETTINGS_APPROVAL_HEADINGS } from "@waka/protocol/approval-copy";
import { alwaysOffer, offeredAlwaysApprove } from "@waka/protocol/connector-always-approve";
import { withDetails } from "@waka/protocol/approval-details";
import { connectorToolName, sendsDraft } from "./connector-approval";
import { ROW_BREAK, whatsappBatchText } from "@waka/protocol/batch-selection";
import type { Locale } from "../../lib/locale";
import { rowLine, shownPart, shownPartLine } from "@waka/protocol/shown-part";
import { formatBytes } from "../../lib/skills-model";
import type { ConnectorBatch } from "./connector-batch";
import { chunkPlainText } from "./slack-markdown";
import { reviewModal } from "./slack-review-modal";

type Row = { label: string; text: string };
type Item = { actionId: string; input?: Record<string, unknown> };
type CatalogAction = Record<string, unknown>;
type Words = Record<Locale, string>;

export const reasonCopy = {
  outside: { en: "This reaches people outside your company.", zh: "公司以外的人会收到这条内容。", "pt-BR": "Pessoas de fora da sua empresa vão receber este conteúdo.", de: "Das erreicht Personen außerhalb deines Unternehmens." },
  unknown: { en: "Setall cannot tell whether everyone who gets this is in your company.", zh: "Setall 无法确认收件人是否都在公司内部。", "pt-BR": "A Setall não sabe se todos os destinatários são da sua empresa.", de: "Setall weiß nicht, ob alle Empfänger zu deinem Unternehmen gehören." },
  money: { en: "This involves a payment, purchase or refund.", zh: "这涉及付款、购买或退款。", "pt-BR": "Isso envolve um pagamento, uma compra ou um reembolso.", de: "Es geht um eine Zahlung, einen Kauf oder eine Erstattung." },
  publish: { en: "This will be public.", zh: "这会公开发布。", "pt-BR": "Isso ficará público.", de: "Das wird öffentlich." },
  share: { en: "This changes who has access.", zh: "这会改变谁能访问这些内容。", "pt-BR": "Isso altera quem tem acesso.", de: "Das ändert, wer Zugriff hat." },
  bulk: { en: "This affects 10 or more people or channels.", zh: "这涉及至少 10 个人或频道。", "pt-BR": "Isso afeta 10 ou mais pessoas ou canais.", de: "Das betrifft mindestens 10 Personen oder Kanäle." },
  outward: { en: "This may affect people outside your company, move money or publish something.", zh: "这可能影响公司外的人、动用资金或公开发布内容。", "pt-BR": "Isso pode afetar pessoas de fora da empresa, movimentar dinheiro ou publicar algo.", de: "Das kann Personen außerhalb deines Unternehmens betreffen, Geld bewegen oder etwas veröffentlichen." },
  permanent: { en: "This may not be possible to undo.", zh: "这项操作可能无法撤销。", "pt-BR": "Talvez não seja possível desfazer esta ação.", de: "Das lässt sich möglicherweise nicht rückgängig machen." },
  unrequested: { en: "You did not ask for exactly this.", zh: "这和你的要求不完全一致。", "pt-BR": "Isso não é exatamente o que você pediu.", de: "Das entspricht nicht genau deiner Bitte." },
} satisfies Record<string, Words>;
export type ReviewReason = keyof typeof reasonCopy;

export const actions = {
  read: { en: "Run this lookup", zh: "执行这项查询", "pt-BR": "Fazer esta consulta", de: "Diese Abfrage ausführen" },
  draft: { en: "Send this draft", zh: "发送这份草稿", "pt-BR": "Enviar este rascunho", de: "Diesen Entwurf senden" },
  email: { en: "Send an email", zh: "发送邮件", "pt-BR": "Enviar um e-mail", de: "E-Mail senden" },
  forward: { en: "Forward this message", zh: "转发这条消息", "pt-BR": "Encaminhar esta mensagem", de: "Diese Nachricht weiterleiten" },
  reply: { en: "Send a reply", zh: "发送回复", "pt-BR": "Enviar uma resposta", de: "Antwort senden" },
  message: { en: "Send a message", zh: "发送消息", "pt-BR": "Enviar uma mensagem", de: "Nachricht senden" },
  publish: { en: "Publish this post", zh: "发布帖子", "pt-BR": "Publicar esta postagem", de: "Diesen Beitrag veröffentlichen" },
  comment: { en: "Post a comment", zh: "发表评论", "pt-BR": "Publicar um comentário", de: "Kommentar veröffentlichen" },
  invite: { en: "Send an invitation", zh: "发送邀请", "pt-BR": "Enviar um convite", de: "Einladung senden" },
  share: { en: "Share access", zh: "共享访问权限", "pt-BR": "Compartilhar acesso", de: "Zugriff teilen" },
  payment: { en: "Request a payment", zh: "请求付款", "pt-BR": "Solicitar um pagamento", de: "Zahlung anfordern" },
  delete: { en: "Delete this item", zh: "删除此项", "pt-BR": "Excluir este item", de: "Dieses Element löschen" },
  cancel: { en: "Cancel this item", zh: "取消此项", "pt-BR": "Cancelar este item", de: "Dieses Element abbrechen" },
  change: { en: "Make this change", zh: "执行这项更改", "pt-BR": "Fazer esta alteração", de: "Diese Änderung vornehmen" },
} satisfies Record<string, Words>;

type Kind = keyof typeof actions;
function words(key: string) {
  return key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_.:/-]+/g, " ").trim().toLowerCase();
}

// Only use catalog labels to recognize a known operation. Never put a provider's action ID on the card.
export function actionKind(id: string, action?: CatalogAction): Kind {
  if (action?.operationType === "read") return "read";
  if (sendsDraft(action ?? {}, id)) return "draft";
  const operation = id.includes(".") ? id.slice(id.indexOf(".") + 1) : id;
  const name = words([action?.name, action?.displayName, operation].filter(Boolean).join(" "));
  if (/\b(delete|trash|destroy)\b/.test(name)) return "delete";
  if (/\bcancel\b/.test(name)) return "cancel";
  if (/\bforward\b/.test(name)) return "forward";
  if (/\brepl(y|ies)\b/.test(name)) return "reply";
  if (/\b(?:send|resend) (?:an? )?(?:e ?mails?|mail)\b|\b(?:e ?mails?|mail) (?:send|resend)\b/.test(name)) return "email";
  if (/^(?:gmail|outlook|mailbox)\./i.test(id) && /^(?:send|(?:users )?(?:messages|drafts) send)$/.test(words(operation))) return "email";
  if (/\b(?:invite|invitation|attendee|guest)s?\b/.test(name)) return "invite";
  if (/\b(?:share|sharing|permissions?|grant access)\b/.test(name)) return "share";
  if (/\bpayment request\b|\brequest (?:a )?payment\b/.test(name)) return "payment";
  if (/\bcomments?\b/.test(name)) return "comment";
  if (/\b(?:publish|tweets?|posts)\b|\bcreate post\b/.test(name)) return "publish";
  if (/\b(?:send|post)\b.*\b(?:messages?|sms|ephemeral)\b/.test(name)) return "message";
  return "change";
}

export const fieldNames = {
  cc: { en: "Cc", zh: "抄送", "pt-BR": "Cc", de: "Cc" },
  bcc: { en: "Bcc", zh: "密送", "pt-BR": "Cco", de: "Bcc" },
  attachments: { en: "Attachments", zh: "附件", "pt-BR": "Anexos", de: "Anhänge" },
  subject: { en: "Subject", zh: "主题", "pt-BR": "Assunto", de: "Betreff" },
  id: { en: "Item", zh: "项目", "pt-BR": "Item", de: "Element" },
} satisfies Record<string, Words>;
/** Teams cards lay out one labelled field per line, so every reviewed value needs a name people recognize. */
export const cardFields = {
  tool: { en: "Action", zh: "操作", "pt-BR": "Ação", de: "Aktion" },
  mail: { en: "From", zh: "发件邮箱", "pt-BR": "De", de: "Von" },
  account: { en: "Account", zh: "账号", "pt-BR": "Conta", de: "Konto" },
  to: { en: "To", zh: "发送给", "pt-BR": "Para", de: "An" },
  body: { en: "Message", zh: "内容", "pt-BR": "Mensagem", de: "Nachricht" },
} satisfies Record<string, Words>;
export const eventFields: Record<string, Words> = {
  summary: { en: "Title", zh: "标题", "pt-BR": "Título", de: "Titel" },
  title: { en: "Title", zh: "标题", "pt-BR": "Título", de: "Titel" },
  start: { en: "Start", zh: "开始", "pt-BR": "Início", de: "Beginn" },
  end: { en: "End", zh: "结束", "pt-BR": "Fim", de: "Ende" },
  attendees: { en: "Guests", zh: "参与者", "pt-BR": "Participantes", de: "Teilnehmende" },
  location: { en: "Location", zh: "地点", "pt-BR": "Local", de: "Ort" },
  "start time": { en: "Start", zh: "开始", "pt-BR": "Início", de: "Beginn" },
  "end time": { en: "End", zh: "结束", "pt-BR": "Fim", de: "Ende" },
  "time zone": { en: "Time zone", zh: "时区", "pt-BR": "Fuso horário", de: "Zeitzone" },
};
export const recipientLabels = new Set([cardFields.to, fieldNames.cc, fieldNames.bcc, eventFields.attendees!].flatMap(words => Object.values(words)));
const MAX_CARD_LINES = 40;
const isoTime = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::00(?:\.0+)?|(:\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/;
const textField = /^(?:text|body|content|message|description|html|plain text|body plain|body html)$/;
const destination = /^(?:to|to recipients?|recipient(?:s| emails?)?|to emails?|channel(?: id)?|chat id|target|attendees|invitees)$/;
export const recipient = new RegExp(destination.source + "|^b?cc(?: recipients)?$");
export const sensitive = /authorization|password|secret|(?:api key|token)\b|^headers$|^raw$/;
const alwaysSensitive = /authorization|password|secret|\bapi key\b|^headers$|^raw$/;
/** Feishu and Lark call the ID of a document, folder or table a token. Reviewers need to see it like any other ID. */
const larkAction = /^(?:feishu|lark)(?:_\w+)?\./;
const larkId = /^(?:(?:app|base|spreadsheet|presentation|whiteboard|minute|share|wiki|doc|obj|folder|(?:existing )?file|(?:(?:origin|parent|target parent) )?node|(?:target )?parent|target|client|idempotent) )?token$/;
/** Top-level token names that carry credentials or secrets rather than cursors, locks or IDs. */
const credentialToken = /^(?:token|(?:.*\b(?:access|refresh|auth|authentication|bearer|oauth2?|session|id|api|secret|private|bot|developer|personal|pat|app|client|security|webhook|signing|verify|verification|csrf|xsrf|jwt|login|reset|invite|invitation|recovery|master|admin|service|user|account|org|organization|team|workspace|install|installation|integration|connection|tenant|encryption|key|mfa|2fa|totp|otp|sso|saml|credential|cookie|map)) token)$/;

function displayText(value: string, web: boolean) {
  const text = value.replace(/\s+/g, " ").trim();
  return web ? text.replace(/[\\\x60*_[\]<>~|]/g, "\\$&") : text;
}

/** Direction marks could reorder what the reader sees. */
const directionMarks = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** A name or title on a review card. */
export function cardText(value: string, channel: string) {
  return displayText(value.replace(directionMarks, ""), channel === "waka-web");
}

/** Keep the offset visible, because the reader may be in another time zone. */
function cardTime(value: string) {
  return value.replace(isoTime, (_, day: string, time: string, seconds = "", offset = "") =>
    day + " " + time + seconds + (offset && (offset === "Z" ? " UTC" : " (UTC" + offset + ")")));
}

/** Keep the author's line breaks. Extra ones join the last line so a message cannot outgrow the card. */
function cardLines(value: string, max = MAX_CARD_LINES) {
  const lines = value.split(/\r\n|[\r\n\u2028\u2029]/).map(line => line.replace(/\s+/g, " ").trim())
    .filter((line, i, all) => line || (i > 0 && all[i - 1]));
  return [...lines.slice(0, max - 1), lines.slice(max - 1).filter(Boolean).join(" ")].join("\n").trim();
}

/** The addresses of a list written as one text. A comma ends one only after its "@", so "Smith, John <john@example.test>" stays one. */
export function addresses(text: string) {
  const parts: string[] = [], pairs = text.split('"').length % 2 === 1;
  let part = "", quoted = false, address = false;
  for (const token of text.split(/([",;])/)) {
    if (token === '"') quoted = pairs && !quoted;
    if ((token === "," || token === ";") && !quoted && address) {
      parts.push(part);
      part = "";
      address = false;
    } else {
      part += token;
      address ||= token.includes("@");
    }
  }
  return [...parts, part].map(part => part.trim()).filter(Boolean);
}

/** Show inline mail attachments without copying their bytes into the review. The call input stays intact. */
function attachmentReview(input: Record<string, unknown> = {}) {
  if (!Array.isArray(input.attachments)) return input;
  return {
    ...input,
    attachments: input.attachments.map((attachment: unknown) => {
      if (!attachment || typeof attachment !== "object") return attachment;
      const { filename, name, contentBase64, ...other } = attachment as Record<string, unknown>;
      if (typeof contentBase64 !== "string") return attachment;
      const fileName = typeof filename === "string" ? filename : typeof name === "string" ? name : "";
      const size = formatBytes(Buffer.from(contentBase64, "base64").length);
      const label = fileName ? `${fileName} (${size})` : size;
      return Object.keys(other).length ? { name: label, ...other } : label;
    }),
  };
}

/** Apply the card's field checks, including service-specific IDs, before sending input to a decision model. */
export function reviewableConnectorInput(item: Item) {
  try {
    fields(item, "en", 0, false);
    return true;
  } catch {
    return false;
  }
}

const calendarAction = /^(?:google[_-]?)?calendar\./i;
const mailAction = /^(?:gmail|outlook|mailbox)\./i;
const notification = {
  all: { en: "Notify all guests", zh: "通知所有受邀人", "pt-BR": "Notificar todos os convidados", de: "Alle Gäste benachrichtigen" },
  externalOnly: { en: "Notify only guests who do not use Google Calendar", zh: "只通知不使用 Google 日历的受邀人",
    "pt-BR": "Notificar apenas quem não usa o Google Agenda", de: "Nur Gäste benachrichtigen, die Google Kalender nicht nutzen" },
  none: { en: "Do not notify guests", zh: "不通知受邀人", "pt-BR": "Não notificar os convidados", de: "Keine Gäste benachrichtigen" },
} satisfies Record<string, Words>;

/** Display only. Never rewrite an input used to authorize, compare or execute a call. */
function routingLine(actionId: string, field: string, value: unknown, locale: Locale) {
  if (typeof value !== "string" || !value) return;
  if (field === "thread id" && mailAction.test(actionId) && ["reply", "email"].includes(actionKind(actionId))) {
    return { en: "Reply in the original email thread", zh: "回复原邮件", "pt-BR": "Responder na conversa original", de: "Im ursprünglichen E-Mail-Verlauf antworten" }[locale];
  }
  if (!calendarAction.test(actionId)) return;
  if (field === "calendar id") {
    if (value === "primary") return { en: "Default calendar", zh: "默认日历", "pt-BR": "Agenda padrão", de: "Standardkalender" }[locale];
    return { en: "Calendar", zh: "日历", "pt-BR": "Agenda", de: "Kalender" }[locale] + ": " + value;
  }
  if (field === "send updates") {
    if (Object.hasOwn(notification, value)) return notification[value as keyof typeof notification][locale];
    return { en: "Notifications", zh: "通知范围", "pt-BR": "Notificações", de: "Benachrichtigungen" }[locale] + ": " + value;
  }
}

function fields(item: Item, locale: Locale, excerpt: number, web: boolean, card = false, multilineBody = card) {
  const to: string[] = [], subject: string[] = [], body: string[] = [], letter: string[] = [];
  const extra: Row[] = [];
  // The same as `to` and `extra` for a review with numbers: one row for a person, and one for each entry of any other list.
  const people: Row[] = [], others: Row[] = [];
  // Where the current list entry starts in `extra`, so a value never joins the line of an entry before it, and how many
  // entries the current value is in.
  let entryStart = 0, entryDepth = 0;
  const lark = larkAction.test(item.actionId);
  const calendar = calendarAction.test(item.actionId);
  /** Event fields such as a start time or the guests, whose parts need no names of their own. */
  const joined = (role: string) => (card || calendar) && Object.hasOwn(eventFields, role);
  // `parent` is the top-level name a value belongs to, and `path` the names between the two. `only` marks the ID of an object
  // without other fields, which goes by the name of the object.
  function visit(key: string, value: unknown, parent = "", path = "", only = false) {
    const field = words(key);
    // Below the top level a name can be a table's own column. Attachments there carry a file token.
    // At the top level, non-credential tokens (sync_token, pageToken, cursor_token, continuation_token,
    // idempotency_token, etc.) are allowed across services, while credential-named tokens stay refused.
    const allowedToken = (lark && (parent ? field === "file token" : larkId.test(field)))
      || (!parent && !alwaysSensitive.test(field) && /\btoken$/.test(field) && !credentialToken.test(field));
    if ((sensitive.test(field) && !allowedToken) || /apikey|accessToken/i.test(key)) {
      throw new Error("Pass explicit destinations and content without raw encoded payloads, headers or credentials for approval.");
    }
    if (Array.isArray(value)) {
      const [rows, joint] = recipient.test(parent || field) ? [people, " "] : [others, " | "];
      for (const entry of value) {
        const known = rows.length, listed = extra.length;
        if (nested(entry) && !joined(parent || field)) entryStart = listed;
        if (nested(entry)) entryDepth++;
        visit(key, entry, parent, path);
        if (!nested(entry)) continue;
        entryDepth--;
        for (const [list, start, between] of [[rows, known, joint], [extra, listed, " | "]] as const) {
          if (list.length <= start) continue;
          const parts = list.splice(start);
          const label = parts[0]!.label;
          list.push({ label, text: parts.map(part => (part.label === label ? "" : part.label) + part.text).join(between) });
        }
        entryStart = joined(parent || field) ? entryStart : extra.length;
      }
      return;
    }
    if (value && typeof value === "object") {
      // Keep nested recipients, file names and other routing fields in full, even in a provider request body.
      const entries = Object.entries(value);
      for (const [k, v] of entries) {
        const wrapper = /^(?:event|message|body|request body|resource|params|email address)$/.test(field);
        visit(k, v, parent || (wrapper ? "" : field), parent && field !== parent ? path + field + " " : path,
          entries.length === 1 && /\bid$/.test(words(k)));
      }
      return;
    }
    if (value == null || value === "") return;
    const routing = !parent && routingLine(item.actionId, field, value, locale);
    if (routing) {
      const line = displayText(routing, web);
      extra.push({ label: "", text: line });
      others.push({ label: "", text: line });
      return;
    }
    const role = parent || field;
    const multiline = (card || multilineBody) && textField.test(field) && !parent && !destination.test(role);
    const text = multiline ? cardLines(String(value)) : String(value).replace(/\s+/g, " ").trim();
    if (destination.test(role) && !(card && role === "attendees")) {
      to.push(displayText(text, web));
      people.push(...addresses(displayText(text, web)).map(text => ({ label: "", text })));
    }
    else if (field === "subject" && !parent) subject.push(displayText(text, web));
    else if (textField.test(field) && !parent) {
      const suffix = { en: "… (preview)", zh: "…（节选）", de: "… (Auszug)", "pt-BR": "… (trecho)" };
      const chars = text.length > excerpt ? Array.from(text) : null;
      const shown = chars && chars.length > excerpt ? chars.slice(0, excerpt).join("").trimEnd() + suffix[locale] : text;
      body.push(shown);
      letter.push(cardLines(String(value), Infinity));
    } else {
      const label = role.replace(/^(cc|bcc) recipients$/, "$1");
      const title = Object.hasOwn(fieldNames, label) ? fieldNames[label as keyof typeof fieldNames][locale]
        : (card || calendar) && Object.hasOwn(eventFields, label) ? eventFields[label]![locale] : label;
      const timed = calendar && /^(?:start|end)(?: time)?$/.test(label);
      const plainValue = displayText(card || timed ? cardTime(text) : text, web);
      // Fields of one entry are kept apart by "|", so a value with its own must not pass for another field.
      const value = entryDepth && plainValue.includes("|") ? `“${plainValue}”` : plainValue;
      const prefix = displayText(title, web) + ": ";
      const name = (path + (only || field === parent ? "" : field)).trim();
      const own = parent && name && !recipient.test(role) ? displayText(name, web) + ": " : "";
      // A date and its time zone, several guests or a plain list on a Teams card read as one field.
      const plain = !own || joined(role);
      if ((card || timed) && plain && extra.length > entryStart && extra.at(-1)!.label === prefix) extra.at(-1)!.text += ", " + value;
      else extra.push({ label: prefix, text: (plain ? "" : own) + value });
      if (label === "cc" || label === "bcc") people.push(...addresses(value).map(text => ({ label: prefix, text })));
      else others.push({ label: prefix, text: own + value });
    }
  }
  for (const [key, value] of Object.entries(item.input ?? {})) visit(key, value);
  const hasMultiline = body.some(part => part.includes("\n"));
  let formattedBody: string;
  if (card) {
    formattedBody = hasMultiline ? body.join("\n\n").replaceAll("\n", "\n  ") : body.join(" / ");
  } else if (multilineBody && hasMultiline) {
    const label = displayText(cardFields.body[locale] + ":", web);
    const lines = body.flatMap((part, idx) => [
      ...(idx > 0 ? [""] : []),
      ...part.split("\n").map(line => line ? "  " + displayText(line, web) : ""),
    ]);
    formattedBody = [label, ...lines].join(web ? ROW_BREAK : "\n");
  } else {
    formattedBody = body.map(part => displayText(part, web)).join(" / ");
  }
  return { to: to.join(", "), subject: subject.join(" / "), body: formattedBody, extra: extra.map(row => row.label + row.text), letter: letter.join("\n\n"),
    people, others: others.map(row => row.label + row.text) };
}

const nested = (value: unknown): value is object => value !== null && typeof value === "object";

const SHOWN_ROWS = 3;
/** Shorter values may name the place an action changes, so they stay complete. */
const LONG = 200;
/** Who gets it and which cells change. "Email body" and the like are content. */
const people = /\b(?:to|cc|bcc|recipients?|attendees?|invitees?|guests?|participants?|members?|users?|people|e ?mails?|phones?|channels?|chats?|groups?|teams?|rooms?|targets?|destinations?|audiences?|assignees?|reviewers?|permissions?|collaborators?|subscribers?|ranges?)\b(?!.*\b(?:text|body|content|message|html|description|notes?)$)/;
/** Single values that name what is changed. */
const place = /\b(?:ids?|names?|title|subject|urls?|uri|links?|path|address|location|file|folder|sheet)\b/;
/** Entries that name the things an action touches, such as the files to move or the records to update. */
const reference = /\b(?:ids?|uuids?|keys?|paths?|files?|file ?names?|folders?|urls?|uris?|links?)\b/;
const placeColumn = /^(?:cc|bcc|ranges?|sheet(?: id| name)?)$/;
const sending = new Set<Kind>(["draft", "email", "forward", "reply", "message", "invite", "share", "payment"]);

const cut = (text: string, max: number) => {
  const chars = text.length > max ? Array.from(text) : [];
  return chars.length > max ? chars.slice(0, max).join("") + "…" : text;
};

function hasKey(value: unknown, test: (name: string) => boolean): boolean {
  return nested(value) && Object.entries(value).some(([key, entry]) => (!Array.isArray(value) && test(words(key))) || hasKey(entry, test));
}

/** A long list may be cut to its first rows, unless it says who gets something, what is removed or which things change. */
function isLongList(name: string, list: unknown[], kind: Kind) {
  const json = JSON.stringify(list), sends = sending.has(kind);
  if (list.length <= SHOWN_ROWS || json.length <= LONG || people.test(name)) return false;
  if (kind === "delete" || kind === "cancel" || reference.test(name) || hasKey(list, key => reference.test(key))) return false;
  if (hasKey(list, key => destination.test(key) || placeColumn.test(key) || (sends && people.test(key)))) return false;
  const rows = list.some(nested), addresses = /\S@\S/.test(json);
  return sends ? rows && !addresses : rows || !addresses;
}

function leaves(value: unknown, key = ""): [string, string][] {
  if (!nested(value)) return [[words(key), String(value ?? "")]];
  return Object.entries(value).flatMap(([name, entry]) => leaves(entry, Array.isArray(value) ? key : name));
}

function firstRows(list: unknown[], max: number) {
  const cell = (text: string) => cut(displayText(text, false), Math.min(max, LONG));
  const shown = list.slice(0, SHOWN_ROWS);
  if (!shown.some(nested)) return shown.map(value => "• " + cell(String(value ?? "")));
  const rows = shown.map(entry => leaves(entry));
  const keys = rows[0]!.map(([key]) => key);
  const header = keys.every(Boolean) && new Set(keys).size === keys.length
    && rows.every(row => row.length === keys.length && row.every(([key], i) => key === keys[i]));
  const lines = rows.map(row => row.map(([key, value]) => header || !key ? value : `${key}: ${value}`));
  return (header ? [keys, ...lines] : lines).map(row => rowLine(row.length ? row.map(cell) : [""]));
}

/** What a Slack card shows of an input that is too long for it. "View all" opens the rest. */
function shorten(item: Item, kind: Kind, excerpt: number) {
  const lists: { name: string; list: unknown[] }[] = [];
  function visit(key: string, value: unknown, keep = false): unknown {
    const name = words(key);
    keep ||= people.test(name);
    if (Array.isArray(value)) {
      if (keep || !isLongList(name, value, kind)) return value.map(entry => visit(key, entry, keep));
      lists.push({ name, list: value });
      return undefined;
    }
    if (nested(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, visit(k, v, keep)]));
    if (typeof value !== "string" || keep || place.test(name)) return value;
    const text = textField.test(name) ? cardLines(value) : displayText(value, false);
    return cut(text, textField.test(name) ? excerpt : Math.max(LONG, excerpt));
  }
  const input = Object.fromEntries(Object.entries(item.input ?? {}).map(([key, value]) => [key, visit(key, value, key === "attachments")]));
  return {
    input,
    rows: lists.length === 1 ? { shown: SHOWN_ROWS, total: lists[0]!.list.length } : undefined,
    lines: lists.flatMap(({ name, list }) => [displayText(name, false).replaceAll("│", "|") + ":", ...firstRows(list, excerpt)]),
  };
}

/** Indent what belongs to a label, so a line inside a message never reads as another field. */
function labelled(label: string, lines: string[]) {
  return lines.length > 1 ? [label, ...lines.map(line => "  " + line)] : [`${label} ${lines[0] || "—"}`];
}

/** Every value in order and unshortened. A list entry without lists or objects inside is one row. */
function reviewLines(value: unknown, actionId = "", locale: Locale = "en"): string[] {
  if (!nested(value)) return String(value ?? "").split(/\r\n|[\r\n\u2028\u2029]/);
  if (!Array.isArray(value)) return Object.entries(value).flatMap(([key, entry]) => {
    const field = words(key);
    const line = routingLine(actionId, field, entry, locale);
    if (line) return [line.replace(/\s+/g, " ")];
    const wrapper = /^(?:event|message|body|request body|resource|params)$/.test(field);
    return labelled(field + ":", reviewLines(entry, wrapper ? actionId : "", locale));
  });
  return value.flatMap((entry, i) => {
    const row = nested(entry) && !Object.values(entry).some(nested) && Object.entries(entry)
      .map(([key, cell]) => (Array.isArray(entry) ? "" : words(key) + ": ") + (cell === null || cell === "" ? "—" : cell)).join(" | ");
    return labelled(`${i + 1}.`, reviewLines(row || entry));
  });
}

/** Everything a pending single or batch call, or a Slack post, will send, from its own input. */
export function reviewText(call: unknown) {
  const { input, items, text, actionId, language } = (nested(call) ? call : {}) as {
    input?: unknown; items?: unknown; text?: unknown; actionId?: string; language?: Locale;
  };
  if (!Array.isArray(items)) return nested(input) ? reviewLines(attachmentReview(input as Record<string, unknown>), actionId, language).join("\n") : typeof text === "string" ? text : "";
  return items.flatMap((item, i) => labelled(`${i + 1}.`, reviewLines(attachmentReview((item as Item).input), (item as Item).actionId, language))).join("\n");
}

/** Never offer "View all" when Slack cannot show all of it. */
function requireFullReview(prompt: string, call: unknown, failure: string) {
  const part = shownPart(prompt);
  if (part && !reviewModal(reviewText(call), part.locale)) throw new ReviewTooLong(failure);
  return prompt;
}

function fromAccount(account: string | undefined, mode: "mail" | "channel" | "account", locale: Locale) {
  if (!account) return "";
  if (locale === "zh") return mode === "mail" ? `用 ${account} 邮箱` : `用 ${account} 账号`;
  if (locale === "pt-BR") return mode === "mail" ? ` pela caixa de e-mail ${account}` : ` usando a conta ${account}`;
  if (locale === "de") {
    if (mode === "mail") return ` über das Postfach ${account}`;
    if (mode === "channel") return ` über das Konto ${account}`;
    return ` mit dem Konto ${account}`;
  }
  return mode === "mail" ? ` from the ${account} mailbox` : ` using the ${account} account`;
}

function insertBeforeGermanVerb(phrase: string, middle: string) {
  if (!middle) return phrase;
  const split = phrase.lastIndexOf(" ");
  return split === -1 ? phrase + middle : phrase.slice(0, split) + middle + phrase.slice(split);
}

function withAccount(action: string, account: string, locale: Locale) {
  if (locale === "zh") return account + action + "？";
  if (locale === "de") return insertBeforeGermanVerb(action, account) + "?";
  return action + account + "?";
}

const limits: Record<string, number> = { "waka-web": Infinity, "waka-telegram": 3900, "waka-teams": 3900, "waka-slack": 2800, "waka-whatsapp": 1024, "waka-imessage": 3000 };
// Try the complete message first. Shorten only body fields, measuring the rendered envelope and controls each time.
function fitPreview(limit: number, render: (excerpt: number) => { prompt: string; displayed: string }, failure: string, split?: () => string) {
  const full = render(Infinity);
  if (full.displayed.length <= limit) return full.prompt;
  let best: string | undefined;
  let low = 0, high = limit;
  while (low <= high) {
    const length = Math.floor((low + high) / 2);
    const candidate = render(length);
    if (candidate.displayed.length <= limit) {
      best = candidate.prompt;
      low = length + 1;
    } else high = length - 1;
  }
  if (!best && split) return split();
  if (!best) throw new ReviewTooLong(failure);
  return best;
}

/** The chat apps where a private chat gets a long review as messages of its own. Slack opens it from the card, and web chat has no limit. */
const splits = new Set(["waka-whatsapp", "waka-imessage", "waka-telegram", "waka-teams"]);
/** Fits every one of them. More than six messages are too many to check in a chat, so the review moves to web chat. */
const DETAILS_CHARS = 2000, MAX_DETAILS = 6;
/** An item on a card whose messages showed it in full. */
const SPLIT_ROW = 80;
const detailsCopy: Record<Locale, { heading: string; note: (messages: number, total: number, people: boolean) => string }> = {
  en: {
    heading: "For your approval",
    note: (messages, total, people) => `The ${messages === 1 ? "message above shows" : `${messages} messages above show`} everything: ${total} ${people ? "recipient" : "item"}${total === 1 ? "" : "s"}.`,
  },
  zh: { heading: "待你批准的内容", note: (messages, total, people) => `以上 ${messages} 条消息是全部内容，共 ${total} ${people ? "位收件人" : "项"}。` },
  "pt-BR": {
    heading: "Para sua aprovação",
    note: (messages, total, people) => `${messages === 1 ? "A mensagem acima mostra" : `As ${messages} mensagens acima mostram`} tudo: ${total} ${people ? "destinatário" : total === 1 ? "item" : "iten"}${total === 1 ? "" : "s"}.`,
  },
  de: {
    heading: "Zur Genehmigung",
    note: (messages, total, people) => `${messages === 1 ? "Die Nachricht oben zeigt" : `Die ${messages} Nachrichten oben zeigen`} alles: ${total} ${people ? "Empfänger" : total === 1 ? "Eintrag" : "Einträge"}.`,
  },
};

/** What one call sends, one field per line. Message text is indented, so none of its lines can pass for a person or a field. */
function detailLines(item: Item, locale: Locale) {
  const { people, subject, others, letter } = fields(item, locale, Infinity, false);
  return { people: people.map(row => row.label + row.text), named: people.map(row => (row.label || cardFields.to[locale] + ": ") + row.text), rest: [
    ...(subject ? [`${fieldNames.subject[locale]}: ${subject}`] : []), ...others,
    ...(letter ? [[`${cardFields.body[locale]}:`, ...letter.split("\n")].join("\n  ")] : []),
  ] };
}

/** `lines` go out as messages in this chat first. The card then says how many there were and what they add up to. */
function splitReview(lines: string[], total: number, people: boolean, locale: Locale, failure: string, card: (note: string) => string) {
  const { heading, note } = detailsCopy[locale];
  const text = lines.join("\n").replace(directionMarks, "").split("\n")
    .flatMap(line => chunkPlainText(line, DETAILS_CHARS / 2).map((part, i) => i ? "  " + part : part)).join("\n");
  // The number of an item never stays behind at the end of a message, away from what it numbers.
  const pages = chunkPlainText(text, DETAILS_CHARS - 4);
  for (let i = 1; i < pages.length; i++) {
    const number = /\n(\d+\.)$/.exec(pages[i - 1]!);
    if (number) [pages[i - 1], pages[i]] = [pages[i - 1]!.slice(0, number.index), number[1] + "\n" + pages[i]];
  }
  if (pages.length > MAX_DETAILS) throw new ReviewTooLong(failure);
  return withDetails(pages.map((page, i) => `${heading} (${i + 1}/${pages.length})\n${page}`), card(note(pages.length, total, people)));
}

function channelText(prompt: string, channel: string) {
  return channel === "waka-slack" ? prompt.replace(/[<>&]/g, "xxxxx") : prompt;
}

export const scopeNames = {
  personal: { en: "personal", zh: "个人", "pt-BR": "pessoal", de: "persönlich" },
  team: { en: "team", zh: "团队", "pt-BR": "equipe", de: "Team" },
};
/** Names whose account it is, so a teammate never approves an action on it as if it were their own. */
export const sharedByNames: Record<Locale, (name: string) => string> = {
  en: name => `shared by ${name}`, zh: name => `由 ${name} 共享`, "pt-BR": name => `compartilhada por ${name}`, de: name => `geteilt von ${name}`,
};

function channelNotice(service: string, sharedBy: string | null | undefined, locale: Locale, web: boolean) {
  const owner = sharedBy && cardText(sharedBy, "waka-slack");
  const account = owner ? sharedByNames[locale](owner) : null;
  return {
    en: `This uses ${account ? `the ${service} account ${account}` : `your own ${service} account`}. Everyone in this ${web ? "goal" : "channel"} can see the result.`,
    zh: `将使用${account ?? "你自己的"} ${service} 账号。${web ? "这个目标" : "频道"}里的所有人都能看到结果。`,
    "pt-BR": `Esta ação usa ${account ? `a conta do ${service} ${account}` : `sua própria conta do ${service}`}. Todos ${web ? "nesta meta" : "neste canal"} podem ver o resultado.`,
    de: `Setall verwendet ${account ? `das ${service}-Konto (${account})` : `dein eigenes ${service}-Konto`}. Alle in diesem ${web ? "Ziel" : "Kanal"} können das Ergebnis sehen.`,
  }[locale];
}

/**
 * `direct`: a private chat, which can get a review that does not fit the card as messages of its own.
 * `frame`: lines around the review of a step that a scheduled task asks about, and `tool`, the app and action it always names.
 */
export function singlePrompt(item: Item & { reason?: ReviewReason; account?: string; scope?: "personal" | "team"; sharedBy?: string | null; language?: Locale; canAlwaysApprove?: boolean; channelService?: string; direct?: boolean; frame?: { top: string; tool: string; bottom: string[] } }, channel = "waka-whatsapp", catalog?: CatalogAction) {
  const locale = item.language ?? "en";
  const kind = actionKind(item.actionId, catalog);
  item = { ...item, input: attachmentReview(item.input) };
  const reason = item.reason && reasonCopy[item.reason][locale];
  const web = channel === "waka-web";
  const slack = channel === "waka-slack";
  const accountMode = kind === "email" || kind === "draft" ? "mail" : ["forward", "reply", "message"].includes(kind) ? "channel" : "account";
  const access = item.sharedBy ? sharedByNames[locale](item.sharedBy) : item.scope && scopeNames[item.scope][locale];
  const label = item.channelService ? undefined : item.account && access ? `${item.account} (${access})` : item.account;
  const source = fromAccount(displayText(label ?? "", web), accountMode, locale);
  const failure = "The full approval details exceed this chat’s limit.";
  const verb = actions[kind][locale];
  const toolName = displayText(connectorToolName(catalog, typeof catalog?.actionId === "string" ? catalog.actionId : item.actionId), web);
  const tool = item.frame?.tool ?? ((item.canAlwaysApprove || kind === "read" || (item.channelService && kind === "change")) && toolName);
  function split() {
    const { people, named, rest } = detailLines(item, locale);
    // A long list can also be something else, such as messages to delete in one channel. Then every row counts.
    const guests = people.length > rest.length;
    const rows = (guests ? people : [...named, ...rest]).map((row, i) => `${i + 1}. ${row}`);
    return splitReview(guests ? [cardFields.to[locale] + ":", ...rows, ...rest] : rows, rows.length, guests, locale, failure,
      note => [withAccount(verb, source, locale), reason, tool, note, item.canAlwaysApprove && alwaysOffer[locale]].filter(Boolean).join("\n"));
  }
  const prompt = fitPreview(limits[channel] ?? 1024, excerpt => {
    const short = slack && excerpt !== Infinity ? shorten(item, kind, excerpt) : null;
    const { to, subject, body, extra } = fields(short ? { ...item, input: short.input } : item, locale, short ? Infinity : excerpt, web, channel === "waka-teams", true);
    const targeted = ["email", "draft", "message", "invite", "reply", "forward"].includes(kind) && to;
    const heading = locale === "de"
      ? insertBeforeGermanVerb(verb, source + (targeted ? ` an ${to}` : "")) + "?"
      : withAccount(!targeted ? verb : locale === "zh" ? "向 " + to + " " + verb : verb + (locale === "pt-BR" ? " para " : " to ") + to, source, locale);
    if (channel === "waka-teams") {
      const named = (name: keyof typeof cardFields, value?: string | false) => value && cardFields[name][locale] + ": " + value;
      const prompt = [
        item.frame?.top, locale === "zh" ? verb + "？" : verb + "?", reason, named("tool", item.frame?.tool ?? ((catalog || item.canAlwaysApprove) && toolName)),
        named(accountMode === "mail" ? "mail" : "account", displayText(label ?? "", web)), named("to", to),
        // Everything that decides who receives what comes before a message that may be long.
        ...extra, subject && fieldNames.subject[locale] + ": " + subject, named("body", body),
        item.canAlwaysApprove && alwaysOffer[locale], ...item.frame?.bottom ?? [],
      ].filter(Boolean).join("\n");
      return { prompt, displayed: prompt };
    }
    const bottom = item.frame?.bottom ?? [];
    // A quoted message must never become the offer line of a one-time approval, or claim that a complete card is shortened.
    const quoted = (text: string) => offeredAlwaysApprove(text) || (slack && shownPart(text)) ? `“${text}”` : text;
    const details = [item.frame?.top, heading, reason, item.channelService && channelNotice(item.channelService, item.sharedBy, locale, web), tool, !targeted && quoted(to), subject && fieldNames.subject[locale] + ": " + subject,
      ...(short ? [...extra, quoted(body), ...short.lines, ...bottom, shownPartLine(locale, short.rows)] : [quoted(body), ...extra, ...bottom])];
    if (item.canAlwaysApprove) details.push(alwaysOffer[locale]);
    const prompt = details.filter(Boolean).join(web ? "\n\n" : "\n");
    const copy = APPROVAL_COPY[locale];
    const displayed = channel === "waka-imessage"
      ? numberedApprovalText(prompt, [copy.approve, copy.deny], locale)
      : channelText(prompt, channel);
    return { prompt, displayed };
  }, failure, item.direct && splits.has(channel) ? split : undefined);
  return slack ? requireFullReview(prompt, item, failure) : prompt;
}

const fileLabels = {
  en: { create: "Create", overwrite: "Overwrite", delete: "Delete", branch: "Branch", default: "repository default", commit: "Commit message", hidden: "File contents hidden" },
  zh: { create: "新建", overwrite: "覆盖", delete: "删除", branch: "分支", default: "仓库默认分支", commit: "提交说明", hidden: "未显示文件内容" },
  "pt-BR": { create: "Criar", overwrite: "Sobrescrever", delete: "Excluir", branch: "Branch", default: "padrão do repositório", commit: "Mensagem do commit", hidden: "Conteúdo dos arquivos oculto" },
  de: { create: "Erstellen", overwrite: "Überschreiben", delete: "Löschen", branch: "Branch", default: "Standard des Repositorys", commit: "Commit-Nachricht", hidden: "Dateiinhalte ausgeblendet" },
};

// Only these catalog operations have the reviewed one-path, one-commit contract.
export function repositoryBatch({ service, items }: ConnectorBatch) {
  return service === "github" && items.every(({ actionId }) =>
    actionId === "github.create_or_update_file" || actionId === "github.delete_file");
}

function fileReview(items: ConnectorBatch["items"], locale: Locale, web: boolean) {
  const labels = fileLabels[locale];
  const { owner, repo } = items[0]!.input;
  const target = (value: unknown) => {
    if (typeof value !== "string" || !value || cardText(value, "") !== value) {
      throw new Error("Provide explicit repository, path and commit details without ambiguous whitespace or direction marks.");
    }
    return displayText(value, web);
  };
  const repository = target(owner) + "/" + target(repo);
  const changes = items.some(item => item.actionId === "github.delete_file");
  const count = items.length;
  const heading = {
    en: changes ? `Change ${count} files in ${repository}` : `Write ${count} files to ${repository}`,
    zh: changes ? `更改 ${repository} 中的 ${count} 个文件` : `向 ${repository} 写入 ${count} 个文件`,
    "pt-BR": `${changes ? "Alterar" : "Gravar"} ${count} arquivos em ${repository}`,
    de: `${count} Dateien in ${repository} ${changes ? "ändern" : "schreiben"}`,
  }[locale];
  const rows = items.map(({ actionId, input }) => {
    if (input.owner !== owner || input.repo !== repo) throw new Error("Review each repository in a separate batch.");
    const { path, message, branch, sha } = input;
    // Only omit known file payloads. Refuse new fields until the card can describe their effects.
    if (Object.entries(input).some(([key, value]) => typeof value !== "string" ||
      !["owner", "repo", "path", "branch", "message", "sha", "content", "contentBase64"].includes(key))) {
      throw new Error("Use only the documented repository file fields without headers or credentials.");
    }
    const operation = actionId === "github.delete_file" ? labels.delete : sha ? labels.overwrite : labels.create;
    const commit = typeof message === "string" && /[\r\n]/.test(message) ? JSON.stringify(message) : message;
    return { path: target(path), operation, branch: branch ? labels.branch + ": " + target(branch) : labels.default,
      message: labels.commit + ": " + target(commit) };
  });
  return { heading, rows, hidden: labels.hidden };
}

export function batchPrompt(input: ConnectorBatch & { channelService?: string; sharedBy?: string | null; direct?: boolean }, channel = "waka-whatsapp", catalog?: Map<string, CatalogAction>) {
  const locale = input.language ?? "en";
  input = { ...input, items: input.items.map(item => ({ ...item, input: attachmentReview(item.input) })) };
  const count = input.items.length;
  const kinds = input.items.map(item => actionKind(item.actionId, catalog?.get(item.actionId)));
  const emails = kinds.every(kind => kind === "email");
  const web = channel === "waka-web";
  const source = fromAccount(displayText(input.channelService ? "" : input.account ?? "", web), emails ? "mail" : "account", locale);
  const files = repositoryBatch(input) ? fileReview(input.items, locale, web) : null;
  const heading: Words = emails
    ? { en: `Send ${count} emails`, zh: `发送 ${count} 封邮件`, "pt-BR": `Enviar ${count} e-mails`, de: `${count} E-Mails senden` }
    : { en: `Proceed with these ${count} actions`, zh: `执行以下 ${count} 项操作`, "pt-BR": `Realizar estas ${count} ações`, de: `Diese ${count} Aktionen ausführen` };
  const numbered = channel === "waka-whatsapp" || channel === "waka-imessage" || channel === "waka-email";
  const slack = channel === "waka-slack";
  const failure = "The full target list exceeds this chat's approval card limit. A smaller list may fit.";
  const title = withAccount(files?.heading ?? heading[locale], source, locale);
  const notice = input.channelService && channelNotice(input.channelService, input.sharedBy, locale, web);
  const values: Record<string, unknown>[] = files?.rows ?? input.items.map(item => item.input);
  const messages = kinds.some(kind => ["email", "message", "draft", "reply", "forward", "comment", "publish"].includes(kind));
  // Never compare excerpts. Keep paths on the rows even when a file appears twice.
  const common = Object.fromEntries(Object.entries(values[0]!).filter(([key, value]) =>
    !messages && (!files || key !== "path") && values.every(row => JSON.stringify(row[key]) === JSON.stringify(value))));
  const individual = values.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !Object.hasOwn(common, key))));
  /** The numbers are those of the items on the card, where the person picks which ones go out. */
  function split() {
    const items = input.items.map((item, i) => ({ verb: emails ? [] : [actions[kinds[i]!][locale]], ...detailLines(item, locale) }));
    const lines = items.flatMap(({ verb, people, rest }, i) => labelled(`${i + 1}.`, [
      ...verb, ...(people.length ? labelled(cardFields.to[locale] + ":", people) : []), ...rest.flatMap(field => field.split("\n")),
    ]));
    const rows = items.map(({ verb, people, rest }) =>
      "• " + cut([...verb, cut(people.join(", "), SPLIT_ROW / 2), ...rest].filter(Boolean).join(" — ").replace(/\s+/g, " "), SPLIT_ROW));
    return splitReview(lines, count, false, locale, failure, note => [title, note, ...rows].join("\n"));
  }
  const prompt = fitPreview(channel === "waka-whatsapp" ? 4096 : limits[channel] ?? 1024, excerpt => {
    function details(data: Record<string, unknown>, actionId?: string) {
      if (files) return { parts: Object.values(data).filter(Boolean), message: "" };
      const { to, subject, body, extra, letter } = fields({ actionId: actionId ?? input.items[0]!.actionId, input: data }, locale, excerpt, web);
      // On web an item keeps the lines of a message written in paragraphs. The message comes after everything that
      // decides who gets it, so none of its lines can pass for a copy recipient or an attachment.
      const message = web && actionId && letter.includes("\n\n") ? letter.split("\n").map(line => ROW_BREAK + displayText(line, web)).join("") : "";
      return { parts: [to, subject, !message && body, ...extra].filter(Boolean), message };
    }
    const shared = [...details(common).parts, files?.hidden].filter(Boolean).join(" · ").replace(/^([-*•] )/, "· $1");
    const header = [title, notice, shared].filter(Boolean).join("\n");
    const rows = input.items.map((item, i) => {
      const { parts, message } = details(individual[i]!, item.actionId);
      if (!parts.length && !message && !shared) throw new Error("Each batch item needs a visible destination or content.");
      if (!emails && !files) parts.unshift(input.channelService && kinds[i] === "change"
        ? displayText(connectorToolName(catalog?.get(item.actionId), item.actionId), web)
        : actions[kinds[i]!][locale]);
      return (web ? "- " : "• ") + parts.join(" — ") + message;
    });
    const prompt = header + (web ? "\n\n" : "\n") + rows.join("\n") +
      (slack && !files && excerpt !== Infinity ? "\n" + shownPartLine(locale) : "");
    const displayed = numbered
      ? whatsappBatchText(header, rows.map(row => row.slice(2)), locale)
      : channelText(prompt, channel);
    return { prompt, displayed };
  }, failure, input.direct && !files && splits.has(channel) ? split : undefined);
  return slack ? requireFullReview(prompt, input, failure) : prompt;
}

export function permissionPrompt(
  input: { account: string; service: string; scope: "personal" | "team" },
  changes: { actionId: string; from: "off" | "ask" | "auto" | null; to: "off" | "ask" | "auto" | null }[],
  locale: Locale, channel: string, warning?: string,
) {
  const copy = {
    en: { heading: "Change tool permissions?", auto: "Auto", off: "Off", ask: "Ask", default: "Default" },
    zh: { heading: "修改工具权限？", auto: "自动", off: "关闭", ask: "询问", default: "默认" },
    "pt-BR": { heading: "Alterar permissões das ferramentas?", auto: "Automático", off: "Desativado", ask: "Perguntar", default: "Padrão" },
    de: { heading: "Tool-Berechtigungen ändern?", auto: "Automatisch", off: "Aus", ask: "Nachfragen", default: "Standard" },
  }[locale];
  const render = (value: string) => displayText(value, channel === "waka-web");
  const prompt = [
    copy.heading, `${render(input.service)} · ${render(input.account)} (${scopeNames[input.scope][locale]})`,
    ...changes.map(({ actionId, from, to }) => `${render(actionId)} · ${copy[from ?? "default"]} → ${copy[to ?? "default"]}`),
    ...(warning ? [warning] : []),
  ].join("\n");
  return reviewPrompt(prompt, channel);
}

/** Slack splits a review card into plain-text sections, so more fits than in one message. */
export const reviewLimit = (channel: string) => channel === "waka-slack" ? 24_000 : limits[channel] ?? 1024;

export function reviewPrompt(prompt: string, channel: string) {
  // Never ask for consent to a clipped list.
  if (prompt.length > reviewLimit(channel)) {
    throw new Error("Review fewer changes at once or use web chat for the complete list.");
  }
  return prompt;
}

export function renamePrompt(
  serviceName: string, changes: { from: string; to: string; scope: "personal" | "team" }[], locale: Locale, channel: string,
) {
  const render = (value: string) => displayText(value, channel === "waka-web");
  const name = render(serviceName), count = changes.length;
  const heading = {
    en: count === 1 ? `Rename ${name} account?` : `Rename ${count} ${name} accounts?`,
    zh: count === 1 ? `重命名 ${name} 账号？` : `重命名 ${count} 个 ${name} 账号？`,
    "pt-BR": count === 1 ? `Renomear a conta do ${name}?` : `Renomear ${count} contas do ${name}?`,
    de: count === 1 ? `${name}-Konto umbenennen?` : `${count} ${name}-Konten umbenennen?`,
  }[locale];
  return reviewPrompt([
    heading, ...changes.map(({ from, scope, to }) => `• ${render(from)} (${scopeNames[scope][locale]}) → ${render(to)}`),
  ].join("\n"), channel);
}

const sharingCopy = {
  en: { access: "Already shared with:", note: "They can use this account through Setall.", by: "Shared by", again: "To use it again, they have to share it with you again." },
  zh: { access: "已共享给：", note: "对方可以通过 Setall 使用这个账号。", by: "共享人：", again: "移除后要再用，需要对方重新共享给你。" },
  "pt-BR": { access: "Já compartilhada com:", note: "Essas pessoas poderão usar esta conta pela Setall.", by: "Compartilhada por", again: "Para usar de novo, a pessoa precisa compartilhar a conta com você outra vez." },
  de: { access: "Bereits geteilt mit:", note: "Diese Personen können das Konto über Setall nutzen.", by: "Geteilt von", again: "Um es wieder zu nutzen, muss es erneut mit Ihnen geteilt werden." },
} satisfies Record<Locale, Record<string, string>>;

export function sharePrompt(
  notice: string, serviceName: string, account: string, recipients: { name: string; email: string }[], existing: { name: string }[], locale: Locale, channel: string,
) {
  const render = (value: string) => cardText(value, channel);
  const copy = sharingCopy[locale];
  return reviewPrompt([
    SETTINGS_APPROVAL_HEADINGS[locale].share, `${render(serviceName)} · ${render(account)}`,
    ...recipients.map(({ name, email }) => `• ${render(name)} (${render(email)})`),
    ...(existing.length ? [`${copy.access} ${existing.map(({ name }) => render(name)).join(", ")}`] : []),
    copy.note, notice,
  ].join("\n"), channel);
}

export function leaveSharedPrompt(serviceName: string, account: string, owner: string, locale: Locale, channel: string) {
  const render = (value: string) => cardText(value, channel);
  const copy = sharingCopy[locale];
  return reviewPrompt([
    SETTINGS_APPROVAL_HEADINGS[locale].leave, `${render(serviceName)} · ${render(account)}`, `${copy.by} ${render(owner)}`, copy.again,
  ].join("\n"), channel);
}
