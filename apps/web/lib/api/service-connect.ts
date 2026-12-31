import { z } from "zod";

import { AisaApiError, aisaApiConfigFromEnv, orgProfileId, type AisaApiConfig } from "../../agent/lib/aisa-api";
import { consoleSignInState, keepAisaSignIn, parseAisaSession, requestAisaSignIn, SIGN_IN_FAILURE } from "../../agent/lib/aisa-sign-in";
import { teamAccountAccess } from "../../agent/lib/team-account-access";
import { disconnectTeamAccount } from "../../agent/lib/team-account-connect";
import { captureProductEvent } from "../analytics/product-server";
import type { DisconnectStatus } from "../connected-account-copy";
import { platformOf, type ServiceSource } from "../integration-platforms";
import { json, requireOrgMember } from "./org-context";
import { serviceAccounts } from "./service-tools";

/**
 * Full members connect AIsa Social and AIsa Ads accounts on the Integrations page, and admins reconnect and disconnect
 * them. AIsa does not send the browser back, so the page opens the sign-in in a window and asks here how it went.
 */

type Params = { orgId: string; source: string };
type Access = { config: AisaApiConfig; orgId: string; userId: string; source: ServiceSource };

const connectInput = z.object({
  platform: z.string().trim().min(1).max(60),
  /** Sign in again to this account. AIsa Ads renews the platform's connection without one. */
  reconnectId: z.string().trim().min(1).max(120).optional(),
}).strict();
const SESSION_ID = /^[A-Za-z0-9_-]{1,120}$/;

async function access(request: Request, { orgId, source }: Params): Promise<Access | Response> {
  const ctx = await requireOrgMember(request, orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (source !== "social" && source !== "ads") return json({ error: "not_found" }, 404);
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
  const allowed = await teamAccountAccess({ organizationId: orgId, userId }, reconnectId ? "manage" : "connect");
  if (allowed !== "allowed") return json({ error: allowed === "admin_required" ? "forbidden_role" : allowed === "unverified" ? "membership_unverified" : allowed }, 403);
  const actor = { orgId, userId };
  const failed = () => captureProductEvent("waka_connection_failed", actor, {
    kind: "connector", provider_class: source, phase: "start", reason: "provider", entry_point: "console",
  });
  try {
    const accounts = await serviceAccounts(orgId, source, request.signal);
    if (reconnectId) {
      const account = accounts.find((item) => item.targetId === reconnectId);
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
    await keepAisaSignIn({ ...session, product: source, orgId, userId, existing: accounts.map(({ targetId }) => targetId), reconnect: Boolean(reconnectId) });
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

/** `pending`, `connected` or `failed`, for the person who started the sign-in. */
export async function serviceSignInState(request: Request, params: Params & { sessionId: string }): Promise<Response> {
  const found = await access(request, params);
  if (found instanceof Response) return found;
  const { orgId, userId, source } = found;
  const { sessionId } = params;
  if (!SESSION_ID.test(sessionId)) return json({ error: "invalid_input" }, 400);
  const result = await consoleSignInState({ product: source, orgId, userId, sessionId }, request.signal);
  if (result === undefined) return json({ error: "not_found" }, 404);
  if (!result) return json({ state: "pending" });
  if (result.outcome === "connected") return json({ state: "connected", targetId: result.connection });
  return json({ state: "failed", reason: SIGN_IN_FAILURE[result.error] ?? "provider" });
}

const DISCONNECT_ERRORS: Record<Exclude<DisconnectStatus, "disconnected">, [error: string, status: number]> = {
  admin_required: ["forbidden_role", 403], gone: ["not_found", 404], failed: ["connector_failed", 502], unknown: ["outcome_unknown", 502],
};

export async function disconnectServiceAccount(request: Request, params: Params & { targetId: string }): Promise<Response> {
  const found = await access(request, params);
  if (found instanceof Response) return found;
  const status = await disconnectTeamAccount({ organizationId: found.orgId, userId: found.userId }, found.source, params.targetId, request.signal);
  return status === "disconnected" ? json({ ok: true }) : json({ error: DISCONNECT_ERRORS[status][0] }, DISCONNECT_ERRORS[status][1]);
}
