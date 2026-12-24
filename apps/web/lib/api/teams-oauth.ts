import { createHash, randomBytes } from "node:crypto";
import { openChannelSecret, sealChannelSecret } from "@waka/db";
import { z } from "zod";

import { appBaseURL } from "../auth/origin";
import { teamsEnabled } from "../teams-config";
import { isTeamsIssuer, MICROSOFT_AUTHORITY as authority, microsoftSignInTenant, verifyMicrosoftIdToken } from "../microsoft-id-token";
import { resolveMeContext } from "./me-context";
import { requireOrgAdmin } from "./org-context";

// Microsoft's template IDs of the roles that may link an organization: Global Administrator and Teams Administrator.
const linkRoles = ["62e90394-69f5-4237-9190-012177145e10", "69091246-20e8-4a56-aa4d-066075b2a7a8"];
const callback = "/api/teams/oauth/callback";
const cookie = "__Host-waka-teams-install";
const lifetime = 600;
const pendingSchema = z.object({
  purpose: z.literal("teams-install"), orgId: z.string(), userId: z.string(),
  nonce: z.string(), state: z.string(), verifier: z.string(), expiresAt: z.number(),
  appId: z.string(), redirectUri: z.string(), tenantId: z.string(),
  // Sign-in started on the setup page returns there.
  setup: z.boolean().optional(),
});

const claims = z.object({
  tid: z.uuid(), iss: z.string(), nonce: z.string(), ver: z.literal("2.0"),
  wids: z.array(z.string()), sub: z.string().min(1),
});

export function authorizedTeamsTenant(payload: unknown, nonce: string, allowedTenants?: string[]) {
  const result = claims.safeParse(payload);
  if (!result.success) return null;
  const token = result.data;
  const tenant = token.tid.toLowerCase();
  if (!isTeamsIssuer(token, allowedTenants) || token.nonce !== nonce ||
      !linkRoles.some(role => token.wids.includes(role))) return null;
  return tenant;
}

/** A work account from an organization that this deployment does not serve yet. */
function outsideAllowed(payload: unknown, allowedTenants?: string[]) {
  const token = claims.partial({ wids: true }).safeParse(payload).data;
  return !!token && isTeamsIssuer(token) && !isTeamsIssuer(token, allowedTenants);
}

type Registration = { appId: string; appPassword: string; allowedTenants?: string[] };
type Bind = (input: { organizationId: string; userId: string; tenantId: string }) => Promise<"connected" | "conflict" | "forbidden">;

function redirect(location: URL, value = "") {
  return new Response(null, { status: 303, headers: {
    location: location.href, "cache-control": "no-store", "referrer-policy": "no-referrer",
    "set-cookie": cookie + "=" + value + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + (value ? lifetime : 0),
  } });
}

function random() {
  return randomBytes(32).toString("base64url");
}

// Match the console's first-membership fallback for a fresh login without an active team.
export async function sameTeamsOrganization(request: Request, orgId: string, userId: string) {
  const { body } = await resolveMeContext(request);
  return "orgId" in body && body.orgId === orgId && body.userId === userId;
}

export function teamsInstallation(config: Registration, bind: Bind) {
  const origin = new URL(appBaseURL() ?? "");
  if (origin.protocol !== "https:" || origin.username || origin.password) throw new Error("teams_https_origin_required");
  const redirectUri = new URL(callback, origin).href;
  const signInTenant = microsoftSignInTenant(config.allowedTenants);
  const endpoint = authority + "/" + signInTenant + "/oauth2/v2.0";
  const done = (result: string, setup?: boolean) =>
    redirect(new URL((setup ? "/setup?app=teams&teams=" : "/channels?teams=") + result, origin));
  return {
    async start(request: Request, orgId: string) {
      const ctx = await requireOrgAdmin(request, orgId);
      if (!ctx.ok) return Response.json({ error: ctx.error }, { status: ctx.status });
      const setup = new URL(request.url).searchParams.get("from") === "setup";
      if (!await sameTeamsOrganization(request, orgId, ctx.actor.userId) || !await teamsEnabled(orgId)) return done("forbidden", setup);
      const state = random();
      const nonce = random();
      const verifier = random();
      const pending = sealChannelSecret(JSON.stringify({
        purpose: "teams-install", orgId, userId: ctx.actor.userId, state, nonce, verifier,
        expiresAt: Date.now() + lifetime * 1000, appId: config.appId, redirectUri, tenantId: signInTenant, setup,
      }));
      const url = new URL(endpoint + "/authorize");
      url.search = new URLSearchParams({
        client_id: config.appId, response_type: "code", redirect_uri: redirectUri, scope: "openid profile",
        state, nonce, prompt: "select_account", code_challenge_method: "S256",
        code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      }).toString();
      return redirect(url, pending);
    },
    async complete(request: Request) {
      const params = new URL(request.url).searchParams;
      const raw = request.headers.get("cookie")?.split(";").map(part => part.trim())
        .find(part => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
      if (!raw) return done("invalid_state");
      let pending;
      try {
        pending = pendingSchema.parse(JSON.parse(openChannelSecret(raw)));
      } catch {
        return done("invalid_state");
      }
      if (pending.state !== params.get("state") || pending.expiresAt <= Date.now() ||
          pending.appId !== config.appId || pending.tenantId !== signInTenant || pending.redirectUri !== redirectUri) return done("invalid_state");
      const code = params.get("code");
      if (!code || params.has("error")) return done("denied", pending.setup);
      const ctx = await requireOrgAdmin(request, pending.orgId);
      if (!ctx.ok || ctx.actor.userId !== pending.userId ||
          !await sameTeamsOrganization(request, pending.orgId, pending.userId)) return done("forbidden", pending.setup);
      try {
        const response = await fetch(endpoint + "/token", {
          method: "POST", redirect: "error", signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({
            client_id: config.appId, client_secret: config.appPassword, redirect_uri: redirectUri,
            grant_type: "authorization_code", code, code_verifier: pending.verifier,
          }),
        });
        if (!response.ok) return done("exchange_failed", pending.setup);
        const token = z.object({ id_token: z.string() }).parse(await response.json());
        const payload = await verifyMicrosoftIdToken(token.id_token, config.appId);
        const tenantId = authorizedTeamsTenant(payload, pending.nonce, config.allowedTenants);
        if (!tenantId) return done(outsideAllowed(payload, config.allowedTenants) ? "tenant_not_allowed" : "admin_required", pending.setup);
        return done(await bind({ organizationId: pending.orgId, userId: pending.userId, tenantId }), pending.setup);
      } catch {
        return done("exchange_failed", pending.setup);
      }
    },
  };
}
