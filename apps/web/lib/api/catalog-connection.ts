import { appEventsAvailable, detachAppSources } from "../app-subscriptions";
import { captureProductEvent } from "../analytics/product-server";
import { logOomolFailure } from "../upstream-events";
import {
  ACCOUNT_LABEL_MAX,
  ATTEMPT_TTL_MS,
  CONNECTION_SHARE_LIMIT,
  confirmedDepartment,
  connectionAccessScope,
  connectionAccountStatus,
  db,
  deleteConnections,
  GOOGLE_COMMENTS_SERVICE,
  googleCommentAccounts,
  hasDatabaseError,
  managedConnectionWhere,
  memberPhotoUrl,
  NO_DEPARTMENT,
  normalizeAccountLabel,
  nullable,
  orgConnectionExternalName,
  requireRow,
  setGoogleComments,
  tables,
  type ConnectionAccessScope,
  type ConnectionAccountStatus,
  type ConnectionScope,
  type Database,
  visibleConnectionWhere,
  whereSql,
  dropConnectionDocData,
  stopConnectionDocData,
} from "@waka/db";
import { and, eq, inArray, notInArray } from "drizzle-orm";
import { createHash, randomUUID } from "node:crypto";

// Eve loads this module with Node ESM, which requires the extension on Next's cache entry point.
import { unstable_cache } from "next/cache.js";
import {
  findOrganizationOAuthConfig,
  organizationOAuthConfigSlug,
  type ProviderConfigRow,
  type CustomOAuthClient,
  OomolConnectorError,
  OomolProjectClient,
  OomolTeamClient,
  oomolProjectConfigFromEnv,
  oomolTeamConfigFromEnv,
  publicErrorCode,
  type ConnectionExpect,
  type SaasConnectedAccount,
  type CatalogCategory,
  type SaasConnectionRequest,
  type ServiceDetail,
  type ServiceSummary,
  type TeamCallOptions,
} from "@waka/connector-client";

import { lockManagedAccount } from "./connector-tools";
import type { OrgActor } from "./org-context";
import { canManageAccount, isOrgAdminRole } from "./org-role";
import { appBaseURL, oauthCallbackOrigin } from "../auth/origin";
import { isTeamPlaceholderEmail } from "../auth/placeholder-email";
import {
  appClientConfigFields,
  builtInSignIn,
  canConfigureOAuth,
  connectModes,
  isHiddenCatalogService,
  normalizeOAuthFields,
  oauthClientReady,
  readClientConfigFields,
  resolveChatConnectMode,
  SERVICE_ID_RE,
  type CatalogClientConfigField,
  type CatalogConnectMode,
  type ChatConnectMode,
} from "../connector-connect-mode";
import { deploymentOAuthApp, readConnectorOAuthApps } from "../connector-oauth-apps";
import { byPopularity } from "../connector-popularity";
import { isDepartment, type Department } from "../departments";
import { microsoftAdminApproval, type AdminApproval } from "../microsoft-approval";
import { captureConversion } from "../analytics/server";
import { plaidOffered, plaidService, withPlaidCatalog, withPlaidProject } from "../plaid/connector";
import { PLAID_SERVICE } from "../plaid/service";
import { disconnectConnectorAccount } from "../disconnect-connector";
import { isGoogleCommentsEnabled } from "../feature-flags";
import { externalChannelsOffered } from "../teams-config";
import type { Locale } from "../locale";
import { notifyDepartmentAccess, type SharedDepartment } from "../notification-emails";
import { isOAuthScope, maskedOAuthSecret, OAUTH_SCOPE_LIMIT, readOAuthScopeOptions, validOAuthScopeSelection, type OAuthScopeOption } from "../connector-oauth-scopes";

export { connectModes, readClientConfigFields };

/** Slugs of the shared provider configs created from WAKA_CONNECTOR_OAUTH_APPS (see deploymentOAuthClient). */
const DEPLOYMENT_OAUTH_SLUG_RE = /^waka-deployment-[0-9a-f]{40}$/;
const CATALOG_REVALIDATE_SECONDS = 60 * 60;
export const CATALOG_DETAIL_CACHE_TTL_MS = 5 * 60 * 1000;
export const CATALOG_DETAIL_CACHE_LIMIT = 200;
/** Limit concurrent detail requests for OAuth-only services whose eligibility depends on their details. */
const VISIBILITY_DETAIL_CONCURRENCY = 8;
/** The category list: commerce, marketing, social and finance first for cross-border sellers, technical ones last, unknown ones at the end. */
const CATEGORY_ORDER = [
  "cross_border_ecommerce",
  "marketing",
  "social",
  "finance",
  "data",
  "productivity",
  "communication",
  "documents",
  "ai",
  "storage",
  "design_media",
  "location",
  "developer_tools",
  "security",
] as const;
const VALUE_MAX = 4096;

type CatalogField = {
  key: string;
  label: string | null;
  required: boolean;
  secret: boolean;
  description: string | null;
};

/** What a form asks for to connect a service with an API key or other entered values. */
type CredentialForm = {
  apiKeyLabel: string | null;
  apiKeyDescription: string | null;
  apiKeyFields: CatalogField[];
  customFields: CatalogField[];
};

type CatalogServiceCard = CredentialForm & {
  service: string;
  displayName: string;
  iconUrl: string | null;
  authTypes: string[];
  modes: CatalogConnectMode[];
  description: string | null;
  /** Return only parsed field metadata so secret defaults cannot leak through the raw config. */
  oauthClientConfig: ServiceDetail["oauthClientConfig"];
  clientConfigFields: CatalogClientConfigField[];
  categories: CatalogCategory[];
  oauthSetup: { configurable: boolean; unavailable: boolean };
  /** For a Microsoft service: how an administrator of the person's organization approves Waka. */
  adminApproval: AdminApproval | null;
  /** Account counts by connectionAccountStatus. Count reconnecting accounts separately so the card does not report an expired login. */
  accounts: AccountCounts;
};

type AccountCounts = Record<ConnectionAccountStatus, number>;

type CatalogCategoryCount = CatalogCategory & { count: number };

type CatalogListItem = {
  service: string;
  displayName: string;
  iconUrl: string | null;
  description: string | null;
  searchAliases: string[];
  categoryIds: string[];
  /** Totals, then the same counts by who can use the account. An account counts as shared for its owner and for the teammates it is shared with. */
  accounts: AccountCounts & Record<ConnectionAccessScope, AccountCounts>;
};

export type CatalogList = {
  runtime: "ready" | "unconfigured";
  canManage: boolean;
  categories: CatalogCategoryCount[];
  services: CatalogListItem[];
};

type Teammate = { memberId: string; userId: string; name: string; email: string };

type ConnectionAccountView = {
  id: string;
  label: string;
  /** Ownership: a shared account is still its owner's "personal" account. */
  scope: ConnectionScope;
  accessScope: ConnectionAccessScope;
  isOwner: boolean;
  /** The department whose members may read with it, for accessScope "department". */
  department: string | null;
  /** Teammates the owner shares the account with. Empty for everyone but the owner. */
  sharedWith: Teammate[];
  /** The owner, when a teammate shares the account with the current member. */
  sharedBy: Teammate | null;
  /** The current member can turn this account into a team account now. */
  canShareToTeam: boolean;
  allowExternalChannels: boolean;
  canManage: boolean;
  /** From connectionAccountStatus; reconnecting is not expired, so the page does not offer a second sign-in for it. */
  status: ConnectionAccountStatus;
  /** Like the service's adminApproval, for the app a reconnect of this account signs in with. */
  adminApproval: AdminApproval | null;
  /** Whether the owner can ask Waka in comments on their Google files. Null where it is not offered. */
  commentRequests: boolean | null;
  /** User who added this account, or null after the user is deleted. */
  addedBy: { id: string; name: string; email: string; image: string | null } | null;
  addedAt: string;
};

export type ServiceAccounts = {
  canManage: boolean;
  externalPermissionsEnabled: boolean;
  appEventsAvailable: boolean;
  service: CatalogServiceCard;
  /** The current member's own department, which they can share an account with. Null while they have none or an admin has not confirmed it. */
  department: Department | null;
  accounts: ConnectionAccountView[];
  oauthSettings: OAuthApplicationSettings | null;
};

export type OAuthApplicationSettings = {
  unavailable: boolean;
  configured: boolean;
  systemAvailable: boolean;
  /** The deployment provides an app for this service (WAKA_CONNECTOR_OAUTH_APPS), used while the team has none. */
  deploymentAvailable: boolean;
  configurable: boolean;
  callbackUrl: string;
  registrationUrl: string | null;
  clientConfigFields: CatalogClientConfigField[];
  scopeOptions: OAuthScopeOption[];
};

type Failure = { ok: false; status: number; error: string; detail?: string };
/** `label` is the name a new account asks for before sign-in. It is validated by checkTarget; a reconnect never takes one. */
type ConnectionTarget = { connectionId?: string; scope?: ConnectionScope; label?: string };

type AccountOwner = { ownerMemberId: string | null; owner: { userId: string } | null };

function isAccountOwner(actor: OrgActor, row: AccountOwner): boolean {
  return row.ownerMemberId !== null && row.owner?.userId === actor.userId;
}

function accountWhere(actor: OrgActor, scope?: ConnectionScope) {
  return visibleConnectionWhere(actor.organizationId, actor.userId, scope);
}

/** For the pages that only list accounts: also those shared with the caller's confirmed department. Every change looks one up with accountWhere, which leaves them out. */
function listedWhere(actor: OrgActor) {
  return visibleConnectionWhere(actor.organizationId, actor.userId, undefined, { department: true });
}

/** The department the member has now, once an admin confirmed it. Null while they have none or it waits, so they share nothing with it either. */
async function ownDepartment(actor: OrgActor, database: Database = db): Promise<Department | null> {
  const department = confirmedDepartment(await database.query.member.findFirst({
    where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { department: true, confirmedDepartment: true },
  }));
  return isDepartment(department) ? department : null;
}

/** Guard writes with this instead of accountWhere, which also matches accounts a teammate shares with the caller. */
function managedWhere(actor: OrgActor) {
  return managedConnectionWhere(actor.organizationId, actor.userId);
}

type ConnectionRow = typeof tables.connection.$inferSelect;

type CatalogTeamClient = {
  listServices(query?: { q?: string; service?: string }): Promise<{ services: ServiceSummary[]; totalCount: number }>;
  getService(service: string, options?: TeamCallOptions): Promise<ServiceDetail>;
};

type CatalogProjectClient = {
  projectId: string;
  listProviderConfigs(): Promise<ProviderConfigRow[]>;
  createCustomOAuthConfig(input: { service: string; slug: string; client: CustomOAuthClient }): Promise<{ id: string }>;
  deleteProviderConfig(id: string): Promise<void>;
  ensureProviderConfig(input: { service: string; authType: "oauth2" | "api_key" | "custom_credential" }): Promise<{ id: string }>;
  link(input: { providerConfigId: string; userId: string; returnUri: string; connectedAccountId?: string }): Promise<SaasConnectionRequest>;
  getConnectionRequest(id: string, expected: ConnectionExpect): Promise<SaasConnectionRequest>;
  connectApiKey(input: {
    providerConfigId: string;
    userId: string;
    apiKey: string;
    extra?: Record<string, string>;
  }): Promise<SaasConnectedAccount>;
  connectCustomCredential(input: {
    providerConfigId: string;
    userId: string;
    values: Record<string, string>;
  }): Promise<SaasConnectedAccount>;
  disconnect(input: { userId: string; providerConfigId: string; connectedAccountId: string }): Promise<void>;
};

type CacheEntry<T> = { at: number; value: T };

let clientOverride: { client: CatalogTeamClient | null } | null = null;
let projectOverride: { client: CatalogProjectClient | null } | null = null;
const servicesInflight = new Map<string, Promise<ServiceSummary[]>>();
const connectableInflight = new Map<string, Promise<string[]>>();
const signInInflight = new Map<string, Promise<string[]>>();
let cacheNow: () => number = () => Date.now();
const detailCache = new Map<string, CacheEntry<ServiceDetail>>();

/** Tests supply a client implementing these methods. Null simulates an unconfigured runtime. */
export function setOomolTeamClientForTests(client: CatalogTeamClient | null | undefined) {
  clientOverride = client === undefined ? null : { client };
  resetCatalogCacheForTests();
}

/** Tests inject a SaaS project client. Null simulates an unconfigured project runtime. */
export function setOomolProjectClientForTests(client: CatalogProjectClient | null | undefined) {
  projectOverride = client === undefined ? null : { client };
}

export function resetCatalogCacheForTests() {
  servicesInflight.clear();
  connectableInflight.clear();
  detailCache.clear();
  cacheNow = () => Date.now();
}

/** Tests freeze the detail-cache clock to check eviction after expiry. */
export function setCatalogCacheNowForTests(now: (() => number) | null) {
  cacheNow = now ?? (() => Date.now());
}

/** Direct access to the detail cache for tests only. */
export async function loadCatalogDetailForTests(service: string): Promise<ServiceDetail | Failure> {
  const client = teamClient();
  if (!client) return { ok: false, status: 503, error: "connector_runtime_unconfigured" };
  try {
    return await cachedDetail(client, service);
  } catch (error) {
    return failure(error);
  }
}

/**
 * New connections require a scope. Supplying connectionId reconnects an existing account and preserves its scope.
 */
export function readConnectionTarget(body: unknown): ({ ok: true } & ConnectionTarget) | { ok: false } {
  if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false };
  const { connectionId: value, scope, label } = body as Record<string, unknown>;
  if (scope !== undefined && scope !== "team" && scope !== "personal") return { ok: false };
  if (label !== undefined && typeof label !== "string") return { ok: false };
  const named = label === undefined ? {} : { label };
  // A new connection must choose its scope before starting authorization.
  if (value === undefined) return scope ? { ok: true, scope, ...named } : { ok: false };
  if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return { ok: false };
  return { ok: true, connectionId: value, ...(scope ? { scope } : {}), ...named };
}

/** The API key a form posted, with the other values the service asks for beside it. */
export function readApiKey(value: unknown): { apiKey: string; extra?: Record<string, string> } | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const row = value as Record<string, unknown>;
  if (typeof row.apiKey !== "string" || row.apiKey.length === 0 || row.apiKey.length > VALUE_MAX) return null;
  if (row.extra === undefined) return { apiKey: row.apiKey };
  const extra = readStringMap(row.extra);
  if (!extra) return null;
  return { apiKey: row.apiKey, extra: Object.fromEntries(Object.entries(extra).filter(([, item]) => item.length > 0)) };
}

/** The values a form posted for a service that takes neither a sign-in nor one API key. */
export function readCustomValues(value: unknown): Record<string, string> | null {
  const values = value && typeof value === "object" ? readStringMap((value as Record<string, unknown>).values) : null;
  return values && Object.keys(values).length > 0 ? values : null;
}

function readStringMap(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const values: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (!/^[A-Za-z0-9_]{1,64}$/.test(key)) return null;
    if (typeof item !== "string" || item.length > VALUE_MAX) return null;
    values[key] = item;
  }
  return values;
}

export function parseServiceId(value: string): string | null {
  const service = value.trim();
  return SERVICE_ID_RE.test(service) ? service : null;
}

function teamClient(organizationId?: string, config = oomolTeamConfigFromEnv()): CatalogTeamClient | null {
  const client = clientOverride ? clientOverride.client : config && new OomolTeamClient(config);
  return client && withPlaidCatalog(client, organizationId);
}

function projectClient(organizationId?: string): CatalogProjectClient | null {
  const config = projectOverride ? null : oomolProjectConfigFromEnv();
  const client = projectOverride ? projectOverride.client : config && new OomolProjectClient(config);
  return client && withPlaidProject(client, organizationId);
}

function cacheFresh(at: number, now = cacheNow()): boolean {
  return now - at < CATALOG_DETAIL_CACHE_TTL_MS;
}

function cachedCatalogValue<T>(
  namespace: string,
  key: string,
  inflight: Map<string, Promise<T>>,
  load: () => Promise<T>,
): Promise<T> {
  // Deduplicate the loader inside unstable_cache so stale background refreshes share it too.
  const singleFlight = () => {
    const pending = inflight.get(key);
    if (pending) return pending;
    const result = load().finally(() => {
      inflight.delete(key);
    });
    inflight.set(key, result);
    return result;
  };
  if (clientOverride) return singleFlight();
  return unstable_cache(singleFlight, [namespace, key], { revalidate: CATALOG_REVALIDATE_SECONDS })();
}

function catalogCacheKey(input: unknown): string {
  return createHash("sha256").update(JSON.stringify(input)).digest("hex");
}

/** Include services that can connect now or accept team app credentials. Unsupported provider-specific fields stay hidden. */
async function computeConnectable(client: CatalogTeamClient, catalog: ServiceSummary[], orgId: string): Promise<string[]> {
  const connectable: string[] = [];
  const needsDetail: string[] = [];
  for (const item of catalog) {
    if (isHiddenCatalogService(item.service)) continue;
    if (item.authTypes.includes("api_key") || item.authTypes.includes("custom_credential")) connectable.push(item.service);
    else if (item.authTypes.includes("oauth2")) needsDetail.push(item.service);
  }
  const eligible = await filterByDetail(client, needsDetail, orgId, (detail) =>
    connectModes(detail).some((mode) => mode === "oauth" || mode === "api_key" || mode === "custom") || canConfigureOAuth(detail));
  return [...connectable, ...eligible];
}

/** The services whose details pass the check. Unavailable details do not pass for now. Check again when the cache expires. */
async function filterByDetail(client: CatalogTeamClient, services: string[], orgId: string, passes: (detail: ServiceDetail) => boolean): Promise<string[]> {
  const passed: string[] = [];
  for (let index = 0; index < services.length; index += VISIBILITY_DETAIL_CONCURRENCY) {
    await Promise.all(services.slice(index, index + VISIBILITY_DETAIL_CONCURRENCY).map(async (service) => {
      try {
        if (passes(await client.getService(service, { locale: "en" }))) passed.push(service);
      } catch (error) {
        logOomolFailure(error, orgId);
      }
    }));
  }
  return passed;
}

/** The catalog, and a cache key for what is computed from it: it changes with the services' IDs and auth types. */
async function cachedCatalog(client: CatalogTeamClient, config: ReturnType<typeof oomolTeamConfigFromEnv>) {
  const scope = catalogCacheKey(config ? [config.baseUrl, config.organizationName, config.apiKey] : []);
  const catalog = await cachedCatalogValue("oomol-catalog-services-v1", scope, servicesInflight, async () => {
    return (await client.listServices()).services;
  });
  return { catalog, key: `${scope}:${catalogCacheKey(catalog.map(({ service, authTypes }) => [service, authTypes]))}` };
}

const CATEGORY_RANK = new Map<string, number>(CATEGORY_ORDER.map((id, index) => [id, index]));

function countCategories(items: readonly ServiceSummary[]): CatalogCategoryCount[] {
  const counts = new Map<string, CatalogCategoryCount>();
  for (const item of items) {
    for (const category of item.categories) {
      const entry = counts.get(category.id) ?? { ...category, count: 0 };
      entry.count += 1;
      counts.set(category.id, entry);
    }
  }
  return [...counts.values()].sort(
    (left, right) =>
      (CATEGORY_RANK.get(left.id) ?? CATEGORY_ORDER.length) - (CATEGORY_RANK.get(right.id) ?? CATEGORY_ORDER.length) ||
      left.displayName.localeCompare(right.displayName),
  );
}

async function cachedDetail(client: CatalogTeamClient, service: string, locale: Locale = "en"): Promise<ServiceDetail> {
  // Differs by team and needs no request.
  if (service === PLAID_SERVICE) return client.getService(service, { locale: locale === "zh" ? "zh" : "en" });
  const now = cacheNow();
  dropExpiredDetails(now);
  const key = `${locale}:${service}`;
  const hit = detailCache.get(key);
  if (hit && cacheFresh(hit.at, now)) {
    detailCache.delete(key);
    detailCache.set(key, hit);
    return hit.value;
  }
  // The provider catalog currently publishes only English and Chinese descriptions.
  const detail = await client.getService(service, { locale: locale === "zh" ? "zh" : "en" });
  rememberDetail(key, detail, cacheNow());
  return detail;
}

function dropExpiredDetails(now: number) {
  for (const [key, entry] of detailCache) {
    if (!cacheFresh(entry.at, now)) detailCache.delete(key);
  }
}

function rememberDetail(service: string, detail: ServiceDetail, now: number) {
  dropExpiredDetails(now);
  detailCache.delete(service);
  detailCache.set(service, { at: now, value: detail });
  while (detailCache.size > CATALOG_DETAIL_CACHE_LIMIT) {
    const oldest = detailCache.keys().next().value;
    if (oldest === undefined) break;
    detailCache.delete(oldest);
  }
}

function oauthApplicationSettings(detail: ServiceDetail, configured: boolean, unavailable: boolean): OAuthApplicationSettings {
  const callback = canonicalConnectorReturnUri("/api/connector-oauth/callback");
  const fields = appClientConfigFields(detail);
  return {
    configured,
    unavailable: unavailable || !callback.ok,
    systemAvailable: oauthClientReady(detail.oauthClientConfig),
    deploymentAvailable: deploymentOAuthApp(detail) !== null,
    configurable: fields !== null,
    clientConfigFields: fields ?? [],
    callbackUrl: callback.ok ? callback.uri : "",
    registrationUrl: ({ attio: "https://build.attio.com/", reddit: "https://www.reddit.com/prefs/apps" } as Record<string, string>)[detail.service] ?? null,
    scopeOptions: readOAuthScopeOptions(detail.oauthClientConfig),
  };
}

/** "create" refuses when the team already has an app for the service; "replace" retires the saved app, then creates the new one. */
export async function saveOAuthApplication(actor: OrgActor, service: string, raw: unknown, mode: "create" | "replace" = "create"): Promise<{ ok: true } | Failure> {
  if (!isOrgAdminRole(actor.role)) return { ok: false, status: 403, error: "forbidden_role" };
  if (!parseServiceId(service) || !raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, status: 400, error: "invalid_input" };
  if (isHiddenCatalogService(service)) return { ok: false, status: 404, error: "not_found" };
  const body = raw as Record<string, unknown>;
  const clientId = typeof body.clientId === "string" ? body.clientId.trim() : "";
  const clientSecret = typeof body.clientSecret === "string" ? body.clientSecret.trim() : "";
  const scopes = body.scopes;
  if (!clientId || !clientSecret || clientId.length > VALUE_MAX || clientSecret.length > VALUE_MAX || !Array.isArray(scopes) || scopes.length > OAUTH_SCOPE_LIMIT || !scopes.every(isOAuthScope)) return { ok: false, status: 400, error: "invalid_input" };
  if (maskedOAuthSecret(clientSecret)) return { ok: false, status: 400, error: "oauth_client_secret_masked" };
  const catalog = teamClient(actor.organizationId);
  const project = projectClient(actor.organizationId);
  if (!catalog || !project) return { ok: false, status: 503, error: "connector_runtime_unconfigured" };
  const callback = canonicalConnectorReturnUri("/api/connector-oauth/callback");
  if (!callback.ok) return { ok: false, status: 503, error: callback.error };
  try {
    const detail = await cachedDetail(catalog, service);
    const fields = appClientConfigFields(detail);
    if (!fields) return { ok: false, status: 409, error: "oauth_fields_unsupported" };
    const normalized = normalizeOAuthFields(fields, body);
    if (!normalized.ok) return { ok: false, status: 400, error: normalized.error };
    if (!validOAuthScopeSelection(readOAuthScopeOptions(detail.oauthClientConfig), scopes)) return { ok: false, status: 400, error: "oauth_scopes_invalid" };
    const slug = organizationOAuthConfigSlug(actor.organizationId, service);
    const existing = (await project.listProviderConfigs()).find((config) => config.slug === slug);
    if (mode === "create" && existing) return { ok: false, status: 409, error: "oauth_application_exists" };
    if (mode === "replace") {
      if (!existing) return { ok: false, status: 404, error: "not_found" };
      await retireOAuthApplication(actor.organizationId, service, project, existing.id);
    }
    // OOMOL enforces unique project slugs. Concurrent saves cannot replace an existing application.
    try {
      await project.createCustomOAuthConfig({
        service, slug,
        client: { clientId, clientSecret, redirectUri: callback.uri, ...(scopes.length ? { scopes: [...new Set(scopes)] } : {}), ...normalized.values },
      });
    } catch (error) {
      if (error instanceof OomolConnectorError && error.status === 409) return { ok: false, status: 409, error: "oauth_application_exists" };
      throw error;
    }
    return { ok: true };
  } catch (error) {
    return failure(error, actor.organizationId);
  }
}

/** Without its team app a service falls back to the deployment's app, then to OOMOL's hosted client, and otherwise needs setup again. */
export async function deleteOAuthApplication(actor: OrgActor, service: string): Promise<{ ok: true } | Failure> {
  if (!isOrgAdminRole(actor.role)) return { ok: false, status: 403, error: "forbidden_role" };
  if (!parseServiceId(service)) return { ok: false, status: 400, error: "invalid_input" };
  const project = projectClient(actor.organizationId);
  if (!project) return { ok: false, status: 503, error: "connector_runtime_unconfigured" };
  try {
    const slug = organizationOAuthConfigSlug(actor.organizationId, service);
    const existing = (await project.listProviderConfigs()).find((config) => config.slug === slug);
    if (!existing) return { ok: false, status: 404, error: "not_found" };
    await retireOAuthApplication(actor.organizationId, service, project, existing.id);
    return { ok: true };
  } catch (error) {
    return failure(error, actor.organizationId);
  }
}

/**
 * Every account authorized through the app, private ones included, loses its grant with it. Expire those rows and clear
 * their OOMOL binding before touching OOMOL (the trigger records each revocation): a reconnect then uses the team's current
 * app instead of failing with oauth_application_missing, and a late confirmation of an attempt on the old app no longer
 * matches. If OOMOL then fails, the app stays and the expired accounts reconnect against it.
 */
async function retireOAuthApplication(organizationId: string, service: string, project: CatalogProjectClient, providerConfigId: string) {
  const bound = { organizationId, provider: service, providerConfigId, remoteProjectId: project.projectId };
  const granted = await db.query.connection.findMany({ where: { ...bound, connectedAccountId: { isNotNull: true } } });
  if (granted.length) await detachAppSources(inArray(tables.eventSource.connectionId, granted.map(row => row.id)), undefined, true);
  await deleteConnections(whereSql("connection", { ...bound, accountLabel: { isNull: true } }));
  await db
    .update(tables.connection)
    .set({ status: "expired", startAttemptId: null, connectionRequestId: null, connectedAccountId: null, providerConfigId: null, remoteProjectId: null })
    .where(whereSql("connection", { ...bound, accountLabel: { isNotNull: true } }));
  await Promise.allSettled(granted.flatMap((row) => row.connectedAccountId
    ? [project.disconnect({ userId: row.remoteUserId, providerConfigId, connectedAccountId: row.connectedAccountId })]
    : []));
  await project.deleteProviderConfig(providerConfigId);
}

/**
 * Every team without its own app shares one provider config per deployment app, as with the hosted client. The slug
 * covers every client value, so a changed WAKA_CONNECTOR_OAUTH_APPS entry gets a new config; the old one stays for the
 * accounts authorized through it until they reconnect.
 */
function deploymentOAuthClient(detail: ServiceDetail):
  | { ok: true; slug: string; client: CustomOAuthClient }
  | { ok: false; error: "canonical_origin_missing" | "canonical_origin_invalid" }
  | null {
  const app = deploymentOAuthApp(detail);
  if (!app) return null;
  const callback = canonicalConnectorReturnUri("/api/connector-oauth/callback");
  if (!callback.ok) return callback;
  const client = { ...app, redirectUri: callback.uri };
  const digest = createHash("sha256").update(JSON.stringify([detail.service, client])).digest("hex").slice(0, 40);
  return { ok: true, slug: `waka-deployment-${digest}`, client };
}

/** The app a reconnect keeps: the account's own, unless it is a deployment app that the setting no longer provides. */
function keptOAuthConfig(original: ProviderConfigRow | null | undefined, deployment: ReturnType<typeof deploymentOAuthClient>): ProviderConfigRow | null {
  if (original?.authType !== "oauth2") return null;
  return !DEPLOYMENT_OAUTH_SLUG_RE.test(original.slug) || (deployment?.ok && original.slug === deployment.slug) ? original : null;
}

/** OOMOL enforces unique project slugs, so instances that race to create the config all end up using the one that was created. */
async function ensureDeploymentOAuthConfig(
  project: CatalogProjectClient,
  configs: ProviderConfigRow[],
  service: string,
  { slug, client }: { slug: string; client: CustomOAuthClient },
): Promise<string> {
  const find = (rows: ProviderConfigRow[]) => rows.find((row) => row.slug === slug && row.service === service && row.authType === "oauth2")?.id;
  const existing = find(configs);
  if (existing) return existing;
  try {
    return (await project.createCustomOAuthConfig({ service, slug, client })).id;
  } catch (error) {
    const created = error instanceof OomolConnectorError && error.status === 409 ? find(await project.listProviderConfigs()) : undefined;
    if (created) return created;
    throw error;
  }
}

/** Read failures must not hide accounts or other authentication methods. Writes and authorization remain strict. */
async function readOAuthApplications(orgId: string) {
  try { return { configs: await projectClient(orgId)?.listProviderConfigs() ?? [], unavailable: false }; }
  catch (error) {
    logOomolFailure(error, orgId);
    return { configs: [] as ProviderConfigRow[], unavailable: true };
  }
}

/** An account row has a name. Exclude unnamed new authorization attempts from lists and counts. */
function isAccountRow(row: { accountLabel: string | null }): boolean {
  return Boolean(row.accountLabel);
}

const NO_ACCOUNTS: AccountCounts = { active: 0, reconnecting: 0, expired: 0 };

function emptyCatalogCounts(): CatalogListItem["accounts"] {
  return { ...NO_ACCOUNTS, team: { ...NO_ACCOUNTS }, department: { ...NO_ACCOUNTS }, shared: { ...NO_ACCOUNTS }, personal: { ...NO_ACCOUNTS } };
}

// Use the shared rule from @waka/db so a reconnect in progress does not appear as an expired login.
function countAccounts(rows: readonly (ConnectionRow & { memberAccess: readonly unknown[] })[], now: Date) {
  const counts = new Map<string, CatalogListItem["accounts"]>();
  for (const row of rows) {
    if (!isAccountRow(row)) continue;
    const entry = counts.get(row.provider) ?? emptyCatalogCounts();
    const status = connectionAccountStatus(row, now);
    entry[status] += 1;
    entry[connectionAccessScope(row)][status] += 1;
    counts.set(row.provider, entry);
  }
  return counts;
}

export async function listConnectorCatalog(actor: OrgActor): Promise<CatalogList | Failure> {
  const config = oomolTeamConfigFromEnv();
  const client = teamClient(actor.organizationId, config);
  const canManage = isOrgAdminRole(actor.role);
  if (!client) return { runtime: "unconfigured", canManage, categories: [], services: [] };
  try {
    await confirmPending(actor, (service) => client.getService(service, { locale: "en" }));
    const { catalog, key } = await cachedCatalog(client, config);
    const [connectableIds, rows] = await Promise.all([
      cachedCatalogValue("oomol-catalog-connectable-v3", key, connectableInflight, () => computeConnectable(client, catalog, actor.organizationId)),
      db.query.connection.findMany({ where: listedWhere(actor), with: { memberAccess: { columns: { memberId: true }, limit: 1 } } }),
    ]);
    const connectable = new Set(connectableIds);
    const accounts = countAccounts(rows, new Date());
    // Any named account keeps its service visible, even during a reconnect or when new connections are unavailable.
    const visible = catalog.filter((item) => connectable.has(item.service) || accounts.has(item.service));
    const plaid = await plaidOffered(actor.organizationId);
    if ((plaid || accounts.has(PLAID_SERVICE)) && !visible.some((item) => item.service === PLAID_SERVICE)) visible.push(plaidService(plaid));
    const categories = countCategories(visible);
    const services = visible
      .sort(byPopularity)
      .map((item) => ({
        service: item.service,
        displayName: item.displayName,
        iconUrl: item.iconUrl,
        description: item.description?.trim() || null,
        searchAliases: item.searchAliases,
        categoryIds: item.categories.map((category) => category.id),
        accounts: accounts.get(item.service) ?? emptyCatalogCounts(),
      }));
    return { runtime: "ready", canManage, categories, services };
  } catch (error) {
    return failure(error, actor.organizationId);
  }
}

export type SignInService = { service: string; name: string; iconUrl: string | null; searchAliases: string[]; connected: boolean };

/**
 * The services that a sign-in alone connects for this team, most popular first, and which of them the person has
 * connected for themself. `actor` is null for someone who is not on the team yet. Null when the catalog is unavailable.
 */
export async function listSignInServices(organizationId: string, actor: OrgActor | null): Promise<SignInService[] | null> {
  const config = oomolTeamConfigFromEnv();
  const client = teamClient(organizationId, config);
  const project = projectClient(organizationId);
  if (!client || !project) return null;
  try {
    // A sign-in that came back in another browser is settled here.
    if (actor) await confirmPending(actor, (service) => client.getService(service, { locale: "en" }));
    const { catalog, key } = await cachedCatalog(client, config);
    const oauth = catalog.filter(({ service, authTypes }) => !isHiddenCatalogService(service) && authTypes.includes("oauth2"));
    const [hosted, configs, rows] = await Promise.all([
      cachedCatalogValue("oomol-catalog-sign-in-v1", key, signInInflight, () =>
        filterByDetail(client, oauth.map(({ service }) => service), organizationId, (detail) => connectModes(detail).includes("oauth"))),
      project.listProviderConfigs(),
      actor ? db.query.connection.findMany({ where: accountWhere(actor, "personal") }) : [],
    ]);
    const ready = new Set([...hosted, ...readConnectorOAuthApps().keys()]);
    const now = new Date();
    const connected = new Set(rows.filter((row) => isAccountRow(row) && connectionAccountStatus(row, now) === "active").map((row) => row.provider));
    return oauth
      .filter(({ service }) => connected.has(service) || ready.has(service) || findOrganizationOAuthConfig(configs, organizationId, service))
      .sort(byPopularity)
      .map(({ service, displayName, iconUrl, searchAliases }) => ({ service, name: displayName, iconUrl, searchAliases, connected: connected.has(service) }));
  } catch (error) {
    logOomolFailure(error, organizationId);
    return null;
  }
}

async function toCard(
  client: CatalogTeamClient,
  summary: ServiceSummary,
  { active, reconnecting, expired }: AccountCounts,
  configs: ProviderConfigRow[] = [],
  organizationId = "",
  unavailable = false,
  locale: Locale = "en",
): Promise<CatalogServiceCard> {
  let detail: ServiceDetail | null = null;
  try {
    detail = await cachedDetail(client, summary.service, locale);
  } catch (error) {
    logOomolFailure(error, organizationId);
    detail = null;
  }
  const app = findOrganizationOAuthConfig(configs, organizationId, summary.service) ?? (detail && deploymentOAuthApp(detail));
  const modes: CatalogConnectMode[] = detail ? connectModes(detail) : ["unavailable"];
  if (app && modes.includes("setup_required")) modes[modes.indexOf("setup_required")] = "oauth";
  if (unavailable && modes.includes("oauth")) modes[modes.indexOf("oauth")] = "setup_required";
  const clientConfigFields = readClientConfigFields(detail?.oauthClientConfig);
  return {
    service: summary.service,
    displayName: summary.displayName,
    iconUrl: summary.iconUrl,
    authTypes: summary.authTypes,
    modes,
    description: summary.description?.trim() || detail?.description?.trim() || null,
    ...credentialForm(detail),
    oauthClientConfig: detail?.oauthClientConfig ? { ...detail.oauthClientConfig, clientConfigFields } : null,
    clientConfigFields,
    categories: summary.categories,
    adminApproval: detail && adminApproval(detail, configs, organizationId),
    oauthSetup: { configurable: !unavailable && detail !== null && canConfigureOAuth(detail), unavailable: unavailable && summary.authTypes.includes("oauth2") },
    accounts: { active, reconnecting, expired },
  };
}

/** `account`: the one a sign-in would reconnect, which can keep another app than a new account gets. */
function adminApproval(
  detail: ServiceDetail,
  configs: ProviderConfigRow[],
  organizationId: string,
  account?: { providerConfigId: string | null } | null,
): AdminApproval | null {
  const callback = canonicalConnectorReturnUri("/api/connector-oauth/callback");
  const original = account?.providerConfigId ? configs.find((config) => config.id === account.providerConfigId && config.service === detail.service) : null;
  const kept = keptOAuthConfig(original, deploymentOAuthClient(detail));
  return microsoftAdminApproval(detail, {
    // An app that is kept is the current deployment app only if its slug says so. An account whose app is gone can't sign in.
    otherApp: original === undefined || (kept ? !DEPLOYMENT_OAUTH_SLUG_RE.test(kept.slug) : Boolean(findOrganizationOAuthConfig(configs, organizationId, detail.service))),
    callbackUrl: callback.ok ? callback.uri : null,
  });
}

function credentialForm(detail: ServiceDetail | null): CredentialForm {
  return {
    apiKeyLabel: detail?.apiKeyConfig?.label ?? null,
    apiKeyDescription: detail?.apiKeyConfig?.description ?? null,
    apiKeyFields: (detail?.apiKeyConfig?.fields ?? []).map(catalogField),
    customFields: (detail?.customCredentialConfig?.fields ?? []).map(catalogField),
  };
}

function catalogField(field: {
  key: string;
  label: string | null;
  required: boolean;
  secret: boolean;
  description?: string | null;
}): CatalogField {
  return {
    key: field.key,
    label: field.label,
    required: field.required,
    secret: field.secret,
    description: field.description ?? null,
  };
}

/** Return accounts visible to the current member, newest first, with management permissions and scope for each row. */
export async function listServiceAccounts(actor: OrgActor, service: string, locale: Locale = "en"): Promise<ServiceAccounts | Failure> {
  if (!parseServiceId(service)) return { ok: false, status: 400, error: "invalid_input" };
  const client = teamClient(actor.organizationId);
  if (!client) return { ok: false, status: 503, error: "connector_runtime_unconfigured" };
  try {
    await confirmPending(actor, (provider) => cachedDetail(client, provider));
    const hidden = isHiddenCatalogService(service);
    const rows = await db.query.connection.findMany({
      where: { ...listedWhere(actor), provider: service, accountLabel: { isNotNull: true } },
      orderBy: { createdAt: "desc", id: "desc" },
      with: {
        connectedBy: { columns: { id: true, email: true, image: true, name: true } },
        owner: { columns: { userId: true }, with: { user: { columns: { name: true, email: true } } } },
        memberAccess: {
          columns: { memberId: true },
          orderBy: { createdAt: "asc", memberId: "asc" },
          with: { member: { columns: { userId: true }, with: { user: { columns: { name: true, email: true } } } } },
        },
      },
    });
    if (hidden && rows.length === 0) return { ok: false, status: 404, error: "not_found" };
    const detail = await cachedDetail(client, service, locale);
    const now = new Date();
    const [{ configs, unavailable }, externalPermissionsEnabled, department, commentAccounts] = await Promise.all([
      readOAuthApplications(actor.organizationId),
      externalChannelsOffered(actor.organizationId),
      ownDepartment(actor),
      service === GOOGLE_COMMENTS_SERVICE && await isGoogleCommentsEnabled(actor.organizationId) ? googleCommentAccounts(rows.map(row => row.id)) : null,
    ]);
    const baseCard = await toCard(client, detail, countAccounts(rows, now).get(service) ?? NO_ACCOUNTS, configs, actor.organizationId, unavailable, locale);
    const card = hidden
      ? { ...baseCard, modes: ["unavailable" as const], oauthSetup: { configurable: false, unavailable: false } }
      : baseCard;
    return {
      canManage: isOrgAdminRole(actor.role),
      externalPermissionsEnabled,
      appEventsAvailable: appEventsAvailable(),
      service: card,
      department,
      oauthSettings: !hidden && isOrgAdminRole(actor.role) && detail.authTypes.includes("oauth2") && !builtInSignIn(detail) ? oauthApplicationSettings(detail, Boolean(findOrganizationOAuthConfig(configs, actor.organizationId, service)), unavailable) : null,
      accounts: rows.map((row) => {
        const isOwner = isAccountOwner(actor, row);
        return {
          id: row.id,
          label: row.accountLabel ?? "",
          scope: row.ownerMemberId ? "personal" : "team",
          accessScope: connectionAccessScope(row),
          isOwner,
          department: row.department,
          // A recipient learns who shares the account with them, never who else has it.
          sharedWith: isOwner ? row.memberAccess.map(({ memberId, member }) => ({ memberId, userId: member.userId, name: member.user.name, email: member.user.email })) : [],
          sharedBy: row.ownerMemberId && row.owner && !isOwner ? { memberId: row.ownerMemberId, userId: row.owner.userId, name: row.owner.user.name, email: row.owner.user.email } : null,
          canShareToTeam: isOwner && row.status !== "pending",
          allowExternalChannels: row.ownerMemberId ? false : row.allowExternalChannels,
          canManage: canManageAccount(actor, row),
          status: connectionAccountStatus(row, now),
          adminApproval: adminApproval(detail, configs, actor.organizationId, row),
          commentRequests: commentAccounts && isOwner ? commentAccounts.has(row.id) : null,
          addedBy: row.connectedBy ? { id: row.connectedBy.id, name: row.connectedBy.name, email: row.connectedBy.email, image: memberPhotoUrl(row.connectedBy.id, row.connectedBy.image) } : null,
          addedAt: row.createdAt.toISOString(),
        };
      }),
    };
  } catch (error) {
    return failure(error, actor.organizationId);
  }
}

/** Rename the account. The unique index detects duplicate names within a service and yields label_taken. */
export async function renameServiceAccount(
  actor: OrgActor,
  service: string,
  id: string,
  rawLabel: unknown,
  database: Database = db,
): Promise<{ ok: true; label: string } | Failure> {
  if (!parseServiceId(service)) return { ok: false, status: 400, error: "invalid_input" };
  const row = await findAccountRow(actor, service, id, database);
  if (!row) return { ok: false, status: 404, error: "not_found" };
  if (!canManageAccount(actor, row)) return { ok: false, status: 403, error: "forbidden_role" };
  const label = normalizeAccountLabel(rawLabel);
  if (!label) return { ok: false, status: 400, error: "invalid_input" };
  try {
    const updated = await database
      .update(tables.connection)
      .set({ accountLabel: label, ...(row.status === "active" ? { connectionRequestId: null } : {}) })
      .where(
        whereSql("connection", {
          id,
          ...managedWhere(actor),
          ownerMemberId: nullable(row.ownerMemberId),
          provider: service,
          status: row.status,
          startAttemptId: nullable(row.startAttemptId),
          accountLabel: { isNotNull: true },
        }),
      )
      .then(({ rowCount }) => ({ count: rowCount ?? 0 }));
    if (updated.count !== 1) return { ok: false, status: 404, error: "not_found" };
    return { ok: true, label };
  } catch (error) {
    if (isUniqueConflict(error)) return { ok: false, status: 409, error: "label_taken" };
    throw error;
  }
}

/** Look up an account the actor can see for this team's service. Check canManageAccount before changing it. */
async function findAccountRow(actor: OrgActor, service: string, id: string, database: Database = db) {
  return database.query.connection
    .findFirst({
      where: { id, ...accountWhere(actor), provider: service, accountLabel: { isNotNull: true } },
      with: { owner: { columns: { userId: true } } },
    })
    .then((row) => row ?? null);
}

type CheckedTarget = { ok: true; ownerMemberId: string | null; row: Awaited<ReturnType<typeof findAccountRow>>; label?: string };

const CHANGED: Failure = { ok: false, status: 409, error: "connection_changed" };

/**
 * Lock an account its manager is about to change, with its current access. Null when the actor no longer manages it:
 * the account, its owner or the actor's role changed after the first read. Every access change takes this lock, so the
 * owner and the grants are always read and written together.
 */
async function lockAccess(tx: Database, actor: OrgActor, id: string) {
  const account = await lockManagedAccount(tx, actor, id);
  if (!account) return null;
  const memberAccess = await tx.query.connectionMemberAccess.findMany({ where: { connectionId: id }, columns: { memberId: true } });
  return { account, memberIds: memberAccess.map((row) => row.memberId), access: connectionAccessScope({ ...account, memberAccess }) };
}

function captureAccessChange(actor: OrgActor, previous: ConnectionAccessScope, scope: ConnectionAccessScope, fields: { shared_count: number; left?: boolean }) {
  captureProductEvent("waka_connection_scope_changed", { userId: actor.userId, orgId: actor.organizationId, source: actor.source }, {
    kind: "catalog", scope, previous_scope: previous, ...fields,
  });
}

/**
 * Move an account between its owner, the owner's department and the whole team, or stop sharing it with teammates. Any member can give the team
 * their own account and take it back; admins can take back any team account. Whoever takes it back becomes its owner.
 * Saves local access only: the remote authorization subject and credentials stay unchanged.
 * `department` is the one the form showed. It has to be the caller's own, confirmed by an admin, at the moment of saving.
 * Each change to a department is told to the team's admins, unless an admin made it.
 */
export async function updateServiceAccountScope(
  actor: OrgActor, service: string, id: string, scope: unknown, expectedScope: unknown, department?: unknown,
): Promise<{ ok: true; scope: ConnectionScope; accessScope: Exclude<ConnectionAccessScope, "shared"> } | Failure> {
  if (!parseServiceId(service) || (scope !== "personal" && scope !== "department" && scope !== "team")
    || (expectedScope !== "personal" && expectedScope !== "shared" && expectedScope !== "department" && expectedScope !== "team")
    || (scope === "department" ? !isDepartment(department) || department === NO_DEPARTMENT : department !== undefined)) return { ok: false, status: 400, error: "invalid_input" };
  const row = await findAccountRow(actor, service, id);
  if (!row) return { ok: false, status: 404, error: "not_found" };
  if (!canManageAccount(actor, row)) return { ok: false, status: 403, error: "forbidden_role" };
  const saved = await db.transaction(async (tx) => {
    const locked = await lockAccess(tx, actor, id);
    if (!locked || locked.access !== expectedScope) return null;
    const { account, access } = locked;
    if (scope === "department" && await ownDepartment(actor, tx) !== department) return null;
    const shared = scope === "department" ? department as SharedDepartment : null;
    if ((account.ownerMemberId === null) !== (scope === "team")) {
      // A reconnect in progress writes the owner it started with.
      if (account.status === "pending") return null;
      const member = scope !== "team" ? await tx.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true } }) : null;
      await tx.update(tables.connection)
        .set({ ownerMemberId: member?.id ?? null, department: member ? shared : null, ...(member ? { allowExternalChannels: false } : {}) })
        .where(eq(tables.connection.id, id));
      if (member) await stopConnectionDocData(tx, id, { ownerMemberId: member.id });
    } else if (account.department !== shared) {
      await tx.update(tables.connection).set({ department: shared }).where(eq(tables.connection.id, id));
    }
    if (access === "shared") await tx.delete(tables.connectionMemberAccess).where(eq(tables.connectionMemberAccess.connectionId, id));
    return { newDepartment: account.department === shared ? null : shared };
  });
  if (!saved) return CHANGED;
  if (scope !== expectedScope) captureAccessChange(actor, expectedScope, scope, { shared_count: 0 });
  if (saved.newDepartment && !isOrgAdminRole(actor.role)) {
    await notifyDepartmentAccess({ organizationId: actor.organizationId, userId: actor.userId, provider: service, department: saved.newDepartment });
  }
  return { ok: true, scope: scope === "team" ? "team" : "personal", accessScope: scope };
}

/**
 * Replace the teammates who can use the owner's account. An empty list makes it private again. This works during a
 * reconnect too, so access can always be revoked. A manager who shares a team account this way takes it back first.
 * Slack-only and Teams-only members have no console account and cannot be picked.
 * `reviewed` is the sign-in and the teammates shown in a chat approval: the change is refused when either moved since.
 */
export async function shareServiceAccount(
  actor: OrgActor, service: string, id: string, rawMemberIds: unknown, reviewed?: { connectedAccountId: string | null; memberIds: string[] },
): Promise<{ ok: true; accessScope: ConnectionAccessScope; sharedMemberIds: string[] } | Failure> {
  if (!parseServiceId(service) || !Array.isArray(rawMemberIds) || !rawMemberIds.every((value) => typeof value === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(value))) return { ok: false, status: 400, error: "invalid_input" };
  const row = await findAccountRow(actor, service, id);
  if (!row) return { ok: false, status: 404, error: "not_found" };
  if (!canManageAccount(actor, row)) return { ok: false, status: 403, error: "forbidden_role" };
  const takesBack = row.ownerMemberId === null;
  const ownerMemberId = row.ownerMemberId ?? (await db.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true } }))?.id;
  if (!ownerMemberId) return CHANGED;
  const memberIds = [...new Set(rawMemberIds as string[])].filter((memberId) => memberId !== ownerMemberId);
  if (memberIds.length > CONNECTION_SHARE_LIMIT) return { ok: false, status: 400, error: "invalid_input" };
  const result = await db.transaction(async (tx) => {
    const locked = await lockAccess(tx, actor, id);
    if (!locked || locked.account.ownerMemberId !== row.ownerMemberId) return CHANGED;
    if (reviewed && (locked.account.connectedAccountId !== reviewed.connectedAccountId || locked.memberIds.length !== reviewed.memberIds.length ||
      locked.memberIds.some((memberId) => !reviewed.memberIds.includes(memberId)))) return CHANGED;
    // As in updateServiceAccountScope, the owner cannot change during a reconnect.
    if (takesBack && locked.account.status === "pending") return CHANGED;
    const { connectionMemberAccess: grant, member, user } = tables;
    if (memberIds.length) {
      // Keep the picked members from leaving before their rows are saved.
      const members = await tx.select({ email: user.email }).from(member).innerJoin(user, eq(user.id, member.userId))
        .where(and(eq(member.organizationId, actor.organizationId), inArray(member.id, memberIds)))
        .for("key share", { of: member });
      if (members.length !== memberIds.length || members.some(({ email }) => isTeamPlaceholderEmail(email))) return { ok: false as const, status: 400, error: "invalid_input" };
    }
    if (locked.account.department) await tx.update(tables.connection).set({ department: null }).where(eq(tables.connection.id, id));
    if (takesBack) {
      await tx.update(tables.connection).set({ ownerMemberId, allowExternalChannels: false }).where(eq(tables.connection.id, id));
      await stopConnectionDocData(tx, id, { ownerMemberId });
    }
    const added = memberIds.filter((memberId) => !locked.memberIds.includes(memberId));
    await tx.delete(grant).where(and(eq(grant.connectionId, id), notInArray(grant.memberId, memberIds)));
    if (added.length) await tx.insert(grant).values(added.map((memberId) => ({ connectionId: id, organizationId: actor.organizationId, memberId, grantedByUserId: actor.userId })));
    return { ok: true as const, previous: locked.access, changed: takesBack || locked.access === "department" || added.length > 0 || locked.memberIds.length !== memberIds.length };
  });
  if (!result.ok) return result;
  const accessScope = memberIds.length ? "shared" : "personal";
  if (result.changed) captureAccessChange(actor, result.previous, accessScope, { shared_count: memberIds.length });
  return { ok: true, accessScope, sharedMemberIds: memberIds };
}

/** A teammate gives up an account shared with them. The owner and the other teammates keep it. */
export async function leaveSharedAccount(actor: OrgActor, service: string, id: string): Promise<{ ok: true } | Failure> {
  if (!parseServiceId(service)) return { ok: false, status: 400, error: "invalid_input" };
  const row = await findAccountRow(actor, service, id);
  if (!row) return { ok: false, status: 404, error: "not_found" };
  if (row.ownerMemberId === null || isAccountOwner(actor, row)) return { ok: false, status: 400, error: "invalid_input" };
  const removed = await db.delete(tables.connectionMemberAccess)
    .where(whereSql("connectionMemberAccess", { connectionId: id, organizationId: actor.organizationId, member: { organizationId: actor.organizationId, userId: actor.userId } }))
    .then(({ rowCount }) => rowCount ?? 0);
  if (!removed) return CHANGED;
  const left = await db.$count(tables.connectionMemberAccess, eq(tables.connectionMemberAccess.connectionId, id));
  captureAccessChange(actor, "shared", left ? "shared" : "personal", { shared_count: left, left: true });
  return { ok: true };
}

/** Enable or disable a team account for authorized external channels. Admins only; personal accounts are never eligible. */
export async function updateServiceAccountExternalAccess(
  actor: OrgActor,
  service: string,
  id: string,
  allowExternalChannels: unknown,
): Promise<{ ok: true; allowExternalChannels: boolean } | Failure> {
  if (!parseServiceId(service) || typeof allowExternalChannels !== "boolean") return { ok: false, status: 400, error: "invalid_input" };
  if (!isOrgAdminRole(actor.role)) return { ok: false, status: 403, error: "forbidden_role" };
  const row = await findAccountRow(actor, service, id);
  if (!row) return { ok: false, status: 404, error: "not_found" };
  if (row.ownerMemberId !== null) return { ok: false, status: 400, error: "invalid_input" };
  const updated = await db
    .update(tables.connection)
    .set({ allowExternalChannels })
    .where(
      whereSql("connection", {
        id,
        organizationId: actor.organizationId,
        provider: service,
        ownerMemberId: { isNull: true },
        accountLabel: { isNotNull: true },
      }),
    )
    .then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  if (updated.count === 1 && row.allowExternalChannels !== allowExternalChannels) captureProductEvent("waka_connection_scope_changed", { userId: actor.userId, orgId: actor.organizationId, source: actor.source }, {
    kind: "catalog", scope: "team", external_access: allowExternalChannels,
  });
  return updated.count === 1 ? { ok: true, allowExternalChannels } : { ok: false, status: 409, error: "connection_changed" };
}

/**
 * Whether the owner of a Google Drive account can ask Waka in comments on their files. `connectedAccountId` is the sign-in
 * a chat approval showed.
 */
export async function updateCommentRequests(
  actor: OrgActor, service: string, id: string, enabled: unknown, connectedAccountId?: string | null,
): Promise<{ ok: true; commentRequests: boolean } | Failure> {
  if (typeof enabled !== "boolean") return { ok: false, status: 400, error: "invalid_input" };
  if (service !== GOOGLE_COMMENTS_SERVICE || (enabled && !await isGoogleCommentsEnabled(actor.organizationId))) return { ok: false, status: 404, error: "not_found" };
  const saved = await setGoogleComments({ organizationId: actor.organizationId, userId: actor.userId, connectionId: id, enabled, connectedAccountId });
  if (!saved) return CHANGED;
  if (saved.changed) captureProductEvent("waka_comment_requests_changed", { userId: actor.userId, orgId: actor.organizationId, source: actor.source },
    { enabled, surface: actor.source === "agent" ? "chat" : "console" });
  return { ok: true, commentRequests: enabled };
}

/**
 * Creation chooses access and may name the account. Reconnect keeps both; scope changes use the explicit save endpoint
 * and renames use renameServiceAccount. A name already in use is refused here, before any remote call or row.
 */
async function checkTarget(actor: OrgActor, service: string, target: ConnectionTarget): Promise<CheckedTarget | Failure> {
  if (target.scope !== undefined && target.scope !== "personal" && target.scope !== "team") return { ok: false, status: 400, error: "invalid_input" };
  let row: CheckedTarget["row"] = null;
  if (target.connectionId) {
    if (target.label !== undefined) return { ok: false, status: 400, error: "invalid_input" };
    row = await findAccountRow(actor, service, target.connectionId);
    if (!row) return { ok: false, status: 404, error: "not_found" };
    if (!canManageAccount(actor, row)) return { ok: false, status: 403, error: "forbidden_role" };
    if (target.scope && target.scope !== (row.ownerMemberId ? "personal" : "team")) return { ok: false, status: 409, error: "connection_changed" };
    return { ok: true, ownerMemberId: row.ownerMemberId, row };
  }
  if (target.scope !== "personal" && target.scope !== "team") return { ok: false, status: 400, error: "invalid_input" };
  let ownerMemberId: string | null = null;
  // Any member can add a team account. canManageAccount decides who can change it afterwards.
  if (target.scope === "personal") {
    const member = await db.query.member.findFirst({ where: { organizationId: actor.organizationId, userId: actor.userId }, columns: { id: true } }).then((row) => row ?? null);
    if (!member) return { ok: false, status: 404, error: "not_found" };
    ownerMemberId = member.id;
  }
  if (target.label === undefined) return { ok: true, ownerMemberId, row };
  const named = await checkNewAccountLabel(actor.organizationId, service, target.label);
  return named.ok ? { ok: true, ownerMemberId, row, label: named.label } : named;
}

async function checkNewAccountLabel(organizationId: string, service: string, value: unknown): Promise<{ ok: true; label: string } | Failure> {
  const label = normalizeAccountLabel(value);
  if (!label) return { ok: false, status: 400, error: "invalid_input" };
  // Same namespace as the (organizationId, provider, accountLabel) unique index: every scope, every member.
  const taken = await db.query.connection.findFirst({ where: { organizationId, provider: service, accountLabel: label }, columns: { id: true } }).then((row) => row ?? null);
  if (taken) return { ok: false, status: 409, error: "label_taken" };
  return { ok: true, label };
}

/** The caller has already checked the member and target before resolving the provider configuration. */
function catalogSetupFailure(actor: OrgActor, status: number, error: string): Failure {
  captureProductEvent("waka_connection_failed", { orgId: actor.organizationId, userId: actor.userId }, {
    kind: "connector", provider_class: "catalog", phase: "start", reason: "configuration",
  });
  return { ok: false, status, error };
}

export async function startCatalogOAuth(
  actor: OrgActor,
  service: string,
  target: ConnectionTarget,
  options: { fromChat?: boolean; fromApp?: boolean; /** One of our pages, which it goes back to. */ fromPage?: "tools_page" | "start" } = {},
): Promise<{ ok: true; authorizationUrl: string; connectionRequestId: string; connectionId: string; attemptId: string; externalName: string } | Failure> {
  if (!parseServiceId(service)) return { ok: false, status: 400, error: "invalid_input" };
  if (isHiddenCatalogService(service)) return { ok: false, status: 404, error: "not_found" };
  const checked = await checkTarget(actor, service, target);
  if (!checked.ok) return checked;
  const origin = canonicalConnectorReturnUri(options.fromChat || options.fromPage ? "/connect/callback" : options.fromApp ? "/connect/app" : "/connector/callback");
  if (!origin.ok) return catalogSetupFailure(actor, 500, origin.error);
  const externalName = orgConnectionExternalName(actor.organizationId, service);
  const catalog = teamClient(actor.organizationId);
  const project = projectClient(actor.organizationId);
  if (!catalog || !project) return catalogSetupFailure(actor, 503, "connector_runtime_unconfigured");
  let detail: ServiceDetail;
  let configId: string | undefined;
  try {
    detail = await cachedDetail(catalog, service);
    const modes = connectModes(detail);
    const configs = await project.listProviderConfigs();
    const original = checked.row?.providerConfigId ? configs.find((config) => config.id === checked.row?.providerConfigId && config.service === service) : null;
    if (checked.row?.providerConfigId && (checked.row.remoteProjectId !== project.projectId || !original)) return catalogSetupFailure(actor, 409, "oauth_application_missing");
    const deployment = detail.authTypes.includes("oauth2") ? deploymentOAuthClient(detail) : null;
    configId = keptOAuthConfig(original, deployment)?.id ?? findOrganizationOAuthConfig(configs, actor.organizationId, service)?.id;
    if (!configId && deployment) {
      if (!deployment.ok) return catalogSetupFailure(actor, 503, deployment.error);
      configId = await ensureDeploymentOAuthConfig(project, configs, service, deployment);
    }
    if (!detail.authTypes.includes("oauth2") || (!configId && !modes.includes("oauth"))) return catalogSetupFailure(actor, 409, "setup_required");
  } catch (error) {
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "catalog", phase: "start", reason: "provider",
    });
    return failure(error, actor.organizationId);
  }

  const attemptId = randomUUID();
  const row = await claimAttempt(actor, service, attemptId, project, checked, configId ? { providerConfigId: configId, remoteProjectId: project.projectId } : undefined);
  if (!row) return { ok: false, status: 409, error: "connection_changed" };
  try {
    const ensured = configId ? { id: configId } : await project.ensureProviderConfig({ service, authType: "oauth2" });
    const started = await project.link({
      providerConfigId: ensured.id,
      userId: row.remoteUserId,
      returnUri: origin.uri,
      ...(row.connectedAccountId && { connectedAccountId: row.connectedAccountId }),
    });
    const stored = await recordOauthRequest(row.id, attemptId, {
      connectionRequestId: started.id,
      remoteProjectId: started.projectId,
      providerConfigId: started.providerConfigId,
    });
    if (!stored) {
      await db
        .insert(tables.connectorRevocation)
        .values({
          remoteProjectId: started.projectId,
          providerConfigId: started.providerConfigId,
          userId: row.remoteUserId,
          connectionRequestId: started.id,
        });
      return { ok: false, status: 409, error: "connection_changed" };
    }
    captureProductEvent("waka_connection_started", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "catalog", method: "oauth", scope: row.ownerMemberId ? "personal" : "team", entry_point: options.fromPage ?? (options.fromChat ? "chat" : options.fromApp ? "app" : "console"),
    });
    return {
      ok: true,
      authorizationUrl: started.authorizationUrl,
      connectionRequestId: started.id,
      connectionId: row.id,
      attemptId,
      externalName,
    };
  } catch (error) {
    const marked = await failAttempt(row.id, attemptId);
    if (!marked) return { ok: false, status: 409, error: "connection_changed" };
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "catalog", phase: "start", reason: "provider",
    });
    return failure(error, actor.organizationId);
  }
}

export async function saveCatalogApiKey(
  actor: OrgActor,
  service: string,
  input: { apiKey: string; extra?: Record<string, string> } & ConnectionTarget,
  options: { fromChat?: boolean; fromApp?: boolean } = {},
): Promise<{ ok: true; status: "active"; connectionId: string; label: string; externalName: string } | Failure> {
  return saveCredential(actor, service, "api_key", input, options);
}

export async function saveCatalogCustom(
  actor: OrgActor,
  service: string,
  values: Record<string, string>,
  target: ConnectionTarget,
  options: { fromChat?: boolean; fromApp?: boolean } = {},
): Promise<{ ok: true; status: "active"; connectionId: string; label: string; externalName: string } | Failure> {
  return saveCredential(actor, service, "custom", { values, ...target }, options);
}

// Credential submissions carry the provider's errorMessage in message. The client
// replaces messages that echo a secret with a generic failure. Check again after normalization.
function credentialRefusalDetail(error: OomolConnectorError, secrets: string[]): string | undefined {
  const line = (text: string) => text.replace(/[\s\p{Cc}\p{Cf}]+/gu, " ").trim();
  const reason = line(error.message).slice(0, 500).trimEnd();
  const summary = reason.toLowerCase().replace(/[.!]+$/, "")
    .replace(/^(?:http(?: status)?|status(?: code)?|request failed with status code)?[: ]*\d{3}\b[: -]*/, "");
  if (!/\p{L}/u.test(summary) || summary === error.errorCode) return;
  if (["connector request failed", "request failed", "provider error", "unknown error", "error",
    "bad request", "unauthorized", "forbidden", "not found", "unprocessable entity", "unprocessable content"].includes(summary)) return;
  if (secrets.some((value) => value && (error.message.includes(value) || reason.includes(line(value))))) return;
  return reason;
}

async function saveCredential(
  actor: OrgActor,
  service: string,
  mode: "api_key" | "custom",
  credential: { apiKey?: string; extra?: Record<string, string>; values?: Record<string, string> } & ConnectionTarget,
  options: { fromChat?: boolean; fromApp?: boolean },
): Promise<{ ok: true; status: "active"; connectionId: string; label: string; externalName: string } | Failure> {
  if (!parseServiceId(service)) return { ok: false, status: 400, error: "invalid_input" };
  if (isHiddenCatalogService(service)) return { ok: false, status: 404, error: "not_found" };
  const checked = await checkTarget(actor, service, credential);
  if (!checked.ok) return checked;
  const externalName = orgConnectionExternalName(actor.organizationId, service);
  const catalog = teamClient(actor.organizationId);
  const project = projectClient(actor.organizationId);
  if (!catalog || !project) return catalogSetupFailure(actor, 503, "connector_runtime_unconfigured");
  let detail: ServiceDetail;
  try {
    detail = await cachedDetail(catalog, service);
    if (!connectModes(detail).includes(mode)) return { ok: false, status: 409, error: "invalid_input" };
  } catch (error) {
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "catalog", phase: "start", reason: "provider",
    });
    return failure(error, actor.organizationId);
  }

  const attemptId = randomUUID();
  const row = await claimAttempt(actor, service, attemptId, project, checked);
  if (!row) return { ok: false, status: 409, error: "connection_changed" };
  let submittingCredential = false;
  try {
    const authType = mode === "api_key" ? "api_key" : "custom_credential";
    const ensured = await project.ensureProviderConfig({ service, authType });
    captureProductEvent("waka_connection_started", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "catalog", method: mode, scope: row.ownerMemberId ? "personal" : "team", entry_point: options.fromChat ? "chat" : options.fromApp ? "app" : "console",
    });
    submittingCredential = true;
    const account =
      mode === "api_key"
        ? await project.connectApiKey({
            providerConfigId: ensured.id,
            userId: row.remoteUserId,
            apiKey: credential.apiKey ?? "",
            extra: credential.extra,
          })
        : await project.connectCustomCredential({
            providerConfigId: ensured.id,
            userId: row.remoteUserId,
            values: credential.values ?? {},
          });
    submittingCredential = false;
    const label = await activateAttempt(row, attemptId, {
      connectedAccountId: account.id,
      remoteProjectId: account.projectId,
      providerConfigId: account.providerConfigId,
      serviceName: detail.displayName,
      auth: mode,
      label: checked.label,
    });
    if (!label) {
      await forgetAccount(project, {
        userId: row.remoteUserId,
        providerConfigId: account.providerConfigId,
        connectedAccountId: account.id,
      });
      return { ok: false, status: 409, error: "connection_changed" };
    }
    return { ok: true, status: "active", connectionId: row.id, label, externalName };
  } catch (error) {
    const marked = await failAttempt(row.id, attemptId);
    if (!marked) return { ok: false, status: 409, error: "connection_changed" };
    // A mistyped account address, such as a Freshdesk domain, reaches a provider that answers 404.
    const rejected = submittingCredential && error instanceof OomolConnectorError &&
        ([400, 401, 403, 422].includes(error.status) &&
          ["credential_expired", "invalid_input", "unauthorized", "provider_error", "connector_failed"].includes(error.errorCode) ||
        error.status === 404 && error.errorCode === "provider_error");
    captureProductEvent("waka_connection_failed", { userId: actor.userId, orgId: actor.organizationId }, {
      kind: "connector", provider_class: "catalog", phase: "submit", reason: rejected ? "credential" : "provider",
    });
    if (rejected) {
      const detail = credentialRefusalDetail(error, [
        credential.apiKey ?? "",
        ...Object.values(credential.extra ?? {}),
        ...Object.values(credential.values ?? {}),
      ]);
      return { ok: false, status: 422, error: "credential_rejected", ...(detail && { detail }) };
    }
    return failure(error, actor.organizationId);
  }
}

/** Delete the row against the snapshot. The trigger queues revocation before the best-effort remote call. On a concurrent change, leave the remote account alone. */
export async function disconnectServiceAccount(
  actor: OrgActor,
  service: string,
  id: string,
): Promise<{ ok: true } | Failure> {
  const result = await disconnectConnectorAccount(actor, service, id, projectClient(actor.organizationId));
  if (result.ok) captureConversion("waka_connector_disconnected", actor.userId, undefined, { org_id: actor.organizationId, connector: service });
  return result;
}

async function confirmPending(actor: OrgActor, loadDetail: CatalogTeamClient["getService"]) {
  const project = projectClient(actor.organizationId);
  if (!project) return;
  const rows = await db.query.connection.findMany({ where: { ...managedWhere(actor), status: "pending" } });
  const now = Date.now();
  for (const row of rows) {
    // Same limit as connectionAccountStatus, so a row already considered abandoned is the one failed here.
    const stale = now - row.updatedAt.getTime() > ATTEMPT_TTL_MS;
    const polling =
      row.remoteProjectId === project.projectId && row.connectionRequestId && row.providerConfigId && row.startAttemptId;
    if (polling) await confirmOne(row, project, stale, loadDetail);
    else if (stale && row.startAttemptId) await failAttempt(row.id, row.startAttemptId);
  }
}

type ConfirmOutcome = "connected" | "pending" | "failed";

async function confirmOne(row: ConnectionRow, project: CatalogProjectClient, stale: boolean, loadDetail: CatalogTeamClient["getService"]): Promise<ConfirmOutcome> {
  const requestId = row.connectionRequestId;
  const attemptId = row.startAttemptId;
  const providerConfigId = row.providerConfigId;
  const remoteProjectId = row.remoteProjectId;
  if (!requestId || !attemptId || !providerConfigId || !remoteProjectId) return "failed";
  const blockedNewHidden = isHiddenCatalogService(row.provider) && !row.accountLabel;
  try {
    const remote = await project.getConnectionRequest(requestId, {
      id: requestId,
      userId: row.remoteUserId,
      providerConfigId,
      projectId: remoteProjectId,
    });
    const accountId = remote.connectedAccountId;
    const matches =
      remote.status === "connected" &&
      Boolean(accountId) &&
      remote.id === requestId &&
      remote.projectId === remoteProjectId &&
      remote.providerConfigId === providerConfigId &&
      remote.externalUserId === row.remoteUserId;
    if (blockedNewHidden) {
      // Never activate a pre-rollout unnamed hidden-service attempt. Named in-flight reconnects
      // (row.accountLabel !== null) stay allowed to finish because claimAttempt already revoked the old grant.
      if (matches && accountId) {
        const failed = await failAttempt(row.id, attemptId, requestId);
        await forgetAccount(project, { userId: row.remoteUserId, providerConfigId, connectedAccountId: accountId });
        if (failed) {
          captureProductEvent("waka_connection_failed", { orgId: row.organizationId, userId: row.connectedByUserId }, {
            kind: "connector", provider_class: "catalog", phase: "exchange", reason: stale ? "expired" : "provider",
          });
        }
        return "failed";
      }
      if (remote.status === "failed" || remote.status === "expired" || remote.status === "connected" || stale) {
        if (await failAttempt(row.id, attemptId, requestId)) {
          captureProductEvent("waka_connection_failed", { orgId: row.organizationId, userId: row.connectedByUserId }, {
            kind: "connector", provider_class: "catalog", phase: "exchange", reason: remote.status === "expired" || stale ? "expired" : remote.status === "connected" ? "identity" : "provider",
          });
        }
        return "failed";
      }
      // Still awaiting provider consent within ATTEMPT_TTL_MS: keep the unnamed pending row so a later
      // consent can still be caught and revoked via forgetAccount instead of leaking an orphan grant.
      return "pending";
    }
    if (matches && accountId) {
      const activated = await activateAttempt(row, attemptId, {
        connectedAccountId: accountId,
        remoteProjectId,
        providerConfigId,
        serviceName: row.accountLabel ? row.provider : await serviceDisplayName(row.provider, loadDetail),
        auth: "oauth",
        requestId,
      });
      if (!activated) {
        // Another callback/catalog poll may have activated this same attempt.
        const winner = await db.query.connection
          .findFirst({
            where: {
              id: row.id,
              startAttemptId: attemptId,
              status: "active",
              connectedAccountId: accountId,
              remoteProjectId,
              providerConfigId,
            },
            columns: { id: true },
          })
          .then((row) => row ?? null);
        if (!winner) {
          await forgetAccount(project, { userId: row.remoteUserId, providerConfigId, connectedAccountId: accountId });
          return "failed";
        }
      }
      return "connected";
    }
    if (remote.status === "failed" || remote.status === "expired" || remote.status === "connected" || stale) {
      if (await failAttempt(row.id, attemptId, requestId)) {
        captureProductEvent("waka_connection_failed", { orgId: row.organizationId, userId: row.connectedByUserId }, {
          kind: "connector", provider_class: "catalog", phase: "exchange", reason: remote.status === "expired" || stale ? "expired" : remote.status === "connected" ? "identity" : "provider",
        });
      }
      return "failed";
    }
    return "pending";
  } catch (error) {
    logOomolFailure(error, row.organizationId);
    if ((error instanceof OomolConnectorError && error.errorCode === "identity_mismatch") || stale) {
      if (await failAttempt(row.id, attemptId, requestId)) {
        captureProductEvent("waka_connection_failed", { orgId: row.organizationId, userId: row.connectedByUserId }, {
          kind: "connector", provider_class: "catalog", phase: "exchange", reason: stale ? "expired" : "identity",
        });
      }
      return "failed";
    }
    return "pending";
  }
}

/** `label` is the name the person gave a new account on the link's page. */
export type ChatAttempt = { organizationId: string; connectionId: string; attemptId: string; requestId: string; label?: string };

export type ChatAttemptResult =
  | { state: "pending" }
  | { state: "failed" }
  | { state: "connected"; label: string; serviceName: string };

/**
 * The browser came back from a chat link's sign-in: settle that one attempt now instead of waiting for a page to poll it.
 * Repeating it is safe: an attempt already settled reports the same result again.
 */
export async function finishChatAttempt(attempt: ChatAttempt): Promise<ChatAttemptResult> {
  const project = projectClient(attempt.organizationId);
  const catalog = teamClient(attempt.organizationId);
  if (!project || !catalog) return { state: "failed" };
  const loadDetail = (service: string) => cachedDetail(catalog, service);
  const read = () => db.query.connection.findFirst({
    where: { id: attempt.connectionId, organizationId: attempt.organizationId, startAttemptId: attempt.attemptId, connectionRequestId: attempt.requestId },
  }).then((row) => row ?? null);
  let row = await read();
  if (row?.status === "pending") {
    const stale = Date.now() - row.updatedAt.getTime() > ATTEMPT_TTL_MS;
    const outcome = await confirmOne(row, project, stale, loadDetail);
    if (outcome === "pending") return { state: "pending" };
    row = await read();
  }
  const status = row && connectionAccountStatus(row, new Date());
  if (!row?.accountLabel || status !== "active") return { state: "failed" };
  return {
    state: "connected",
    label: await applyChosenLabel(row.id, attempt, row.accountLabel),
    serviceName: await serviceDisplayName(row.provider, loadDetail),
  };
}

/**
 * Name the account this attempt connected as the person asked. Whatever settled the attempt first (a page polling it, a
 * second callback) gave it the default name. A name taken since the sign-in started leaves that default.
 */
async function applyChosenLabel(id: string, attempt: ChatAttempt, current: string): Promise<string> {
  const label = normalizeAccountLabel(attempt.label);
  if (!label || label === current) return current;
  try {
    const updated = await db.update(tables.connection).set({ accountLabel: label })
      .where(whereSql("connection", { id, organizationId: attempt.organizationId, startAttemptId: attempt.attemptId, status: "active" }));
    return updated.rowCount === 1 ? label : current;
  } catch (error) {
    if (isUniqueConflict(error)) return current;
    throw error;
  }
}

async function serviceDisplayName(service: string, loadDetail: CatalogTeamClient["getService"]): Promise<string> {
  try {
    return (await loadDetail(service)).displayName || service;
  } catch (error) {
    logOomolFailure(error);
    return service;
  }
}

/**
 * Without connectionId, create an unnamed row for the new authorization attempt and hide it from the page.
 * For an existing account, validate the snapshot, mark it pending, revoke the old authorization and reconnect with
 * the same remoteUserId. Preserve its name. Whoever reconnects becomes connectedByUserId: the sign-in is theirs from here,
 * so the member who connected the account before must not keep managing it (managesTeamAccount) or take it back.
 * Sites that show the account's data lose it when that is another person: the approval was for the previous sign-in.
 * Return null if the account does not belong to this team and service.
 */
async function claimAttempt(
  actor: OrgActor,
  service: string,
  attemptId: string,
  project: CatalogProjectClient,
  { row, ownerMemberId }: CheckedTarget,
  oauthBinding?: { providerConfigId: string; remoteProjectId: string },
) {
  if (!row) {
    return db.insert(tables.connection).values({
        organizationId: actor.organizationId,
        ownerMemberId,
        remoteUserId: ownerMemberId ?? actor.organizationId,
        provider: service,
        status: "pending",
        connectedByUserId: actor.userId,
        startAttemptId: attemptId,
        ...oauthBinding,
      }).returning().then(([row]) => requireRow(row));
  }
  // A bank is not connected again but signed in to again, which only the person who has its login can do.
  const keepsAccount = service === PLAID_SERVICE && row.connectedByUserId === actor.userId;
  const data = {
    ownerMemberId,
    connectedByUserId: actor.userId,
    status: "pending",
    startAttemptId: attemptId,
    connectedAccountId: keepsAccount ? row.connectedAccountId : null,
    connectionRequestId: null,
    remoteProjectId: oauthBinding?.remoteProjectId ?? null,
    providerConfigId: oauthBinding?.providerConfigId ?? null,
  };
  const claimed = await db.transaction(async (tx) => {
    const { rowCount } = await tx
      .update(tables.connection)
      .set(data)
      .where(
        whereSql("connection", {
          id: row.id,
          ...managedWhere(actor),
          ownerMemberId: nullable(row.ownerMemberId),
          accountLabel: nullable(row.accountLabel),
          status: row.status,
          startAttemptId: nullable(row.startAttemptId),
          connectedAccountId: nullable(row.connectedAccountId),
          connectionRequestId: nullable(row.connectionRequestId),
          providerConfigId: nullable(row.providerConfigId),
          remoteProjectId: nullable(row.remoteProjectId),
        }),
      );
    if (rowCount !== 1) return false;
    await detachAppSources(eq(tables.eventSource.connectionId, row.id), tx, true);
    if (row.connectedByUserId !== actor.userId) await dropConnectionDocData(tx, row.id);
    return true;
  });
  if (!claimed) return null;
  if (row.providerConfigId && row.connectedAccountId && !keepsAccount) {
    await forgetAccount(project, {
      userId: row.remoteUserId,
      providerConfigId: row.providerConfigId,
      connectedAccountId: row.connectedAccountId,
    });
  }
  // Return this attempt's subject, never a later concurrent attempt's binding.
  return { ...row, ...data };
}

/** Record the remote request after creating the OAuth link, only if this start's attempt ID still matches. A later start or disconnect supersedes it. */
async function recordOauthRequest(
  id: string,
  attemptId: string,
  data: { connectionRequestId: string; remoteProjectId: string; providerConfigId: string },
): Promise<boolean> {
  const updated = await db
    .update(tables.connection)
    .set(data)
    .where(
      and(
        eq(tables.connection.id, id),
        eq(tables.connection.startAttemptId, attemptId),
        eq(tables.connection.status, "pending"),
      ),
    )
    .then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  return updated.count === 1;
}

/**
 * Activate the row on success. Keep the old name when reconnecting. For new accounts, use data.label or default to
 * the creator and service names.
 * Within the same team and service, number duplicates across private and team accounts. Retry with the next number
 * on a unique-index conflict.
 * Return the final name, or null if the row is no longer pending or the attempt ID has changed.
 */
async function activateAttempt(
  row: { id: string; organizationId: string; ownerMemberId: string | null; connectedByUserId: string | null; provider: string; accountLabel: string | null },
  attemptId: string,
  data: { connectedAccountId: string; remoteProjectId: string; providerConfigId: string; serviceName: string; auth: "oauth" | "api_key" | "custom"; requestId?: string; label?: string },
): Promise<string | null> {
  const owned = {
    id: row.id,
    startAttemptId: attemptId,
    status: "pending",
    ...(data.requestId ? { connectionRequestId: data.requestId } : {}),
  };
  // A name the user chose before sign-in replaces the generated one. If it was taken meanwhile, freeLabel numbers it.
  const creator = !row.accountLabel && !data.label && row.connectedByUserId
    ? await db.query.user.findFirst({ where: { id: row.connectedByUserId }, columns: { name: true, email: true } }).then((row) => row ?? null)
    : null;
  const creatorName = creator?.name.trim() || creator?.email.split("@")[0];
  const serviceName = data.serviceName || row.provider;
  const suggested = data.label ?? (creatorName ? `${creatorName}'s ${serviceName}` : serviceName);
  const base = normalizeAccountLabel(Array.from(suggested.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim()).slice(0, ACCOUNT_LABEL_MAX).join("")) ?? "account";
  for (let tries = 0; tries < 5; tries += 1) {
    const label = row.accountLabel ?? (await freeLabel(row.organizationId, row.provider, base));
    try {
      const updated = await db.update(tables.connection).set({
          status: "active",
          accountLabel: label,
          connectedAccountId: data.connectedAccountId,
          remoteProjectId: data.remoteProjectId,
          providerConfigId: data.providerConfigId,
        }).where(whereSql("connection", owned)).then(({ rowCount }) => ({ count: rowCount ?? 0 }));
      if (updated.count !== 1) return null;
      if (row.connectedByUserId) {
        captureConversion("waka_connector_connected", row.connectedByUserId, undefined, {
          org_id: row.organizationId, connector: row.provider, auth: data.auth, scope: row.ownerMemberId ? "personal" : "team", reconnect: row.accountLabel !== null,
        });
      }
      return label;
    } catch (error) {
      if (!isUniqueConflict(error) || row.accountLabel) throw error;
    }
  }
  throw new Error("account_label_exhausted");
}

/** Choose the first unused name within the service: base, base 2, base 3, etc. */
async function freeLabel(organizationId: string, provider: string, base: string, excludeId?: string): Promise<string> {
  const rows = await db.query.connection.findMany({
    where: {
      organizationId,
      provider,
      accountLabel: { isNotNull: true },
      ...(excludeId ? { id: { ne: excludeId } } : {}),
    },
    columns: { accountLabel: true },
  });
  const taken = new Set(rows.map((row) => row.accountLabel));
  if (!taken.has(base)) return base;
  for (let index = 2; ; index += 1) {
    const suffix = ` ${index}`;
    const head = Array.from(base).slice(0, ACCOUNT_LABEL_MAX - suffix.length).join("");
    const candidate = `${head}${suffix}`;
    if (!taken.has(candidate)) return candidate;
  }
}

/**
 * If an attempt fails or is abandoned, delete a new account's row or return a reconnecting account to expired.
 * Update only the matching attempt and return whether it matched.
 */
async function failAttempt(id: string, attemptId: string, requestId?: string): Promise<boolean> {
  const owned = { id, startAttemptId: attemptId, status: "pending", ...(requestId ? { connectionRequestId: requestId } : {}) };
  if (await deleteConnections(whereSql("connection", { ...owned, accountLabel: { isNull: true } })) === 1) return true;
  const expired = await db
    .update(tables.connection)
    .set({ status: "expired", startAttemptId: null, connectionRequestId: null })
    .where(whereSql("connection", { ...owned, accountLabel: { isNotNull: true } }))
    .then(({ rowCount }) => ({ count: rowCount ?? 0 }));
  return expired.count === 1;
}

async function forgetAccount(
  project: CatalogProjectClient,
  input: { userId: string; providerConfigId: string; connectedAccountId: string },
) {
  try {
    await project.disconnect(input);
  } catch {
    await db.insert(tables.connectorRevocation).values({ ...input, remoteProjectId: project.projectId });
  }
}

function isUniqueConflict(error: unknown): boolean {
  return hasDatabaseError(error, "23505");
}

function failure(error: unknown, orgId?: string): Failure {
  logOomolFailure(error, orgId);
  if (error instanceof OomolConnectorError) {
    const status = error.status >= 400 && error.status < 600 ? error.status : 502;
    return { ok: false, status, error: publicErrorCode(error.errorCode) };
  }
  return { ok: false, status: 502, error: "connector_failed" };
}

/**
 * Build callbacks from BETTER_AUTH_URL, falling back to the branch alias on Vercel Preview (see appBaseURL).
 * Without a configured origin, fail in production and use localhost in development. Ignore origins in the request body.
 */
function canonicalConnectorReturnUri(pathname: "/connector/callback" | "/connect/callback" | "/connect/app" | "/api/connector-oauth/callback" = "/connector/callback"):
  | { ok: true; uri: string }
  | { ok: false; error: "canonical_origin_missing" | "canonical_origin_invalid" } {
  const base = pathname === "/api/connector-oauth/callback" ? oauthCallbackOrigin() : appBaseURL();
  if (process.env.NODE_ENV === "production" && base === undefined) {
    return { ok: false, error: "canonical_origin_missing" };
  }
  const configured = base ?? "http://localhost:3000";
  let url: URL;
  try {
    url = new URL(configured);
  } catch {
    return { ok: false, error: "canonical_origin_invalid" };
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return { ok: false, error: "canonical_origin_invalid" };
  if (pathname === "/api/connector-oauth/callback" && process.env.NODE_ENV === "production" && url.protocol !== "https:") return { ok: false, error: "canonical_origin_invalid" };
  if (url.username || url.password) return { ok: false, error: "canonical_origin_invalid" };
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  return { ok: true, uri: url.toString() };
}

export type ChatConnectRequest = { orgId: string; userId: string; memberId: string; service: string; scope: ConnectionScope; connectionId?: string; missingAccess?: boolean };

export type ChatConnectSummary = {
  actor: OrgActor;
  memberName: string;
  orgName: string;
  serviceName: string;
  /** The service's logo from the catalog, shown so the person can tell at a glance what they are connecting. */
  iconUrl: string | null;
  mode: ChatConnectMode;
  /** What the page asks for when the service takes entered values instead of a sign-in. */
  credentials: (CredentialForm & { methods: ("api_key" | "custom")[] }) | null;
  /** The account a reconnect link is for. */
  account: { id: string; label: string; connectedByRequester: boolean } | null;
  /** Accounts the person can choose from that already work, offered instead of a new sign-in. */
  usable: { id: string; label: string; scope: ConnectionScope }[];
  /** Names those accounts use, expired accounts included, so the page proposes a free one. */
  takenNames: string[];
  /** For a Microsoft service: how an administrator of the person's organization approves Waka. */
  adminApproval: AdminApproval | null;
  /** A member from Slack or Teams who has no web login. */
  chatOnly: boolean;
};

/** A service's name and logo for a sign-in result page, or null when the catalog can't say. */
export async function connectServiceLook(service: string): Promise<{ name: string; iconUrl: string | null } | null> {
  const catalog = parseServiceId(service) ? teamClient() : null;
  if (!catalog) return null;
  try {
    const detail = await cachedDetail(catalog, service);
    return { name: detail.displayName, iconUrl: detail.iconUrl ?? null };
  } catch (error) {
    logOomolFailure(error);
    return null;
  }
}

/**
 * What a chat sign-in link is for, read again at the moment the page is shown or submitted: the member must still
 * belong to the team, and a reconnect must still name one of their accounts. Null when the link no longer applies.
 */
/** `bothScopes`: the person picks who the new account is for, so their own and the team's accounts are offered. */
export async function chatConnectSummary(request: ChatConnectRequest, bothScopes = false): Promise<ChatConnectSummary | null> {
  if (!parseServiceId(request.service) || isHiddenCatalogService(request.service)) return null;
  const member = await db.query.member.findFirst({
    where: { id: request.memberId, organizationId: request.orgId, userId: request.userId },
    columns: { role: true },
    with: { user: { columns: { name: true, email: true } }, organization: { columns: { name: true } } },
  }).then((row) => row ?? null);
  if (!member) return null;
  const actor: OrgActor = { organizationId: request.orgId, userId: request.userId, role: member.role };
  const rows = await db.query.connection.findMany({
    where: { ...(bothScopes ? managedWhere(actor) : accountWhere(actor, request.scope)), provider: request.service, accountLabel: { isNotNull: true } },
    orderBy: { createdAt: "asc", id: "asc" },
  });
  const account = request.connectionId ? rows.find((row) => row.id === request.connectionId) ?? null : null;
  if (request.connectionId && !account) return null;
  const now = new Date();
  const usable = request.missingAccess ? [] : rows
    .filter((row) => (account ? row.id === account.id : true) && connectionAccountStatus(row, now) === "active")
    .map((row) => ({ id: row.id, label: row.accountLabel ?? "", scope: row.ownerMemberId ? "personal" as const : "team" as const }));
  let serviceName = request.service;
  let iconUrl: string | null = null;
  let mode: ChatConnectSummary["mode"] = "unsupported";
  let credentials: ChatConnectSummary["credentials"] = null;
  let approval: AdminApproval | null = null;
  const catalog = teamClient(request.orgId);
  const project = projectClient(request.orgId);
  if (catalog && project) {
    try {
      const detail = await cachedDetail(catalog, request.service);
      serviceName = detail.displayName || request.service;
      iconUrl = detail.iconUrl ?? null;
      const deployment = deploymentOAuthApp(detail) !== null;
      const configs = detail.authTypes.includes("oauth2") && !deployment && !connectModes(detail).includes("oauth")
        ? await project.listProviderConfigs()
        : [];
      approval = adminApproval(detail, configs, request.orgId);
      // The team's own app, or the one a reconnect keeps, replaces the deployment's, whose link would then approve the wrong app.
      if (approval?.url) approval = adminApproval(detail, await project.listProviderConfigs(), request.orgId, account);
      mode = resolveChatConnectMode(detail, deployment || Boolean(findOrganizationOAuthConfig(configs, request.orgId, request.service)));
      if (mode === "credentials") {
        credentials = { ...credentialForm(detail), methods: connectModes(detail).filter((item) => item === "api_key" || item === "custom") };
      }
    } catch (error) {
      logOomolFailure(error, request.orgId);
      // Shown as unsupported; the person can still use an account that already works.
    }
  }
  return {
    actor,
    memberName: member.user.name.trim() || member.user.email.split("@")[0] || "",
    orgName: member.organization.name,
    serviceName,
    iconUrl,
    mode,
    credentials,
    account: account ? { id: account.id, label: account.accountLabel ?? "", connectedByRequester: account.connectedByUserId === request.userId } : null,
    usable,
    takenNames: rows.map((row) => row.accountLabel ?? ""),
    adminApproval: approval,
    chatOnly: isTeamPlaceholderEmail(member.user.email),
  };
}
