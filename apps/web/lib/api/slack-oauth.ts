import { afterResponse } from "../after-response";
import { captureProductEvent } from "../analytics/product-server";
import { db, hasDatabaseError, openChannelSecret, sealChannelSecret, tables } from "@waka/db";
import { sql } from "drizzle-orm";

import { createHash, randomBytes } from "node:crypto";

import { z } from "zod";

import { captureConversion } from "../analytics/server";
import { authBaseURL } from "../auth/origin";
import { resolveRequestUserId } from "../auth/session-user";
import { deliverConnectCallback } from "../connect-link";
import { SLACK_BOT_SCOPES } from "../slack-app-manifest";
import { readSlackSettings } from "../slack-config";
import { invalidateSlackConnections } from "../slack-connection";
import { welcomeSlackUser } from "../slack-welcome";
import { requireOrgAdmin } from "./org-context";

const CALLBACK_PATH = "/api/slack/oauth/callback";
const COOKIE_NAME = "waka_slack_oauth";
const PENDING_SECONDS = 600;
const SLACK_CONNECT_CB_PREFIX = "slack-connect-cb";

let slackCallbackDeliverOverride: typeof deliverConnectCallback | null = null;

/** Test hook: replace the callback call that resumes a Web chat Slack connect turn. */
export function setSlackConnectCallbackDeliveryForTests(deliver: typeof deliverConnectCallback | null) {
  slackCallbackDeliverOverride = deliver;
}

const pendingSchema = z.object({
  organizationId: z.string(),
  userId: z.string(),
  state: z.string(),
  expiresAt: z.number(),
  connectCallbackUrl: z.string().url().optional(),
});

const installationSchema = z.object({
  ok: z.literal(true),
  authed_user: z.object({ id: z.string().min(1) }).optional(),
  token_type: z.literal("bot"),
  access_token: z.string().startsWith("xoxb-").min(6),
  team: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  bot_user_id: z.string().min(1),
  app_id: z.string().min(1),
});

type Result = "connected" | "denied" | "invalid_state" | "forbidden" |
  "workspace_taken" | "exchange_failed" | "not_configured";

function pendingCookie(value: string, base: string, maxAge: number) {
  const secure = base.startsWith("https://") ? "; Secure" : "";
  return `${COOKIE_NAME}=${value}; Path=${CALLBACK_PATH}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

function readPending(request: Request) {
  const raw = request.headers.get("cookie")?.match(new RegExp(`(?:^|;\\s*)${COOKIE_NAME}=([^;]+)`))?.[1];
  if (!raw) return null;
  try {
    return pendingSchema.parse(JSON.parse(openChannelSecret(raw)));
  } catch {
    return null;
  }
}

function redirect(location: string, cookie?: string) {
  const headers = new Headers({ location, "cache-control": "no-store", "referrer-policy": "no-referrer" });
  if (cookie) headers.set("set-cookie", cookie);
  return new Response(null, { status: 302, headers });
}

function authorizeUrl() {
  const fake = process.env.NODE_ENV !== "production" && process.env.WAKA_E2E_SLACK_ORIGIN;
  if (fake) {
    const url = new URL(fake);
    if (url.protocol !== "http:" || !["127.0.0.1", "localhost"].includes(url.hostname) || url.username || url.password) {
      throw new Error("WAKA_E2E_SLACK_ORIGIN must be a local http origin");
    }
    return new URL("/oauth/v2/authorize", url.origin);
  }
  return new URL("https://slack.com/oauth/v2/authorize");
}

export async function startSlackOAuth(
  request: Request,
  orgId: string,
  options?: { connectCallbackUrl?: string },
) {
  const base = authBaseURL();
  const done = (result: Result) => {
    if (options?.connectCallbackUrl) {
      const state = result === "forbidden" ? "admin_required" : "error";
      return redirect(new URL(`/connect/done?state=${state}&service=Slack&svc=slack&code=${result}`, base).href);
    }
    return redirect(new URL(`/channels?slack=${result}`, base).href);
  };
  try {
    const ctx = await requireOrgAdmin(request, orgId);
    if (!ctx.ok) return done("forbidden");
    const config = readSlackSettings();
    if (!config) {
      captureProductEvent("waka_connection_failed", { orgId, userId: ctx.actor.userId }, {
        kind: "channel", provider_class: "slack", phase: "start", reason: "configuration",
      });
      return done("not_configured");
    }

    const state = randomBytes(24).toString("base64url");
    const sealed = sealChannelSecret(JSON.stringify({
      organizationId: ctx.actor.organizationId,
      userId: ctx.actor.userId,
      state,
      expiresAt: Date.now() + PENDING_SECONDS * 1000,
      ...(options?.connectCallbackUrl ? { connectCallbackUrl: options.connectCallbackUrl } : {}),
    }));
    const url = authorizeUrl();
    url.search = new URLSearchParams({
      client_id: config.clientId,
      scope: SLACK_BOT_SCOPES.join(","),
      redirect_uri: new URL(CALLBACK_PATH, base).href,
      state,
    }).toString();
    captureProductEvent("waka_connection_started", { userId: ctx.actor.userId, orgId: ctx.actor.organizationId }, {
      kind: "channel", provider_class: "slack", method: "oauth", scope: "team", entry_point: options?.connectCallbackUrl ? "chat" : "console",
    });
    return redirect(url.href, pendingCookie(sealed, base, PENDING_SECONDS));
  } catch {
    return done("exchange_failed");
  }
}

function slackPost(method: "oauth.v2.access" | "apps.uninstall" | "auth.revoke", body: URLSearchParams, authorization?: string) {
  return fetch(`https://slack.com/api/${method}`, {
    method: "POST",
    body,
    headers: authorization ? { Authorization: authorization } : {},
    redirect: "error",
    signal: AbortSignal.timeout(10_000),
  });
}

export async function uninstallSlack(botTokenSealed: string) {
  const config = readSlackSettings();
  if (!config) return;
  try {
    await slackPost("apps.uninstall", new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
    }), `Bearer ${openChannelSecret(botTokenSealed)}`);
  } catch {
    // The local disconnect has already succeeded.
  }
}

async function finishSlackOAuth(request: Request, base: string): Promise<Result | "duplicate_state"> {
  const config = readSlackSettings();
  if (!config) return "not_configured";
  const query = new URL(request.url).searchParams;
  const pending = readPending(request);
  if (!pending || pending.expiresAt <= Date.now() || pending.state !== query.get("state") ||
      pending.userId !== await resolveRequestUserId(request)) return "invalid_state";

  const ctx = await requireOrgAdmin(request, pending.organizationId);
  if (!ctx.ok) {
    if (pending.connectCallbackUrl && !await claimSlackCallbackOnce(pending.state).catch(() => false)) {
      return "duplicate_state";
    }
    return "forbidden";
  }
  if (ctx.actor.userId !== pending.userId) return "invalid_state";
  if (pending.connectCallbackUrl && !await claimSlackCallbackOnce(pending.state).catch(() => false)) {
    return "duplicate_state";
  }
  const result = await exchangeSlackOAuth(query, base, config, ctx.actor).catch(() => "exchange_failed" as const);
  if (result !== "connected") {
    captureProductEvent("waka_connection_failed", {
      orgId: pending.organizationId, userId: pending.userId, key: `${pending.organizationId}/slack/${pending.expiresAt}`,
      at: new Date(pending.expiresAt - PENDING_SECONDS * 1000),
    }, {
      kind: "channel", provider_class: "slack", phase: "exchange",
      reason: result === "denied" ? "denied" : result === "workspace_taken" ? "conflict" : "provider",
    });
  }
  return result;
}

async function exchangeSlackOAuth(
  query: URLSearchParams, base: string, config: NonNullable<ReturnType<typeof readSlackSettings>>,
  { organizationId, userId }: { organizationId: string; userId: string },
): Promise<"connected" | "denied" | "exchange_failed" | "workspace_taken"> {
  const error = query.get("error");
  if (error === "access_denied") return "denied";
  const code = query.get("code");
  if (error || !code) return "exchange_failed";

  const response = await slackPost("oauth.v2.access", new URLSearchParams({
    code,
    redirect_uri: new URL(CALLBACK_PATH, base).href,
  }), `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`);
  if (!response.ok) return "exchange_failed";
  const installation = installationSchema.parse(await response.json());
  const { access_token: botToken, team, app_id: appId, bot_user_id: botUserId } = installation;
  const data = {
    slackTeamId: team.id,
    slackTeamName: team.name,
    botUserId,
    appId,
    botTokenSealed: sealChannelSecret(botToken),
    createdById: userId,
  };
  try {
    await db.insert(tables.slackConnection).values({ ...data, organizationId }).onConflictDoUpdate({ target: tables.slackConnection.organizationId, set: data });
  } catch (error) {
    if (!(hasDatabaseError(error, "23505"))) throw error;
    const existing = await db.query.slackConnection.findFirst({ where: { slackTeamId: team.id } }).then((row) => row ?? null);
    if (!existing || existing.organizationId === organizationId) throw error;
    try {
      // Slack may return the incumbent installation's token for a repeat authorization.
      if (openChannelSecret(existing.botTokenSealed) !== botToken) {
        await slackPost("auth.revoke", new URLSearchParams(), `Bearer ${botToken}`);
      }
    } catch {
      // Conflict handling is complete even if cleanup fails.
    }
    return "workspace_taken";
  }
  invalidateSlackConnections();
  const installer = installation.authed_user?.id;
  if (installer) afterResponse(() => welcomeSlackUser({ ...data, organizationId, botToken }, installer, userId, "install"));
  captureConversion("waka_channel_connected", userId, undefined, { org_id: organizationId, channel: "slack" });
  return "connected";
}

async function claimSlackCallbackOnce(state: string): Promise<boolean> {
  const key = createHash("sha256").update(state).digest("hex");
  const expiresAt = new Date(Date.now() + PENDING_SECONDS * 1000).toISOString();
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SLACK_CONNECT_CB_PREFIX} AND expires_at <= now()`);
  const rows = await db.execute<{ claimed: number }>(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${SLACK_CONNECT_CB_PREFIX}, ${key}, 'delivered', ${expiresAt})
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
    RETURNING 1 AS claimed
  `, "objects");
  return rows.length > 0;
}

export async function completeSlackOAuth(request: Request) {
  const base = authBaseURL();
  const pending = readPending(request);
  const result = await finishSlackOAuth(request, base).catch(() => "exchange_failed" as const);
  const clearCookie = pendingCookie("", base, 0);
  if (pending?.connectCallbackUrl) {
    if (result === "invalid_state") {
      const params = new URLSearchParams({ state: "expired", service: "Slack", svc: "slack" });
      return redirect(new URL(`/connect/done?${params.toString()}`, base).href);
    }
    if (result === "duplicate_state") {
      const existing = await db.query.slackConnection.findFirst({
        where: { organizationId: pending.organizationId },
        columns: { id: true },
      }).then((row) => row ?? null).catch(() => null);
      const params = existing
        ? new URLSearchParams({ state: "connected", service: "Slack", svc: "slack", delivery: "ended" })
        : new URLSearchParams({ state: "processing", service: "Slack", svc: "slack" });
      return redirect(new URL(`/connect/done?${params.toString()}`, base).href, clearCookie);
    }
    const deliver = slackCallbackDeliverOverride ?? deliverConnectCallback;
    if (result === "connected") {
      const delivery = await deliver(pending.connectCallbackUrl, { outcome: "connected", connection: pending.organizationId }).catch(() => "failed" as const);
      const params = new URLSearchParams({ state: "connected", service: "Slack", svc: "slack", delivery });
      return redirect(new URL(`/connect/done?${params.toString()}`, base).href, clearCookie);
    }
    await deliver(pending.connectCallbackUrl, {
      outcome: "failed",
      error: result === "forbidden" ? "admin_required" : result,
    }).catch(() => undefined);
    const doneState = result === "forbidden" ? "admin_required" : "failed";
    const params = new URLSearchParams({ state: doneState, service: "Slack", svc: "slack", code: result });
    return redirect(new URL(`/connect/done?${params.toString()}`, base).href, clearCookie);
  }
  return redirect(new URL(`/channels?slack=${result}`, base).href, clearCookie);
}
