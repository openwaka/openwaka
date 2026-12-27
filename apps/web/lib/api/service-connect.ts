import { toolPolicyStore } from "@waka/db";
import { z } from "zod";

import { AisaApiError, aisaApiConfigFromEnv, findOrgProfileId, orgProfileId, type AisaApiConfig } from "../../agent/lib/aisa-api";
import { aisaSignInResult, disconnectAisaAccount, parseAisaSession, requestAisaSignIn, SIGN_IN_FAILURE } from "../../agent/lib/aisa-sign-in";
import { captureProductEvent } from "../analytics/product-server";
import { captureConversion, conversionId } from "../analytics/server";
import { isUnifiedIntegrationsEnabled } from "../feature-flags";
import { platformOf, type ServiceSource } from "../integration-platforms";
import { json, requireOrgAdmin } from "./org-context";
import { serviceAccounts } from "./service-tools";

/**
 * Team admins connect and disconnect AIsa Social and AIsa Ads accounts on the Integrations page. AIsa does not send the
 * browser back, so the page opens the sign-in in a window and asks here how it went.
 */

type Params = { orgId: string; source: string };
type Access = { config: AisaApiConfig; orgId: string; userId: string; source: ServiceSource };

const connectInput = z.object({
  platform: z.string().trim().min(1).max(60),
  /** Sign in again to this account. AIsa Ads renews the platform's connection without one. */
  reconnectId: z.string().trim().min(1).max(120).optional(),
}).strict();
const SESSION_ID = /^[A-Za-z0-9_-]{1,120}$/;
const connector = (source: ServiceSource) => `aisa_${source}`;

async function access(request: Request, { orgId, source }: Params): Promise<Access | Response> {
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if ((source !== "social" && source !== "ads") || !await isUnifiedIntegrationsEnabled(orgId)) return json({ error: "not_found" }, 404);
  const config = aisaApiConfigFromEnv();
  if (!config) return json({ error: "unavailable" }, 503);
  return { config, orgId, source, userId: ctx.actor.userId };
}

export async function startServiceSignIn(request: Request, params: Params): Promise<Response> {
  const found = await access(request, params);
  if (found instanceof Response) return found;
  const { config, orgId, userId, source } = found;
  const parsed = connectInput.safeParse(await request.json().catch(() => null));
  const platform = parsed.success ? platformOf(parsed.data.platform, source)?.[source] : undefined;
  if (!parsed.success || !platform) return json({ error: "invalid_input" }, 400);
  const { reconnectId } = parsed.data;
  const actor = { orgId, userId };
  const failed = () => captureProductEvent("waka_connection_failed", actor, {
    kind: "connector", provider_class: source, phase: "start", reason: "provider", entry_point: "console",
  });
  try {
    if (reconnectId) {
      const account = (await serviceAccounts(orgId, source, request.signal)).find((item) => item.targetId === reconnectId);
      if (!account || platformOf(account.platform, source)?.[source] !== platform) return json({ error: "not_found" }, 404);
    }
    const profileId = await orgProfileId(config, orgId, request.signal);
    const result = await requestAisaSignIn(config, { product: source, orgId, profileId }, {
      platform,
      // A click on Connect always means a new sign-in, also when the platform already has an ad connection.
      ...(source === "ads" ? { force: true } : { reconnectAccountId: reconnectId }),
    }, request.signal);
    const session = parseAisaSession(result, profileId);
    if (!session) {
      failed();
      return json({ error: "invalid_response" }, 502);
    }
    captureProductEvent("waka_connection_started", { ...actor, key: session.sessionId }, {
      kind: "connector", provider_class: source, method: "oauth", scope: "team", entry_point: "console",
    });
    return json({ authorizationUrl: session.authUrl, sessionId: session.sessionId, expiresAt: new Date(session.expiresAt).toISOString() });
  } catch (error) {
    if (!(error instanceof AisaApiError)) throw error;
    failed();
    return json({ error: "connector_failed" }, 502);
  }
}

/** `pending`, `connected` or `failed`. Only an account on this team's profile counts as connected. */
export async function serviceSignInState(request: Request, params: Params & { sessionId: string }): Promise<Response> {
  const found = await access(request, params);
  if (found instanceof Response) return found;
  const { config, orgId, userId, source } = found;
  const { sessionId } = params;
  if (!SESSION_ID.test(sessionId)) return json({ error: "invalid_input" }, 400);
  try {
    const profileId = await findOrgProfileId(config, orgId, request.signal);
    if (!profileId) return json({ error: "not_found" }, 404);
    const result = await aisaSignInResult(config, { product: source, orgId, profileId, sessionId }, request.signal);
    if (!result) return json({ state: "pending" });
    if (result.outcome === "connected") {
      const reconnect = new URL(request.url).searchParams.has("reconnect");
      captureConversion("waka_connector_connected", userId, undefined, {
        org_id: orgId, connector: connector(source), auth: "oauth", scope: "team", reconnect,
      }, { uuid: conversionId("waka_connector_connected", sessionId), timestamp: new Date() });
      return json({ state: "connected", targetId: result.connection });
    }
    const reason = SIGN_IN_FAILURE[result.error] ?? "provider";
    captureProductEvent("waka_connection_failed", { orgId, userId, key: sessionId }, {
      kind: "connector", provider_class: source, phase: "exchange", reason, entry_point: "console",
    });
    return json({ state: "failed", reason });
  } catch (error) {
    if (!(error instanceof AisaApiError)) throw error;
    return json({ error: "connector_failed" }, 502);
  }
}

export async function disconnectServiceAccount(request: Request, params: Params & { targetId: string }): Promise<Response> {
  const found = await access(request, params);
  if (found instanceof Response) return found;
  const { config, orgId, userId, source } = found;
  try {
    const account = (await serviceAccounts(orgId, source, request.signal)).find((item) => item.targetId === params.targetId);
    if (!account) return json({ error: "not_found" }, 404);
    await disconnectAisaAccount(config, { product: source, orgId, id: account.targetId }, request.signal);
    await toolPolicyStore({ organizationId: orgId, source, targetId: account.targetId }).save(userId, "resetAll");
  } catch (error) {
    if (!(error instanceof AisaApiError)) throw error;
    return json({ error: "connector_failed" }, 502);
  }
  captureConversion("waka_connector_disconnected", userId, undefined, { org_id: orgId, connector: connector(source) });
  return json({ ok: true });
}
