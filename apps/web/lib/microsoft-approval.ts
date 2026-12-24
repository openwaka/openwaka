import type { ServiceDetail } from "@waka/connector-client";

import { deploymentOAuthApp } from "./connector-oauth-apps";

/** Catalog services that sign in with a Microsoft account. An organization's policy can require an administrator to approve them. */
const MICROSOFT_SERVICES = new Set(["excel", "microsoft_teams", "microsoft_todo", "one_drive", "outlook", "outlook_calendar", "sharepoint"]);

const LOGIN_ORIGIN = "https://login.microsoftonline.com";
const GRAPH = "https://graph.microsoft.com/";
/** Sign-in permissions that belong to no API, so they take no Microsoft Graph prefix. */
const SIGN_IN_SCOPES = new Set(["openid", "profile", "email", "offline_access"]);

/** Marks Microsoft's answer to an approval link on the callback that sign-ins also return to. */
const APPROVAL_STATE = "waka-admin-approval";
const RESULT_PATH = "/connect/admin-approval";

/** `url`: the link for a Microsoft administrator, or null when the sign-in uses an app whose approval cannot return to Waka. */
export type AdminApproval = { url: string | null };

/**
 * How a Microsoft administrator approves Waka for everyone in their organization, or null when the service never needs it.
 * Only the deployment's own app gets a link: its client ID and permissions are known here, and `callbackUrl` is registered
 * on it. With a team's own app or the hosted client, an administrator approves while connecting their own account.
 */
export function microsoftAdminApproval(
  detail: ServiceDetail,
  { otherApp, callbackUrl, env }: { otherApp: boolean; callbackUrl: string | null; env?: Record<string, string | undefined> },
): AdminApproval | null {
  if (!MICROSOFT_SERVICES.has(detail.service) || !detail.authTypes.includes("oauth2")) return null;
  const app = otherApp ? null : deploymentOAuthApp(detail, env);
  const tenant = typeof app?.extra?.tenant === "string" ? app.extra.tenant : "common";
  // Only personal Microsoft accounts can sign in, and they have no administrator.
  if (tenant === "consumers") return null;
  if (!app || !callbackUrl) return { url: null };
  const url = new URL(`${LOGIN_ORIGIN}/${tenant === "common" ? "organizations" : encodeURIComponent(tenant)}/v2.0/adminconsent`);
  url.search = new URLSearchParams({
    client_id: app.clientId,
    scope: app.scopes?.length ? app.scopes.map(graphScope).join(" ") : `${GRAPH}.default`,
    redirect_uri: callbackUrl,
    state: APPROVAL_STATE,
  }).toString();
  return { url: url.href };
}

function graphScope(scope: string): string {
  return scope.includes("://") || SIGN_IN_SCOPES.has(scope) ? scope : GRAPH + scope;
}

/**
 * The result page for Microsoft's answer to an approval link, or null when the callback is an ordinary sign-in. The answer
 * is unsigned, so the page only shows it: nothing is stored or unlocked, and the `tenant` it names is ignored.
 */
export function adminApprovalResultPath(params: URLSearchParams): string | null {
  if (params.get("state") !== APPROVAL_STATE) return null;
  const approved = !params.has("error") && params.get("admin_consent")?.toLowerCase() === "true";
  return approved ? `${RESULT_PATH}?approved=1` : RESULT_PATH;
}
