import { createHash } from "node:crypto";

import { logEvent } from "../../lib/event-log";
import { upstreamStatusReason } from "../../lib/upstream-events";
import { buildAdsCatalog, type AdsCatalog } from "./ads-catalog";
import { record } from "./tool-support";

/**
 * AIsa Ads over HTTP. One deployment key serves every team, so each team's ad connections live under its own AIsa
 * social profile, found by name (`waka-org-<orgId>`). Every connection the agent uses is read back and compared with
 * that profile here; nothing from the model is trusted to name a profile.
 */

const ADS_DEFAULT_API_URL = "https://api.aisa.one";
const OPENAPI_PATH = "/info/openapi/aisa-ads.json";
const OPENAPI_TTL_MS = 60 * 60_000;
const PROFILE_TTL_MS = 10 * 60_000;
const READ_TIMEOUT_MS = 30_000;
const WRITE_TIMEOUT_MS = 120_000;
const MAX_RESPONSE_BYTES = 8 * 1024 * 1024;
const MAX_OPENAPI_BYTES = 16 * 1024 * 1024;
const MAX_PAGES = 50;

export type AdsConfig = { apiKey: string; origin: string };

function loopback(hostname: string) {
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "[::1]";
}

/** The key and API origin, or null when ads are off. `AISA_API_URL` must be HTTPS (plain HTTP only on loopback). */
export function adsConfigFromEnv(env: NodeJS.ProcessEnv = process.env): AdsConfig | null {
  const apiKey = env.AISA_API_KEY?.trim();
  if (!apiKey) return null;
  let url: URL;
  try {
    url = new URL(env.AISA_API_URL?.trim() || ADS_DEFAULT_API_URL);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback(url.hostname))) return null;
  return { apiKey, origin: url.origin };
}

/**
 * `failed`: nothing happened (or a read failed). `unknown`: a change may already have reached the ad platform, so it
 * must never be retried automatically.
 */
export class AdsApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly outcome: "failed" | "unknown",
    readonly httpStatus?: number,
    readonly param?: string,
  ) {
    super(message);
    this.name = "AdsApiError";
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

export type AdsRequest = {
  method: string;
  path: string;
  query?: URLSearchParams;
  body?: unknown;
  /** Sends `X-Aisa-Confirm: spend`. Only after the member approved an operation that can spend. */
  confirmSpend?: boolean;
  /** A change: a timeout or a 5xx means the outcome is unknown. */
  change?: boolean;
  orgId?: string;
  signal: AbortSignal;
};

export async function adsRequest(config: AdsConfig, request: AdsRequest): Promise<{ httpStatus: number; body: unknown }> {
  if (!request.path.startsWith("/apis/v1/")) throw new Error("AIsa Ads paths start with /apis/v1/.");
  request.signal.throwIfAborted();
  const url = new URL(request.path, config.origin);
  if (url.origin !== config.origin || url.pathname !== request.path) throw new Error("AIsa Ads paths cannot contain dot segments or change the host.");
  if (request.query) url.search = request.query.toString();
  const headers: Record<string, string> = { authorization: `Bearer ${config.apiKey}`, accept: "application/json" };
  if (request.body !== undefined) headers["content-type"] = "application/json";
  if (request.confirmSpend) headers["x-aisa-confirm"] = "spend";
  const deadline = AbortSignal.timeout(request.change ? WRITE_TIMEOUT_MS : READ_TIMEOUT_MS);
  const report = (reason: ReturnType<typeof upstreamStatusReason>) => {
    if (reason) logEvent("upstream.failed", { provider: "aisa", org_id: request.orgId, reason }, "ERROR");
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
    if (request.signal.aborted && !request.change) throw request.signal.reason ?? error;
    const timedOut = deadline.aborted || (error instanceof Error && error.name === "TimeoutError");
    if (!request.signal.aborted) report(timedOut ? "timeout" : "network");
    throw new AdsApiError(timedOut ? "timeout" : "network", "AIsa Ads did not answer.", request.change ? "unknown" : "failed");
  }
  let text: string;
  try {
    text = await boundedText(response, MAX_RESPONSE_BYTES);
  } catch (error) {
    if (response.ok && request.change) return { httpStatus: response.status, body: { note: "The response was too large to read." } };
    if (!(error instanceof ResponseTooLarge) && request.change) {
      throw new AdsApiError("network", "The AIsa Ads response was cut off.", "unknown", response.status);
    }
    throw new AdsApiError("response_too_large", "The AIsa Ads response was too large.", "failed", response.status);
  }
  const body = parseJson(text);
  if (response.ok) {
    if (body === undefined && !request.change) throw new AdsApiError("invalid_response", "AIsa Ads returned an unreadable response.", "failed", response.status);
    return { httpStatus: response.status, body: body ?? null };
  }
  const error = record(record(body)?.error);
  const code = typeof error?.code === "string" && /^[a-z0-9_.]{1,80}$/.test(error.code) ? error.code : `http_${response.status}`;
  const message = publicText(error?.message, config.apiKey) ?? `AIsa Ads answered HTTP ${response.status}.`;
  const unknown = code === "outcome_unknown" || (request.change && response.status >= 500 && response.status !== 501);
  if (unknown || response.status === 401 || response.status === 403 || response.status === 402 || response.status === 429 || response.status >= 500) {
    report(upstreamStatusReason(response.status) ?? (unknown ? "server_error" : undefined));
  }
  throw new AdsApiError(code, message, unknown ? "unknown" : "failed", response.status, publicText(error?.param, config.apiKey, 120));
}

type CatalogEntry = { catalog: AdsCatalog; fetchedAt: number };
const catalogs = new Map<string, CatalogEntry>();
const pendingCatalogs = new Map<string, Promise<AdsCatalog>>();

/** The public AIsa Ads OpenAPI, cached in memory for an hour; a stale copy is used while a refresh fails. */
export async function loadAdsCatalog(config: Pick<AdsConfig, "origin">, signal: AbortSignal): Promise<AdsCatalog> {
  const cached = catalogs.get(config.origin);
  if (cached && Date.now() - cached.fetchedAt < OPENAPI_TTL_MS) return cached.catalog;
  let pending = pendingCatalogs.get(config.origin);
  if (!pending) {
    pending = (async () => {
      try {
        const response = await fetch(new URL(OPENAPI_PATH, config.origin), {
          headers: { accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(READ_TIMEOUT_MS),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const doc = record(parseJson(await boundedText(response, MAX_OPENAPI_BYTES)));
        if (!record(doc?.paths)) throw new Error("no paths");
        const catalog = buildAdsCatalog(doc!);
        catalogs.set(config.origin, { catalog, fetchedAt: Date.now() });
        return catalog;
      } catch {
        logEvent("upstream.failed", { provider: "aisa", reason: "server_error" }, "ERROR");
        if (cached) return cached.catalog;
        throw new AdsApiError("catalog_unavailable", "The AIsa Ads operation catalog could not be loaded.", "failed");
      } finally {
        pendingCatalogs.delete(config.origin);
      }
    })();
    pendingCatalogs.set(config.origin, pending);
  }
  signal.throwIfAborted();
  return pending;
}

export function cachedAdsCatalog(config: Pick<AdsConfig, "origin">) {
  return catalogs.get(config.origin)?.catalog ?? null;
}

function adsProfileName(orgId: string) {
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

async function pages<T>(config: AdsConfig, path: string, base: Record<string, string>, parse: (value: unknown) => T | null, orgId: string | undefined, signal: AbortSignal) {
  const items: T[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const query = new URLSearchParams(base);
    if (cursor) query.set("cursor", cursor);
    const { body } = await adsRequest(config, { method: "GET", path, query, orgId, signal });
    const data = record(body)?.data;
    if (!Array.isArray(data)) throw new AdsApiError("invalid_response", "AIsa Ads returned an unexpected list.", "failed");
    for (const entry of data) {
      const item = parse(entry);
      if (item) items.push(item);
    }
    const next = record(body)?.nextCursor;
    if (typeof next !== "string" || !next || next === cursor) return items;
    cursor = next;
  }
  throw new AdsApiError("too_many_pages", "AIsa Ads returned more pages than Waka reads.", "failed");
}

const profiles = new Map<string, { id: string; expiresAt: number }>();
const pendingProfiles = new Map<string, Promise<string | null>>();

function profileKey(config: AdsConfig, orgId: string) {
  return JSON.stringify([config.origin, createHash("sha256").update(config.apiKey).digest("hex").slice(0, 16), orgId]);
}

/** The team's AIsa profile id, created on first use. Only connecting an ad account should create it. */
export async function orgProfileId(config: AdsConfig, orgId: string, signal: AbortSignal): Promise<string> {
  return (await resolveProfile(config, orgId, signal, true))!;
}

/** The team's AIsa profile id, or null when the team has never connected an ad account. */
export function findOrgProfileId(config: AdsConfig, orgId: string, signal: AbortSignal): Promise<string | null> {
  return resolveProfile(config, orgId, signal, false);
}

async function resolveProfile(config: AdsConfig, orgId: string, signal: AbortSignal, create: boolean): Promise<string | null> {
  const key = profileKey(config, orgId);
  const cached = profiles.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.id;
  const pendingKey = `${key}:${create}`;
  let pending = pendingProfiles.get(pendingKey);
  if (!pending) {
    pending = (async () => {
      const name = adsProfileName(orgId);
      const list = () => pages(config, "/apis/v1/social/profiles", { limit: "100" }, parseProfile, orgId, signal);
      let found = pickProfile(await list(), name);
      if (!found && !create) return null;
      if (!found) {
        let created: Profile | null = null;
        try {
          const { body } = await adsRequest(config, {
            method: "POST", path: "/apis/v1/social/profiles", change: true, orgId, signal,
            body: { name, description: "Ad connections of one Waka team. Managed by Waka." },
          });
          created = parseProfile(body);
        } catch (error) {
          if (!(error instanceof AdsApiError) || error.outcome !== "unknown") throw error;
        }
        // Another instance may have created one at the same time; the oldest wins everywhere.
        found = pickProfile(await list(), name) ?? (created?.name === name ? created : null);
        if (!found) throw new AdsApiError("profile_unavailable", "The team's AIsa Ads profile could not be set up.", "failed");
      }
      profiles.set(key, { id: found.id, expiresAt: Date.now() + PROFILE_TTL_MS });
      return found.id;
    })().finally(() => pendingProfiles.delete(pendingKey));
    pendingProfiles.set(pendingKey, pending);
  }
  return pending;
}

export type AdsConnection = {
  id: string;
  platform: string;
  profileId: string;
  displayName: string | null;
  username: string | null;
  status: string | null;
};

export function parseConnection(value: unknown): AdsConnection | null {
  const item = record(value);
  if (typeof item?.id !== "string" || typeof item.profileId !== "string" || typeof item.platform !== "string") return null;
  const text = (field: unknown) => (typeof field === "string" && field.trim() ? field.trim().slice(0, 200) : null);
  return {
    id: item.id, platform: item.platform, profileId: item.profileId,
    displayName: text(item.displayName), username: text(item.username), status: text(item.status),
  };
}

export const CONNECTION_ID = /^adc_[0-9A-Za-z]{1,100}$/;

/** The team's connections only. Disconnected ones are left out. */
export async function listOrgConnections(config: AdsConfig, orgId: string, profileId: string, signal: AbortSignal, platform?: string) {
  const all = await pages(config, "/apis/v1/ads/connections", platform ? { platform } : {}, parseConnection, orgId, signal);
  return all.filter((item) => item.profileId === profileId && item.status !== "disconnected");
}

/** The connection when it belongs to the team's profile; null for anything else, including another team's. */
export async function ownedConnection(config: AdsConfig, orgId: string, profileId: string, connectionId: string, signal: AbortSignal) {
  if (!CONNECTION_ID.test(connectionId)) return null;
  try {
    const { body } = await adsRequest(config, { method: "GET", path: `/apis/v1/ads/connections/${connectionId}`, orgId, signal });
    const connection = parseConnection(body);
    return connection && connection.id === connectionId && connection.profileId === profileId ? connection : null;
  } catch (error) {
    if (error instanceof AdsApiError && error.httpStatus === 404) return null;
    throw error;
  }
}

/** Forget cached catalogs and profiles (tests). */
export function resetAdsCachesForTests() {
  catalogs.clear();
  profiles.clear();
}
