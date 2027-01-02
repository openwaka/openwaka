import { randomBytes } from "node:crypto";
import { normalizeMcpHeaders, publicHostname, validateMcpUrl } from "@waka/connector-client/mcp";
import { db, hasDatabaseError, insertCustomApi, lockCustomApi, sealChannelSecret, updateCustomApi, visibleCustomApisWhere, type CustomApi } from "@waka/db";
import { z } from "zod";
import { captureProductEvent } from "../analytics/product-server";
import { captureConversion } from "../analytics/server";
import { apiAuthTypes, apiMethods, type CustomApiView } from "../custom-api";
import { externalChannelsOffered } from "../teams-config";
import type { OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { isMemberCustomToolsAllowed } from "./team-settings";

export async function customApiWriteError(actor: OrgActor, id: string) {
  const api = await db.query.customApi.findFirst({
    where: { ...visibleCustomApisWhere(actor.organizationId, actor.memberId), id },
    columns: { ownerMemberId: true },
  });
  if (!api) return { error: "not_found", status: 404 };
  if (!api.ownerMemberId && !isOrgAdminRole(actor.role)) return { error: "forbidden_role", status: 403 };
}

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
const configSchema = draftSchema.extend({ credentials: credentialsSchema.optional(), scope: z.enum(["team", "personal"]).optional() });
const patchSchema = draftSchema.extend({ credentials: credentialsSchema.optional() }).partial().extend({ enabled: z.boolean().optional(), allowExternalChannels: z.boolean().optional() }).strict();

export function checkedBase(raw: string) {
  if (!/^https:\/\/[^/?#@\\]+(?:\/[^?#\\]*)?$/.test(raw) || /\s/.test(raw)) return null;
  const result = validateMcpUrl(raw);
  return result.ok ? new URL(result.url) : null;
}

async function normalizeConfig(input: z.infer<typeof draftSchema>) {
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

export function apiView(
  row: CustomApi,
  options?: { isAdmin?: boolean; viewerMemberId?: string | null; allowMemberCustomTools?: boolean },
): CustomApiView {
  const { id, name, baseUrl, allowedMethods, authType, authMeta, docsUrl, enabled, allowExternalChannels } = row;
  const scope = row.ownerMemberId ? "personal" : "team";
  const canManage = scope === "personal"
    ? Boolean(options?.viewerMemberId && row.ownerMemberId === options.viewerMemberId)
    : Boolean(options?.isAdmin);
  return {
    id, name, baseUrl, allowedMethods, authType, authMeta, docsUrl, enabled, allowExternalChannels,
    connected: !!row.credentialsSealed,
    scope,
    canManage,
    ...(scope === "personal" && options?.allowMemberCustomTools === false ? { pausedByAdmin: true } : {}),
  };
}

export function connected(actor: OrgActor, auth: string, scope: "team" | "personal" = "team") {
  captureConversion("waka_connector_connected", actor.userId, undefined, {
    org_id: actor.organizationId, connector: "custom_api", auth, scope, reconnect: false,
  });
}

export async function createCustomApi(actor: OrgActor, body: unknown, entry: "console" | "chat") {
  const { userId, organizationId } = actor;
  const member = await db.query.member.findFirst({ where: { userId, organizationId }, columns: { id: true, role: true } });
  if (!member) return { error: "forbidden_role", status: 403 } as const;
  const isAdmin = isOrgAdminRole(member.role);
  const parsed = configSchema.safeParse(body);
  const requestedScope = parsed.success ? parsed.data.scope : undefined;
  const scope: "team" | "personal" = requestedScope ?? (isAdmin ? "team" : "personal");
  if (scope === "team" && !isAdmin) return { error: "forbidden_role", status: 403 } as const;
  const allowMemberCustomTools = await isMemberCustomToolsAllowed(organizationId);
  if (scope === "personal" && !allowMemberCustomTools) return { error: "member_custom_tools_disabled", status: 403 } as const;
  const metric = { userId, orgId: organizationId, source: entry === "chat" ? "agent" as const : "web" as const };
  captureProductEvent("waka_connection_started", metric, {
    kind: "connector", provider_class: "custom_api", method: "custom", scope, entry_point: entry,
  });
  const fail = (error: string, reason: "configuration" | "credential" | "conflict") => {
    captureProductEvent("waka_connection_failed", metric, { kind: "connector", provider_class: "custom_api", phase: "submit", reason });
    return { error, status: reason === "conflict" ? 409 : 400 };
  };
  if (!parsed.success || (entry === "chat" && parsed.data.credentials)) return fail("invalid_input", "configuration");
  const config = await normalizeConfig(parsed.data);
  if (!config) return fail("invalid_url_or_auth", "configuration");
  const credentialsSealed = sealCredentials(config.authType, parsed.data.credentials);
  if (entry === "console" && !credentialsSealed) return fail("auth_required", "credential");
  const stem = config.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").slice(0, 24);
  const slug = stem + "_" + randomBytes(6).toString("hex");
  try {
    const { row, token } = await insertCustomApi({
      ...config,
      organizationId,
      ownerMemberId: scope === "personal" ? member.id : null,
      allowExternalChannels: false,
      createdByUserId: userId,
      slug,
      credentialsSealed,
    });
    if (credentialsSealed) connected(actor, row.authType, scope);
    return { api: apiView(row, { isAdmin, viewerMemberId: member.id, allowMemberCustomTools }), token };
  } catch (error) {
    if (hasDatabaseError(error, "23505")) return fail("name_taken", "conflict");
    throw error;
  }
}

/** Change the supplied fields of a custom API. Team APIs require an admin; personal APIs require their owner. */
export async function editCustomApi(actor: OrgActor, id: string, body: unknown) {
  const { organizationId, userId } = actor;
  const fail = (error: string, status: number) => ({ error, status });
  const parsed = patchSchema.safeParse(body);
  if (!parsed.success || !Object.keys(parsed.data).length) return fail("invalid_input", 400);
  const { enabled, allowExternalChannels, credentials, ...fields } = parsed.data;
  const member = await db.query.member.findFirst({ where: { organizationId, userId }, columns: { id: true, role: true } });
  if (!member) return fail("not_found", 404);
  const isAdmin = isOrgAdminRole(member.role);
  const before = await db.query.customApi.findFirst({
    where: { ...visibleCustomApisWhere(organizationId, member.id), id },
  });
  if (!before) return fail("not_found", 404);
  const isPersonal = before.ownerMemberId !== null;
  if (!isPersonal && !isAdmin) return fail("forbidden_role", 403);
  if (isPersonal && !await isMemberCustomToolsAllowed(organizationId)) return fail("member_custom_tools_disabled", 403);
  if (allowExternalChannels && (isPersonal || !await externalChannelsOffered(organizationId))) return fail("forbidden_role", 403);
  // Disable and revoke access even if the remote hostname is no longer resolvable.
  const editing = Object.keys(fields).length > 0 || !!credentials || enabled === true;
  const config = editing ? await normalizeConfig({
    name: fields.name ?? before.name, baseUrl: fields.baseUrl ?? before.baseUrl, authType: fields.authType ?? before.authType,
    authMeta: fields.authMeta ?? (fields.authType && fields.authType !== before.authType ? {} : before.authMeta),
    allowedMethods: fields.allowedMethods ?? before.allowedMethods as NonNullable<typeof fields.allowedMethods>,
    docsUrl: fields.docsUrl === undefined ? before.docsUrl : fields.docsUrl,
  }) : null;
  if (editing && !config) return fail("invalid_url_or_auth", 400);
  const changed = config && (config.authType !== before.authType || config.baseUrl !== before.baseUrl ||
    Object.entries(config.authMeta).some(([key, value]) => before.authMeta[key] !== value));
  const replacement = sealCredentials(config?.authType ?? before.authType, credentials);
  if (!replacement && (changed || credentials?.secret || credentials?.username || (!before.credentialsSealed && Object.keys(fields).length))) {
    return fail("auth_required", 400);
  }
  try {
    const row = await db.transaction(async tx => {
      const current = await lockCustomApi(tx, actor, id);
      if (!current || current.updatedAt.getTime() !== before.updatedAt.getTime()) return null;
      return updateCustomApi(tx, current, {
        ...config, enabled, ...(isPersonal ? {} : { allowExternalChannels }),
        ...(replacement && { credentialsSealed: replacement, ...(current.setupTokenHash && !current.setupTokenConsumedAt && { setupTokenConsumedAt: new Date() }) }),
      });
    });
    if (!row) return fail("conflict", 409);
    if (!before.credentialsSealed && replacement) connected(actor, row.authType, isPersonal ? "personal" : "team");
    if (row.allowExternalChannels !== before.allowExternalChannels) {
      captureProductEvent("waka_connection_scope_changed", { orgId: organizationId, userId: actor.userId, source: actor.source }, {
        kind: "custom_api", scope: "team", external_access: row.allowExternalChannels,
      });
    }
    return { api: row };
  } catch (error) {
    if (hasDatabaseError(error, "23505")) return fail("name_taken", 409);
    throw error;
  }
}
