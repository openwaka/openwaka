import {
  AisaApiError,
  aisaApiRequest,
  cachedOpenApiCatalog,
  listPages,
  loadOpenApiCatalog,
  type AisaApiConfig,
  type AisaApiRequest,
} from "./aisa-api";
import { buildSocialCatalog, parseStoredPost, type SocialCatalog } from "./social-catalog";
import { record } from "./tool-support";

/**
 * AIsa Social over HTTP. Each team's social accounts live under the team's AIsa profile (see `aisa-api.ts`). Every
 * account and post the agent names is read back and compared with that profile here.
 */

const OPENAPI_PATH = "/info/openapi/aisa-social.json";

export type SocialRequest = Omit<AisaApiRequest, "service" | "headers"> & {
  /** Sends `X-AISA-Max-Price-USD`, so AIsa refuses any charge above the price the member approved. */
  maxPriceMicros?: number | null;
};

export function socialRequest(config: AisaApiConfig, { maxPriceMicros, ...request }: SocialRequest) {
  const cap = typeof maxPriceMicros === "number" ? (maxPriceMicros / 1_000_000).toFixed(6).replace(/\.?0+$/, "") : null;
  return aisaApiRequest(config, { ...request, service: "AIsa Social", ...(cap && { headers: { "x-aisa-max-price-usd": cap } }) });
}

/** The public AIsa Social OpenAPI, cached in memory for an hour; a stale copy is used while a refresh fails. */
export function loadSocialCatalog(config: Pick<AisaApiConfig, "origin">, signal: AbortSignal): Promise<SocialCatalog> {
  return loadOpenApiCatalog(config, "AIsa Social", OPENAPI_PATH, buildSocialCatalog, signal);
}

export function cachedSocialCatalog(config: Pick<AisaApiConfig, "origin">) {
  return cachedOpenApiCatalog<SocialCatalog>(config, OPENAPI_PATH);
}

export type SocialAccount = {
  id: string;
  platform: string;
  profileId: string;
  displayName: string | null;
  username: string | null;
  status: string | null;
  followersCount: number | null;
  profileUrl: string | null;
};

function parseAccount(value: unknown): SocialAccount | null {
  const item = record(value);
  if (typeof item?.id !== "string" || typeof item.profileId !== "string" || typeof item.platform !== "string") return null;
  const text = (field: unknown) => (typeof field === "string" && field.trim() ? field.trim().slice(0, 200) : null);
  const url = text(item.profileUrl);
  return {
    id: item.id, platform: item.platform, profileId: item.profileId,
    displayName: text(item.displayName), username: text(item.username), status: text(item.status),
    followersCount: Number.isSafeInteger(item.followersCount) ? Number(item.followersCount) : null,
    profileUrl: url?.startsWith("https://") ? url : null,
  };
}

export const ACCOUNT_ID = /^acc_[0-9A-Za-z]{1,100}$/;
const POST_ID = /^pst_[0-9A-Za-z]{1,100}$/;

/** The team's accounts only. Disconnected ones are left out. */
export async function listTeamAccounts(config: AisaApiConfig, orgId: string, profileId: string, signal: AbortSignal, platform?: string) {
  const all = await listPages(config, "AIsa Social", "/apis/v1/social/accounts", { profileId, limit: "100", ...(platform && { platform }) }, parseAccount, orgId, signal);
  return all.filter((item) => item.profileId === profileId && item.status !== "disconnected");
}

/** The post when it belongs to the team's profile; null for anything else, including another team's. */
export async function teamPost(config: AisaApiConfig, orgId: string, profileId: string, postId: string, signal: AbortSignal) {
  if (!POST_ID.test(postId)) return null;
  try {
    const { body } = await socialRequest(config, { method: "GET", path: `/apis/v1/social/posts/${postId}`, orgId, signal });
    const post = parseStoredPost(body);
    return post && post.id === postId && post.profileId === profileId ? post : null;
  } catch (error) {
    if (error instanceof AisaApiError && error.httpStatus === 404) return null;
    throw error;
  }
}
