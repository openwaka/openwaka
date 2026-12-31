import { poolSlots } from "./pool-slots";
import * as tables from "./schema";
import { transaction, db, hasDatabaseError, requireRow } from "./client";
import { and, eq, sql } from "drizzle-orm";
import { openChannelSecret, sealChannelSecret } from "./channel-secret";
import { stopServiceDocData } from "./doc-data-store";
import { deleteToolPolicies } from "./service-tool-policy";

/**
 * Custom remote team MCP servers, stored in mcp_server. The agent reads enabled servers each turn (listEnabledMcpServers),
 * and the page manages them through apps/web/lib/api/mcp-servers.ts. Every read and write is scoped by organizationId; ids from another team are treated as nonexistent.
 */

const MCP_SERVER_NAME_MAX = 40;

/** Trim surrounding whitespace, collapse runs, require 1–40 characters and no control characters. Returns null if invalid. */
export function normalizeMcpServerName(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const name = value.trim().replace(/\s+/g, " ");
  if (!name || Array.from(name).length > MCP_SERVER_NAME_MAX) return null;
  if (/[\u0000-\u001f\u007f]/.test(name)) return null;
  return name;
}

/** Encrypt all headers as one ciphertext; store null when there are no headers. */
export function sealMcpHeaders(headers: Readonly<Record<string, string>>, env: NodeJS.ProcessEnv = process.env): string | null {
  return Object.keys(headers).length > 0 ? sealChannelSecret(JSON.stringify(headers), env) : null;
}

/** Decrypt headers. Throws if the ciphertext is corrupt or the key is wrong (the caller treats the server as unreachable). */
export function openMcpHeaders(ciphertext: string | null, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  if (!ciphertext) return {};
  const parsed: unknown = JSON.parse(openChannelSecret(ciphertext, env));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("mcp_headers_invalid");
  const out: Record<string, string> = {};
  for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (typeof value !== "string") throw new Error("mcp_headers_invalid");
    out[name] = value;
  }
  return out;
}

/** Encrypt the OAuth grant (shape defined in @waka/connector-client mcp-oauth.ts; stored opaquely here). */
export function sealMcpOAuth(state: object, env: NodeJS.ProcessEnv = process.env): string {
  return sealChannelSecret(JSON.stringify(state), env);
}

/** Decrypt the OAuth grant to plain JSON; the caller validates its shape. Throws if the ciphertext is corrupt or the key is wrong. */
export function openMcpOAuth(ciphertext: string, env: NodeJS.ProcessEnv = process.env): Record<string, unknown> {
  const parsed: unknown = JSON.parse(openChannelSecret(ciphertext, env));
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("mcp_oauth_invalid");
  return parsed as Record<string, unknown>;
}

const listSelect = {
  id: true,
  name: true,
  url: true,
  enabled: true,
  allowExternalChannels: true,
  ownerMemberId: true,
  headersCiphertext: true,
  oauthCiphertext: true,
  createdAt: true,
  updatedAt: true,
} as const;
const withCreator = { createdBy: { columns: { id: true, name: true, email: true, image: true } } } as const;

export type McpServerRecord = Awaited<ReturnType<typeof listMcpServers>>[number];

/**
 * Standalone MCP servers visible to a viewer (team servers plus the viewer's own personal servers).
 * Without `viewerMemberId`, returns team servers only so callers never expose another member's private servers.
 */
export async function listMcpServers(organizationId: string, options?: { viewerMemberId?: string }) {
  return db.query.mcpServer.findMany({
    where: options?.viewerMemberId
      ? { organizationId, pluginInstallationId: { isNull: true }, OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: options.viewerMemberId }] }
      : { organizationId, pluginInstallationId: { isNull: true }, ownerMemberId: { isNull: true } },
    columns: listSelect,
    with: withCreator,
    orderBy: { createdAt: "asc", id: "asc" },
  });
}

export async function readMcpServer(
  organizationId: string,
  id: string,
  options?: { viewerMemberId?: string },
): Promise<McpServerRecord | null> {
  return db.query.mcpServer.findFirst({
    where: options?.viewerMemberId
      ? { organizationId, id, pluginInstallationId: { isNull: true }, OR: [{ ownerMemberId: { isNull: true } }, { ownerMemberId: options.viewerMemberId }] }
      : { organizationId, id, pluginInstallationId: { isNull: true } },
    columns: listSelect,
    with: withCreator,
  }).then((row) => row ?? null);
}

export type EnabledMcpServer = {
  id: string;
  name: string;
  url: string;
  allowExternalChannels: boolean;
  ownerMemberId: string | null;
  pluginInstallationId: string | null;
  pluginServerName: string | null;
  headersCiphertext: string | null;
  oauthCiphertext?: string | null;
};

/**
 * Read by the agent each turn: enabled servers visible in this turn, sorted by name for stable model ordering.
 * Defaults to team servers only; pass `ownerMemberId` only in verified 1:1 direct contexts where member custom tools are enabled.
 */
export async function listEnabledMcpServers(
  organizationId: string,
  options?: { externalOnly?: boolean; ownerMemberId?: string },
): Promise<EnabledMcpServer[]> {
  const where = options?.externalOnly
    ? { organizationId, enabled: true, ownerMemberId: { isNull: true as const }, allowExternalChannels: true }
    : options?.ownerMemberId
      ? { organizationId, enabled: true, OR: [{ ownerMemberId: { isNull: true as const } }, { ownerMemberId: options.ownerMemberId }] }
      : { organizationId, enabled: true, ownerMemberId: { isNull: true as const } };
  return db.query.mcpServer.findMany({
    where,
    columns: { id: true, name: true, url: true, allowExternalChannels: true, ownerMemberId: true, pluginInstallationId: true,
      pluginServerName: true, headersCiphertext: true, oauthCiphertext: true },
    orderBy: { name: "asc", id: "asc" },
  });
}

export type McpServerWriteResult = { ok: true; id: string } | { ok: false; error: "name_taken" | "not_found" | "forbidden_role" };

/** Caller validates the name and URL and encrypts headers first. Duplicate names within the same scope return name_taken, enforced by partial unique indexes without check-then-write. */
export async function createMcpServer(input: {
  organizationId: string;
  createdByUserId: string;
  ownerMemberId?: string | null;
  name: string;
  url: string;
  allowExternalChannels?: boolean;
  headersCiphertext: string | null;
  oauthCiphertext?: string | null;
}): Promise<McpServerWriteResult> {
  const values = input.ownerMemberId
    ? { ...input, ownerMemberId: input.ownerMemberId, allowExternalChannels: false }
    : input;
  try {
    const row = await db.insert(tables.mcpServer).values(values).returning({ id: tables.mcpServer.id }).then(([row]) => requireRow(row));
    return { ok: true, id: row.id };
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "name_taken" };
    throw error;
  }
}

/** Retention decisions must see credentials committed by any editor ahead of this one. */
export async function updateMcpServer(
  organizationId: string,
  id: string,
  patch: {
    name?: string;
    url?: string;
    enabled?: boolean;
    allowExternalChannels?: boolean;
    headersCiphertext?: string | null;
    oauthCiphertext?: string | null;
  },
  access?: { memberId: string; isAdmin: boolean },
): Promise<McpServerWriteResult | { ok: false; error: "auth_required" | "secret_unavailable" }> {
  try {
    return await transaction(async tx => {
      const [current] = await tx.execute<{ url: string; headersCiphertext: string | null; oauthCiphertext: string | null; ownerMemberId: string | null }>(sql`
        SELECT url, "headersCiphertext", "oauthCiphertext", "ownerMemberId" FROM mcp_server
        WHERE id = ${id} AND "organizationId" = ${organizationId} AND "pluginInstallationId" IS NULL FOR UPDATE`, "objects");
      if (!current) return { ok: false, error: "not_found" } as const;
      if (access) {
        if (current.ownerMemberId !== null) {
          if (current.ownerMemberId !== access.memberId) return { ok: false, error: "not_found" } as const;
        } else if (!access.isAdmin) {
          return { ok: false, error: "forbidden_role" } as const;
        }
      }
      if (current.ownerMemberId !== null && patch.allowExternalChannels === true) {
        return { ok: false, error: "forbidden_role" } as const;
      }
      const newSignIn = patch.headersCiphertext !== undefined || patch.oauthCiphertext !== undefined;
      if (patch.url && patch.url !== current.url) {
        if (patch.headersCiphertext === undefined && current.headersCiphertext && new URL(current.url).origin !== new URL(patch.url).origin) {
          return { ok: false, error: "auth_required" } as const;
        }
        if (patch.oauthCiphertext === undefined && current.oauthCiphertext) {
          try { patch = { ...patch, oauthCiphertext: sealMcpOAuth({}) }; }
          catch { return { ok: false, error: "secret_unavailable" } as const; }
        }
      }
      await tx.update(tables.mcpServer).set(patch)
        .where(and(eq(tables.mcpServer.organizationId, organizationId), eq(tables.mcpServer.id, id)));
      const replaced = newSignIn || (!!patch.url && new URL(patch.url).origin !== new URL(current.url).origin);
      if (replaced || patch.enabled === false) await stopServiceDocData(tx, { mcpServerId: id }, replaced);
      return { ok: true, id } as const;
    });
  } catch (error) {
    if (isUniqueViolation(error)) return { ok: false, error: "name_taken" };
    throw error;
  }
}

/**
 * Read and rewrite a server's OAuth grant while holding its row lock (SELECT … FOR UPDATE), so two agent instances or an agent and
 * the page cannot refresh at the same time and spend a rotated refresh token twice. fn gets the decrypted grant (null when the server
 * does not use OAuth) and returns the value to hand back, plus next when the grant changed. Returns null when the server no longer
 * exists in this team. Keep fn short: it runs inside the transaction, including the token request.
 */
export async function withMcpOAuthLock<T>(
  organizationId: string,
  id: string,
  fn: (state: Record<string, unknown> | null, server: { url: string; pluginInstallationId: string | null; pluginServerName: string | null; enabled: boolean; allowExternalChannels: boolean; ownerMemberId: string | null }) => Promise<{ value: T; next?: object; tokenRefresh?: true }>,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ value: T } | null> {
  // fn makes outbound OAuth requests while this transaction holds a pool connection; cap how many do so at once.
  const held = await mcpOAuthSlots(() => transaction(
    async (tx) => {
      const rows = await tx.execute<{ url: string; pluginInstallationId: string | null; pluginServerName: string | null; enabled: boolean; allowExternalChannels: boolean; ownerMemberId: string | null; oauthCiphertext: string | null }>(sql`
        SELECT url, "pluginInstallationId", "pluginServerName", enabled, "allowExternalChannels", "ownerMemberId", "oauthCiphertext" FROM "mcp_server" WHERE "id" = ${id} AND "organizationId" = ${organizationId} FOR UPDATE`, "objects");
      if (rows.length === 0) return null;
      const current = rows[0]!.oauthCiphertext;
      const state = current ? openMcpOAuth(current, env) : null, signedInBy = state?.signedInBy;
      const { value, next, tokenRefresh } = await fn(state, rows[0]!);
      if (next !== undefined) {
        const changedOwner = (next as { signedInBy?: unknown }).signedInBy !== signedInBy;
        // A plugin uses updatedAt as its settings version. Renewing tokens alone preserves the team's tool review.
        const keepVersion = rows[0]!.pluginInstallationId && tokenRefresh && !changedOwner;
        await tx
          .update(tables.mcpServer)
          .set({
            oauthCiphertext: sealMcpOAuth(next, env),
            ...(keepVersion ? { updatedAt: sql`${tables.mcpServer.updatedAt}` } : {}),
          })
          .where(and(eq(tables.mcpServer.id, id), eq(tables.mcpServer.organizationId, organizationId)))
          .returning()
          .then(([row]) => requireRow(row));
        // Someone else signed in, as with a connected account.
        if (changedOwner) await stopServiceDocData(tx, { mcpServerId: id }, true);
      }
      return { value };
    },
    { timeout: 30_000, maxWait: 10_000 },
  ));
  if (!held) throw new Error("Too many OAuth requests are in progress. Try again shortly.");
  return held.value;
}

const mcpOAuthSlots = poolSlots(2, 10_000);

/** Delete an MCP server after verifying team-admin or personal-owner access inside the row lock. */
export async function deleteMcpServerForActor(
  organizationId: string,
  id: string,
  access: { memberId: string; isAdmin: boolean },
): Promise<{ status: "deleted"; scope: "team" | "personal" } | { status: "not_found" | "forbidden_role" }> {
  return db.transaction(async (tx) => {
    const [current] = await tx.execute<{ ownerMemberId: string | null }>(sql`
      SELECT "ownerMemberId" FROM "mcp_server" WHERE "id" = ${id} AND "organizationId" = ${organizationId} AND "pluginInstallationId" IS NULL FOR UPDATE`, "objects");
    if (!current) return { status: "not_found" } as const;
    if (current.ownerMemberId !== null) {
      if (current.ownerMemberId !== access.memberId) return { status: "not_found" } as const;
    } else if (!access.isAdmin) {
      return { status: "forbidden_role" } as const;
    }
    await tx.delete(tables.mcpServer).where(and(eq(tables.mcpServer.organizationId, organizationId), eq(tables.mcpServer.id, id)));
    await deleteToolPolicies({ organizationId, source: "mcp", targetIds: [id] }, tx);
    return { status: "deleted", scope: current.ownerMemberId ? "personal" : "team" } as const;
  });
}

function isUniqueViolation(error: unknown): boolean {
  return hasDatabaseError(error, "23505");
}
