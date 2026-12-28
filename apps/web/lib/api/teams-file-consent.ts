import { randomBytes } from "node:crypto";
import { db, openChannelSecret, sealChannelSecret } from "@waka/db";
import { z } from "zod";

import { graphToken } from "../../agent/lib/teams-graph-auth";
import { readTeamsGraphSettings, readTeamsSettings, teamsAppOrigin, teamsEnabled } from "../teams-config";
import { json, requireOrgAdmin } from "./org-context";
import { setTeamsFileAccess } from "./teams-connection";
import { sameTeamsOrganization } from "./teams-oauth";

const target = z.object({ orgId: z.string().min(1), connectionId: z.string().min(1) });
const pendingSchema = target.extend({
  purpose: z.literal("teams-files"), tenantId: z.uuid(), userId: z.string(), state: z.string(),
  appId: z.uuid(), redirectUri: z.url(), expiresAt: z.number(), revision: z.number(),
});
const cookie = "__Host-waka-teams-files";
const lifetime = 600;
const callback = "/api/teams/files/consent/callback";

function redirect(url: URL, sealed = "") {
  return new Response(null, { status: 303, headers: {
    location: url.href, "cache-control": "no-store", "referrer-policy": "no-referrer",
    "set-cookie": cookie + "=" + sealed + "; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=" + (sealed ? lifetime : 0),
  } });
}

async function currentAdmin(request: Request, orgId: string) {
  const ctx = await requireOrgAdmin(request, orgId);
  if (!ctx.ok) return ctx;
  if (!await sameTeamsOrganization(request, orgId, ctx.actor.userId)) {
    return { ok: false as const, error: "forbidden", status: 403 };
  }
  return ctx;
}

export async function startTeamsFileConsent(request: Request) {
  const config = readTeamsSettings();
  const graph = readTeamsGraphSettings();
  if (!config || !graph) return json({ error: "teams_files_not_configured" }, 404);
  if (request.headers.get("origin") !== config.appOrigin) return json({ error: "forbidden" }, 403);
  const form = await request.formData().catch(() => null);
  const input = target.safeParse(form && Object.fromEntries(form)).data;
  if (!input) return json({ error: "invalid_request" }, 400);
  const ctx = await currentAdmin(request, input.orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  if (!await teamsEnabled(input.orgId)) return json({ error: "forbidden" }, 403);
  const row = await db.query.teamsConnection.findFirst({
    where: { organizationId: input.orgId, id: input.connectionId },
    columns: { teamsTenantId: true, updatedAt: true },
  });
  if (!row || !z.uuid().safeParse(row.teamsTenantId).success) return json({ error: "connection_changed" }, 409);
  const redirectUri = new URL(callback, config.appOrigin).href;
  const state = randomBytes(32).toString("base64url");
  const sealed = sealChannelSecret(JSON.stringify({
    ...input, purpose: "teams-files", userId: ctx.actor.userId, state, tenantId: row.teamsTenantId,
    revision: row.updatedAt.getTime(), appId: graph.appId, redirectUri, expiresAt: Date.now() + lifetime * 1000,
  }));
  const url = new URL("https://login.microsoftonline.com/" + row.teamsTenantId + "/v2.0/adminconsent");
  url.search = new URLSearchParams({
    client_id: graph.appId, scope: "https://graph.microsoft.com/.default", redirect_uri: redirectUri, state,
  }).toString();
  return redirect(url, sealed);
}

export async function completeTeamsFileConsent(request: Request, tokenForTenant = graphToken) {
  const config = readTeamsSettings();
  const graph = readTeamsGraphSettings();
  if (!config || !graph) return json({ error: "teams_files_not_configured" }, 503);
  const done = (status: string) => redirect(new URL("/channels/teams?teams=" + status, config.appOrigin));
  const raw = request.headers.get("cookie")?.split(";").map(part => part.trim())
    .find(part => part.startsWith(cookie + "="))?.slice(cookie.length + 1);
  if (!raw) return done("files_failed");
  let pending;
  try {
    pending = pendingSchema.parse(JSON.parse(openChannelSecret(raw)));
  } catch {
    return done("files_failed");
  }
  const params = new URL(request.url).searchParams;
  if (pending.state !== params.get("state") || pending.expiresAt <= Date.now() ||
      pending.appId !== graph.appId || pending.redirectUri !== new URL(callback, config.appOrigin).href) return done("files_failed");
  if (params.has("error") || params.get("admin_consent")?.toLowerCase() !== "true") return done("files_denied");
  if (params.get("tenant")?.toLowerCase() !== pending.tenantId) return done("files_failed");
  const ctx = await currentAdmin(request, pending.orgId);
  if (!ctx.ok || pending.userId !== ctx.actor.userId || !await teamsEnabled(pending.orgId)) return done("files_failed");
  const link = await db.query.teamsConnection.findFirst({
    where: { id: pending.connectionId, organizationId: pending.orgId, teamsTenantId: pending.tenantId },
    columns: { updatedAt: true },
  });
  if (link?.updatedAt.getTime() !== pending.revision) return done("files_failed");
  // The front-channel result is unsigned and Graph access tokens are opaque.
  // Verify the bound tenant's grant against Graph itself, without fetching file contents.
  try {
    const token = await tokenForTenant(pending.tenantId, true);
    const response = await fetch("https://graph.microsoft.com/v1.0/sites/root/drive/root?$select=id", {
      headers: { authorization: "Bearer " + token }, cache: "no-store", redirect: "error", signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok || !z.object({ id: z.string().min(1) }).safeParse(await response.json()).success) return done("files_failed");
  } catch {
    return done("files_failed");
  }
  const result = await setTeamsFileAccess(ctx.actor, pending.connectionId, {
    tenantId: pending.tenantId, appId: pending.appId, revision: new Date(pending.revision),
  });
  return done(result === "ok" ? "files_enabled" : "files_failed");
}

export async function disableTeamsFileAccess(request: Request) {
  const origin = teamsAppOrigin();
  if (!origin || request.headers.get("origin") !== origin) return json({ error: "forbidden" }, 403);
  const input = target.safeParse(await request.json().catch(() => null)).data;
  if (!input) return json({ error: "invalid_request" }, 400);
  const ctx = await currentAdmin(request, input.orgId);
  if (!ctx.ok) return json({ error: ctx.error }, ctx.status);
  const result = await setTeamsFileAccess(ctx.actor, input.connectionId, null);
  if (result === "forbidden") return json({ error: "forbidden_role" }, 403);
  if (result === "stale") return json({ error: "connection_changed" }, 409);
  return new Response(null, { status: 204 });
}
