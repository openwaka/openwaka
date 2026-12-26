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
 * For Autonomous this identifies fallback candidates. Execution must also verify the recipients. */
export function teamConnectorToolPolicy(mode: ApprovalMode, attended: boolean, action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  const standard = defaultConnectorToolPolicy(action, actionId, input);
  if (action.operationType !== "write" || mode === "standard") return standard;
  if (mode === "autonomous") return standard === "ask" && attended && ordinaryMessage(action, actionId, input) ? "auto" : standard;
  return mode === "strict" && standard === "auto" && savesMessageDraft(action, actionId) ? "auto" : "ask";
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

const publicPosts = [
  // A public post by its kind, such as "create text post". A poll or thread in a chat app is not one of these.
  /^(?:creates?|adds?|submits?|schedules?) (?:an? |the )?(?:new )?(?:(?:text|article|link|image|photo|video|media|carousel|organic|company|page|feed|social) ){1,3}posts?\b(?! (?:draft|template)s?\b)/,
  /^uploads? (?:an? |the )?(?:you ?tube|tik ?tok) (?:videos?|shorts?)\b/,
];
const sharedLinks = [
  // A new link that opens a file, folder, record or report to others. "Import a file from a share link" is not one.
  /^(?:creates?|generates?) (?:(?!(?:from|by|with|using|via|for|in|on|to) )\w+ ){0,4}shar(?:e|ed|ing) links?\b/,
  // Changing who can open one that is already shared.
  /^(?:modif(?:y|ies)|updates?|changes?|edits?) (?:(?:an?|the|existing) )*(?:shar(?:e|ed|ing) links?|(?:drive|file|folder|document) permissions?)\b/,
  /^(?:grants? (?:an? )?collaborator permissions?|creates? or updates? shared access)\b/,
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
  ...publicPosts, ...sharedLinks,
  ...fiscalIssuance,
];

// Broad verb matching applies to writes. A destructive resource operation such as posts.delete is not a send.
const outgoingWriteVerb = /^(?:sends?|resends?|forwards?|repl(?:y|ies)|publish(?:es)?|broadcasts?|notif(?:y|ies)|dispatch(?:es)?|delivers?|tweets?|retweets?|reposts?|invites?|shares?|posts?)\b/;
// Some services mark replacing a file's content or a sheet's cells as an ordinary write, although the old content is lost.
const overwritesContent = /^overwrites? (?:(?:an?|the|existing) )*(?:cells?|(?:\w+ ){0,2}files?)\b/;
// Money that moves. "Create payment" is usually a record in an accounting tool, and a purchase order or a sales receipt is a document.
const movesMoney = [
  /^refunds? (?!(?:policy|policies|reasons?|receipts?|status)\b)/,
  /^(?:creates?|issues?|process(?:es)?|submits?|makes?|requests?|executes?|initiates?) (?:an? |the )?(?:new )?(?:(?:full|partial|order|payment|charge|sale|transaction) )*(?:refunds?|payouts?)$/,
  /^captures? (?:an? |the )?(?:(?:paypal|payment|authorized) )*(?:orders?|payments?|authorizations?|charges?|payment intents?)$/,
  /^(?:purchases?|buys?) (?!(?:orders?|receipts?|returns?|requests?|requisitions?|invoices?)\b)/,
];
// Catalog actions that commit money, publish or start mass sending, although their names do not say so. A pattern
// wide enough for these would also stop ordinary records, such as a sales order.
const asksById = new Set([
  "aisa.create_ad", "aisa.create_ads_ad_set", "aisa.create_ads_campaign", "aisa.update_ads_campaign", "aisa.update_social_post",
  "apollo.activate_sequence",
  "apple_ads.create_budget_order",
  "ayrshare.retry_post",
  "bilibili.submit_article", "bilibili.upload_video",
  "didi.taxi_create_order",
  "gift_up.top_up_gift_card",
  // The two that create an order can also confirm it at once.
  "happy_scribe.confirm_order", "happy_scribe.create_transcription_order", "happy_scribe.create_translation_order",
  "kuaidi100.create_order",
  "planly.create_schedules",
  "postonce.retry_post_target",
  "publora.update_post",
  "sf_express.coldchain_create_order", "sf_express.create_order", "sf_express.freight_city_confirm_order",
  "sf_express.freight_create_install_order", "sf_express.freight_create_ltl_order", "sf_express.freight_create_recovery_order",
  "sf_express.freight_create_tl_order", "sf_express.freight_crossborder_place_order",
  "sf_express.freight_forward_apply_monthly_payment", "sf_express.freight_forward_place_return_order",
  "skyfire.create_token",
  "tinyfish.top_up_wallet",
  "tremendous.create_order",
  "weixin_store.accept_aftersale",
]);
const postDraftOrTemplate = /^posts? (?:(?:create|save|update) )?(?:an? |the )?(?:new )?(?:(?:email|message|post|comment) )?(?:draft|template)s?$/;

function eventHasInvitees(input: Record<string, unknown>) {
  const { named, notified } = eventGuests(input);
  return named || notified;
}

/** Whether an event input names guests, and whether it asks to notify them. */
function eventGuests(input: Record<string, unknown>) {
  let named = false, notified = false;
  // Set iteration also visits newly added containers, once per object even for cyclic inputs.
  const pending = new Set<object>([input]);
  for (const fields of pending) {
    for (const [key, value] of Object.entries(fields)) {
      const field = words(key);
      if (/\b(?:send (?:updates?|notifications?)|notify)\b/.test(field)) {
        const mode = words(value);
        if (value === true || ["true", "all", "external only", "external"].includes(mode)) {
          notified = true;
          continue;
        }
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
        if (recipients) named = true;
      }
      if (value !== null && typeof value === "object") pending.add(value);
    }
  }
  return { named, notified };
}

function moneyAction(action: Record<string, unknown>, actionId: string) {
  return operationLabels({ ...action, description: "" }, actionId).some(label => movesMoney.some(pattern => pattern.test(label)));
}

function protectedTransaction(action: Record<string, unknown>, actionId: string) {
  return [actionId, action.actionId].some(id => asksById.has(String(id))) || moneyAction(action, actionId);
}

/** Only give a specific reason when the existing policy identifies the effect. */
export function protectedEffect(action: Record<string, unknown>, id: string) {
  if (moneyAction(action, id)) return "money";
  const labels = operationLabels(action, id);
  if (labels.some(label => publicPosts.some(pattern => pattern.test(label)))) return "publish";
  if (labels.some(label => sharedLinks.some(pattern => pattern.test(label)))) return "share";
}

/** By default destructive catalog entries, and writes that overwrite a file or cells, need approval. For other writes,
 * match outgoing operations, including issuing a fiscal document, in catalog IDs, titles or the leading description. A
 * calendar write only becomes an invitation when it has recipients or requests notifications. Reads and ordinary
 * internal writes (including drafts) use the normal path. */
export function connectorNeedsApproval(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  return action.operationType === "destructive" ||
    action.operationType === "write" && protectedTransaction(action, actionId) ||
    action.operationType === "write" && overwritesContent.test(words(action.description)) ||
    outgoingConnectorAction(action, actionId, input);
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

// Without a decision, only recognized ordinary messages in an attended chat qualify.
const chatKind = "(?:(?:direct|private|channel|chat|text|thread|email|gmail|outlook|slack|teams|whatsapp|telegram) )*";
const chatTarget = "(?: (?:to|in|on|via) (?:an? |the )?(?:user|person|contact|channel|chat|conversation|thread|dm|email))?";
const ordinarySend = new RegExp(`^(?:(?:sends?|forwards?|posts?|adds?|creates?) ${article}${chatKind}(?:e ?mails?|mails?|messages?|sms|mms|dms?|repl(?:y|ies))${chatTarget}`
  + `|(?:repl(?:y|ies)|forwards?) (?:to )?${article}${chatKind}(?:e ?mails?|mails?|messages?|threads?|chats?)`
  + "|(?:users )?(?:e ?mails?|mails?|messages?) (?:send|reply|forward|post))$");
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
/** The one recipient these take can be a group, a set of devices or a shared screen, and the input does not say which. */
const unseenAudience = /^(?:pushover|pushsafer|intuiface|vestaboard)$/;
/** A group here is a chat channel, and the only place a message can go. */
const groupIsChannel = /^roam\b/;
/** From this many recipients or list entries on, sending counts as bulk. */
export const BULK_RECIPIENTS = 10;

/** Boundaries shared by the ordinary-message fallback and Autonomous decisions. */
function protectedAudienceOrAction(action: Record<string, unknown>, actionId: string, input: Record<string, unknown>) {
  const service = words(action.service) || words(actionId.split(".")[0]);
  if (publicServices.test(service) || unseenAudience.test(service) || sendsDraft(action, actionId)) return true;
  const labels = operationLabels(action, actionId), titles = operationLabels({ ...action, description: "" }, actionId);
  if (labels.some(label => alwaysReviewed.test(label) || fiscalIssuance.some(pattern => pattern.test(label)))) return true;
  if (titles.some(title => wideReach.test(title))) return true;
  if (titles.some(title => eventChange.test(title))) {
    const { named, notified } = eventGuests(input);
    if (!named && notified) return true;
  }
  return reachesCrowd(input, service);
}

// The fallback already excludes these operations because they are not ordinary messages.
const changesAccessOrPublishes = [
  ...publicPosts, ...sharedLinks,
  /^(?:shares?|grants?|invites?|tweets?|retweets?|reposts?)\b|\b(?:shared links?|collaborators?|permissions?)\b/,
  /^adds? (?:a )?(?:user|member)s? to (?:a |the )?(?:channel|group|team)\b/,
  /^(?:creates?|posts?|schedules?|submits?|adds?) (?:an? |the )?(?:new )?(?:blog )?(?:posts?|tweets?)\b|^(?:posts?|tweets?) (?:create|insert)$/,
  /\b(?:send|sends|message|messages) (?:to )?(?:a |the )?(?:contact )?groups?\b/,
];

export function needsHumanReview(action: Record<string, unknown>, actionId: string, input: Record<string, unknown> = {}) {
  if (action.operationType !== "write" && action.operationType !== "destructive") return true;
  return protectedTransaction(action, actionId) || protectedAudienceOrAction(action, actionId, input) ||
    operationLabels(action, actionId).some(label => changesAccessOrPublishes.some(pattern => pattern.test(label)));
}

/** A work comment can be visible to others without addressing anyone. */
export function deliveryKind(action: Record<string, unknown>, id: string, input: Record<string, unknown>) {
  const labels = operationLabels(action, id);
  // The catalog may call a comment a note or story. For custom tools only the name is available.
  if (workTools.test(words(action.service)) && labels.some(label => ordinaryComment.test(label) ||
      /^(?:creates?|adds?|posts?|reply|replies) .*\bcomments?\b/.test(label))) return "comment";
  if (action.service === "mcp" && ordinaryComment.test(words(id))) return "comment";
  if (!outgoingConnectorAction(action, id, input)) return "none";
  return labels.some(label => /\brepl(?:y|ies)\b/.test(label)) ? "reply" : "message";
}

/** After the protection and recipient checks, only a send can run without an answer. */
export function recognizedSend(action: Record<string, unknown>, actionId: string) {
  return action.operationType === "write" && operationLabels({ ...action, description: "" }, actionId).some(title => ordinarySend.test(title));
}

function ordinaryMessage(action: Record<string, unknown>, actionId: string, input: Record<string, unknown>) {
  if (protectedAudienceOrAction(action, actionId, input)) return false;
  const service = words(action.service) || words(actionId.split(".")[0]);
  const titles = operationLabels({ ...action, description: "" }, actionId);
  return (titles.some(title => eventChange.test(title)) && eventGuests(input).named) ||
    titles.some(title => ordinarySend.test(title) || (workTools.test(service) && ordinaryComment.test(title)));
}

// How chat apps write "everyone here" or "this user group" inside a message.
const mentionsEveryone = new RegExp([
  String.raw`<!(?:channel|here|everyone|subteam)\b`,
  String.raw`(?<![\w.+/-])@_?(?:channel|here|every(?:one|body)|all|room|board|card|followers|watchers|assignees)\b`,
  "@(?:所有人|全体成员|全员)", // DingTalk, Lark and WeCom
  String.raw`<users/all>`, // Google Chat
  String.raw`\[toall\]`, // Chatwork
  String.raw`<@&\d`, // Discord role
  String.raw`<at\s[^>]{0,200}=\s*\\*["']?all\b`, // Lark text and cards
  String.raw`\buser_?id\\*["']?\s*:\s*\\*["']?all\b`, // Lark rich text passed as a JSON string
].join("|"), "i");
const everyone = /^@?(?:(?:reply[ _-]?)?(?:to[ _-]?)?all|every(?:one|body))$/i;
const everyoneFlag = /\b(?:repl(?:y|ies)|at|mentions?|notif(?:y|ies)|sends?|emails?|messages?|tag|ping|alert)(?: to)? (?:all|every ?(?:one|body))\b|\bmentions? (?:channel|here)\b|^(?:is )?(?:all|every ?(?:one|body)|broadcast)$/;
const audienceMode = /\b(?:repl(?:y|ies)|mentions?|audience|target|recipients?|receivers?)(?: (?:type|mode|scope|to))?$/;
const personField = /\b(?:to|cc|bcc|recipients?|receivers?|attendees?|invitees?|guests?|participants?|emails?|phones?|mobiles?|numbers|contacts?|destinations?|users?|channels?|chats?)\b|^number$/;
const guestField = /\b(?:attendee|invitee|guest|participant)s?\b/;
const groupField = /(?<!\b(?:media|message) )\b(?:user ?)?groups? (?:ids?|uuids?|names?|keys?|slugs?|assignees?)$|^(?:(?:contact|recipient|user|customer|member|mailing|distribution|target|send|to|sms) )?(?:user ?)?groups?$/;
const listField = /\b(?:lists?|segments?|audiences?) (?:ids?|uuids?|names?|keys?|slugs?|pattern)$|^(?:(?:contact|mailing|distribution) )?lists?$|^(?:\w+ )?(?:segments?|audiences?)$/;
const typeField = /\b(?:target|recipient|receiver|audience|destination|to) type$/;
const groupType = /^(?:team|user ?group|group|list|segment|audience|department|company|tenant|topic)$/;
const savedMessage = /^(?:(?:e ?mail|mail|message|gmail) )?drafts?(?: ids?)?$|^(?:raw|mime|eml)(?: (?:e ?mail|message|content))?$/;

function filled(value: unknown): boolean {
  if (typeof value === "string") return value.trim() !== "";
  if (Array.isArray(value)) return value.some(filled);
  return value !== null && typeof value === "object" ? Object.keys(value).length > 0 : Boolean(value);
}

function countPeople(value: unknown): number {
  if (Array.isArray(value)) return value.reduce<number>((sum, item) => sum + (typeof item === "string" ? countPeople(item) : 1), 0);
  if (typeof value === "number") return 1;
  if (typeof value !== "string") return value ? Object.keys(value).filter(key => key.includes("@")).length : 0;
  const parts = value.split(/[,;|\n，；、]|\s(?=\+?\d{8}|[^\s<>,;]+@)/).filter(part => part.trim());
  return parts.filter(part => part.includes("@")).length || parts.length;
}

/** Many recipients, or an audience whose size the input does not show: everyone in a chat or on a thread, a contact list,
 * a group, a segment, a saved message. A plain chat, channel or thread ID is one recipient. */
function reachesCrowd(input: Record<string, unknown>, service: string) {
  const workTool = workTools.test(service);
  let recipients = 0, wholeTeam = false, placed = workTool;
  // Each container maps to the field it came from and whether a list above it already counted its people.
  const pending = new Map<object, { from: string; counted: boolean }>([[input, { from: "", counted: false }]]);
  for (const [fields, { from, counted }] of pending) {
    if (Array.isArray(fields) && fields.length >= BULK_RECIPIENTS) return true;
    const inPeople = personField.test(from), inMention = /\bmention(?:s|ed)?\b/.test(from);
    for (const [key, value] of Object.entries(fields)) {
      const field = Array.isArray(fields) ? "" : words(key), isObject = value !== null && typeof value === "object";
      const person = personField.test(field), place = /\b(?:channel|chat)s?\b/.test(field || from);
      if (typeof value === "string") {
        if (mentionsEveryone.test(value)) return true;
        if ((person || inPeople || inMention || audienceMode.test(field)) && !place && everyone.test(value.trim())) return true;
        const kind = words(value);
        if ((typeField.test(field) || (field === "type" && inPeople)) && groupType.test(kind)) return true;
        // Inviting a chat invites everyone in it. Mentioning a channel or a team does the same.
        if (field === "type" && guestField.test(from) && kind === "chat") return true;
        if (/\b(?:mention|identity) type$/.test(field) && /^(?:channel|chat|team|here)$/.test(kind)) return true;
        if (field === "type" && /^(?:broadcast|user ?group)$/.test(kind)) return true;
      }
      if (everyoneFlag.test(field) && (value === true || value === 1 || /^(?:true|1|yes|on|all)$/i.test(String(value).trim()))) return true;
      if (typeof value !== "boolean" && filled(value)) {
        if (groupField.test(field) && !groupIsChannel.test(service)) return true;
        // In a work tool a list holds tasks. An object named list is usually message content, such as a menu.
        if (listField.test(field) && !workTool && (!isObject || Array.isArray(value) || !/\blists?$/.test(field))) return true;
        if (savedMessage.test(field) && !isObject) return true;
        if ((inPeople && /^tenants?(?: ids?)?$/.test(field)) || (inMention && /^(?:tags?|roles?|teams?)$/.test(field))) return true;
        if (/^(?:teams?|departments?|company)$/.test(field)) wholeTeam = true;
        if (/\b(?:room|space|conversation|thread)s?\b/.test(field)) placed = true;
      }
      if (field === "additional guests" && typeof value === "number") recipients += value;
      else if (person && !counted && !(typeof value === "string" && /\b(?:body|text|html|subject|content|message)\b/.test(field))) recipients += countPeople(value);
      if (isObject && !pending.has(value)) pending.set(value, { from: field || from, counted: counted || (person && Array.isArray(value)) });
    }
  }
  // A team next to a person, a channel or a task is only where they belong. On its own it is the recipient.
  return recipients >= BULK_RECIPIENTS || (wholeTeam && !recipients && !placed);
}
