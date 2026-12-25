import type { ToolPolicyMode } from "@waka/db";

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

export function resolveConnectorToolPolicy(override: ToolPolicyMode | null, action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  return override ?? defaultConnectorToolPolicy(action, actionId, input);
}

export function words(value: unknown) {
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
  // A new link that opens a file or folder to others.
  /^creates? (?:(?:or|reuse|an?|one|the|new|public) )*shar(?:e|ed|ing) links?\b/,
  ...fiscalIssuance,
];

// Broad verb matching applies to writes. A destructive resource operation such as posts.delete is not a send.
const outgoingWriteVerb = /^(?:sends?|resends?|forwards?|repl(?:y|ies)|publish(?:es)?|broadcasts?|notif(?:y|ies)|dispatch(?:es)?|delivers?|tweets?|retweets?|reposts?|invites?|shares?|posts?)\b/;
// Some services mark replacing a file's content or a sheet's cells as an ordinary write, although the old content is lost.
const overwritesContent = /^overwrites? (?:(?:an?|the|existing) )*(?:cells?|(?:\w+ ){0,2}files?)\b/;
const postDraftOrTemplate = /^posts? (?:(?:create|save|update) )?(?:an? |the )?(?:new )?(?:(?:email|message|post|comment) )?(?:draft|template)s?$/;

export function eventHasInvitees(input: Record<string, unknown>) {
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

/** By default destructive catalog entries, and writes that overwrite a file or cells, need approval. For other writes,
 * match outgoing operations, including issuing a fiscal document, in catalog IDs, titles or the leading description. A
 * calendar write only becomes an invitation when it has recipients or requests notifications. Reads and ordinary
 * internal writes (including drafts) use the normal path. */
export function connectorNeedsApproval(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  return action.operationType === "destructive" || overwritesExistingContent(action) || outgoingConnectorAction(action, actionId, input);
}

export function overwritesExistingContent(action: Record<string, unknown>) {
  return action.operationType === "write" && overwritesContent.test(words(action.description));
}

export function issuesFiscalDocument(action: Record<string, unknown>, actionId: string) {
  return operationLabels(action, actionId).some(label => fiscalIssuance.some(pattern => pattern.test(label)));
}

export function changesEvent(action: Record<string, unknown>, actionId: string) {
  return operationLabels(action, actionId).some(label => eventLabel.test(label));
}

export function operationLabels(action: Record<string, unknown>, actionId: string) {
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

const eventLabel = /\b(?:calendar events?|events?|meetings?)\b/;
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
  return labels.some(label => eventLabel.test(label)) && eventHasInvitees(input);
}
