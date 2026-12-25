import type { ApprovalMode } from "../../lib/approval-mode";

export function connectorToolName(action: Record<string, unknown> | undefined, actionId: string) {
  for (const label of [action?.displayName, action?.name]) {
    if (typeof label === "string" && label.trim() && label !== actionId) return label.trim();
  }
  const title = actionId.split(".").at(-1)!.replace(/[_-]+/g, " ");
  return title.charAt(0).toUpperCase() + title.slice(1);
}

export function defaultConnectorToolPolicy(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  return connectorNeedsApproval(action, actionId, input) ? "ask" : "auto";
}

/** What an action without its own setting does under the team's approval mode. `attended`: a person is there to answer.
 * Autonomous only frees ordinary messages from that person's chats. It never adds to what a run without a person may do. */
export function teamConnectorToolPolicy(mode: ApprovalMode, attended: boolean, action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  const standard = defaultConnectorToolPolicy(action, actionId, input);
  if (action.operationType !== "write" || mode === "standard") return standard;
  if (mode === "autonomous") return standard === "ask" && attended && ordinaryMessage(action, actionId, input) ? "auto" : standard;
  return mode === "strict" && standard === "auto" && savesMessageDraft(action, actionId) ? "auto" : "ask";
}

function words(value: unknown) {
  return typeof value === "string"
    ? value.normalize("NFD").replace(/\p{M}/gu, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
    : "";
}

// An issued fiscal document, such as a Brazilian NF-e, NFS-e, NFC-e or CT-e, is legally binding and reaches the tax authority.
const fiscalDocument = String.raw`(?:(?:nf[cs]?|ct|mdf) ?es?|notas?(?: fisca(?:l|is))?|(?:documentos?|cupo(?:m|ns)) fisca(?:l|is)|conhecimentos? de transporte|(?:fiscal|tax|electronic|e|service) (?:documents?|invoices?|receipts?))`;
const issueVerb = String.raw`(?:issues?|emit(?:s|ir|e|a|em)?|emissao)`;
const transmitVerb = String.raw`(?:transmit(?:s|ir|e|a|em)?|transmissao|submits?|sends?|envi(?:ar|a|e|o)|authori[sz]es?|autoriz(?:ar|a|e|acao))`;
const fiscalIssuance = [
  new RegExp(String.raw`^(?:\w+ (?:and|e) )?(?:${issueVerb}|${transmitVerb}) (?:(?:an?|the|um|uma|o|os|as|de|da|do|das|dos|new|nova|novo) ){0,2}${fiscalDocument}\b`),
  new RegExp(String.raw`^${issueVerb} (?:an? |the |uma? |o |os |as |de |da )?(?:\w+ )?(?:invoices?|faturas?)\b`),
  new RegExp(String.raw`^${fiscalDocument} (?:${issueVerb}|${transmitVerb})$`),
  new RegExp(String.raw`^${transmitVerb} (?:\w+ ){0,6}sefaz\b`),
  /^fatur(?:ar|a|e) (?:(?:o|os|um) )?pedidos?\b/,
];

// Match the operation, never a mention of a possible future send in a draft's description.
const outgoing = [
  /^(?:sends?|resends?|forwards?|schedules?) (?:an? |the )?(?:(?:direct|channel|chat|text|email|scheduled) )?(?:e ?mails?|mails?|messages?|drafts?|sms|invitations?|invites?|notifications?|quotes?|invoices?)\b/,
  /^(?:reply|replies|reply all|forward|send|publish|share|invite|tweet|retweet|repost)$/,
  /^(?:reply|replies|forwards?) (?:to |all\b|an? |the |emails?\b|messages?\b|threads?\b)/,
  /^(?:publishes|publish|shares?|invites?|retweets?|reposts?|tweets?)\b/,
  /^(?:posts?|creates?|adds?|submits?|schedules?) (?:an? |the )?(?:new )?(?:(?:issue|pull request|review|channel|direct|chat|thread|social media|blog|payment) )?(?:messages?|posts?|comments?|tweets?|repl(?:y|ies)|invitations?|invites?)\b(?! (?:draft|template)s?\b)/,
  /^(?:adds? (?:an? |the )?(?:attendee|guest|collaborator|invitee)s?\b|adds? (?:a )?(?:user|member)s? to (?:a |the )?(?:channel|group|team)\b)/,
  /^(?:posts? ephemeral|requests? (?:a )?payment|(?:creates?|sends?) (?:a )?payment request|(?:grants?|gives?) (?:\w+ )?access)\b/,
  /^(?:emails?|messages?|mail|drafts?|posts?|comments?|tweets?|permissions?|invitations?) (?:send|reply|forward|post|publish|share|invite)$/,
  /^(?:posts?|comments?|tweets?|invitations?|permissions?) (?:create|insert)$/,
  ...fiscalIssuance,
];

// Broad verb matching applies to writes. A destructive resource operation such as posts.delete is not a send.
const outgoingWriteVerb = /^(?:sends?|resends?|forwards?|repl(?:y|ies)|publish(?:es)?|broadcasts?|notif(?:y|ies)|dispatch(?:es)?|delivers?|tweets?|retweets?|reposts?|invites?|shares?|posts?)\b/;
const postDraftOrTemplate = /^posts? (?:(?:create|save|update) )?(?:an? |the )?(?:new )?(?:(?:email|message|post|comment) )?(?:draft|template)s?$/;

function eventHasInvitees(input: Record<string, unknown>) {
  // Set iteration also visits newly added containers, once per object even for cyclic inputs.
  const pending = new Set<object>([input]);
  for (const fields of pending) {
    for (const [key, value] of Object.entries(fields)) {
      const field = words(key);
      if (/\b(?:send (?:updates?|notifications?)|notify)\b/.test(field)) {
        const mode = words(value);
        if (value === true || ["true", "all", "external only", "external"].includes(mode)) return true;
        if (mode === "false" || mode === "none") continue;
      }
      if (/\b(?:attendee|invitee|guest|participant)s?\b/.test(field) && typeof value !== "boolean") {
        const recipients = Array.isArray(value)
          ? value.length
          : typeof value === "string"
            ? value.trim()
            : value && typeof value === "object"
              ? Object.keys(value).length
              : value;
        if (recipients) return true;
      }
      if (value !== null && typeof value === "object") pending.add(value);
    }
  }
  return false;
}

/** By default destructive catalog entries need approval. For writes, match outgoing operations, including issuing a
 * fiscal document, in catalog IDs, titles or the leading description. A calendar write only becomes an invitation
 * when it has recipients or requests notifications. Reads and ordinary internal writes (including drafts) use the
 * normal path. */
export function connectorNeedsApproval(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  return action.operationType === "destructive" || outgoingConnectorAction(action, actionId, input);
}

function operationLabels(action: Record<string, unknown>, actionId: string) {
  const labels = [words(action.name), words(action.displayName), words(action.description)];
  const servicePrefix = words(action.service) + " ";
  for (const id of new Set([actionId, action.actionId])) {
    if (typeof id !== "string") continue;
    const path = id.split(/[.:/]/);
    if (words(path[0]) === words(action.service)) path.shift();
    else if (path.length > 1) {
      const unprefixed = words(path.slice(1).join(" "));
      if (sendDraft.test(unprefixed)) labels.push(unprefixed);
    }
    const operation = words(path.join(" "));
    labels.push(operation.startsWith(servicePrefix) ? operation.slice(servicePrefix.length) : operation, words(path.at(-1)));
  }
  return labels;
}

const sendDraft = /^(?:sends? (?:(?:an?|the|saved|email) )*drafts?\b|(?:users )?drafts? send$)/;

export function sendsDraft(action: Record<string, unknown>, actionId: string) {
  return operationLabels(action, actionId).some(label => sendDraft.test(label));
}

export function outgoingConnectorAction(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  if (action.operationType !== "write" && action.operationType !== "destructive") return false;
  const labels = operationLabels(action, actionId);
  if (labels.some(label => sendDraft.test(label))) return true;
  if (action.operationType === "write" && labels.some(label => outgoingWriteVerb.test(label) && !postDraftOrTemplate.test(label))) return true;
  if (labels.some(label => outgoing.some(pattern => pattern.test(label)))) return true;
  return labels.some(label => /\b(?:calendar events?|events?|meetings?)\b/.test(label)) && eventHasInvitees(input);
}

const article = "(?:(?:an?|the|new) )*";
const messageDraft = new RegExp(`^(?:(?:creates?|saves?|updates?|edits?) ${article}(?:(?:e ?mail|message|mail|reply) )?drafts?|(?:users )?drafts? (?:create|save|update))$`);

function savesMessageDraft(action: Record<string, unknown>, actionId: string) {
  return operationLabels(action, actionId).some(label => messageDraft.test(label));
}

// Autonomous frees only what these patterns recognize. Everything else that asks today keeps asking.
const chatKind = "(?:(?:direct|private|channel|chat|text|thread|email|draft|gmail|outlook|slack|teams|whatsapp|telegram) )*";
const chatTarget = "(?: (?:to|in|on|via) (?:an? |the )?(?:user|person|contact|channel|chat|conversation|thread|dm|email))?";
const ordinarySend = new RegExp(`^(?:(?:sends?|forwards?|posts?|adds?|creates?) ${article}${chatKind}(?:e ?mails?|mails?|messages?|sms|mms|dms?|drafts?|repl(?:y|ies))${chatTarget}`
  + `|(?:repl(?:y|ies)|forwards?) (?:to )?${article}${chatKind}(?:e ?mails?|mails?|messages?|threads?|chats?)`
  + "|(?:users )?(?:e ?mails?|mails?|messages?|drafts?) (?:send|reply|forward|post))$");
const commentSubject = "(?:issue|pull request|pr|review|task|card|page|file|document|doc|ticket|work item)";
const ordinaryComment = new RegExp(`^(?:(?:creates?|adds?|posts?) ${article}(?:${commentSubject} )?(?:comments?|repl(?:y|ies))(?: (?:to|on) (?:an? |the )?${commentSubject})?|(?:${commentSubject}s? )?(?:comments?|repl(?:y|ies)) (?:create|add|insert))$`);
const eventChange = /^(?:(?:quick )?(?:creates?|adds?|inserts?|updates?|patch(?:es)?|edits?|schedules?|reschedules?|moves?) (?:(?:an?|the|new|online|calendar|google|outlook) )*(?:events?|meetings?)|(?:calendar )?(?:events?|meetings?) (?:create|insert|update|patch))$/;
/** A comment elsewhere can be public, such as one under a blog post or video. */
const workTools = /^(?:github|gitlab|bitbucket|linear|jira|confluence|asana|trello|notion|clickup|monday|figma|airtable|basecamp|todoist|google ?(?:docs?|drive|sheets?|slides?))\b/;
const publicServices = /^(?:x|twitter|linkedin|facebook|instagram|threads|reddit|tiktok|youtube|pinterest|mastodon|bluesky|tumblr|medium|wordpress|substack|ghost|hacker ?news|product ?hunt|weibo|xiaohongshu|bilibili|buffer|hootsuite|quora|discourse)\b/;
// Money, legal documents, mass sending and publishing, wherever the catalog mentions them.
const alwaysReviewed = /\b(?:pay(?:s|ments?|outs?)?|invoices?|faturas?|quotes?|refunds?|purchases?|charges?|billing|money|fiscal|tax|contracts?|signatures?|publish(?:es|ing)?|publicly|broadcasts?|campaigns?|newsletters?|marketing|bulk|mass|batch(?:es)?|subscribers?|audiences?|mailing lists?|social media)\b/;
// Broad words count in the ID and titles only. In a description they are usually about something else.
const wideReach = /\b(?:all|every(?:one|body)|lists?|segments?|multiple|many|multi|public|share|sharing|access|permissions?|invit(?:e|es|ation|ations))\b/;
const mentionsEveryone = /<!(?:channel|here|everyone)\b|(?:^|\s)@(?:channel|here|everyone|all)\b/i;
/** From this many recipients or list entries on, sending counts as bulk. */
const BULK_RECIPIENTS = 10;

/** One email, chat message, work comment or invitation to a few people, with nothing that commits money, publishes or reaches a crowd. */
function ordinaryMessage(action: Record<string, unknown>, actionId: string, input: Record<string, unknown>) {
  const service = words(action.service) || words(actionId.split(".")[0]);
  if (publicServices.test(service)) return false;
  const labels = operationLabels(action, actionId), titles = operationLabels({ ...action, description: "" }, actionId);
  if (labels.some(label => alwaysReviewed.test(label) || fiscalIssuance.some(pattern => pattern.test(label)))) return false;
  if (titles.some(title => wideReach.test(title))) return false;
  const known = titles.some(title => ordinarySend.test(title)
    || (workTools.test(service) && ordinaryComment.test(title))
    || (eventChange.test(title) && eventHasInvitees(input)));
  return known && !reachesCrowd(input);
}

function reachesCrowd(input: Record<string, unknown>) {
  let recipients = 0;
  // Each container maps to whether a list above it already counted its people.
  const pending = new Map<object, boolean>([[input, false]]);
  for (const [fields, counted] of pending) {
    if (Array.isArray(fields) && fields.length >= BULK_RECIPIENTS) return true;
    for (const [key, value] of Object.entries(fields)) {
      if (typeof value === "string" && mentionsEveryone.test(value)) return true;
      const field = words(key);
      const people = !counted && /\b(?:to|cc|bcc|recipients?|attendees?|invitees?|guests?|participants?|emails?|phones?|users?|channels?|chats?)\b/.test(field);
      if (people && Array.isArray(value)) recipients += value.length;
      else if (people && typeof value === "string" && !/\b(?:body|text|html|subject|content|message)\b/.test(field)) {
        recipients += value.split(/[,;\n]/).filter(part => part.trim()).length;
      }
      if (value !== null && typeof value === "object" && !pending.has(value)) pending.set(value, counted || (people && Array.isArray(value)));
    }
  }
  return recipients >= BULK_RECIPIENTS;
}
