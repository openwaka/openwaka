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

/** The operations a consent can cover. Each has its own rule in `consentKind`, so a new `Kind` is not eligible by itself. */
export type ConsentKind = Extract<Kind, "read" | "email" | "message" | "forward" | "reply" | "invite" | "share" | "change">;
/** These reach somebody, so a run may fill in only fields known to be content. */
const reaches = new Set<ConsentKind>(["email", "message", "forward", "reply", "invite", "share"]);

const money = /\b(?:pay|pays|paid|payments?|payouts?|payroll|refunds?|charges?|invoices?|bills?|billing|checkouts?|purchases?|buys?|sells?|trades?|orders?|subscriptions?|transfers?|withdraw\w*|deposits?|credits?|loans?|prices?|discounts?|coupons?|pagamentos?|cobrancas?|faturas?|boletos?|pix|estornos?|reembolsos?|pedidos?)\b/;
const advertising = /\b(?:ads?|advert\w*|campaigns?|budgets?|bids?)\b/;
// "Post message" is how chat apps name a message to one channel. Any other post is public.
const publicPost = /\b(?:publish\w*|broadcasts?|newsletters?|tweets?|retweets?|reposts?|announce\w*|bulk|mass|social|feeds?|timelines?|reels?|blogs?|posts|post(?! (?:(?:an?|the|new|chat|channel|direct|ephemeral) )*(?:messages?|repl(?:y|ies)|ephemeral)\b))\b/;
const ending = /\b(?:delet\w*|trash\w*|destroy\w*|cancel\w*|remov\w*|revok\w*|void\w*|terminat\w*|deactivat\w*|purg\w*|wip\w*|clear\w*|reset\w*|unshare\w*|unsubscrib\w*|kick\w*|ban|bans)\b/;
// Changes to what an account or another program may do later, beyond the call that was reviewed.
const configuring = /\b(?:webhooks?|api keys?|keys?|tokens?|secrets?|passwords?|users?|members?|roles?|permissions?|filters?|rules?|forwarding|delegates?|settings?|integrations?|apps?|automations?|workflows?|deploy\w*|domains?|triggers?|scripts?)\b/;
const ordinaryWrite = /^(?:creat|add|append|insert|updat|edit|upload|writ|mov|cop|renam|sav|upsert|patch|modif|replac|overwrit|assign|complet|clos|appl|label|tag|star|mark|set)(?:e|es|s|y|ies)?\b/;
const thing = String.raw`(?:files?|folders?|documents?|docs?|(?:spread)?sheets?|presentations?|slides?|links?|items?|pages?|notebooks?|drives?|access|permissions?)`;
const sharesThing = new RegExp(String.raw`\bpermissions?\b|\bgrants? access\b|\bshar(?:e|es|ed|ing) (?:\w+ ){0,2}${thing}\b|\b${thing} shar(?:e|es|ing)\b`);

/** Null when the operation cannot be approved ahead of time. */
export function consentKind(action: CatalogAction, actionId: string, input: Record<string, unknown> = {}): ConsentKind | null {
  if (action.operationType === "read") return "read";
  if (action.operationType !== "write") return null;
  const operation = actionId.includes(".") ? actionId.slice(actionId.indexOf(".") + 1) : actionId;
  const names = [action.name, action.displayName, operation].map(words).filter(Boolean);
  const summary = typeof action.description === "string" ? words(action.description.split(/[.\n]/)[0]) : "";
  if (issuesFiscalDocument(action, actionId) || advertising.test(words(action.service)) || advertising.test(words(actionId.split(".")[0]))) return null;
  if (names.some(name => money.test(name) || advertising.test(name) || publicPost.test(name) || ending.test(name))) return null;
  if (money.test(summary) || advertising.test(summary)) return null;
  const kind = actionKind(actionId, action);
  switch (kind) {
    case "email": case "message": case "forward": case "reply": case "invite": return kind;
    case "share": return names.some(name => sharesThing.test(name)) ? kind : null;
    case "change": {
      const ordinary = operationLabels(action, actionId).some(label => ordinaryWrite.test(label));
      if (!ordinary || names.some(name => configuring.test(name))) return null;
      if (changesEvent(action, actionId) && eventHasInvitees(input)) return "invite";
      // Anything else that asks by default reaches people in a way no rule above recognizes.
      return overwritesExistingContent(action) || defaultConnectorToolPolicy(action, actionId, input) === "auto" ? kind : null;
    }
    // A draft goes to whoever it is addressed to when it is sent, and a comment to an audience the call does not name.
    default: return null;
  }
}

const formatField = /\b(?:mime|content|file|media|value|input) types?$/;
const access = /\b(?:scopes?|roles?|types?|visibility|visible|audiences?|access|permissions?|privacy|public|private|anyone|anonymous|everyone|domains?|organi[sz]ations?|shar(?:e|es|ed|ing))\b/;
/** What a new permission or link opens, and to whom. A person or domain is only needed for some of these. */
const opening = /\b(?:scope|roles?|type|visibility|audience|access|privacy|public|anyone|anonymous)\b/;
const reach = /\b(?:from|senders?|owners?|ownership|contacts?|customers?|clients?|conversations?|threads?|mailbox|webhooks?|callbacks?|hosts?|endpoints?|redirects?|forward\w*|notify|notif\w*|send updates?|mentions?|followers?|watchers?|reply to|phones?|mobiles?|numero|telefones?|celular(?:es)?|contatos?|clientes?|para|destinat\w*)\b/;
// Names that a service wrote as one word, such as userid or bccrecipients.
const joined = /(?:recipient|attendee|invitee|guest|participant|e?mail(?:address|id|to)|audience|channel(?:id|name)|permission|anonymous|anyone|visibility|collaborator|subscriber|webhook|callback)|^(?:to|cc|bcc|user|chat|group|team|room|member|thread|phone)(?:s|id|ids|name|names|list|number|numbers|email|emails)$/;

/** Whether an input decides who receives or can open something. */
export function decidesAudience(field: string) {
  const name = words(field);
  if (formatField.test(name)) return false;
  // The review card also keeps cell ranges in full, but a range names a place in a file.
  return people.test(name.replace(/\branges?\b/g, "")) || access.test(name) || reach.test(name) || joined.test(name);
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

/** Every field name below a value, also inside a list or a text that holds JSON. */
function nestedFields(value: unknown): string[] {
  const names: string[] = [];
  const pending: unknown[] = [value];
  while (pending.length) {
    let next = pending.pop();
    if (typeof next === "string" && /^\s*[[{]/.test(next)) {
      try { next = JSON.parse(next); } catch { continue; }
    }
    if (!nestedValue(next)) continue;
    if (!Array.isArray(next)) names.push(...Object.keys(next));
    pending.push(...Object.values(next));
  }
  return names;
}

const schemaOf = (value: unknown) => nestedValue(value) && !Array.isArray(value) ? value as Record<string, unknown> : null;

function schemaFields(action: CatalogAction) {
  return schemaOf(schemaOf(action.inputSchema)?.properties) ?? {};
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

/** Why a run may not fill in this input, or null when it may. */
function variableProblem(kind: ConsentKind, actionId: string, field: string) {
  const name = words(field);
  if (decidesAudience(field)) return `${field} decides who receives or can open something, so it must be in fixed with its exact value.`;
  if (!name || hiddenOnCard(actionId, field, false) || (kind !== "read" && encoded.test(name))) return `${field} cannot be reviewed, so a run may not fill it in.`;
  if (kind === "change" && placeField.test(name)) return `${field} says what is changed, so it must be in fixed with its exact value.`;
  if (!reaches.has(kind) || contentField.test(name)) return null;
  if ((kind === "share" || kind === "forward") && itemField.test(name)) return null;
  return `${field} is not known to be only content, so it must be in fixed with its exact value.`;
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
  for (const field of variable) {
    const problem = variableProblem(kind, actionId, field);
    if (problem) return problem;
    const hidden = declaredFields(schema[field]).find(decidesAudience);
    if (hidden) return `${field} contains ${hidden}, which decides who receives or can open something. Put ${field} in fixed with its exact value.`;
  }
  const secret = names.find(name => hiddenOnCard(actionId, name, false)) ?? nestedFields(fixed).find(name => !Object.hasOwn(fixed, name) && hiddenOnCard(actionId, name, true));
  if (secret) return `${secret} cannot be shown for review. Leave it out.`;
  const unclear = names.find(name => (decidesAudience(name) || nestedFields(fixed[name]).some(decidesAudience)) && hasInvisible(fixed[name]));
  if (unclear) return `${unclear} contains characters that a person cannot see. Pass it without them.`;
  if (kind === "share") {
    // Left out, the service picks who can open it, and the card could not say who.
    const open = Object.keys(schema).find(name => !Object.hasOwn(fixed, name) && !formatField.test(words(name)) && opening.test(words(name)));
    if (open) return `State ${open} in fixed, because it decides who can open the item or what they can do.`;
  }
  if (reaches.has(kind) && !names.some(name => hasValue(fixed[name]) && (namesAudience(kind, name) || nestedFields(fixed[name]).some(decidesAudience)))) {
    return "State in fixed who receives this or can open it. A run cannot choose that.";
  }
  return null;
}

/** An answer goes to the people in the conversation it names. */
function namesAudience(kind: ConsentKind, field: string) {
  return decidesAudience(field) || (kind === "reply" && itemField.test(words(field)));
}

/** A line break in a one-line field can smuggle in another header, such as Bcc. */
const oneLine = /\b(?:subject|title|name|summary)\b/;

/** Whether a run's call is one the person approved. */
export function matchesConsent(kind: ConsentKind, actionId: string, { fixed, variable }: ConsentFields, input: Record<string, unknown>) {
  if (Object.keys(fixed).some(name => !Object.hasOwn(input, name))) return false;
  return Object.entries(input).every(([name, value]) => {
    if (Object.hasOwn(fixed, name)) return isDeepStrictEqual(value, fixed[name]);
    return variable.includes(name) && variableProblem(kind, actionId, name) === null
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
