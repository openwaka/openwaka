import { createHash } from "node:crypto";

import { looksLikeIana } from "../../lib/time-zone";
import { cardFields, type CardField } from "./approval-card-fields";
import { record } from "./tool-support";

/**
 * The AIsa Social operations the agent may run, read from the public OpenAPI. Each operation declares the scope it
 * needs (`x-aisa-capabilities.required_scope`). That scope, not the model, decides whether a call needs the member's
 * approval: `social:read` runs directly, `social:draft` and `social:publish` wait for the card. Every account, post
 * and profile a call names is collected here so the tool can check it against the team's AIsa profile.
 */

type SocialScope = "social:read" | "social:draft" | "social:publish";
type SocialEffect = "read" | "change";

type Param = { name: string; in: "path" | "query"; required: boolean; description?: string; schema: Record<string, unknown> | null };

/** What AIsa charges for one call, from `x-aisa-pricing`. `per_post` is charged per platform once a post is published. */
export type SocialPricing =
  | { kind: "free" }
  | { kind: "fixed"; micros: number }
  | { kind: "per_post"; xMicros: number; xUrlMicros: number; otherMicros: number }
  | { kind: "unknown" };

export type SocialOperation = {
  operationId: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  capability: string | null;
  scope: SocialScope;
  /** Chooses who a connected account acts as, or where it posts by default, so only a team admin runs it. */
  adminOnly: "identity" | "default" | null;
  params: Param[];
  body: Record<string, unknown> | null;
  bodyRequired: boolean;
  pricing: SocialPricing;
};

export type SocialCatalog = {
  operations: SocialOperation[];
  byId: Map<string, SocialOperation>;
  /** What removing a live X post costs; deleting a published post removes it first. */
  xRemovalMicros: number | null;
};

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
// Listing, connecting and disconnecting accounts have their own tools with the team's own checks. The other families
// work on the whole AIsa account, which every team shares, take ids Waka cannot check, or serve services Waka does not
// connect.
const EXCLUDED_PATH = new RegExp([
  "^/apis/v1/social/(?:connect|profiles|account-groups|contacts|custom-fields|queue|webhooks|media|public|calendar|files|discord|analytics/tracking|analytics/googleanalytics)(?:/|$)",
  "^/apis/v1/social/accounts(?:/\\{accountId\\})?$",
  "^/apis/v1/social/accounts/\\{accountId\\}/(?:blogs|bluesky-settings|business-partners|discord-|hubspot-|slack-|webhook-subscription)",
  // Creates another account, on a profile the request names.
  "^/apis/v1/social/accounts/\\{accountId\\}/gmb-locations/assign$",
  // Sends a failed post again without a charge, and AIsa refuses it for a paid post. An update publishes it again and is charged.
  "^/apis/v1/social/posts/\\{postId\\}/retry$",
].join("|"));
// Which Facebook Page, LinkedIn organization or Google location a connected account acts as, for the whole team.
const IDENTITY_PATH = /^\/apis\/v1\/social\/accounts\/\{accountId\}\/(?:facebook-page|linkedin-organization|gmb-locations)$/;
// Where the account posts by default. Creating a board or a playlist is a POST on the same paths and stays with members.
const DEFAULT_PATH = /^\/apis\/v1\/social\/accounts\/\{accountId\}\/(?:pinterest-boards|reddit-subreddits|youtube-playlists)$/;
const ANCHORS = ["accountId", "accountIds", "profileId", "postId"];
/** AIsa ids. Accounts and posts are checked against the team's profile; uploaded media cannot be checked. */
const AISA_ID = /^(acc|pst|prf|med)_[0-9A-Za-z]{1,100}$/;
const POST_PATH = /^\/apis\/v1\/social\/posts(?:\/\{postId\})?$/;
const X_REMOVAL = "social.twitter_engagement.unpublish_x_post@1";

function text(value: unknown) {
  return typeof value === "string" && value.trim() ? value.replace(/\s+/g, " ").trim() : null;
}

function clip(value: string, limit: number) {
  return value.length <= limit ? value : value.slice(0, limit - 1) + "…";
}

function parseParam(value: unknown): Param[] {
  const param = record(value);
  if (typeof param?.name !== "string" || (param.in !== "path" && param.in !== "query")) return [];
  return [{
    name: param.name, in: param.in, required: param.required === true,
    ...(text(param.description) && { description: text(param.description)! }), schema: record(param.schema),
  }];
}

function dollars(value: string | undefined) {
  const amount = value === undefined ? NaN : Number(value);
  return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 1_000_000) : null;
}

/** Post publication is priced only in prose; anything it cannot read stays unknown rather than guessed. */
function parsePricing(value: unknown): SocialPricing {
  const pricing = record(value);
  if (pricing?.kind === "no_customer_charge") return { kind: "free" };
  if (pricing?.kind === "fixed_request" && Number.isSafeInteger(pricing.customer_micros_usd) && Number(pricing.customer_micros_usd) >= 0) {
    return { kind: "fixed", micros: Number(pricing.customer_micros_usd) };
  }
  const prose = typeof pricing?.description === "string" ? pricing.description : "";
  if (pricing?.kind === "metered_event" && pricing.meter === "social.post.published") {
    const xMicros = dollars(prose.match(/an X post costs \$(\d+(?:\.\d+)?)/)?.[1]);
    const xUrlMicros = dollars(prose.match(/\$(\d+(?:\.\d+)?) when its effective text contains a URL/)?.[1]);
    const otherMicros = dollars(prose.match(/a post on any other platform costs \$(\d+(?:\.\d+)?)/)?.[1]);
    if (xMicros !== null && xUrlMicros !== null && otherMicros !== null) return { kind: "per_post", xMicros, xUrlMicros, otherMicros };
  }
  return { kind: "unknown" };
}

function declaresAnchor(params: Param[], body: Record<string, unknown> | null) {
  if (params.some((param) => ANCHORS.includes(param.name))) return true;
  const properties = record(body?.properties) ?? {};
  if (ANCHORS.some((name) => Object.hasOwn(properties, name))) return true;
  return Boolean(record(record(record(properties.platforms)?.items)?.properties)?.accountId);
}

export function buildSocialCatalog(doc: Record<string, unknown>): SocialCatalog {
  const operations: SocialOperation[] = [];
  let xRemovalMicros: number | null = null;
  for (const [path, value] of Object.entries(record(doc.paths) ?? {})) {
    const item = record(value);
    if (!item || !/^\/apis\/v1\/social\//.test(path) || EXCLUDED_PATH.test(path)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = record(item[method]);
      const caps = record(op?.["x-aisa-capabilities"]);
      const scope = caps?.required_scope;
      if (!op || typeof op.operationId !== "string" || (scope !== "social:read" && scope !== "social:draft" && scope !== "social:publish")) continue;
      if (op["x-aisa-status"] !== undefined && op["x-aisa-status"] !== "enabled") continue;
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])].flatMap(parseParam);
      const content = record(record(op.requestBody)?.content);
      const json = record(content?.["application/json"]);
      if (content && Object.keys(content).length && !json) continue;
      const body = record(json?.schema);
      // Without an account, post or profile the call would act on the whole AIsa account.
      if (!declaresAnchor(params, body)) continue;
      const capability = typeof caps!.capability === "string" ? caps!.capability : null;
      const pricing = parsePricing(op["x-aisa-pricing"]);
      if (capability === X_REMOVAL && pricing.kind === "fixed") xRemovalMicros = pricing.micros;
      operations.push({
        operationId: op.operationId, method: method.toUpperCase(), path,
        summary: text(op.summary) ?? op.operationId, description: text(op.description) ?? "",
        capability, scope, adminOnly: scope === "social:read" ? null : IDENTITY_PATH.test(path) ? "identity" : method === "put" && DEFAULT_PATH.test(path) ? "default" : null,
        params, body, bodyRequired: record(op.requestBody)?.required === true, pricing,
      });
    }
  }
  const byId = new Map<string, SocialOperation>();
  for (const op of operations) {
    byId.set(op.operationId, op);
    if (op.capability && !byId.has(op.capability)) byId.set(op.capability, op);
  }
  return { operations, byId, xRemovalMicros };
}

export type SocialCallInput = {
  operationId: string;
  pathParams?: Record<string, string | number>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
};

/** What a post call does once it runs: publish now, schedule, keep as a draft, or (for an update) whatever the post already is. */
type Delivery = "publish" | "schedule" | "draft" | null;
type PostKind = "create" | "update" | "delete";

export type PreparedSocialCall = {
  operation: SocialOperation;
  path: string;
  query: URLSearchParams;
  body?: Record<string, unknown>;
  effect: SocialEffect;
  pathParams: Record<string, string>;
  /** Accounts (acc_...) and posts (pst_...) the call names anywhere, which must be the team's. */
  accountIds: string[];
  postIds: string[];
  /** A platform's own post id, which only an account of the team can make safe. */
  nativePostId: boolean;
  /** The team's profile was added to the request. */
  profile: boolean;
  post: { kind: PostKind; delivery: Delivery } | null;
};

function scalarList(value: unknown) {
  return (Array.isArray(value) ? value : [value]).map((item) => {
    if (typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) return String(item);
    throw new Error("Query values must be strings, numbers, booleans or lists of them.");
  });
}

function checkSocialId(value: string, key: string) {
  const kind = value.match(AISA_ID)?.[1];
  if (key === "accountId" || key === "accountIds") {
    if (kind !== "acc") throw new Error(`Use the exact acc_ ID from integration_search for ${key}.`);
  } else if (key === "postId") {
    // Some platforms use their own post IDs. A service ID must never be treated as one of those.
    if (!value || value !== value.trim() || (/^(?:acc|pst)_/i.test(value) && kind !== "pst")) {
      throw new Error("Use the exact postId from the list of posts.");
    }
  } else if (/ids?$/i.test(key) && /^(?:acc|pst)_/i.test(value.trim()) && !kind) {
    throw new Error(`Use the exact ID for ${key}.`);
  }
  return kind;
}

function visitBody(value: unknown, schema: Record<string, unknown> | null, visit: (text: string, key: string) => void, key = "") {
  if (typeof value === "string") return visit(value, key);
  if (value === null && (schema?.nullable === true || (Array.isArray(schema?.type) && schema.type.includes("null")))) return;
  if (key === "accountId" || (key === "accountIds" && !Array.isArray(value))) {
    throw new Error(`Use the exact acc_ ID from integration_search for ${key}.`);
  }
  if (key === "postId") {
    if (typeof value === "number" && Number.isSafeInteger(value)) return visit(String(value), key);
    throw new Error("Use the exact postId from the list of posts.");
  }
  if (Array.isArray(value)) {
    for (const item of value) visitBody(item, record(schema?.items), visit, key);
  } else if (record(value)) {
    // Nested, platform-specific option maps may deliberately omit a fixed property list.
    const fields = record(schema?.properties);
    const extra = schema?.additionalProperties;
    const extraSchema = record(extra);
    const open = extra === true || extraSchema || (extra === undefined && key && !fields);
    for (const [name, item] of Object.entries(record(value)!)) {
      const declared = fields && Object.hasOwn(fields, name);
      if (!declared && !open) throw new Error(`Unknown body field "${name}". Check this operation's input fields.`);
      visitBody(item, declared ? record(fields[name]) : extraSchema, visit, name);
    }
  }
}

const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})?$/i;

/** A time without an offset means nothing without a zone, and a zone must be one Intl knows. */
function checkTime(value: unknown, zone: unknown, field: string) {
  if (value === undefined || value === null) return false;
  const time = typeof value === "string" ? value.trim() : "";
  const match = time.match(DATE_TIME);
  if (!match || Number.isNaN(Date.parse(match[1] ? time : `${time}Z`))) {
    throw new Error(`${field} must be an ISO 8601 date and time, such as 2026-12-24T09:00:00 with timezone, or with an offset.`);
  }
  if (!match[1] && (typeof zone !== "string" || !zone.trim())) {
    throw new Error(`${field} has no offset. Pass timezone (an IANA name such as America/New_York) for the member's local time, or add the offset.`);
  }
  return true;
}

function postDelivery(kind: PostKind, body: Record<string, unknown>): Delivery {
  if (kind === "delete") return null;
  const zone = body.timezone;
  if (zone !== undefined && zone !== null && !looksLikeIana(zone)) throw new Error(`timezone must be an IANA name such as America/New_York, not "${String(zone)}".`);
  let scheduled = checkTime(body.scheduledFor, zone, "scheduledFor");
  const targets = Array.isArray(body.platforms) ? body.platforms : [];
  if (kind === "create" && !targets.length) {
    throw new Error("Pass platforms: one entry for each account the post goes to, with its accountId from integration_search.");
  }
  if (targets.some((target) => typeof record(target)?.accountId !== "string")) throw new Error("Each entry in platforms needs the accountId of one of the team's accounts.");
  targets.forEach((target, index) => {
    if (checkTime(record(target)?.scheduledFor, zone, `platforms[${index}].scheduledFor`)) scheduled = true;
  });
  if (body.publishNow === true && (scheduled || body.isDraft === true)) {
    throw new Error("publishNow cannot be combined with scheduledFor or isDraft. Pass one of them.");
  }
  if (body.publishNow === true) return "publish";
  if (body.isDraft === true) return "draft";
  if (scheduled) return "schedule";
  return kind === "create" ? "draft" : null;
}

function postKind(op: SocialOperation): PostKind | null {
  if (!POST_PATH.test(op.path)) return null;
  if (op.method === "POST" && op.path === "/apis/v1/social/posts") return "create";
  if (op.method === "PUT" && op.path === "/apis/v1/social/posts/{postId}") return "update";
  if (op.method === "DELETE" && op.path === "/apis/v1/social/posts/{postId}") return "delete";
  return null;
}

/** Build the exact request, refusing inputs the operation does not declare. Throws a message the model can act on. */
export function prepareSocialCall(op: SocialOperation, input: SocialCallInput, profileId: string | null): PreparedSocialCall {
  const pathNames = [...op.path.matchAll(/\{([^}]+)\}/g)].map((match) => match[1]);
  const pathParams: Record<string, string> = {};
  for (const key of Object.keys(input.pathParams ?? {})) {
    if (!pathNames.includes(key)) throw new Error(`Unknown path parameter "${key}". This operation takes: ${pathNames.join(", ") || "none"}.`);
  }
  const path = op.path.replace(/\{([^}]+)\}/g, (_, name: string) => {
    const raw = input.pathParams?.[name];
    const value = raw === undefined ? "" : String(raw).trim();
    if (!value) throw new Error(`Pass the path parameter "${name}".`);
    // encodeURIComponent keeps dot segments, which URL parsing would resolve into another endpoint.
    if (value === "." || value === "..") throw new Error(`The path parameter "${name}" cannot be "${value}".`);
    if (value !== String(raw)) checkSocialId(String(raw), name);
    pathParams[name] = value;
    return encodeURIComponent(value);
  });

  const notProfile = "Do not pass profileId: Setall adds the team's profile.";
  const declared = new Map(op.params.filter((param) => param.in === "query" && param.name !== "profileId").map((param) => [param.name, param]));
  const takesProfile = op.params.some((param) => param.in === "query" && param.name === "profileId");
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (key === "profileId" && takesProfile) {
      if (value !== profileId) throw new Error(notProfile);
      continue;
    }
    if (!declared.has(key)) {
      throw new Error(`Unknown query parameter "${key}". This operation takes: ${[...declared.keys()].slice(0, 40).join(", ") || "none"}.`);
    }
    for (const item of scalarList(value)) query.append(key, item);
  }
  const missing = [...declared.values()].filter((param) => param.required && !Object.hasOwn(input.query ?? {}, param.name));
  if (missing.length) throw new Error(`Pass the required query parameters: ${missing.map((param) => param.name).join(", ")}.`);
  if (takesProfile && profileId) query.set("profileId", profileId);

  let body: Record<string, unknown> | undefined;
  let bodyProfile = false;
  if (op.body) {
    body = structuredClone(input.body ?? {});
    const properties = record(op.body.properties) ?? {};
    if (Object.hasOwn(properties, "profileId")) {
      if (body.profileId !== undefined && body.profileId !== null && body.profileId !== profileId) throw new Error(notProfile);
      if (profileId) {
        body.profileId = profileId;
        bodyProfile = true;
      }
    } else if (Object.hasOwn(body, "profileId")) {
      throw new Error(notProfile);
    }
    if (JSON.stringify(body).length > 200_000) throw new Error("The request body is too large.");
  } else if (input.body && Object.keys(input.body).length) {
    throw new Error("This operation takes no request body. Pass its inputs as query parameters.");
  }

  const accountIds = new Set<string>();
  const postIds = new Set<string>();
  let nativePostId = false;
  const collect = (value: string, key: string) => {
    for (const part of key === "accountIds" ? value.split(",") : [value]) {
      const kind = checkSocialId(part, key);
      if (kind === "acc") accountIds.add(part);
      else if (kind === "pst") postIds.add(part);
      else if (kind === "prf" && part !== profileId) throw new Error(notProfile);
      else if (kind === "med") throw new Error("Uploaded media ids (med_...) cannot be checked for this team. Pass the media as a public https url instead.");
      else if (!kind && key === "postId" && part.trim()) nativePostId = true;
    }
  };
  for (const [key, value] of Object.entries(pathParams)) collect(value, key);
  for (const [key, value] of query.entries()) collect(value, key);
  if (body) visitBody(body, op.body, collect);

  const kind = postKind(op);
  const post = kind ? { kind, delivery: postDelivery(kind, body ?? {}) } : null;
  return {
    operation: op, path, query, body, effect: op.scope === "social:read" ? "read" : "change", pathParams,
    accountIds: [...accountIds].sort(), postIds: [...postIds].sort(), nativePostId,
    profile: Boolean(profileId) && ((takesProfile && query.has("profileId")) || bodyProfile), post,
  };
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = record(value);
  if (!object) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
}

/** An uploaded file is the same one wherever it is served from, so its id is pinned instead of its links. */
export function pinnedMedia(item: unknown) {
  const media = record(item);
  if (typeof media?.mediaId !== "string") return item;
  return Object.fromEntries(Object.entries(media).filter(([key]) => key !== "url" && key !== "thumbnailUrl"));
}

/** Without what the post costs: that settles on its own while the card is open. */
function pinnedPost(post: StoredPost) {
  const targets = post.targets.map((target) => Object.fromEntries(Object.entries({ ...target, customMedia: target.customMedia.map(pinnedMedia) }).filter(([key]) => key !== "charge")));
  return { ...post, media: post.media.map(pinnedMedia), targets };
}

/**
 * What a member approves: the exact request, the price cap Waka sends with it, and the accounts and posts it names
 * as they were read back from the team's profile. A post edited elsewhere in between needs a new approval.
 */
export function socialCallFingerprint(call: PreparedSocialCall, checked: { profileId: string; accounts: unknown[]; posts: StoredPost[]; maxPriceMicros: number | null }) {
  return createHash("sha256").update(canonicalJson({
    operation: call.operation.operationId, method: call.operation.method, path: call.path,
    query: [...call.query.entries()].sort(), body: call.body ?? null, effect: call.effect,
    profile: checked.profileId, accounts: checked.accounts, posts: checked.posts.map(pinnedPost), maxPrice: checked.maxPriceMicros,
  })).digest("hex");
}

/** One platform a post goes to, with the text and media it shows there. */
export type PostTarget = {
  accountId: string | null;
  platform: string | null;
  text: string | null;
  customText: boolean;
  /** Media of its own, in place of the post's. */
  customMedia: unknown[] | null;
  scheduledFor: string | null;
  /** Other words the platform shows, such as a first comment or poll options, and the platform's settings. */
  extraTexts: { key: string; value: string }[];
  settings: CardField[];
};

const SPECIFIC_TEXT = /^(?:firstComment|description|title|caption|text|comment|message|options|.*\.options)$/;

/** A platform's own options: the words it shows, and every other setting with nested ones and lists. */
function platformSpecific(value: unknown) {
  const extraTexts: PostTarget["extraTexts"] = [];
  const settings: CardField[] = [];
  for (const field of cardFields(record(value) ?? {})) {
    const words = Array.isArray(field.value) ? field.value : [field.value];
    if (SPECIFIC_TEXT.test(field.key) && words.length && words.every((word) => typeof word === "string" && word.trim())) {
      extraTexts.push({ key: field.key, value: words.join(" / ") });
    } else settings.push(field);
  }
  return { extraTexts, settings };
}

const POST_FIELDS = new Set(["content", "title", "mediaItems", "platforms", "publishNow", "isDraft", "scheduledFor", "timezone", "profileId"]);
const TARGET_FIELDS = new Set(["accountId", "platform", "customContent", "customMedia", "scheduledFor", "platformSpecificData"]);

/** Inputs the card has no line of its own for. */
function otherFields(value: Record<string, unknown>, known: Set<string>) {
  return cardFields(Object.fromEntries(Object.entries(value).filter(([key]) => !known.has(key))));
}

export type PostPlan = {
  text: string | null;
  title: string | null;
  /** What an update removes from the post: its text, title, media or accounts. */
  cleared: ("content" | "title" | "mediaItems" | "platforms")[];
  /** Other inputs of the request, for the details. */
  other: CardField[];
  media: unknown[];
  scheduledFor: string | null;
  timezone: string | null;
  targets: PostTarget[];
  /** Stored accounts that an update's new platforms list leaves out, so the post no longer goes to them. */
  removed: { accountId: string | null; platform: string | null }[];
};

/** What AIsa charges for one platform of the post's current submission. `micros` is the final cost, or the hold until then. */
type SocialCharge = { status: "pending" | "charged" | "released"; micros: number };

export type StoredPost = {
  status: string | null;
  title: string | null;
  content: string | null;
  media: unknown[];
  scheduledFor: string | null;
  timezone: string | null;
  targets: {
    accountId: string | null; platform: string | null; customContent: string | null; customMedia: unknown[]; scheduledFor: string | null;
    platformSpecificData: Record<string, unknown> | null; status: string | null; live: boolean;
    /** Null for a platform AIsa never billed. */
    charge: SocialCharge | null;
  }[];
};

function optionalText(value: unknown) {
  return typeof value === "string" && value.trim() ? value : null;
}

/** Stored data without its unset fields, which would read as something the change clears. */
function present(value: unknown): unknown {
  if (Array.isArray(value)) {
    const items = value.map(present).filter((item) => item !== undefined);
    return items.length ? items : undefined;
  }
  const object = record(value);
  if (!object) return value === null || value === "" ? undefined : value;
  const fields = Object.entries(object).map(([key, item]) => [key, present(item)] as const).filter(([, item]) => item !== undefined);
  return fields.length ? Object.fromEntries(fields) : undefined;
}

const OWN_FIELDS = ["customContent", "customMedia", "platformSpecificData"] as const;

/** New platforms entries replace the stored ones, so what they leave out must be named: the card cannot say what happens to it otherwise. */
function requireStoredOptions(requested: Record<string, unknown>[], stored: StoredPost) {
  for (const target of requested) {
    const before = stored.targets.find((item) => item.accountId === target.accountId);
    if (!before) continue;
    const left: string[] = OWN_FIELDS.filter((key) => target[key] === undefined && (Array.isArray(before[key]) ? before[key].length : before[key]));
    if (target.scheduledFor === undefined && before.scheduledFor && before.scheduledFor !== stored.scheduledFor) left.push("scheduledFor");
    if (left.length) {
      throw new Error(`The stored post already has ${left.join(", ")} for ${before.accountId}. Read the post and pass each of them in that platforms entry, changed or not, or null to remove it, so the approval shows it.`);
    }
  }
}

/** The post as it will be after the call: the request over the stored post for an update, the stored post otherwise. */
export function postPlan(call: PreparedSocialCall, stored: StoredPost | null): PostPlan | null {
  if (!call.post) return null;
  const body = call.post.kind === "create" || call.post.kind === "update" ? call.body ?? {} : {};
  const has = (key: string) => Object.hasOwn(body, key) && body[key] !== undefined;
  const text = has("content") ? optionalText(body.content) : stored?.content ?? null;
  const media = has("mediaItems") ? (Array.isArray(body.mediaItems) ? body.mediaItems : []) : stored?.media ?? [];
  const scheduledFor = has("scheduledFor") ? optionalText(body.scheduledFor) : stored?.scheduledFor ?? null;
  const timezone = has("timezone") ? optionalText(body.timezone) : stored?.timezone ?? null;
  const title = has("title") ? optionalText(body.title) : stored?.title ?? null;
  const cleared = call.post.kind === "update"
    ? (["content", "title", "mediaItems", "platforms"] as const).filter((key) => has(key) && (Array.isArray(body[key]) ? !(body[key] as unknown[]).length : !optionalText(body[key])))
    : [];
  const requested = Array.isArray(body.platforms) ? body.platforms.map((value) => record(value) ?? {}) : null;
  if (requested && stored) requireStoredOptions(requested, stored);
  const storedTargets = call.post.kind === "delete" ? (stored?.targets ?? []).filter((target) => target.live) : stored?.targets ?? [];
  const targets: PostTarget[] = requested
    ? requested.map((target) => {
      const custom = optionalText(target.customContent);
      const specific = platformSpecific(target.platformSpecificData);
      const removed = stored ? OWN_FIELDS.filter((key) => target[key] === null || target[key] === "" || (key === "platformSpecificData" && target[key] && !Object.keys(target[key]).length)) : [];
      return {
        accountId: typeof target.accountId === "string" ? target.accountId : null,
        platform: typeof target.platform === "string" ? target.platform : null,
        text: custom ?? text, customText: custom !== null,
        customMedia: Array.isArray(target.customMedia) ? target.customMedia : null,
        scheduledFor: optionalText(target.scheduledFor), extraTexts: specific.extraTexts,
        settings: [...specific.settings, ...removed.map((key) => ({ key, value: null })), ...otherFields(target, TARGET_FIELDS)],
      };
    })
    : storedTargets.map((target) => ({
      accountId: target.accountId, platform: target.platform,
      text: target.customContent ?? text, customText: target.customContent !== null,
      customMedia: target.customMedia.length ? target.customMedia : null,
      scheduledFor: target.scheduledFor, ...platformSpecific(target.platformSpecificData),
    }));
  const kept = new Set(targets.map((target) => target.accountId));
  const removed = requested ? (stored?.targets ?? []).filter((target) => !kept.has(target.accountId)).map(({ accountId, platform }) => ({ accountId, platform })) : [];
  // wait only decides whether the answer waits for the platforms.
  const query = [...call.query.entries()].filter(([key]) => key !== "profileId" && key !== "wait").map(([key, value]) => ({ key, value }));
  return { text, title, cleared, other: [...query, ...otherFields(body, POST_FIELDS)], media, scheduledFor, timezone, targets, removed };
}

// A superset of what the platform links, so a price that depends on a link is never underestimated.
const LINK = /https?:\/\/|www\.|\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}(?=$|[\s/:?#),.!'"])/i;

/** The most AIsa can charge for the post: every target that publishes, at its platform's price. */
export function publicationMicros(pricing: SocialPricing, targets: PostTarget[]) {
  if (pricing.kind !== "per_post") return null;
  return targets.reduce((sum, target) => {
    const x = target.platform === "twitter" || target.platform === "x";
    return sum + (!x ? pricing.otherMicros : target.text && LINK.test(target.text) ? pricing.xUrlMicros : pricing.xMicros);
  }, 0);
}

function parseCharge(value: unknown): SocialCharge | null {
  const charge = record(value);
  if (!charge) return null;
  const micros = (field: unknown) => (typeof field === "number" && Number.isSafeInteger(field) && field >= 0 ? field : null);
  const cost = micros(charge.customerCostMicrosUsd);
  if (charge.status === "released") return { status: "released", micros: 0 };
  // A final cost that cannot be read is not final.
  return charge.status === "charged" && cost !== null ? { status: "charged", micros: cost } : { status: "pending", micros: micros(charge.reservedMicrosUsd) ?? 0 };
}

export function parseStoredPost(value: unknown): (StoredPost & { id: string; profileId: string | null }) | null {
  const item = record(value);
  if (typeof item?.id !== "string") return null;
  const list = (field: unknown) => (Array.isArray(field) ? (present(field) as unknown[] | undefined) ?? [] : []);
  const string = (field: unknown) => (typeof field === "string" && field ? field : null);
  return {
    id: item.id, profileId: string(item.profileId), status: string(item.status), title: optionalText(item.title), content: optionalText(item.content),
    media: list(item.mediaItems), scheduledFor: string(item.scheduledFor), timezone: string(item.timezone),
    targets: (Array.isArray(item.platforms) ? item.platforms : []).map((entry) => {
      const target = record(entry) ?? {};
      const status = string(target.status);
      return {
        accountId: string(target.accountId), platform: string(target.platform), customContent: optionalText(target.customContent),
        customMedia: list(target.customMedia), scheduledFor: string(target.scheduledFor),
        platformSpecificData: record(present(target.platformSpecificData)), status,
        live: (status === "published" || status === "partial") && !target.removedAt,
        charge: parseCharge(target.charge),
      };
    }),
  };
}

const TEXT_KEY = /^(?:content|message|comment|text|caption|reply|description)$/;

/** The words a non-post change sends, and every other input the member reads on the card. Nothing is left out. */
export function socialCardFacts(call: PreparedSocialCall) {
  const texts: { key: string; value: string }[] = [];
  const details: CardField[] = [
    ...Object.entries(call.pathParams).map(([key, value]) => ({ key, value })),
    ...[...call.query.entries()].filter(([key]) => key !== "profileId").map(([key, value]) => ({ key, value })),
  ];
  for (const { key, value } of cardFields(call.body ?? {})) {
    if (typeof value === "string" && value.trim() && TEXT_KEY.test(key)) texts.push({ key, value });
    else if (key !== "profileId") details.push({ key, value });
  }
  return { texts, details };
}

const STOP_WORDS = new Set(["a", "an", "the", "to", "for", "of", "on", "in", "and", "or", "my", "our", "with", "by", "from", "new", "please", "me", "we", "it", "social", "media"]);

function terms(value: string) {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

function priceLabel(op: SocialOperation) {
  if (op.pricing.kind === "free") return "free";
  if (op.pricing.kind === "fixed") return op.pricing.micros ? `US$${op.pricing.micros / 1_000_000} per successful call` : "free";
  if (op.pricing.kind === "per_post") return "charged per platform once published; drafts are free";
  return "see the operation";
}

function effectLabel(op: SocialOperation) {
  return op.scope === "social:read" ? "read" : op.scope === "social:publish" ? "change, acts in public" : "change";
}

export function searchSocialOperations(catalog: SocialCatalog, q: string, options: { platform?: string; effect?: "read" | "change"; limit: number }) {
  const words = terms(q);
  if (!words.length) words.push(...q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const platform = options.platform ? terms(options.platform === "twitter" ? "twitter x" : options.platform) : [];
  return catalog.operations.flatMap((op) => {
    if (options.effect && (op.scope === "social:read" ? "read" : "change") !== options.effect) return [];
    const summary = op.summary.toLowerCase();
    const id = `${op.operationId} ${op.capability ?? ""}`.toLowerCase();
    const path = op.path.toLowerCase();
    const description = op.description.toLowerCase();
    let score = 0;
    let matched = 0;
    for (const term of words) {
      const hit = (summary.includes(term) ? 4 : 0) + (id.includes(term) ? 3 : 0) + (path.includes(term) ? 2 : 0) + (description.includes(term) ? 1 : 0);
      if (hit) matched += 1;
      score += hit;
    }
    for (const term of platform) score += (summary.includes(term) ? 2 : 0) + (path.includes(term) ? 2 : 0) + (description.includes(term) ? 1 : 0);
    return matched ? [{ op, score: score + matched * 5 }] : [];
  })
    .sort((a, b) => b.score - a.score || a.op.summary.length - b.op.summary.length)
    .slice(0, options.limit)
    .map(({ op }) => ({
      operationId: op.operationId, method: op.method, path: op.path, summary: op.summary, effect: effectLabel(op), price: priceLabel(op),
      ...(op.capability && { capability: op.capability }),
    }));
}

const SCHEMA_KEYS = ["type", "format", "enum", "const", "default", "pattern", "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "minItems", "maxItems", "required"];

function trimSchema(value: unknown, depth: number): unknown {
  const schema = record(value);
  if (!schema) return value;
  const out: Record<string, unknown> = {};
  for (const key of SCHEMA_KEYS) {
    if (Object.hasOwn(schema, key)) out[key] = key === "enum" && Array.isArray(schema.enum) ? schema.enum.slice(0, 40) : schema[key];
  }
  const description = text(schema.description);
  if (description) out.description = clip(description, depth <= 1 ? 300 : 160);
  if (depth >= 5) return out;
  const properties = record(schema.properties);
  if (properties) out.properties = Object.fromEntries(Object.entries(properties).map(([key, item]) => [key, trimSchema(item, depth + 1)]));
  if (schema.items) out.items = trimSchema(schema.items, depth + 1);
  for (const key of ["oneOf", "anyOf", "allOf"]) {
    if (Array.isArray(schema[key])) out[key] = (schema[key] as unknown[]).slice(0, 8).map((item) => trimSchema(item, depth + 1));
  }
  if (typeof schema.additionalProperties === "boolean") out.additionalProperties = schema.additionalProperties;
  else if (record(schema.additionalProperties)) out.additionalProperties = trimSchema(schema.additionalProperties, depth + 1);
  return out;
}

export function socialOperationDetail(op: SocialOperation) {
  let body: Record<string, unknown> | null = null;
  if (op.body) {
    body = trimSchema(op.body, 0) as Record<string, unknown>;
    const properties = record(body.properties);
    if (properties) delete properties.profileId;
    if (Array.isArray(body.required)) body.required = body.required.filter((name) => name !== "profileId");
  }
  const param = ({ name, required, description, schema }: Param) => ({
    name, required, ...(description && { description: clip(description, 300) }), ...(schema && { schema: trimSchema(schema, 1) }),
  });
  const notes = [
    "Name accounts by accountId (acc_...) from integration_search and posts by their pst_ id. Never pass profileId: Setall adds the team's profile.",
    op.scope === "social:read"
      ? "Read: runs without approval."
      : "Change: the requesting member approves it on an approval card first. Scheduled runs cannot run it.",
  ];
  if (op.adminOnly) {
    notes.push(`${op.adminOnly === "identity" ? "Chooses the Page, organization or location the account acts as" : "Sets where the account posts by default"} for the whole team: only a team admin can run it.`);
  }
  if (postKind(op) === "create" || postKind(op) === "update") {
    notes.push(
      "publishNow: true publishes at once; scheduledFor schedules it; otherwise it stays a draft. A time without an offset needs timezone (an IANA name such as America/New_York).",
      "Media items take a public https url of the file itself. Uploaded media ids (med_...) are not accepted.",
      "TikTok asks for contentPreviewConfirmed and expressConsentGiven from the user. The approval card, with the full text and a link to every media file, is the member's preview: set them only for content the member asked to post.",
      "Publishing answers 202 while AIsa publishes in the background: read the post afterwards to see each platform's outcome.",
    );
  }
  if (postKind(op) === "update") {
    notes.push("platforms replaces the post's accounts: name every account it should still go to, or leave platforms out to keep them all.");
  }
  notes.push(`Price: ${priceLabel(op)}.`);
  return {
    operationId: op.operationId, method: op.method, path: op.path, summary: op.summary,
    ...(op.capability && { capability: op.capability }), effect: effectLabel(op),
    description: clip(op.description, 2_000),
    pathParams: op.params.filter((item) => item.in === "path").map(param),
    query: op.params.filter((item) => item.in === "query" && item.name !== "profileId").map(param),
    body, bodyRequired: op.bodyRequired, notes,
  };
}
