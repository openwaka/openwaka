import { asRecord, asString, type ConnectionExpect, type SaasConnectionRequest, type ServiceDetail, type TeamCallOptions } from "@waka/connector-client";
import { db, tables } from "@waka/db";
import { and, eq, lte } from "drizzle-orm";

import { isBankAccountsEnabled } from "../feature-flags";
import { PLAID_ACTIONS, runPlaidAction } from "./actions";
import { invalidResponse, PlaidError, plaidConfigFromEnv, plaidRequest, type PlaidConfig } from "./client";
import { PLAID_SERVICE } from "./service";
import { forgetItem, readItem, saveItem } from "./tokens";

/*
 * Plaid is not in the app catalog, so Waka talks to it directly. It looks like one more catalog service to everything
 * else: the two wrappers below answer for `plaid` and pass every other call on. Accounts, sharing, tool permissions,
 * sign-in links and disconnecting are therefore the ones every connected app has.
 *
 * A connection row holds the Plaid Item ID as connectedAccountId, the link token as connectionRequestId and
 * `plaid-<environment>` as providerConfigId. The access token is only in tokens.ts.
 */
const CONFIG_PREFIX = "plaid-";
/** The most Plaid offers. It cannot be raised for a bank that is already connected. */
const HISTORY_DAYS = 730;
const REMOVAL_RETRY_MS = 60 * 60 * 1000;

const configId = ({ environment }: PlaidConfig) => CONFIG_PREFIX + environment;
const isPlaidConfig = (id: string | undefined) => Boolean(id?.startsWith(CONFIG_PREFIX));

/** Whether this team can connect and read bank accounts. While it is off, connected ones stay listed and can be disconnected. */
export async function plaidOffered(organizationId: string | null | undefined): Promise<boolean> {
  return Boolean(organizationId && plaidConfigFromEnv()) && isBankAccountsEnabled(organizationId!);
}

/** The description carries the privacy notice too, because the native app shows it and nothing else before the sign-in. */
export function plaidService(offered: boolean, locale: TeamCallOptions["locale"] = "en"): ServiceDetail {
  return {
    service: PLAID_SERVICE, displayName: "Plaid", iconUrl: null, homepageUrl: "https://plaid.com",
    description: locale === "zh" ? "读取美国银行账户的余额和交易记录。只读，不能转账。你问到的银行数据会发送给 AI 模型提供商。" : "Read the balances and transactions of US bank accounts. Read-only: it cannot move money. Bank data you ask about goes to the AI model provider.",
    searchAliases: ["bank", "bank account", "balance", "transactions", "银行", "余额", "流水", "banco", "saldo", "extrato", "Bankkonto", "Kontostand"],
    categories: [{ id: "finance", displayName: locale === "zh" ? "金融" : "Finance" }],
    // Without a way to sign in, the service page shows existing accounts only.
    authTypes: offered ? ["oauth2"] : [],
    apiKeyConfig: null, customCredentialConfig: null,
    oauthClientConfig: offered ? { service: PLAID_SERVICE, clientConfigPolicy: "built_in", configured: true, nextConnectSource: "default" } : null,
  };
}

/** Calls the wrapped client for everything the overrides do not answer. */
function wrap<T extends object>(base: T, overrides: object): T {
  return new Proxy(base, {
    get(target, key) {
      if (Object.hasOwn(overrides, key)) return Reflect.get(overrides, key);
      const value: unknown = Reflect.get(target, key);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

type CatalogClient = {
  getService(service: string, options?: TeamCallOptions): Promise<ServiceDetail>;
  listActions?(service: string, options?: TeamCallOptions): Promise<unknown>;
  mcp?(method: string, params?: unknown, options?: TeamCallOptions): Promise<unknown>;
};

const ABOUT_BANKS = /plaid|\bbank|\bchecking\b|\bsavings account|银行|\bbanc[oá]|\bkonto|girokonto/i;
const MAYBE_BANKS = /\btransactions?\b|\bbalances?\b|\bcash\b|余额|流水|交易|\bsaldos?\b|\bextratos?\b|transaç|kontostand|umsätze/i;

/** The app catalog with Plaid in it, for teams that have it. Without Plaid variables it is the catalog itself. */
export function withPlaidCatalog<T extends CatalogClient>(base: T, organizationId?: string | null): T {
  if (!plaidConfigFromEnv()) return base;
  return wrap(base, {
    getService: async (service: string, options?: TeamCallOptions) => service === PLAID_SERVICE
      ? plaidService(await plaidOffered(organizationId), options?.locale) : base.getService(service, options),
    listActions: async (service: string, options?: TeamCallOptions) => service === PLAID_SERVICE
      ? PLAID_ACTIONS.map(({ actionId, ...action }) => ({ id: actionId, ...action })) : base.listActions!(service, options),
    async mcp(method: string, params?: unknown, options?: TeamCallOptions) {
      const call = asRecord(params), args = asRecord(call?.arguments);
      const result = (value: unknown) => ({ structuredContent: value });
      if (call?.name === "connector_get_action" && String(args?.actionId).startsWith(`${PLAID_SERVICE}.`)) {
        const action = await plaidOffered(organizationId) && PLAID_ACTIONS.find(({ actionId }) => actionId === args!.actionId);
        if (!action) throw new PlaidError(404, "not_found", "Unknown action.");
        return result({ action });
      }
      if (call?.name !== "connector_search_actions" && call?.name !== "connector_list_actions") return base.mcp!(method, params, options);
      if (args?.service === PLAID_SERVICE) return result({ actions: await plaidOffered(organizationId) ? PLAID_ACTIONS : [] });
      const found = await base.mcp!(method, params, options);
      const query = String(args?.q ?? ""), about = ABOUT_BANKS.test(query);
      if (args?.service || !(about || MAYBE_BANKS.test(query)) || !await plaidOffered(organizationId)) return found;
      const payload = asRecord(asRecord(found)?.structuredContent) ?? asRecord(found);
      if (!Array.isArray(payload?.actions)) return found;
      return result({ ...payload, actions: about ? [...PLAID_ACTIONS, ...payload.actions] : [...payload.actions, ...PLAID_ACTIONS] });
    },
  });
}

type LinkInput = { providerConfigId: string; userId: string; returnUri: string; connectedAccountId?: string };
type AccountRef = { userId: string; providerConfigId: string; connectedAccountId: string };
type ProjectClient = {
  projectId: string;
  listProviderConfigs?(...args: never[]): Promise<object[]>;
  ensureProviderConfig?(input: never, ...rest: never[]): Promise<{ id: string }>;
  link?(input: never, ...rest: never[]): Promise<SaasConnectionRequest>;
  getConnectionRequest?(id: string, expected: ConnectionExpect, ...rest: never[]): Promise<SaasConnectionRequest>;
  execute?(input: never, ...rest: never[]): Promise<unknown>;
  disconnect(input: AccountRef, ...rest: never[]): Promise<void>;
};

/** Plaid reports no price for a call or a connected bank, so these lines are what an invoice can be compared with. */
function logBilled(organizationId: string | null | undefined, call: "balance" | "item_connected" | "item_removed", requestId: string | null) {
  console.info(JSON.stringify({ event: "waka.billing.plaid_unreconciled", orgId: organizationId ?? null, call, requestId }));
}

/** Connects, reads and removes bank accounts for connections made through Plaid, and passes every other call on. */
export function withPlaidProject<T extends ProjectClient>(base: T, organizationId?: string | null): T {
  const required = () => {
    const config = plaidConfigFromEnv();
    if (!config) throw new PlaidError(503, "provider_not_configured", "Plaid is not configured.");
    return config;
  };
  // Asserted once here: each branch only forwards the arguments it was given.
  const next = base as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
  return wrap(base, {
    async listProviderConfigs(...args: unknown[]) {
      const rows = await next.listProviderConfigs!(...args) as object[];
      // Both, so an account from the other environment can be reconnected in this one.
      return plaidConfigFromEnv() ? [...rows, ...["sandbox", "production"].map((environment) => (
        { id: CONFIG_PREFIX + environment, service: PLAID_SERVICE, authType: "oauth2", slug: `waka-${CONFIG_PREFIX}${environment}`, oauthSource: "system" }))] : rows;
    },
    ensureProviderConfig: async (input: { service: string }, ...rest: unknown[]) => input.service === PLAID_SERVICE
      ? { id: configId(required()) } : next.ensureProviderConfig!(input, ...rest),
    link: async (input: LinkInput, ...rest: unknown[]) => isPlaidConfig(input.providerConfigId)
      ? startLink(required(), base.projectId, input) : next.link!(input, ...rest),
    getConnectionRequest: async (id: string, expected: ConnectionExpect, ...rest: unknown[]) => isPlaidConfig(expected.providerConfigId)
      ? readLink(required(), id, expected, organizationId) : next.getConnectionRequest!(id, expected, ...rest),
    async execute(input: AccountRef & { actionId: string; input: unknown }, options?: { signal?: AbortSignal }) {
      if (!isPlaidConfig(input.providerConfigId)) return next.execute!(input, options);
      const config = required();
      const item = input.providerConfigId === configId(config) ? await readItem(config, input.connectedAccountId) : null;
      if (item?.userId !== input.userId) throw new PlaidError(404, "connected_account_not_found", "The bank is not connected.");
      return runPlaidAction(config, item.accessToken, input.actionId, input.input, options?.signal, (requestId) => logBilled(organizationId, "balance", requestId));
    },
    disconnect: async (input: AccountRef, ...rest: unknown[]) => isPlaidConfig(input.providerConfigId)
      ? removeItem(required(), input, organizationId) : next.disconnect!(input, ...rest),
  });
}

async function startLink(config: PlaidConfig, projectId: string, input: LinkInput): Promise<SaasConnectionRequest> {
  const start = (fields: Record<string, unknown>) => plaidRequest(config, "/link/token/create", {
    client_name: "Setall", language: "en", country_codes: ["US"], user: { client_user_id: input.userId },
    hosted_link: { completion_redirect_uri: input.returnUri }, ...fields,
  });
  // Signing in again keeps the Item, so its history, account IDs and monthly charge continue.
  const item = input.connectedAccountId ? await readItem(config, input.connectedAccountId) : null;
  let body: Record<string, unknown> | null = null;
  if (item) {
    try {
      body = await start({ access_token: item.accessToken });
    } catch (error) {
      if (!(error instanceof PlaidError) || error.errorCode !== "connected_account_not_found") throw error;
      // Removed at Plaid or by the bank: connect it as new. Without its token, readLink expects a new Item.
      await forgetItem(config, input.connectedAccountId!);
    }
  }
  body ??= await start({ products: ["transactions"], transactions: { days_requested: HISTORY_DAYS } });
  const id = asString(body.link_token), url = asString(body.hosted_link_url);
  if (!id || !url || !isPlaidPage(url)) throw invalidResponse();
  return {
    id, status: "initiated", projectId, providerConfigId: configId(config), externalUserId: input.userId,
    authorizationUrl: url, connectedAccountId: null, accountLabel: null,
  };
}

function isPlaidPage(value: string) {
  const url = URL.parse(value);
  return url?.protocol === "https:" && url.hostname.endsWith(".plaid.com");
}

/** What became of a sign-in. The first call after a new bank was connected exchanges its one-time token and keeps the result. */
async function readLink(config: PlaidConfig, id: string, expected: ConnectionExpect, organizationId?: string | null): Promise<SaasConnectionRequest> {
  const userId = expected.userId ?? "";
  const answer = (status: SaasConnectionRequest["status"], connectedAccountId: string | null = null): SaasConnectionRequest => ({
    id, status, projectId: expected.projectId ?? "", providerConfigId: expected.providerConfigId ?? "", externalUserId: userId,
    authorizationUrl: "", connectedAccountId, accountLabel: null,
  });
  if (expected.providerConfigId !== configId(config)) return answer("expired");
  const body = await plaidRequest(config, "/link/token/get", { link_token: id });
  const sessions = Array.isArray(body.link_sessions) ? body.link_sessions.map(asRecord).filter((item) => item !== null) : [];
  // Someone who closed the bank's page can open the same link again until it expires.
  const waiting = sessions.length === 0 ? Date.parse(asString(body.expiration) ?? "") > Date.now()
    : sessions.some((session) => !session.finished_at || !session.exit);
  const current = await db.query.connection.findFirst({ where: { provider: PLAID_SERVICE, connectionRequestId: id }, columns: { connectedAccountId: true } });
  const item = current?.connectedAccountId ? await readItem(config, current.connectedAccountId) : null;
  if (item && sessions.some((session) => session.finished_at)) {
    const state = asRecord((await plaidRequest(config, "/item/get", { access_token: item.accessToken })).item);
    if (state && !state.error) return answer("connected", current!.connectedAccountId);
  }
  const added = item ? undefined : sessions.flatMap((session) => {
    const results = asRecord(session.results)?.item_add_results;
    return Array.isArray(results) ? results.flatMap((result) => asString(asRecord(result)?.public_token) ?? []) : [];
  })[0];
  if (added) {
    const exchanged = await plaidRequest(config, "/item/public_token/exchange", { public_token: added });
    const accessToken = asString(exchanged.access_token), itemId = asString(exchanged.item_id);
    if (!accessToken || !itemId) throw invalidResponse();
    await saveItem(config, itemId, { accessToken, userId });
    logBilled(organizationId, "item_connected", asString(exchanged.request_id));
    return answer("connected", itemId);
  }
  return answer(waiting ? "initiated" : sessions.length ? "failed" : "expired");
}

/** Ends access to the bank and the monthly charge. Repeating it is safe. */
async function removeItem(config: PlaidConfig, { providerConfigId, connectedAccountId }: AccountRef, organizationId?: string | null) {
  // The other environment's keys are needed for this one. Its queued removal waits for them.
  if (providerConfigId !== configId(config)) throw new PlaidError(503, "provider_not_configured", "Plaid is not configured for this account.");
  // A sign-in that was replaced by a newer one of the same bank must not take the bank away from it.
  if (await db.query.connection.findFirst({ where: { provider: PLAID_SERVICE, connectedAccountId }, columns: { id: true } })) return;
  const item = await readItem(config, connectedAccountId);
  if (item) {
    try {
      const { request_id } = await plaidRequest(config, "/item/remove", { access_token: item.accessToken });
      logBilled(organizationId, "item_removed", asString(request_id));
    } catch (error) {
      if (!(error instanceof PlaidError) || error.errorCode !== "connected_account_not_found") throw error;
    }
    await forgetItem(config, connectedAccountId);
  }
  const { connectorRevocation } = tables;
  await db.delete(connectorRevocation).where(and(eq(connectorRevocation.providerConfigId, providerConfigId), eq(connectorRevocation.connectedAccountId, connectedAccountId)));
}

/**
 * Remove banks whose connection is gone. The database queues every deleted connection, so this also covers members who
 * left, deleted accounts and teams, and a disconnect that Plaid did not answer.
 */
export async function retryPlaidRemovals(now = new Date()): Promise<number> {
  const config = plaidConfigFromEnv();
  if (!config) return 0;
  const { connectorRevocation: queue } = tables;
  const due = await db.select().from(queue).where(and(eq(queue.providerConfigId, configId(config)), lte(queue.nextAttemptAt, now))).limit(20);
  for (const row of due) {
    try {
      // A sign-in that never finished has no access to remove.
      if (row.connectedAccountId) await removeItem(config, { ...row, connectedAccountId: row.connectedAccountId });
      await db.delete(queue).where(eq(queue.id, row.id));
    } catch {
      console.warn("Bank connection could not be removed at Plaid yet");
      await db.update(queue).set({ nextAttemptAt: new Date(now.getTime() + REMOVAL_RETRY_MS) }).where(eq(queue.id, row.id));
    }
  }
  return due.length;
}
