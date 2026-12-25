import { isDeepStrictEqual } from "node:util";

import {
  changesEvent, defaultConnectorToolPolicy, eventHasInvitees, issuesFiscalDocument, operationLabels, overwritesExistingContent, words,
} from "./connector-approval";
import { actionKind, larkAction, larkId, people, sensitive, type Kind } from "./connector-approval-copy";

/**
 * What a person can approve once for every run of one scheduled task, and whether a run's call is what they approved.
 * A run reads untrusted pages and emails, so everything here fails closed: an operation, field or value that no rule
 * recognizes is not covered.
 */

export const MAX_TASK_ACTIONS = 10;
const MAX_FIXED_CHARS = 4000;

/** `fixed` holds the inputs that are the same in every run, `variable` names the ones a run fills in. */
export type ConsentFields = { fixed: Record<string, unknown>; variable: string[] };
type CatalogAction = Record<string, unknown>;

/**
 * The operations a consent can cover. Each has its own rule in `consentKind`, so a new `Kind` is not eligible by itself.
 * An `update` replaces content of one named page, sheet, file or record, which the catalog mostly calls destructive.
 */
export type ConsentKind = Extract<Kind, "read" | "email" | "message" | "forward" | "reply" | "invite" | "share" | "change"> | "update";
/** These reach somebody, so a run may fill in only fields known to be content. */
const reaches = new Set<ConsentKind>(["email", "message", "forward", "reply", "invite", "share"]);

const money = /\b(?:pay|pays|paid|payments?|payouts?|payroll|refunds?|charges?|invoices?|bills?|billing|checkouts?|purchases?|buys?|sells?|trades?|orders?|subscriptions?|transfers?|withdraw\w*|deposits?|credits?|loans?|prices?|discounts?|coupons?|pagamentos?|cobrancas?|faturas?|boletos?|pix|estornos?|reembolsos?|pedidos?)\b/;
const advertising = /\b(?:ads?|advert\w*|campaigns?|budgets?|bids?)\b/;
// "Post message" is how chat apps name a message to one channel. Any other post is public.
const publicPost = /\b(?:publish\w*|broadcasts?|newsletters?|tweets?|retweets?|reposts?|announce\w*|social|feeds?|timelines?|reels?|blogs?|posts|post(?! (?:(?:an?|the|new|chat|channel|direct|ephemeral) )*(?:messages?|repl(?:y|ies)|ephemeral)\b))\b/;
const ending = /\b(?:delet\w*|trash\w*|destroy\w*|cancel\w*|remov\w*|revok\w*|void\w*|terminat\w*|deactivat\w*|purg\w*|wip\w*|clear\w*|reset\w*|unshare\w*|unsubscrib\w*|kick\w*|ban|bans)\b/;
// Changes to what an account or another program may do later, beyond the call that was reviewed.
const configuring = /\b(?:memberships?|teams?|groups?|organi[sz]ations?|credentials?|licen[sc]es?|polic(?:y|ies)|dns|ownership|seats?|access|calls?|notifications?|webhooks?|api keys?|keys?|tokens?|secrets?|passwords?|users?|members?|roles?|permissions?|filters?|rules?|forwarding|delegates?|settings?|integrations?|apps?|automations?|workflows?|deploy\w*|domains?|triggers?|scripts?)\b/;
const ordinaryWrite = /^(?:creat|add|append|insert|updat|edit|upload|writ|mov|cop|renam|sav|upsert|patch|modif|replac|overwrit|assign|complet|clos|appl|label|tag|star|mark|set)(?:e|es|s|y|ies)?\b/;
const thing = String.raw`(?:files?|folders?|documents?|docs?|(?:spread)?sheets?|presentations?|slides?|links?|items?|pages?|notebooks?|drives?|access|permissions?)`;
const sharesThing = new RegExp(String.raw`\bpermissions?\b|\bgrants? access\b|\bshar(?:e|es|ed|ing) (?:\w+ ){0,2}${thing}\b|\b${thing} shar(?:e|es|ing)\b`);

// Several items in one call. A sheet's values are one update of one sheet.
const batch = /\b(?:bulk|mass|batch|multiple|many)\b|^(?:send|forward|reply|update|share)(?: \w+)? (?:messages|e ?mails|mails|records|files|pages)$/;
const batchField = /^(?:messages|e ?mails|operations|requests|actions|changes|commands|mutations|updates|items|records|pages|entries)$/;
// Only mail and chat. An answer to a comment, a review or a ticket can be public, and the call does not say who reads it.
const conversationReply = /^reply(?: all)?(?: to)?(?: (?:an?|the))?(?: (?:e ?mail|mail|chat|direct|channel))? ?(?:e ?mail|mail|message|thread|conversation)?$/;
// Guests of an event or booking. Any other invitation gives somebody membership or a way into a chat.
const eventGuests = /^add (?:(?:calendar|event|meeting|booking|schedule) ){0,2}attendees?$|^(?:add|invite) (?:(?:calendar|event|meeting|booking|schedule) ){1,2}(?:guest|invitee)s?$|^(?:add|invite) (?:attendee|guest|invitee)s? to (?:(?:an?|the|calendar) )*(?:event|meeting|booking)$/;
// Rights of a person, a role or a chat, or a request for access. None of these shares a file.
const membership = /\b(?:roles?|users?|members?|chats?|rooms?|assign|apply|request|commit)\b/;
const calendarWrite = /\b(?:events?|meetings?|appointments?|bookings?)\b/;
// Programs that act on what they are told, so a message to one can do more than reach somebody.
const actingAgents = /^(?:devin|v0|open ?hands|manus|personal ai|customgpt|gpt trainer|flowise ?ai|orimon|clawdbot)$/;
const notTheMessage = /\b(?:drafts?|receipts?|verification)\b/;
const updateVerb = "(?:update|edit|set|replace|write|overwrite|patch)";
const updateTarget = String.raw`(?:(?:cells?|cell range|ranges?|values?|value ranges?|values batch)|(?:markdown )?(?:file|document|doc|page|block|note|memo)(?: contents?| text)?|project|issue|task|ticket|milestone|user story|record|(?:calendar )?event|item description content|object (?:content|note))`;
const namedUpdate = new RegExp(`^${updateVerb} ${updateTarget}$|^(?:files?|documents?|pages?|${updateTarget}) (?:update|patch)$`);
/** Finding text and replacing it reaches every match in a file, not one named place. */
const searchField = /^(?:patterns?|search(?: \w+)?|find(?: \w+)?|query|old (?:text|string|value)|match(?: \w+)?|regex)$/;

/** Null when the operation cannot be approved ahead of time. */
export function consentKind(action: CatalogAction, actionId: string, input: Record<string, unknown> = {}): ConsentKind | null {
  if (action.operationType === "read") return "read";
  const replaces = action.operationType === "destructive" || overwritesExistingContent(action);
  if (!replaces && action.operationType !== "write") return null;
  const [service, ...path] = actionId.split(".");
  const operation = words(path.length ? path.join(".") : service).replace(new RegExp(`\\b${words(service)}\\b ?`), "").trim();
  const names = [action.name, action.displayName].map(words).concat(operation).filter(Boolean);
  const summary = typeof action.description === "string" ? words(action.description.split(/[.\n]/)[0]) : "";
  if (issuesFiscalDocument(action, actionId) || [action.service, service].some(name => advertising.test(words(name)))) return null;
  if (names.some(name => money.test(name) || advertising.test(name) || publicPost.test(name) || ending.test(name))) return null;
  if (money.test(summary) || advertising.test(summary)) return null;
  const guests = changesEvent(action, actionId) && eventHasInvitees(input);
  if (replaces) return !namedUpdate.test(operation) || runsList(action) || requiresSearch(action) ? null : guests ? "invite" : "update";
  const kind = actionKind(actionId, action);
  if (kind !== "change" && (names.some(name => batch.test(name)) || runsList(action) || !statesAudience(kind, action))) return null;
  switch (kind) {
    case "email": return names.some(name => notTheMessage.test(name)) ? null : kind;
    case "message": return actingAgents.test(words(service)) ? null : kind;
    case "forward": return kind;
    case "reply": return conversationReply.test(operation) ? kind : null;
    case "invite": return eventGuests.test(operation) ? kind : null;
    case "share": return names.some(name => sharesThing.test(name)) && !names.some(name => membership.test(name)) ? kind : null;
    case "change": {
      const ordinary = operationLabels(action, actionId).some(label => ordinaryWrite.test(label));
      if (!ordinary || names.some(name => configuring.test(name) || batch.test(name))) return null;
      if (guests) return calendarWrite.test(operation) ? "invite" : null;
      // Anything else that asks by default reaches people in a way no rule above recognizes.
      return defaultConnectorToolPolicy(action, actionId, input) === "auto" ? kind : null;
    }
    // A draft goes to whoever it is addressed to when it is sent, and a comment to an audience the call does not name.
    default: return null;
  }
}

const formatField = /\b(?:mime|content|file|media|value|input) types?$/;
const access = /\b(?:scopes?|roles?|types?|visibility|visible|audiences?|access|permissions?|privacy|public|private|anyone|anonymous|everyone|domains?|organi[sz]ations?|shar(?:e|es|ed|ing))\b/;
/** What a new permission or link opens, and to whom. A person or domain is only needed for some of these. */
const opening = /\b(?:scope|roles?|type|visibility|audience|access|privacy|public|anyone|anonymous)\b/;
const reach = /\b(?:from|senders?|owners?|ownership|contacts?|customers?|clients?|conversations?|threads?|mailbox|webhooks?|callbacks?|receivers?|hosts?|endpoints?|redirects?|forward\w*|notify|notif\w*|send updates?|mentions?|followers?|watchers?|reply to|phones?|mobiles?|numero|telefones?|celular(?:es)?|contatos?|clientes?|para|destinat\w*)\b/;
// Names that a service wrote as one word, such as userid or bccrecipients.
const joined = /(?:recipient|attendee|invitee|guest|participant|e?mail(?:address|id|to)|audience|channel(?:id|name)|permission|anonymous|anyone|visibility|collaborator|subscriber|webhook|callback)|^(?:to|cc|bcc|user|chat|group|team|room|member|thread|phone)(?:s|id|ids|name|names|list|number|numbers|email|emails)$/;

/** Whether an input decides who receives or can open something. */
export function decidesAudience(field: string) {
  const name = words(field);
  if (formatField.test(name)) return false;
  // The review card also keeps cell ranges in full, but a range names a place in a file.
  return people.test(name.replace(/\branges?\b/g, "")) || access.test(name) || reach.test(name) || joined.test(name);
}

/** An input that names who gets it. The sender, the mailbox it leaves from and people only mentioned in it do not. */
const receiver = /\b(?:to|cc|bcc|recipients?|receivers?|receive|attendees?|invitees?|guests?|participants?|members?|users?|people|persons?|e ?mails?|phones?|mobiles?|channels?|chats?|groups?|teams?|rooms?|conversations?|threads?|contacts?|customers?|clients?|destinations?|targets?|subscribers?|address)\b/;
const joinedReceiver = /(?:recipient|attendee|invitee|e?mailaddress|channelid|collaborator|subscriber)|^(?:to|cc|bcc|user|chat|group|team|room|member|thread|phone)(?:s|id|ids|list|number|numbers|email|emails)$/;
const notReceiver = /\b(?:from|sender|senders|as|agents?|reply to|mailbox|mentions?|mentioned|account|types?|mode|at (?:users?|mobiles?|all))\b/;

function namesReceiver(kind: Kind | ConsentKind, field: string) {
  const name = words(field);
  if (kind === "share" && opening.test(name) && !/\b(?:roles?|code|level)\b/.test(name)) return true;
  if (kind === "reply" && itemField.test(name)) return true;
  return !notReceiver.test(name) && (receiver.test(name) || joinedReceiver.test(name));
}

/** Without such an input, the call cannot say who gets it and neither can the card. */
function statesAudience(kind: Kind, action: CatalogAction) {
  return declaredFields(action.inputSchema).some(field => namesReceiver(kind, field));
}

/** Whether one call works through a list of separate messages, records or operations. */
function runsList(action: CatalogAction) {
  return Object.entries(schemaFields(action)).some(([name, schema]) => {
    const { type, items } = schemaOf(schema) ?? {};
    const item = schemaOf(items);
    return batchField.test(words(name)) && (type === "array" || items !== undefined) && !["string", "number", "integer"].includes(String(item?.type));
  });
}

function requiresSearch(action: CatalogAction) {
  const required = schemaOf(action.inputSchema)?.required;
  return Array.isArray(required) && required.some(name => searchField.test(words(name)));
}

const contentField = /^(?:(?:e ?mail|message|mail|event|reply|file|attachment|rich|plain|start|end|due) )*(?:subject|title|summary|body|text|content|contents|message|html|markdown|plain|description|notes?|caption|comment|attachments?|files?|images?|media|location|start|end|date|time|date time|time ?zone)(?: (?:text|html|plain|body|content))?$/;
const itemField = /^(?:(?:drive|google|shared) )?(?:(?:file|folder|item|document|doc|sheet|spreadsheet|presentation|page|message|mail|e ?mail|attachment) )?(?:ids?|tokens?|path)$/;
/** Whoever can open the file, page or record can read what is written there, also when it is somebody else's. */
const placeField = /\b(?:ids?|uuid|key|token|path|url|uri|link)$|^(?:file|folder|repo|repository|branch|owner|project|database|base|table|site|drive|board|page|document|spreadsheet|parent)s?$/;
const pageToken = /\b(?:page|cursor|sync|continuation) token$/;
/** A run could hide a recipient or a second instruction in these, where nobody and no rule can read it. */
const encoded = /^(?:raw|mime|eml|rfc ?822|headers?|payload|request|request body|graph ?ql|mutation|sql|script|code|custom fields?|options|params|parameters|extra|overrides?|metadata)$|\b(?:headers?|base ?64)$/;

function hiddenOnCard(actionId: string, field: string, nested: boolean) {
  const name = words(field);
  if (pageToken.test(name) || (larkAction.test(actionId) && (nested ? name === "file token" : larkId.test(name)))) return false;
  return sensitive.test(name) || /apikey|accesstoken|\bbase ?64$/.test(name);
}

const nestedValue = (value: unknown): value is object => value !== null && typeof value === "object";

/** Every field below a value with what it holds, also inside a list or a text that holds JSON. */
function* entriesOf(value: unknown): Generator<[string, unknown]> {
  const pending: unknown[] = [value];
  while (pending.length) {
    let next = pending.pop();
    if (typeof next === "string" && /^\s*[[{]/.test(next)) {
      try { next = JSON.parse(next); } catch { continue; }
    }
    if (!nestedValue(next)) continue;
    if (!Array.isArray(next)) yield* Object.entries(next);
    pending.push(...Object.values(next));
  }
}

const nestedFields = (value: unknown) => Array.from(entriesOf(value), ([name]) => name);

const schemaOf = (value: unknown) => nestedValue(value) && !Array.isArray(value) ? value as Record<string, unknown> : null;

/** The inputs of an action, also when its schema offers alternatives. */
function schemaFields(action: CatalogAction): Record<string, unknown> {
  const { properties, anyOf, oneOf, allOf } = schemaOf(action.inputSchema) ?? {};
  const options = [anyOf, oneOf, allOf].flatMap(list => Array.isArray(list) ? list : []);
  return Object.assign({}, ...options.map(option => schemaOf(schemaOf(option)?.properties)), schemaOf(properties));
}

/** The field names a schema declares below one input. */
function declaredFields(schema: unknown): string[] {
  const names: string[] = [], seen = new Set<object>(), pending: unknown[] = [schema];
  while (pending.length) {
    const next = pending.pop();
    if (!nestedValue(next) || seen.has(next)) continue;
    seen.add(next);
    if (Array.isArray(next)) { pending.push(...next); continue; }
    const { properties, items, anyOf, oneOf, allOf, prefixItems } = next as Record<string, unknown>;
    const fields = schemaOf(properties);
    if (fields) {
      names.push(...Object.keys(fields));
      pending.push(...Object.values(fields));
    }
    pending.push(items, anyOf, oneOf, allOf, prefixItems);
  }
  return names;
}

const updateContent = /^(?:(?:page|document|file|issue|task|event|new) )?(?:content|contents|text|title|subject|summary|description|body|markdown|html|notes?|properties)$|^(?:paragraph|heading [123]|bulleted list item|numbered list item|to do|quote|callout)$/;
const cellContent = /^(?:values|cells|formulas(?: local| r1 ?c1)?)$/;
const cellPlace = /^(?:range|address|worksheet)$/;

/** What an update may write. Its target, and every setting beside the content, is fixed. */
function writesContent(field: string, action: CatalogAction) {
  const name = words(field), schema = schemaFields(action);
  if (updateContent.test(name) || cellContent.test(name)) return true;
  if (cellPlace.test(name)) return Object.keys(schema).some(other => cellContent.test(words(other)));
  const nested = new Set(declaredFields(schema[field]).map(words));
  // A list of ranges with their values, or an uploaded file. Any other object can hold more than content.
  return (name === "data" && nested.has("range") && nested.has("values")) || (name === "file" && nested.has("mime type"));
}

/** Everyone this opens an item to is a person, group or organization on the card. A link for anyone is not, nor is a word we do not know. */
const limitedAudience = /^(?:users?|people|specific(?: people| users)?|groups?|domain|organi[sz]ation|company|tenant)$/;
const permissionLevel = /^(?:view|viewer|read|reader|comment|commenter|edit|editor|write|writer)$/;

function opensToFewPeople(fixed: Record<string, unknown>) {
  const values = [...entriesOf(fixed)].filter(([name]) => opening.test(words(name)) && !/\broles?\b/.test(words(name)))
    .filter(([name, value]) => !(value === false && /\b(?:public|anyone|anonymous)\b/.test(words(name)))).map(([, value]) => words(value));
  return values.some(value => limitedAudience.test(value)) && values.every(value => limitedAudience.test(value) || permissionLevel.test(value));
}

/** Why a run may not fill in this input, or null when it may. */
function variableProblem(kind: ConsentKind, action: CatalogAction, actionId: string, field: string, fixed: Record<string, unknown>) {
  const name = words(field);
  if (decidesAudience(field)) return `${field} decides who receives or can open something, so it must be in fixed with its exact value.`;
  if (!name || hiddenOnCard(actionId, field, false) || (kind !== "read" && encoded.test(name))) return `${field} cannot be reviewed, so a run may not fill it in.`;
  if (kind === "update") return writesContent(field, action) ? null : `${field} is not known to be only content, so it must be in fixed with its exact value.`;
  if (kind === "change" && placeField.test(name)) return `${field} says what is changed, so it must be in fixed with its exact value.`;
  if (!reaches.has(kind) || contentField.test(name)) return null;
  if (kind === "forward" && itemField.test(name)) return null;
  if (kind === "share" && itemField.test(name)) {
    return opensToFewPeople(fixed) ? null : `${field} says what is opened, so it must be in fixed with its exact value unless only named people or the organization can open it.`;
  }
  return `${field} is not known to be only content, so it must be in fixed with its exact value.`;
}

const target = /(?:^|\b)(?:id|uid|uuid|token|key|number|url|path)$/;
const removing = /\b(?:trash\w*|delet\w*|eras\w*|archiv\w*|remov\w*|clear\w*|purg\w*|mov(?:e|es|ed)|parents?|publish\w*|cancel\w*)\b/;
const parentFolder = /^(?:(?:new|target|destination) )?folder(?: ids?)?$/;
const opensUp = /\b(?:public|private|privacy|visibility|anyone|anonymous|permissions?|access|shar(?:e|ed|ing))\b/;
const commandField = /^(?:command|action|operation|op|update mode|write mode)$/;
const plainCommand = /^(?:append|prepend|insert|insert after|insert before|copy after|replace block|update)$/;
const stateField = /^(?:status|state|location|stage)$/;
const endingState = /\b(?:trash\w*|delet\w*|archiv\w*|cancel\w*|remov\w*|void\w*|publish\w*|public|live)\b/;

/** Inputs with which a call that only updates something would also remove, move, publish or open it. */
function doesMoreThanUpdate(fields: Iterable<[string, unknown]>, event: boolean) {
  for (const [field, value] of fields) {
    const name = words(field);
    if (commandField.test(name) && !plainCommand.test(words(value))) return field;
    if (stateField.test(name) && endingState.test(words(value))) return field;
    if (value !== false && value !== null && (removing.test(name) || parentFolder.test(name) || searchField.test(name))) return field;
    if (!event && opensUp.test(name)) return field;
  }
  return undefined;
}

const hasValue = (value: unknown) => value !== null && value !== "" && value !== false && !(nestedValue(value) && !Object.keys(value).length);
/** A reviewer cannot see these, so a name with one is not the name on the card. */
const invisible = /\p{Cf}/u;
const hasInvisible = (value: unknown): boolean => typeof value === "string" ? invisible.test(value)
  : nestedValue(value) && Object.values(value).some(hasInvisible);

/** Why these fields cannot be approved ahead of time, in words the model can act on. Null when they can. */
export function consentProblem(kind: ConsentKind, action: CatalogAction, actionId: string, { fixed, variable }: ConsentFields): string | null {
  const names = Object.keys(fixed), schema = schemaFields(action);
  const both = variable.find(name => Object.hasOwn(fixed, name));
  if (both) return `${both} is in both fixed and variable. List it once.`;
  if (new Set(variable).size !== variable.length) return "List each variable input once.";
  if (JSON.stringify(fixed).length > MAX_FIXED_CHARS) return "The fixed inputs are too long to review.";
  if (kind === "share") {
    // Left out, the service picks who can open it, and the card could not say who.
    const open = Object.keys(schema).find(name => !Object.hasOwn(fixed, name) && !formatField.test(words(name)) && opening.test(words(name)) && !/\badmin\b/.test(words(name)));
    if (open) return `State ${open} in fixed, because it decides who can open the item or what they can do.`;
  }
  for (const field of variable) {
    const problem = variableProblem(kind, action, actionId, field, fixed);
    if (problem) return problem;
    const hidden = declaredFields(schema[field]).find(decidesAudience);
    if (hidden) return `${field} contains ${hidden}, which decides who receives or can open something. Put ${field} in fixed with its exact value.`;
  }
  const secret = names.find(name => hiddenOnCard(actionId, name, false)) ?? nestedFields(fixed).find(name => !Object.hasOwn(fixed, name) && hiddenOnCard(actionId, name, true));
  if (secret) return `${secret} cannot be shown for review. Leave it out.`;
  const unclear = names.find(name => (decidesAudience(name) || nestedFields(fixed[name]).some(decidesAudience)) && hasInvisible(fixed[name]));
  if (unclear) return `${unclear} contains characters that a person cannot see. Pass it without them.`;
  const updates = kind === "update" || (kind === "invite" && action.operationType === "destructive");
  if (updates) {
    const more = doesMoreThanUpdate(entriesOf(fixed), kind === "invite");
    if (more) return `${more} would do more than update the content, so it cannot be approved ahead of time. Leave it out.`;
    const command = Object.keys(schema).find(name => commandField.test(words(name)) && !Object.hasOwn(fixed, name));
    if (command) return `State ${command} in fixed, because it decides what the call does.`;
    if (!names.some(name => target.test(words(name)) && hasValue(fixed[name]) && !nestedValue(fixed[name]))) return "State in fixed the ID of what is updated. A run cannot choose that.";
  }
  if (reaches.has(kind) && ![...entriesOf(fixed)].some(([name, value]) => typeof value !== "boolean" && hasValue(value) && namesReceiver(kind, name) && !(kind === "share" && permissionLevel.test(words(value))))) {
    return "State in fixed who receives this or can open it. A run cannot choose that.";
  }
  return null;
}

/** A line break in a one-line field can smuggle in another header, such as Bcc. */
const oneLine = /\b(?:subject|title|name|summary)\b/;

/** Whether a run's call is one the person approved. */
export function matchesConsent(kind: ConsentKind, action: CatalogAction, actionId: string, { fixed, variable }: ConsentFields, input: Record<string, unknown>) {
  if (Object.keys(fixed).some(name => !Object.hasOwn(input, name))) return false;
  return Object.entries(input).every(([name, value]) => {
    if (Object.hasOwn(fixed, name)) return isDeepStrictEqual(value, fixed[name]);
    return variable.includes(name) && variableProblem(kind, action, actionId, name, fixed) === null
      && !(kind === "update" && doesMoreThanUpdate(entriesOf(value), false))
      && !nestedFields(value).some(field => !words(field) || decidesAudience(field) || hiddenOnCard(actionId, field, true))
      && !(typeof value === "string" && oneLine.test(words(name)) && /[\r\n]/.test(value));
  });
}

/**
 * The input to judge a proposal by. A field that a run fills in counts as given, so an action that would ask with some
 * value there is never taken for one that runs without asking.
 */
export function probeInput(action: CatalogAction, { fixed, variable }: ConsentFields) {
  const schema = schemaFields(action);
  return { ...fixed, ...Object.fromEntries(variable.map(name =>
    [name, Object.fromEntries([name, ...declaredFields(schema[name])].map(field => [field, "all"]))])) };
}

/** An edit that ends the task's approvals: they were given for that instruction, those readers and that person's schedule. */
export function endsConsents(
  before: { instruction: string; visibility: string; chatId: string | null },
  patch: { instruction?: string; visibility?: string; chatId?: string | null; schedule?: unknown },
  approverIds: readonly string[], editorId: string | null,
) {
  if (patch.instruction !== undefined && patch.instruction !== before.instruction) return true;
  if (patch.visibility !== undefined && patch.visibility !== before.visibility) return true;
  const rescheduled = patch.schedule !== undefined || (patch.chatId !== undefined && patch.chatId !== before.chatId);
  return rescheduled && approverIds.some(id => id !== editorId);
}
