import { OomolConnectorError, OomolProjectClient, OomolTeamClient, oomolProjectConfigFromEnv, oomolTeamConfigFromEnv } from "@waka/connector-client";
import { McpClientError, McpSession, mcpAllowPrivateNetwork } from "@waka/connector-client/mcp";
import { freshMcpAccessToken, McpOAuthError } from "@waka/connector-client/mcp-oauth";
import {
  connectionAccountStatus, customApiOverrides, db, DocDataFailure, claimDocData, docDataSources, docDataView, eraseDocData, markConnectionExpired, openMcpHeaders, ownApis, readConnectionToolPolicy, selectDocRows, settleDocData, siteDataView,
  type DocDataError, type DocDataRecord, type DocDataSource, type DocDataView, type SiteDataView,
} from "@waka/db";

import { connectorInput, connectorInputProblem } from "../../agent/lib/connector-preflight";
import { sendApiRequest } from "../../agent/lib/custom-api-request";
import { captureProductEvent } from "../analytics/product-server";
import { defaultApiMode } from "../custom-api";
import { isMcpRead } from "../mcp-tool-policy";
import { lockMcpOAuth, mcpReady } from "../mcp-oauth-lock";
import { activeMcpService } from "./plugin-service-access";
import { notifyConnectorExpired } from "../notification-emails";
import { PLAID_SERVICE } from "../plaid/service";

/**
 * Reads the sources of a live Doc. The same checks run when a source is approved and before every refresh: the approving
 * member is still on the team, the account is the team's or their own, and the call can only read.
 */
const READ_TIMEOUT_MS = 20_000;
/** Longer than a read can take, so a claim outlives the request holding it. */
const CLAIM_MS = 60_000;
const MINUTE_MS = 60_000;
/** Before field selection. Large results are normal, but they are never stored. */
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;

type Target = Pick<DocDataSource, "memberId" | "connectionId" | "customApiId" | "mcpServerId" | "operation">;

/** AIsa bills every call, whichever way it is connected. Viewers must not be able to spend. */
function isPaidDataUrl(url: string, env: NodeJS.ProcessEnv) {
  const host = URL.parse(url)?.hostname.toLowerCase();
  return !host || host === "aisa.one" || host.endsWith(".aisa.one") || host === URL.parse(env.AISA_MCP_URL?.trim() ?? "")?.hostname.toLowerCase();
}

/**
 * The account a source may read now, or null when reading must stop. Plugin services also require the live installation on every view. Deleted
 * accounts and members never get here: their sources are deleted with them.
 */
export async function docDataAccess(organizationId: string, source: Target, env: NodeJS.ProcessEnv = process.env) {
  const { memberId, connectionId, customApiId, mcpServerId, operation } = source;
  if (!await db.query.member.findFirst({ where: { id: memberId, organizationId }, columns: { id: true } })) return null;
  if (connectionId) {
    const account = await db.query.connection.findFirst({ where: { id: connectionId, organizationId, accountLabel: { isNotNull: true } } });
    if (!account || (account.ownerMemberId !== null && account.ownerMemberId !== memberId) || /^aisa(?:$|[_-])/.test(account.provider)
      // Bank data stays with whoever asks for it in chat, and a balance costs money.
      || account.provider === PLAID_SERVICE) return null;
    const mode = await readConnectionToolPolicy(connectionId, operation);
    return mode === "off" || mode === "ask" ? null : { kind: "connector" as const, account };
  }
  if (customApiId) {
    const api = await db.query.customApi.findFirst({ where: { ...ownApis, id: customApiId, organizationId, ownerMemberId: { isNull: true }, enabled: true, credentialsSealed: { isNotNull: true } } });
    if (!api?.allowedMethods.includes("GET") || isPaidDataUrl(api.baseUrl, env)) return null;
    return ((await customApiOverrides(api.id)).GET ?? defaultApiMode("GET")) === "auto" ? { kind: "custom_api" as const, api } : null;
  }
  if (!mcpServerId) return null;
  const policy = await db.query.serviceToolPolicy.findFirst({
    where: { organizationId, source: "mcp", targetId: mcpServerId, actionId: operation }, columns: { mode: true },
  });
  if (policy && policy.mode !== "auto") return null;
  const server = await db.query.mcpServer.findFirst({ where: { id: mcpServerId, organizationId, ownerMemberId: { isNull: true }, enabled: true } });
  if (server?.pluginInstallationId && !policy) return null;
  return server && !isPaidDataUrl(server.url, env) && await activeMcpService(organizationId, server) ? { kind: "mcp" as const, server } : null;
}
export type DocDataAccess = NonNullable<Awaited<ReturnType<typeof docDataAccess>>>;

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === "object" && !Array.isArray(value);
function parsed(value: unknown) {
  if (typeof value !== "string") return value;
  try { return JSON.parse(value) as unknown; } catch { throw new DocDataFailure("shape"); }
}

async function readConnector({ account }: Extract<DocDataAccess, { kind: "connector" }>, source: DocDataSource, signal: AbortSignal, env: NodeJS.ProcessEnv) {
  const team = oomolTeamConfigFromEnv(env), project = oomolProjectConfigFromEnv(env);
  if (!team || !project) throw new DocDataFailure("unavailable");
  if (connectionAccountStatus(account, new Date()) !== "active") throw new DocDataFailure("sign_in");
  const response = await new OomolTeamClient(team).mcp("tools/call", { name: "connector_get_action", arguments: { actionId: source.operation } }, { signal });
  const payload = isRecord(response) && isRecord(response.structuredContent) ? response.structuredContent : response;
  const action = isRecord(payload) ? payload.action : undefined;
  // Only the catalog's own "read" counts. A missing or unknown type is not a read. Tool permissions are kept under the
  // official ID, so another name for the same action would read past them.
  const officialId = isRecord(action) ? (action.actionId ?? action.id) : undefined;
  if (!isRecord(action) || typeof officialId !== "string" || !officialId || officialId !== source.operation || action.service !== account.provider || action.operationType !== "read") {
    throw new DocDataFailure("not_allowed");
  }
  const input = connectorInput(action, source.input);
  if (connectorInputProblem(action, input)) throw new DocDataFailure("rejected");
  const connectedAccountId = account.connectedAccountId!;
  try {
    return await new OomolProjectClient(project).execute({
      actionId: source.operation, userId: account.remoteUserId, connectedAccountId, providerConfigId: account.providerConfigId!, input,
    }, { signal, maxBytes: MAX_RESPONSE_BYTES });
  } catch (error) {
    if (error instanceof OomolConnectorError && ["credential_expired", "connected_account_not_found"].includes(error.errorCode)
      && await markConnectionExpired({ id: account.id, connectedAccountId })) await notifyConnectorExpired(account.id);
    throw error;
  }
}

async function readMcp({ server }: Extract<DocDataAccess, { kind: "mcp" }>, source: DocDataSource, signal: AbortSignal) {
  if (!mcpReady(server)) throw new DocDataFailure("sign_in");
  const { id, organizationId, url } = server;
  const options = { allowPrivateNetwork: mcpAllowPrivateNetwork(), signal, timeoutMs: READ_TIMEOUT_MS };
  const headers = server.oauthCiphertext
    ? { Authorization: "Bearer " + await freshMcpAccessToken({ options, lock: refresh => lockMcpOAuth(organizationId, id, refresh, "agent", { url }) }) }
    : openMcpHeaders(server.headersCiphertext);
  const session = await McpSession.open({ url, headers }, options);
  try {
    const tool = (await session.listTools({ signal })).find(item => item.name === source.operation);
    if (!tool || !isMcpRead(tool.annotations)) throw new DocDataFailure("not_allowed");
    if (server.pluginInstallationId) {
      const current = await docDataAccess(organizationId, source);
      if (current?.kind !== "mcp" || current.server.headersCiphertext !== server.headersCiphertext || Boolean(current.server.oauthCiphertext) !== Boolean(server.oauthCiphertext)) throw new DocDataFailure("not_allowed");
    }
    const result = await session.callTool(source.operation, source.input, { signal });
    if (result.isError) throw new DocDataFailure("rejected");
    if (result.structuredContent) return result.structuredContent;
    const [text, ...others] = result.content.filter(item => item.type === "text");
    if (!text || others.length) throw new DocDataFailure("shape");
    return text.text;
  } finally {
    await session.close();
  }
}

function failure(error: unknown, signal: AbortSignal) {
  if (error instanceof DocDataFailure) return error;
  if (error instanceof OomolConnectorError) {
    const { errorCode, status } = error;
    // Credits mean the action is paid. The catalog does not say so in advance.
    if (errorCode === "insufficient_credit" || errorCode === "policy_denied") return new DocDataFailure("not_allowed");
    if (["credential_expired", "connected_account_not_found", "scope_missing"].includes(errorCode)) return new DocDataFailure("sign_in");
    if (errorCode === "timeout" || errorCode === "proxy_upstream_timeout") return new DocDataFailure("timeout");
    if (errorCode.endsWith("response_too_large")) return new DocDataFailure("too_large");
    return new DocDataFailure(status >= 400 && status < 500 && status !== 429 ? "rejected" : "unavailable");
  }
  if (error instanceof McpOAuthError) return new DocDataFailure("sign_in");
  if (error instanceof McpClientError) {
    return new DocDataFailure(error.code === "unauthorized" ? "sign_in" : error.code === "timeout" ? "timeout"
      : error.code === "response_too_large" ? "too_large" : error.code === "tool_error" ? "rejected" : "unavailable");
  }
  return new DocDataFailure(signal.aborted ? "timeout" : "unavailable");
}

/** One read through an account `docDataAccess` just returned. Fails with a safe category and never with upstream text. */
export async function readDocDataSource(access: DocDataAccess, source: DocDataSource, env: NodeJS.ProcessEnv = process.env, fetchImpl?: typeof fetch) {
  const signal = AbortSignal.timeout(READ_TIMEOUT_MS);
  try {
    let output: unknown;
    if (access.kind === "connector") output = await readConnector(access, source, signal, env);
    else if (access.kind === "mcp") output = await readMcp(access, source, signal);
    else {
      const { ok, status, body } = await sendApiRequest(access.api, "GET", { path: source.operation, query: source.input as Record<string, string> }, signal, fetchImpl);
      if (!ok) throw new DocDataFailure(status === 401 || status === 403 ? "sign_in" : status < 500 && status !== 429 ? "rejected" : "unavailable");
      output = body;
    }
    return selectDocRows(parsed(output), source.selection);
  } catch (error) {
    throw failure(error, signal);
  }
}

/** Wait half as long as the rows are old: five minutes at first, never more than a day. */
function retryAt({ fetchedAt, refreshMinutes }: DocDataRecord, now: number) {
  const age = fetchedAt ? now - fetchedAt.getTime() : refreshMinutes * MINUTE_MS;
  return new Date(now + Math.min(Math.max(age / 2, 5 * MINUTE_MS), 24 * 60 * MINUTE_MS));
}

type LoadOptions = { refresh: boolean; now?: () => number; read?: (access: DocDataAccess, source: DocDataSource) => Promise<{ data: string }> };

async function refreshRecords(organizationId: string, records: readonly DocDataRecord[], { refresh, now = Date.now, read = readDocDataSource }: LoadOptions) {
  return Promise.all(records.map(async (record): Promise<DocDataRecord> => {
    const access = await docDataAccess(organizationId, record);
    const stopped = { ...record, data: null, fetchedAt: null, lastError: "not_allowed" as const };
    if (!access) {
      if (record.data !== null || record.lastError !== "not_allowed") await eraseDocData(record);
      return stopped;
    }
    if (!refresh || record.nextAttemptAt.getTime() > now()) return record;
    const claim = new Date(now() + CLAIM_MS);
    if (!await claimDocData(record, claim)) return record;
    const report = (fields: { outcome: "success" } | { outcome: "failure"; reason: DocDataError }) => captureProductEvent("waka_doc_data_refreshed", { orgId: organizationId },
      { provider_class: access.kind === "connector" ? "catalog" : access.kind, ...fields });
    try {
      const { data } = await read(access, record);
      report({ outcome: "success" });
      const result = { data, fetchedAt: new Date(now()), nextAttemptAt: new Date(now() + record.refreshMinutes * MINUTE_MS), lastError: null };
      // Losing the claim means the source was stopped or changed during the read, so these rows must not be shown.
      return await settleDocData(record, claim, result) ? { ...record, ...result } : stopped;
    } catch (error) {
      const { code } = error instanceof DocDataFailure ? error : new DocDataFailure("unavailable");
      report({ outcome: "failure", reason: code });
      if (code === "not_allowed") {
        await eraseDocData(record);
        return stopped;
      }
      const result = { nextAttemptAt: retryAt(record, now()), lastError: code };
      return await settleDocData(record, claim, result) ? { ...record, ...result } : stopped;
    }
  }));
}

/**
 * The rows of the current version. Viewers never cause more reads than the schedule: one request claims a due refresh and
 * the others get the last rows. Reading that is no longer allowed erases the rows before anything is returned.
 */
export async function loadDocData(organizationId: string, records: readonly DocDataRecord[], options: LoadOptions) {
  const now = options.now ?? Date.now;
  const loaded = await refreshRecords(organizationId, records, options);
  const at = new Date(now());
  const sources: Record<string, DocDataView> = Object.fromEntries(loaded.map(record => [record.name, docDataView(record, at)]));
  const due = loaded.filter(record => record.lastError !== "not_allowed").map(record => record.nextAttemptAt.getTime());
  return { sources, nextRefreshAt: due.length ? new Date(Math.min(...due)).toISOString() : null };
}

/**
 * Live data for a Site with sign-in. Applies server-side client account filtering and reports disconnected or deleted
 * sources as `{ rows: [], updatedAt: null, stale: true, stopped: true }` without throwing.
 */
export async function loadSiteData(
  organizationId: string,
  records: readonly DocDataRecord[],
  viewer: { role: "team" | "client"; account?: string | null },
  requestedNames?: readonly string[],
  options: LoadOptions = { refresh: true },
) {
  const now = options.now ?? Date.now;
  const selected = requestedNames?.length ? records.filter(r => requestedNames.includes(r.name)) : records;
  const loaded = await refreshRecords(organizationId, selected, options);
  const at = new Date(now());
  const sources: Record<string, SiteDataView> = Object.fromEntries(loaded.map(record => [record.name, siteDataView(record, viewer, at)]));
  if (requestedNames?.length) {
    for (const name of requestedNames) {
      if (!(name in sources)) sources[name] = { rows: [], updatedAt: null, stale: true, stopped: true };
    }
  }
  const due = loaded.filter(record => record.lastError !== "not_allowed").map(record => record.nextAttemptAt.getTime());
  return { sources, nextRefreshAt: due.length ? new Date(Math.min(...due)).toISOString() : null };
}

type Published = { version: { id: string; createdAt: Date }; dataChange: "added" | "changed" | "removed" | null };

/** Counts a new version whose sources differ from the last one. Never delays or fails the publication. */
export async function captureDocDataChange({ version, dataChange }: Published, actor: { organizationId: string; userId: string | null }, surface: "chat" | "reader") {
  if (!dataChange) return;
  const accounts = await docDataSources(version.id).then(docDataAccounts).catch(() => null);
  if (accounts) captureProductEvent("waka_doc_data_changed", {
    userId: actor.userId, orgId: actor.organizationId, key: version.id, at: version.createdAt, ...(surface === "chat" && { source: "agent" as const }),
  }, { action: dataChange, source_count: accounts.length, personal: accounts.some(account => account.personal), surface });
}

const SAMPLE_ROWS = 3, SAMPLE_CHARS = 80;

/** The account behind each source as people know it. */
export async function docDataAccounts(records: readonly DocDataSource[]) {
  const ids = (key: "connectionId" | "customApiId" | "mcpServerId") => ({ id: { in: records.flatMap(record => record[key] ?? []) } });
  const [accounts, apis, servers] = await Promise.all([
    db.query.connection.findMany({ where: ids("connectionId"), columns: { id: true, provider: true, accountLabel: true, ownerMemberId: true } }),
    db.query.customApi.findMany({ where: ids("customApiId"), columns: { id: true, name: true } }),
    db.query.mcpServer.findMany({ where: ids("mcpServerId"), columns: { id: true, name: true } }),
  ]);
  return records.map(({ connectionId, customApiId, mcpServerId }) => {
    const account = accounts.find(row => row.id === connectionId);
    if (account) return { type: "connector" as const, service: account.provider, label: account.accountLabel ?? "", personal: account.ownerMemberId !== null };
    const [type, rows, id] = customApiId ? ["api" as const, apis, customApiId] : ["mcp" as const, servers, mcpServerId];
    return { type, label: rows.find(row => row.id === id)?.name ?? "", personal: false };
  });
}

/** What a person sees before allowing live data: the account, the call, the fields, and a few of the rows people would get. */
export async function describeDocData(records: readonly (DocDataSource & Partial<Pick<DocDataRecord, "data">>)[]) {
  const accounts = await docDataAccounts(records);
  return records.map(({ name, operation, input, selection: { fields }, refreshMinutes, data }, index) => {
    const account = accounts[index]!;
    const rows = data ? (JSON.parse(data) as Record<string, unknown>[]).slice(0, SAMPLE_ROWS) : [];
    return {
      name, operation, input, fields, refreshMinutes, personal: account.personal,
      account: "service" in account ? `${account.service} · ${account.label}` : account.label,
      rows: rows.map(row => fields.map(field => {
        const value = field.split(".").reduce<unknown>((current, part) => isRecord(current) ? current[part] : undefined, row);
        const text = Array.isArray(value) ? value.join(", ") : String(value ?? "");
        return text.length > SAMPLE_CHARS ? text.slice(0, SAMPLE_CHARS) + "…" : text;
      })),
    };
  });
}

type Found = { doc: { organizationId: string }; version: { id: string; number: number; sourceFormat: string }; currentVersion: number };

/** Live data of a Doc someone may read. Null for a page without sources. An earlier version keeps its page but never gets rows. */
export async function docLiveData({ doc, version, currentVersion }: Found, refresh: boolean) {
  const records = version.sourceFormat === "html" ? await docDataSources(version.id) : [];
  if (!records.length) return null;
  if (version.number === currentVersion) return loadDocData(doc.organizationId, records, { refresh });
  return { sources: Object.fromEntries(records.map(({ name }) => [name, { rows: [], updatedAt: null, stale: true }])), nextRefreshAt: null };
}
