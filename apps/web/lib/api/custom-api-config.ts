import { randomBytes } from "node:crypto";
import { normalizeMcpHeaders, publicHostname, validateMcpUrl } from "@waka/connector-client/mcp";
import { db, hasDatabaseError, insertCustomApi, sealChannelSecret, type CustomApi } from "@waka/db";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import { captureConversion } from "../analytics/server";
import { apiAuthTypes, apiMethods, type CustomApiView } from "../custom-api";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const header = z.string().trim().regex(/^[A-Za-z][A-Za-z0-9_-]{0,99}$/)
  .refine(name => !!normalizeMcpHeaders({ [name]: "value" }) && !/^(cookie|set-cookie|origin|referer|forwarded|x-forwarded-.*|proxy-.*|sec-.*)$/i.test(name));
const meta = z.object({
  headerName: header.optional(), queryParam: z.string().regex(/^[a-zA-Z0-9_.-]{1,100}$/).optional(),
  hmacHeader: header.optional(), hmacAlgorithm: z.enum(["sha256", "sha512"]).optional(),
}).strict();

export const draftSchema = z.object({
  name: z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u),
  baseUrl: z.string().max(2048),
  allowedMethods: z.array(z.enum(apiMethods)).min(1).max(5).refine(items => new Set(items).size === items.length),
  authType: z.enum(apiAuthTypes),
  authMeta: meta.optional(),
  docsUrl: z.string().max(2048).nullable().optional(),
}).strict();

const credential = z.string().max(4096).regex(/^[^\p{Cc}]*$/u);
export const credentialsSchema = z.object({ secret: credential, username: credential.optional() }).strict();
const configSchema = draftSchema.extend({ credentials: credentialsSchema.optional() });
export const patchSchema = configSchema.partial().extend({ enabled: z.boolean().optional(), allowExternalChannels: z.boolean().optional() }).strict();

export function checkedBase(raw: string) {
  if (!/^https:\/\/[^/?#@\\]+(?:\/[^?#\\]*)?$/.test(raw) || /\s/.test(raw)) return null;
  const result = validateMcpUrl(raw);
  return result.ok ? new URL(result.url) : null;
}

export async function normalizeConfig(input: z.infer<typeof draftSchema>) {
  const { name, authType, authMeta = {}, allowedMethods, docsUrl } = input;
  const url = checkedBase(input.baseUrl);
  if (!url || (docsUrl && !checkedBase(docsUrl)) || !await publicHostname(url.hostname)) return null;
  const expected = authType === "api_key_header" ? ["headerName"] : authType === "api_key_query" ? ["queryParam"]
    : authType === "hmac" ? ["hmacHeader", "hmacAlgorithm"] : [];
  if (Object.keys(authMeta).length !== expected.length || !expected.every(key => Object.hasOwn(authMeta, key))) return null;
  return { name, baseUrl: url.href, allowedMethods, docsUrl: docsUrl || null, authType, authMeta: authMeta as Record<string, string> };
}

export function sealCredentials(authType: CustomApi["authType"], credentials?: z.infer<typeof credentialsSchema>) {
  if (!credentials?.secret.trim()) return null;
  const { username, secret } = credentials;
  if (authType === "basic" ? !username?.trim() || username.includes(":") : username !== undefined) return null;
  if ((authType === "bearer" || authType === "api_key_header") && (!/^[ -~]+$/.test(secret) || secret.trim() !== secret)) return null;
  return sealChannelSecret(JSON.stringify({ secret, username }));
}

export function apiView(row: CustomApi): CustomApiView {
  const { id, name, baseUrl, allowedMethods, authType, authMeta, docsUrl, enabled, allowExternalChannels } = row;
  return { id, name, baseUrl, allowedMethods, authType, authMeta, docsUrl, enabled, allowExternalChannels, connected: !!row.credentialsSealed };
}

export function connected(actor: OrgActor, auth: string) {
  captureConversion("waka_connector_connected", actor.userId, undefined, {
    org_id: actor.organizationId, connector: "custom_api", auth, scope: "team", reconnect: false,
  });
}

export async function createCustomApi(actor: OrgActor, body: unknown, entry: "console" | "chat") {
  const { userId, organizationId } = actor;
  const member = await db.query.member.findFirst({ where: { userId, organizationId }, columns: { role: true } });
  if (!isOrgAdminRole(member?.role)) return { error: "forbidden_role", status: 403 } as const;
  const metric = { userId, orgId: organizationId, source: entry === "chat" ? "agent" as const : "web" as const };
  captureProductEvent("waka_connection_started", metric, {
    kind: "connector", provider_class: "custom_api", method: "custom", scope: "team", entry_point: entry,
  });
  const fail = (error: string, reason: "configuration" | "credential" | "conflict") => {
    captureProductEvent("waka_connection_failed", metric, { kind: "connector", provider_class: "custom_api", phase: "submit", reason });
    return { error, status: reason === "conflict" ? 409 : 400 };
  };
  const parsed = configSchema.safeParse(body);
  if (!parsed.success || (entry === "chat" && parsed.data.credentials)) return fail("invalid_input", "configuration");
  const config = await normalizeConfig(parsed.data);
  if (!config) return fail("invalid_url_or_auth", "configuration");
  const credentialsSealed = sealCredentials(config.authType, parsed.data.credentials);
  if (entry === "console" && !credentialsSealed) return fail("auth_required", "credential");
  const stem = config.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
  const slug = stem + "_" + randomBytes(6).toString("hex");
  try {
    const { row, token } = await insertCustomApi({ ...config, organizationId, createdByUserId: userId, slug, credentialsSealed });
    if (credentialsSealed) connected(actor, row.authType);
    return { api: apiView(row), token };
  } catch (error) {
    if (hasDatabaseError(error, "23505")) return fail("name_taken", "conflict");
    throw error;
  }
}
