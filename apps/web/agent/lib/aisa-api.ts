import { createHash } from "node:crypto";

import { logEvent, upstreamErrorCode } from "../../lib/event-log";
import { upstreamStatusReason } from "../../lib/upstream-events";
import { record } from "./tool-support";

/**
 * The AIsa REST API behind AIsa Ads and AIsa Social. One deployment key serves every team, so each team's ad
 * connections and social accounts live under its own AIsa profile, found by name (`waka-org-<orgId>`). The callers
 * read back every connection, account and post the agent uses and compare it with that profile; nothing from the
 * model is trusted to name a profile.
 */

const DEFAULT_API_URL = "https://api.aisa.one";
const OPENAPI_TTL_MS = 60 * 60_000;
const PROFILE_TTL_MS = 10 * 60_000;
const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_OPENAPI_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 50;

export type AisaApiConfig = { apiKey: string; origin: string };
/** The service named in the errors the member reads. */
export type AisaService = "AIsa" | "AIsa Ads" | "AIsa Social";

function loopback(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** The key and API origin, or null when the API is off. `AISA_API_URL` must be HTTPS (plain HTTP only on loopback). */
export function aisaApiConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AisaApiConfig | null {
  const apiKey = env.AISA_API_KEY?.trim();
  if (!apiKey) return null;
  let url: URL;
  try {
    url = new URL(env.AISA_API_URL?.trim() || DEFAULT_API_URL);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url.hostname))) return null;
  return { apiKey, origin: url.origin };
}

/**
 * `failed`: nothing happened (or a read failed). `unknown`: a change may already have reached the platform, so it
 * must never be retried automatically.
 */
export class AisaApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly outcome: "failed" | "unknown",
    readonly httpStatus?: number,
    readonly param?: string,
    /** What the call cost although it failed; null when AIsa did not say. */
    readonly costMicros: number | null = null,
  ) {
    super(message);
    this.name = "AisaApiError";
  }
}

class ResponseTooLarge extends Error {}

async function boundedText(response: Response, limit: number) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      bytes += chunk.value.byteLength;
      if (bytes > limit) throw new ResponseTooLarge();
      chunks.push(chunk.value);
    }
    return Buffer.concat(chunks, bytes).toString("utf8");
  } finally {
    await reader.cancel().catch(() => undefined);
  }
}

function parseJson(text: string): unknown {
  if (!text.trim()) return null;
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** A single line of upstream text, without the deployment key. */
function publicText(value: unknown, apiKey: string, limit = 500) {
  if (typeof value !== "string") return undefined;
  const text = value.replaceAll(apiKey, "[redacted]").replace(/\s+/g, " ").trim();
  return text ? text.slice(0, limit) : undefined;
}

export type AisaApiRequest = {
  service: AisaService;
  /** Account lists share one profile read. Report a failed request only once, where it runs. */
  listSource?: "social" | "ads" | "profile";
  method: string;
  path: string;
  query?: URLSearchParams;
  body?: unknown;
  /** Extra headers the caller decided on, such as a spend confirmation or a price cap. */
  headers?: Record<string, string>;
  /** A change: a timeout or a 5xx means the outcome is unknown. */
  change?: boolean;
  orgId?: string;
  signal: AbortSignal;
};

/** What AIsa charged for a call. A response without the header is null, which is not the same as free. */
function costMicros(headers: Headers) {
  const value = headers.get("x-aisa-customer-cost-micros-usd")?.trim();
  const micros = value && /^\d+$/.test(value) ? Number(value) : null;
  return Number.isSafeInteger(micros) ? micros : null;
}

export type AisaApiAnswer = { httpStatus: number; body: unknown; costMicros: number | null };

export async function aisaApiRequest(config: AisaApiConfig, request: AisaApiRequest): Promise<AisaApiAnswer> {
  const { service, listSource } = request;
  if (!request.path.startsWith("/apis/v1/")) throw new Error(`${service} paths start with /apis/v1/.`);
  request.signal.throwIfAborted();
  const url = new URL(request.path, config.origin);
  if (url.origin !== config.origin || url.pathname !== request.path) throw new Error(`${service} paths cannot contain dot segments or change the host.`);
  if (request.query) url.search = request.query.toString();
  const headers: Record<string, string> = { ...request.headers, authorization: `Bearer ${config.apiKey}`, accept: "application/json" };
  if (request.body !== undefined) headers["content-type"] = "application/json";
  const deadline = AbortSignal.timeout(request.change ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
  const report = (reason: ReturnType<typeof upstreamStatusReason>, http_status?: number, code?: string) => {
    if (request.signal.aborted) {
      if (!listSource || request.signal.reason?.name !== "TimeoutError") return;
      reason = "timeout";
    }
    if (reason) logEvent("upstream.failed", {
      provider: "aisa", org_id: request.orgId, source: listSource, reason, http_status, code,
    }, "ERROR");
  };
  let response: Response;
  try {
    response = await fetch(url, {
      method: request.method,
      headers,
      redirect: "error",
      ...(request.body !== undefined && { body: JSON.stringify(request.body) }),
      signal: AbortSignal.any([request.signal, deadline]),
    });
  } catch (error) {
    const timedOut = deadline.aborted || (error instanceof Error && error.name === "TimeoutError");
    report(timedOut ? "timeout" : "network");
    if (request.signal.aborted && !request.change) throw request.signal.reason ?? error;
    throw new AisaApiError(timedOut ? "timeout" : "network", `${service} did not answer.`, request.change ? "unknown" : "failed");
  }
  const cost = costMicros(response.headers);
  let text: string;
  try {
    text = await boundedText(response, MAX_RESPONSE_BYTES);
  } catch (error) {
    if (listSource) report(error instanceof ResponseTooLarge ? "server_error" : "network");
    if (response.ok && request.change) return { httpStatus: response.status, body: { note: "The response was too large to read." }, costMicros: cost };
    if (!(error instanceof ResponseTooLarge) && request.change) {
      throw new AisaApiError("network", `The ${service} response was cut off.`, "unknown", response.status, undefined, cost);
    }
    throw new AisaApiError("response_too_large", `The ${service} response was too large.`, "failed", response.status, undefined, cost);
  }
  const body = parseJson(text);
  if (response.ok) {
    if (listSource && !Array.isArray(record(body)?.data)) report("server_error", response.status);
    if (body === undefined && !request.change) throw new AisaApiError("invalid_response", `${service} returned an unreadable response.`, "failed", response.status, undefined, cost);
    return { httpStatus: response.status, body: body ?? null, costMicros: cost };
  }
  const error = record(record(body)?.error);
  const providerCode = upstreamErrorCode(error?.code);
  const code = providerCode ?? `http_${response.status}`;
  const message = publicText(error?.message, config.apiKey) ?? `${service} answered HTTP ${response.status}.`;
  const unknown = code === "outcome_unknown" || (request.change && response.status >= 500 && response.status !== 501);
  const quota = code === "quota_exceeded" || code.endsWith("_quota_exceeded");
  if (listSource || quota || unknown || response.status === 401 || response.status === 403 || response.status === 402 || response.status === 429 || response.status >= 500) {
    report(quota ? "quota" : upstreamStatusReason(response.status) ?? (unknown || listSource ? "server_error" : undefined), response.status, providerCode);
  }
  throw new AisaApiError(code, message, unknown ? "unknown" : "failed", response.status, publicText(error?.param, config.apiKey, 120), cost);
}

type CatalogEntry = { catalog: unknown; fetchedAt: number };
const catalogs = new Map<string, CatalogEntry>();
const pendingCatalogs = new Map<string, Promise<unknown>>();

/** A public AIsa OpenAPI document, cached in memory for an hour; a stale copy is used while a refresh fails. */
export async function loadOpenApiCatalog<T>(
  config: Pick<AisaApiConfig, "origin">, service: AisaService, path: string, build: (doc: Record<string, unknown>) => T, signal: AbortSignal,
): Promise<T> {
  const key = config.origin + path;
  const cached = catalogs.get(key);
  if (cached && Date.now() - cached.fetchedAt < OPENAPI_TTL_MS) return cached.catalog as T;
  let pending = pendingCatalogs.get(key) as Promise<T> | undefined;
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(new URL(path, config.origin), {
          headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const doc = record(parseJson(await boundedText(response, MAX_OPENAPI_BYTES)));
        if (!record(doc?.paths)) throw new Error("no paths");
        const catalog = build(doc!);
        catalogs.set(key, { catalog, fetchedAt: Date.now() });
        return catalog;
      } catch {
        logEvent("upstream.failed", { provider: "aisa", reason: "server_error" }, "ERROR");
        if (cached) return cached.catalog as T;
        throw new AisaApiError("catalog_unavailable", `The ${service} operation catalog could not be loaded.`, "failed");
      } finally {
        pendingCatalogs.delete(key);
      }
    })();
    pendingCatalogs.set(key, pending);
  }
  signal.throwIfAborted();
  return pending;
}

/** Every page of a `data`/`nextCursor` list. */
export async function listPages<T>(
  config: AisaApiConfig, service: AisaService, path: string, base: Record<string, string>,
  parse: (value: unknown) => T | null, orgId: string | undefined, signal: AbortSignal,
) {
  const listSource = service === "AIsa Social" ? "social" : service === "AIsa Ads" ? "ads" : "profile";
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams(base);
    if (cursor) query.set("cursor", cursor);
    const { body } = await aisaApiRequest(config, { service, listSource, method: "GET", path, query, orgId, signal });
    const data = record(body)?.data;
    if (!Array.isArray(data)) throw new AisaApiError("invalid_response", `${service} returned an unexpected list.`, "failed");
    for (const entry of data) {
      const item = parse(entry);
      if (item) items.push(item);
    }
    const next = record(body)?.nextCursor;
    if (typeof next !== "string" || !next || next === cursor) return items;
    cursor = next;
  }
  logEvent("upstream.failed", { provider: "aisa", org_id: orgId, source: listSource, reason: "server_error" }, "ERROR");
  throw new AisaApiError("too_many_pages", `${service} returned more pages than Setall reads.`, "failed");
}

function profileName(orgId: string) {
  return `waka-org-${orgId}`;
}

type Profile = { id: string; name: string; isDefault: boolean; createdAt: number };

function parseProfile(value: unknown): Profile | null {
  const item = record(value);
  if (typeof item?.id !== "string" || typeof item.name !== "string") return null;
  const created = typeof item.createdAt === "string" ? Date.parse(item.createdAt) : NaN;
  return { id: item.id, name: item.name, isDefault: item.isDefault === true, createdAt: Number.isFinite(created) ? created : Infinity };
}

/** Duplicates (two first uses at once) resolve to the oldest, so every instance picks the same profile. */
export function pickProfile(profiles: Profile[], name: string): Profile | null {
  return profiles
    .filter((profile) => profile.name === name && !profile.isDefault)
    .sort((a, b) => a.createdAt - b.createdAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))[0] ?? null;
}

const profiles = new Map<string, { id: string; expiresAt: number }>();
const pendingProfiles = new Map<string, Promise<string | null>>();
/** Lookups are shared only under one signal, so a caller that leaves never cancels another's read. */
const pendingLookups = new WeakMap<AbortSignal, Map<string, Promise<string | null>>>();

function profileKey(config: AisaApiConfig, orgId: string) {
  return JSON.stringify([config.origin, createHash("sha256").update(config.apiKey).digest("hex").slice(0, 16), orgId]);
}

/** The team's AIsa profile id, created on first use. Only connecting an ad or social account should create it. */
export async function orgProfileId(config: AisaApiConfig, orgId: string, signal: AbortSignal): Promise<string> {
  return (await resolveProfile(config, orgId, signal, true))!;
}

/** The team's AIsa profile id, or null when the team has never connected an ad or social account. */
export function findOrgProfileId(config: AisaApiConfig, orgId: string, signal: AbortSignal): Promise<string | null> {
  return resolveProfile(config, orgId, signal, false);
}

async function resolveProfile(config: AisaApiConfig, orgId: string, signal: AbortSignal, create: boolean): Promise<string | null> {
  const key = profileKey(config, orgId);
  const cached = profiles.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.id;
  let shared = create ? pendingProfiles : pendingLookups.get(signal);
  if (!shared) pendingLookups.set(signal, shared = new Map());
  let pending = shared.get(key);
  if (!pending) {
    pending = (async () => {
      const name = profileName(orgId);
      const list = () => listPages(config, "AIsa", "/apis/v1/social/profiles", { limit: "100" }, parseProfile, orgId, signal);
      let found = pickProfile(await list(), name);
      if (!found && !create) return null;
      if (!found) {
        let created: Profile | null = null;
        try {
          const { body } = await aisaApiRequest(config, {
            service: "AIsa", method: "POST", path: "/apis/v1/social/profiles", change: true, orgId, signal,
            body: { name, description: "Ad connections and social accounts of one Setall team. Managed by Setall." },
          });
          created = parseProfile(body);
        } catch (error) {
          if (!(error instanceof AisaApiError) || error.outcome !== "unknown") throw error;
        }
        // Another instance may have created one at the same time; the oldest wins everywhere.
        found = pickProfile(await list(), name) ?? (created?.name === name ? created : null);
        if (!found) throw new AisaApiError("profile_unavailable", "The team's AIsa profile could not be set up.", "failed");
      }
      profiles.set(key, { id: found.id, expiresAt: Date.now() + PROFILE_TTL_MS });
      return found.id;
    })().finally(() => shared.delete(key));
    shared.set(key, pending);
  }
  return pending;
}

/** Forget cached catalogs and profiles (tests). */
export function resetAisaCachesForTests() {
  catalogs.clear();
  profiles.clear();
}
