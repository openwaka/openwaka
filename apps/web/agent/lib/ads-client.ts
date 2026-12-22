import { buildAdsCatalog, type AdsCatalog } from "./ads-catalog";
import {
  AisaApiError,
  aisaApiRequest,
  cachedOpenApiCatalog,
  listPages,
  loadOpenApiCatalog,
  type AisaApiConfig,
  type AisaApiRequest,
} from "./aisa-api";
import { record } from "./tool-support";

/**
 * AIsa Ads over HTTP. Each team's ad connections live under the team's AIsa profile (see `aisa-api.ts`). Every
 * connection the agent uses is read back and compared with that profile here.
 */

const OPENAPI_PATH = "/info/openapi/aisa-ads.json";

export type AdsRequest = Omit<AisaApiRequest, "service" | "headers"> & {
  /** Sends `X-Aisa-Confirm: spend`. Only after the member approved an operation that can spend. */
  confirmSpend?: boolean;
};

export function adsRequest(config: AisaApiConfig, { confirmSpend, ...request }: AdsRequest) {
  return aisaApiRequest(config, { ...request, service: "AIsa Ads", ...(confirmSpend && { headers: { "x-aisa-confirm": "spend" } }) });
}

/** The public AIsa Ads OpenAPI, cached in memory for an hour; a stale copy is used while a refresh fails. */
export function loadAdsCatalog(config: Pick<AisaApiConfig, "origin">, signal: AbortSignal): Promise<AdsCatalog> {
  return loadOpenApiCatalog(config, "AIsa Ads", OPENAPI_PATH, buildAdsCatalog, signal);
}

export function cachedAdsCatalog(config: Pick<AisaApiConfig, "origin">) {
  return cachedOpenApiCatalog<AdsCatalog>(config, OPENAPI_PATH);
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
export async function listOrgConnections(config: AisaApiConfig, orgId: string, profileId: string, signal: AbortSignal, platform?: string) {
  const all = await listPages(config, "AIsa Ads", "/apis/v1/ads/connections", platform ? { platform } : {}, parseConnection, orgId, signal);
  return all.filter((item) => item.profileId === profileId && item.status !== "disconnected");
}

/** The connection when it belongs to the team's profile; null for anything else, including another team's. */
export async function ownedConnection(config: AisaApiConfig, orgId: string, profileId: string, connectionId: string, signal: AbortSignal) {
  if (!CONNECTION_ID.test(connectionId)) return null;
  try {
    const { body } = await adsRequest(config, { method: "GET", path: `/apis/v1/ads/connections/${connectionId}`, orgId, signal });
    const connection = parseConnection(body);
    return connection && connection.id === connectionId && connection.profileId === profileId ? connection : null;
  } catch (error) {
    if (error instanceof AisaApiError && error.httpStatus === 404) return null;
    throw error;
  }
}
