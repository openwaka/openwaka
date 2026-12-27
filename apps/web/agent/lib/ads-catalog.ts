import { createHash } from "node:crypto";

import { cardFields, type CardField } from "./approval-card-fields";
import { record } from "./tool-support";

/**
 * The AIsa Ads operations the agent may run, read from the public OpenAPI. Each operation declares the scope it needs
 * (`x-aisa-capabilities.required_scope`); that scope, not the model, decides whether a call needs the member's approval
 * and whether Waka sends `X-Aisa-Confirm: spend`.
 */

type AdsScope = "ads:read" | "ads:write" | "ads:spend";
/** `validate`: a spend operation with `validateOnly: true`, which AIsa checks without acting or confirming. */
type AdsEffect = "read" | "validate" | "write" | "spend";

type Param = { name: string; in: "path" | "query"; required: boolean; description?: string; schema: Record<string, unknown> | null };

export type AdsOperation = {
  operationId: string;
  method: string;
  path: string;
  summary: string;
  description: string;
  capability: string | null;
  scope: AdsScope;
  /** Pausing is a write; turning delivery on can spend. */
  spendWhenActivating: boolean;
  /** Changes who has access, or the ad account itself, so only a team admin runs it, in a direct chat. */
  adminOnly: "access" | "account" | null;
  params: Param[];
  body: Record<string, unknown> | null;
  bodyRequired: boolean;
};

export type AdsCatalog = { operations: AdsOperation[]; byId: Map<string, AdsOperation> };

const METHODS = ["get", "post", "put", "patch", "delete"] as const;
// Connecting and disconnecting have their own tools with the team's own checks.
const MANAGED_PATH = /^\/apis\/v1\/ads\/(?:connect|connections)(?:\/|$)/;
// Who can use or manage an ad account or Page: people, email invitations and manager accounts.
const ACCESS_PATH = /^\/apis\/v1\/ads\/(?:accounts\/(?:users|user-invitations|manager-links)|page-users)(?:\/|$)/;
// The ad account itself: creating one, its settings and spend cap, its billing and its default conversion goals.
const ACCOUNT_PATH = /^\/apis\/v1\/ads\/(?:accounts|accounts\/billing(?:\/.*)?|conversions\/goals)$/;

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

export function buildAdsCatalog(doc: Record<string, unknown>): AdsCatalog {
  const operations: AdsOperation[] = [];
  for (const [path, value] of Object.entries(record(doc.paths) ?? {})) {
    const item = record(value);
    if (!item || !/^\/apis\/v1\/ads(?:\/|$)/.test(path) || MANAGED_PATH.test(path)) continue;
    const shared = Array.isArray(item.parameters) ? item.parameters : [];
    for (const method of METHODS) {
      const op = record(item[method]);
      const caps = record(op?.["x-aisa-capabilities"]);
      const scope = caps?.required_scope;
      if (!op || typeof op.operationId !== "string" || (scope !== "ads:read" && scope !== "ads:write" && scope !== "ads:spend")) continue;
      if (op["x-aisa-status"] !== undefined && op["x-aisa-status"] !== "enabled") continue;
      const params = [...shared, ...(Array.isArray(op.parameters) ? op.parameters : [])].flatMap(parseParam);
      // An operation without a connection works on the whole AIsa account, which every team shares.
      if (!params.some((param) => param.name === "connectionId" && param.in === "query")) continue;
      const content = record(record(op.requestBody)?.content);
      const json = record(content?.["application/json"]);
      if (content && Object.keys(content).length && !json) continue;
      operations.push({
        operationId: op.operationId, method: method.toUpperCase(), path,
        summary: text(op.summary) ?? op.operationId, description: text(op.description) ?? "",
        capability: typeof caps!.capability === "string" ? caps!.capability : null,
        scope, spendWhenActivating: scope === "ads:write" && /ads:spend/.test(String(caps!.scope_rule ?? "")),
        adminOnly: scope === "ads:read" ? null : ACCESS_PATH.test(path) ? "access" : ACCOUNT_PATH.test(path) ? "account" : null,
        params, body: record(json?.schema), bodyRequired: record(op.requestBody)?.required === true,
      });
    }
  }
  const byId = new Map<string, AdsOperation>();
  for (const op of operations) {
    byId.set(op.operationId, op);
    if (op.capability && !byId.has(op.capability)) byId.set(op.capability, op);
  }
  return { operations, byId };
}

function effectLabel(op: AdsOperation) {
  if (op.scope === "ads:read") return "read";
  if (op.scope === "ads:spend") return "spend";
  return op.spendWhenActivating ? "write, or spend when it turns delivery on" : "write";
}

const PAUSED_VALUE = /^(?:paused|disable|disabled|draft)$/i;
type StatusField = { name: string; paused: string; active: string | null };

/** Top-level body fields that switch delivery on or off, such as `status`, `statusOption` or `adSetStatus`. */
function statusFields(op: AdsOperation): StatusField[] {
  return Object.entries(record(op.body?.properties) ?? {}).flatMap(([name, schema]) => {
    if (name !== "status" && name !== "statusOption" && !/[a-z]Status$/.test(name)) return [];
    const values = (Array.isArray(record(schema)?.enum) ? record(schema)!.enum as unknown[] : []).filter((v): v is string => typeof v === "string");
    const paused = values.find((v) => PAUSED_VALUE.test(v));
    return paused ? [{ name, paused, active: values.find((v) => /^(?:active|enabled?)$/i.test(v)) ?? null }] : [];
  });
}

function isPausedValue(value: unknown) {
  return typeof value === "string" && PAUSED_VALUE.test(value);
}

export type AdsCallInput = {
  operationId: string;
  connectionId: string;
  pathParams?: Record<string, string | number>;
  query?: Record<string, unknown>;
  body?: Record<string, unknown>;
  startDelivery?: boolean;
};

export type PreparedAdsCall = {
  operation: AdsOperation;
  path: string;
  query: URLSearchParams;
  body?: Record<string, unknown>;
  effect: AdsEffect;
  /** Whether the call turns delivery on, when its status fields say; null when they do not. */
  startsDelivery: boolean | null;
  /** Status values Waka filled in. */
  defaults: Record<string, string>;
  pathParams: Record<string, string>;
};

function scalarList(value: unknown) {
  return (Array.isArray(value) ? value : [value]).map((item) => {
    if (typeof item === "string" || typeof item === "boolean" || (typeof item === "number" && Number.isFinite(item))) return String(item);
    throw new Error("Query values must be strings, numbers, booleans or lists of them.");
  });
}

/** Build the exact request, refusing inputs the operation does not declare. Throws a message the model can act on. */
export function prepareAdsCall(op: AdsOperation, input: AdsCallInput): PreparedAdsCall {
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
    pathParams[name] = value;
    return encodeURIComponent(value);
  });

  const declared = new Map(op.params.filter((param) => param.in === "query" && param.name !== "connectionId").map((param) => [param.name, param]));
  const query = new URLSearchParams({ connectionId: input.connectionId });
  for (const [key, value] of Object.entries(input.query ?? {})) {
    if (key === "connectionId") {
      if (value !== input.connectionId) throw new Error("Pass the connection only as connectionId.");
      continue;
    }
    if (!declared.has(key)) {
      throw new Error(`Unknown query parameter "${key}". This operation takes: ${[...declared.keys()].slice(0, 40).join(", ") || "none"}. Do not pass profileId or accountId: the connection decides the account.`);
    }
    for (const item of scalarList(value)) query.append(key, item);
  }
  const missing = [...declared.values()].filter((param) => param.required && !Object.hasOwn(input.query ?? {}, param.name));
  if (missing.length) throw new Error(`Pass the required query parameters: ${missing.map((param) => param.name).join(", ")}.`);

  let body: Record<string, unknown> | undefined;
  if (op.body) {
    body = structuredClone(input.body ?? {});
    if (Object.hasOwn(body, "connectionId")) {
      if (body.connectionId !== input.connectionId) throw new Error("Pass the connection only as connectionId.");
      delete body.connectionId;
    }
    const properties = record(op.body.properties) ?? {};
    for (const key of ["profileId", "accountId"]) {
      if (Object.hasOwn(body, key) && !Object.hasOwn(properties, key)) {
        throw new Error(`Do not pass ${key}: the connection decides the account.`);
      }
    }
    if (JSON.stringify(body).length > 200_000) throw new Error("The request body is too large.");
  } else if (input.body && Object.keys(input.body).length) {
    throw new Error("This operation takes no request body. Pass its inputs as query parameters.");
  }

  if (op.scope === "ads:read" && input.startDelivery) throw new Error("startDelivery applies only to changes.");
  const fields = body ? statusFields(op) : [];
  const activating = fields.filter((field) => body![field.name] != null && !isPausedValue(body![field.name]));
  if (activating.length && input.startDelivery !== true) {
    throw new Error(`${activating.map((field) => `${field.name}: ${String(body![field.name])}`).join(", ")} turns delivery on and can spend money. ` +
      "Leave it out so Waka creates or keeps it paused, or set startDelivery: true only when the member explicitly asked to start delivery now.");
  }
  const defaults: Record<string, string> = {};
  const primary = fields.find((field) => field.name === "status") ?? fields.find((field) => field.name === "statusOption");
  if (body && primary && body[primary.name] === undefined && op.method === "POST" && op.scope === "ads:spend") {
    const value = input.startDelivery ? primary.active : primary.paused;
    if (value) body[primary.name] = defaults[primary.name] = value;
  }
  const set = fields.filter((field) => body![field.name] != null);
  const startsDelivery = set.length ? set.some((field) => !isPausedValue(body![field.name])) : input.startDelivery ? true : null;

  let effect: AdsEffect = op.scope === "ads:read" ? "read"
    : op.scope === "ads:spend" || input.startDelivery === true || (op.spendWhenActivating && activating.length > 0) ? "spend" : "write";
  // Without the confirmation header AIsa only validates such a request, or refuses it.
  if (effect === "spend" && op.scope === "ads:spend" && body?.validateOnly === true && input.startDelivery !== true &&
      Object.hasOwn(record(op.body?.properties) ?? {}, "validateOnly")) effect = "validate";
  return { operation: op, path, query, body, effect, startsDelivery, defaults, pathParams };
}

// Creatives, images, videos, labels and lists of excluded keywords. Changes to what exists name it only by its ID, so a check cannot tell whether it is the right one.
const UNUSED_PATH = /^\/apis\/v1\/ads\/(?:creatives|images|videos|labels|accounts\/negative-keyword-lists)$/;

/** Adds something new that costs nothing and changes no ad. */
export const createsUnused = ({ operation, effect }: PreparedAdsCall) => effect === "write" && addsUnusedAsset(operation);

function addsUnusedAsset(operation: Pick<AdsOperation, "method" | "path">) {
  return operation.method === "POST" && UNUSED_PATH.test(operation.path);
}

export function adsDefaultMode(operation: AdsOperation) {
  return operation.scope === "ads:read" || (operation.scope === "ads:write" && addsUnusedAsset(operation)) ? "auto" : "ask";
}

function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const object = record(value);
  if (!object) return JSON.stringify(value) ?? "null";
  return `{${Object.keys(object).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`).join(",")}}`;
}

/** What a member approves: the exact request on one connection of the team's profile. */
export function adsCallFingerprint(call: PreparedAdsCall, connection: { id: string; profileId: string }) {
  return createHash("sha256").update(canonicalJson({
    operation: call.operation.operationId, method: call.operation.method, path: call.path,
    query: [...call.query.entries()].sort(), body: call.body ?? null, effect: call.effect,
    connection: [connection.id, connection.profileId],
  })).digest("hex");
}

type CardFact = { key: string; value: string };
export type AdsCardFacts = {
  /** `currency`: the one the amount's own object names, such as a catalog product's. */
  money: (CardFact & { currency: string | null })[];
  budgetType: string | null;
  schedule: CardFact[];
  details: CardField[];
  status: CardFact[];
};

// A ROAS target or floor is a ratio, not an amount.
const MONEY_KEY = /^(?!frequency)(?!.*roas)(?:.*(?:budget|bid|amount|spend|cost|price|cpc|cpm|cpa|cap))/i;
const SCHEDULE_KEY = /^(?:start|end)(?:Date|Time)?$|^(?:start|end)_?(?:date|time)$|schedule/i;

/** Everything the member reads on the approval card. Whatever is not money, schedule or status is a detail; nothing is left out. */
export function adsCardFacts(call: PreparedAdsCall): AdsCardFacts {
  const body = call.body ?? {};
  const fields = cardFields(body);
  const money: AdsCardFacts["money"] = [];
  const schedule: CardFact[] = [];
  const details: CardField[] = [
    ...Object.entries(call.pathParams).map(([key, value]) => ({ key, value })),
    ...[...call.query.entries()].filter(([key]) => key !== "connectionId").map(([key, value]) => ({ key, value })),
  ];
  const status: CardFact[] = [];
  const statusNames = new Set(statusFields(call.operation).map((field) => field.name));
  const budgetType = body.budgetType === "daily" || body.budgetType === "lifetime" ? body.budgetType : null;
  for (const { key, value } of fields) {
    const leaf = key.split(".").at(-1)!;
    const parent = key.slice(0, key.length - leaf.length);
    const text = typeof value === "string" ? value.trim() : typeof value === "number" ? String(value) : "";
    if (text && statusNames.has(key)) status.push({ key, value: text });
    else if (text && MONEY_KEY.test(leaf) && (typeof value === "number" || /^\d+(?:\.\d+)?$/.test(text))) {
      const currency = (fields.find((field) => field.key === `${parent}currency`) ?? fields.find((field) => field.key === "currency"))?.value;
      money.push({ key, value: text, currency: typeof currency === "string" && /^[A-Z]{3}$/.test(currency) ? currency : null });
    } else if (text && SCHEDULE_KEY.test(leaf)) schedule.push({ key, value: text });
    else details.push({ key, value });
  }
  // The budget line says these two.
  const shown = ({ key, value }: CardField) => (key === "budgetType" && budgetType !== null && money.some((item) => /budget/i.test(item.key))) ||
    (key === "currency" && money.some((item) => !item.key.includes(".") && item.currency === value));
  return { money, budgetType, schedule, details: details.filter((field) => !shown(field)), status };
}

const STOP_WORDS = new Set(["a", "an", "the", "to", "for", "of", "on", "in", "and", "or", "my", "our", "with", "by", "from", "new", "please", "me", "we", "it", "ads", "ad"]);

function terms(value: string) {
  return value.toLowerCase().split(/[^a-z0-9]+/).filter((term) => term.length > 1 && !STOP_WORDS.has(term));
}

export function searchAdsOperations(catalog: AdsCatalog, q: string, options: { platform?: string; effect?: "read" | "write" | "spend"; limit: number }) {
  const words = terms(q);
  // "ad" alone is in almost every operation; keep it only when it is the whole query.
  if (!words.length) words.push(...q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean));
  const platform = options.platform ? terms(options.platform) : [];
  return catalog.operations.flatMap((op) => {
    if (options.effect) {
      const effects = op.scope === "ads:read" ? ["read"] : op.scope === "ads:spend" ? ["spend"] : op.spendWhenActivating ? ["write", "spend"] : ["write"];
      if (!effects.includes(options.effect)) return [];
    }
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
    for (const term of platform) score += (summary.includes(term) ? 2 : 0) + (description.includes(term) ? 1 : 0);
    return matched ? [{ op, score: score + matched * 5 }] : [];
  })
    .sort((a, b) => b.score - a.score || a.op.summary.length - b.op.summary.length)
    .slice(0, options.limit)
    .map(({ op }) => ({
      operationId: op.operationId, method: op.method, path: op.path, summary: op.summary, effect: effectLabel(op),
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

export function adsOperationDetail(op: AdsOperation) {
  let body: Record<string, unknown> | null = null;
  if (op.body) {
    body = trimSchema(op.body, 0) as Record<string, unknown>;
    const properties = record(body.properties);
    if (properties) delete properties.connectionId;
    if (Array.isArray(body.required)) body.required = body.required.filter((name) => name !== "connectionId");
  }
  const param = ({ name, required, description, schema }: Param) => ({
    name, required, ...(description && { description: clip(description, 300) }), ...(schema && { schema: trimSchema(schema, 1) }),
  });
  const fields = statusFields(op);
  const notes = [
    "Pass the connection as connectionId on ads_execute, never in query or body, and never profileId or accountId.",
    "Money amounts are whole units of the ad account's currency (50 means 50.00), not cents. Dates without an offset are in the ad account's time zone.",
    op.scope === "ads:read"
      ? "Read: runs without approval."
      : "Change: the requesting member approves it on an approval card first. Scheduled runs cannot run it.",
  ];
  if (op.adminOnly) {
    notes.push(`${op.adminOnly === "access" ? "Changes who has access to the ad account or Page" : "Creates an ad account or changes its settings or billing"}: only a team admin can run it, in a direct chat with Waka.`);
  }
  if (op.scope === "ads:spend" || op.spendWhenActivating) {
    notes.push("Can spend money. Set startDelivery: true only when the member explicitly asked to turn delivery on now.");
  }
  if (fields.length && op.method === "POST" && op.scope === "ads:spend") {
    notes.push(`Waka creates it paused (${fields.map((field) => `${field.name}: ${field.paused}`).join(", ")}) unless startDelivery is true.`);
  }
  if (op.scope === "ads:spend" && Object.hasOwn(record(op.body?.properties) ?? {}, "validateOnly")) {
    notes.push("validateOnly: true checks the request without creating anything and needs no approval.");
  }
  return {
    operationId: op.operationId, method: op.method, path: op.path, summary: op.summary,
    ...(op.capability && { capability: op.capability }), effect: effectLabel(op),
    description: clip(op.description, 2_000),
    pathParams: op.params.filter((item) => item.in === "path").map(param),
    query: op.params.filter((item) => item.in === "query" && item.name !== "connectionId").map(param),
    body, bodyRequired: op.bodyRequired, notes,
  };
}
