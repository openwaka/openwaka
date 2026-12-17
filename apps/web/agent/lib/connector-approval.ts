function words(value: unknown) {
  return typeof value === "string"
    ? value.normalize("NFD").replace(/\p{M}/gu, "").replace(/([a-z0-9])([A-Z])/g, "$1 $2").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()
    : "";
}

// Check catalog operations, never free-form arguments (an email might discuss a refund).
export function isMoneyMovingConnectorAction(input: { service: string; action: string; description?: string }) {
  const service = words(input.service);
  const financial = /\b(stripe|pay ?pal|square|wise|adyen|bank|banking|pix|ach|wallet|crypto|coinbase|binance|blockchain|ethereum|solana|bitcoin|uniswap|revolut|mercado ?pago)\b/.test(service);
  const operation = words(input.action.replace(/([A-Z])([A-Z][a-z])/g, "$1 $2"));
  const label = operation.startsWith(service + " ") ? operation.slice(service.length + 1) : operation;
  const movesMoney = (text: string) => {
    // Catalog IDs can put the lookup verb on either side of the resource (listCharges, charges.retrieve).
    if (!text || /^(?:gets?|lists?|reads?|retrieves?|finds?|fetch(?:es)?|search(?:es)?|checks?|views?|shows?|describes?|query|queries|previews?|estimates?|reports?|exports?|returns?|consultar|listar)\b/.test(text) ||
        /\b(?:list|get|retrieve|read|search|find|fetch|status|history|balance|reports?|quote|estimate|preview)$/.test(text)) return false;
    if (/^(?:charges?|refunds?|payouts?|pay|pays|withdraws?|withdrawal|disburse|disburses|remit|reimburse|debits?|cobrar|pagar|reembolsar|estornar)\b/.test(text)) return true;
    if (/\b(?:payments?|payment ?intents?|charges?|refunds?|payouts?|withdrawals?|disbursements?|money|funds?|remittances?|pix|ach|wire|direct debit|bank transfers?|card payments?|crypto|cryptocurrency|bitcoin|btc|eth|usdc|usdt)\b/.test(text) &&
        /\b(?:creates?|makes?|sends?|issues?|initiates?|executes?|process(?:es)?|submits?|authorizes?|confirms?|captures?|completes?|reverses?|approves?|schedules?|transfers?|moves?|swaps?|buys?|sells?|enviar|criar|transferir|fazer)\b/.test(text)) return true;
    if (/\b(?:issue|issues|issuing|create|creates)\b.*\b(?:virtual |physical |credit |debit |issuing )?cards?\b/.test(text) &&
        (financial || /\b(?:issue|issues|issuing|credit|debit|virtual|physical)\b/.test(text))) return true;
    if (/\b(?:(?:card|invoice|payment|order|authorization)s? (?:pay|charge|capture|refund)|cards? issue)\b/.test(text)) return true;
    if (/^(?:(?:create|initiate|execute|send|schedule|make) )?(?:a |an )?(?:transfer|swap)$/.test(text)) return true;
    if (/^(?:transfer|send|swap) (?:a |the |exact )?(?:tokens?|coins?|assets?|crypto|ether)\b/.test(text)) return true;
    if (/\b(?:bank|wire|ach|pix|swift|crypto|token) transfers?\b/.test(text) || /^transfer between accounts\b/.test(text)) return true;
    if (financial && /^(?:send|sign and send|broadcast) (?:a )?(?:raw )?transaction\b/.test(text)) return true;
    return financial && (/\b(?:transfers?|swaps?|capture|deposits?|withdraw|buy|sell|trade)\b/.test(text) ||
      /^(?:send|pay|execute|transferir|enviar|create order|place order)$/.test(text));
  };
  return movesMoney(label) || movesMoney(words(input.description?.split(/[.!?]/, 1)[0]));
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

/** Destructive catalog entries always need approval. For writes, match outgoing operations, including issuing a
 * fiscal document, in catalog IDs, titles or the leading description. A calendar write only becomes an invitation
 * when it has recipients or requests notifications. Reads and ordinary internal writes (including drafts) use the
 * normal path. */
export function connectorNeedsApproval(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  return action.operationType === "destructive" || outgoingConnectorAction(action, actionId, input);
}

export function outgoingConnectorAction(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  if (action.operationType !== "write" && action.operationType !== "destructive") return false;
  const labels = [words(action.name), words(action.displayName), words(action.description)];
  const servicePrefix = words(action.service) + " ";
  for (const id of new Set([actionId, action.actionId])) {
    if (typeof id !== "string") continue;
    const path = id.split(/[.:/]/);
    if (words(path[0]) === words(action.service)) path.shift();
    const operation = words(path.join(" "));
    labels.push(operation.startsWith(servicePrefix) ? operation.slice(servicePrefix.length) : operation, words(path.at(-1)));
  }
  if (action.operationType === "write" && labels.some(label => outgoingWriteVerb.test(label) && !postDraftOrTemplate.test(label))) return true;
  if (labels.some(label => outgoing.some(pattern => pattern.test(label)))) return true;
  return labels.some(label => /\b(?:calendar events?|events?|meetings?)\b/.test(label)) && eventHasInvitees(input);
}
