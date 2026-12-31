import { afterResponse } from "../after-response";
import { captureAggregateEvent, captureAnonymousConnection, captureProductEvent } from "../analytics/product-server";
import { db, hasDatabaseError, isIanaTimeZone, openChannelSecret, requireRow, sealChannelSecret, tables } from "@waka/db";
import type { OrgActor } from "./org-context";
import { eq, sql } from "drizzle-orm";

import { createHash, randomBytes, randomUUID } from "node:crypto";

import { z } from "zod";

import { clearOrgSlackReviews } from "../../agent/lib/slack-external-review";
import { slackProfile, slackUserName, type SlackUser } from "../../agent/lib/slack-member";
import { captureConversion } from "../analytics/server";
import { authBaseURL } from "../auth/origin";
import { hasEarlyAccess } from "../auth/early-access";
import { APPLY_PATH } from "../early-access-config";
import { isPlaceholderEmail } from "../auth/placeholder-email";
import { createTeamHref, loginHref, SLACK_INSTALL_PATH, START_PATH } from "../auth/post-auth-destination";
import { resolveActiveOrganizationId, resolveRequestUserId } from "../auth/session-user";
import { slackCallbackUrl } from "../auth/slack";
import {
  createInstallerTeam, findInstallerAccount, hasTeamElsewhere, installerCanCreateTeam, isTeamAdmin, signInInstaller, soleTeamWithoutSlack,
  type SlackInstaller,
} from "../auth/slack-installer";
import { deliverChatConnectCallback } from "../chat-connect-callback";
import { isPhoneOnboardingEnabled } from "../feature-flags";
import { LOCALES, requestLocale } from "../locale";
import { SLACK_BOT_SCOPES } from "../slack-app-manifest";
import { readSlackSettings } from "../slack-config";
import { invalidateSlackConnections } from "../slack-connection";
import { cancelSlackDataPurge, forgetSlackWorkspace } from "../slack-purge";
import { welcomeSlackUser } from "../slack-welcome";
import { requireOrgAdmin } from "./org-context";

const CALLBACK_PATH = "/api/slack/oauth/callback";
const COOKIE_NAME = "waka_slack_oauth";
const PENDING_SECONDS = 1800;
const SLACK_CONNECT_CB_PREFIX = "slack-connect-cb";

let slackCallbackDeliverOverride: typeof deliverChatConnectCallback | null = null;

/** Test hook: replace the callback call that resumes a Web chat Slack connect turn. */
export function setSlackConnectCallbackDeliveryForTests(deliver: typeof deliverChatConnectCallback | null) {
  slackCallbackDeliverOverride = deliver;
}

const orgPendingSchema = z.object({
  mode: z.literal("org").default("org"),
  organizationId: z.string(),
  userId: z.string(),
  state: z.string(),
  expiresAt: z.number(),
  connectCallbackUrl: z.string().url().optional(),
  fromSetup: z.literal(true).optional(),
  fromApp: z.literal(true).optional(),
  fromStart: z.literal(true).optional(),
  directInstall: z.literal(true).optional(),
  /** The team already has a workspace: the only one the callback may save. */
  reconnectTeamId: z.string().optional(),
});

/** An install that starts outside a team, from Slack, the public Slack page or an ad's page. `userId` is null for a signed-out visitor. */
const directPendingSchema = z.object({
  mode: z.literal("direct_install"),
  userId: z.string().nullable(),
  locale: z.enum(LOCALES).nullable(),
  fromApp: z.literal(true).optional(),
  fromStart: z.literal(true).optional(),
  state: z.string(),
  expiresAt: z.number(),
});
const pendingSchema = z.union([directPendingSchema, orgPendingSchema]);
type DirectPending = z.infer<typeof directPendingSchema>;

const installationSchema = z.object({
  ok: z.literal(true),
  token_type: z.literal("bot"),
  access_token: z.string().startsWith("xoxb-").min(6),
  team: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  bot_user_id: z.string().min(1),
  app_id: z.string().min(1),
  authed_user: z.object({ id: z.string().min(1) }).optional(),
});
type Installation = z.infer<typeof installationSchema>;
type SlackSettings = NonNullable<ReturnType<typeof readSlackSettings>>;

type Result = "connected" | "denied" | "invalid_state" | "forbidden" |
  "workspace_taken" | "wrong_workspace" | "exchange_failed" | "not_configured";
type DirectResult = Exclude<Result, "forbidden" | "wrong_workspace"> | "email_required" | "sign_in_required" | "team_limit" | "early_access_required";

type Pending = z.infer<typeof pendingSchema>;
type OrgOptions = { connectCallbackUrl?: string; fromSetup?: boolean; fromApp?: boolean; fromStart?: boolean; directInstall?: boolean };
type EntryPoint = "chat" | "setup" | "channels" | "direct_install" | "app" | "start";

function entryPoint(options?: OrgOptions): EntryPoint {
  if (options?.fromStart) return "start";
  if (options?.directInstall) return "direct_install";
  if (options?.fromApp) return "app";
  return options?.connectCallbackUrl ? "chat" : options?.fromSetup ? "setup" : "channels";
}

/** The entry of an install that starts outside a team. */
const directEntry = (fromStart?: boolean) => entryPoint({ directInstall: true, fromStart });

const failureReasons = {
  denied: "denied", invalid_state: "invalid_state", forbidden: "forbidden", not_configured: "configuration",
  workspace_taken: "conflict", wrong_workspace: "conflict", team_limit: "conflict", email_required: "identity", sign_in_required: "identity",
  exchange_failed: "provider",
  early_access_required: "forbidden",
} as const;

function captureSlackFailure(
  result: keyof typeof failureReasons,
  actor: { userId?: string | null; orgId?: string; entry?: EntryPoint },
  callback?: { pending: Pending | null; at: Date },
) {
  const pending = callback?.pending;
  const at = callback?.at;
  const expired = pending && at && pending.expiresAt <= at.getTime();
  const duration = pending && at ? Math.max(0, at.getTime() - (pending.expiresAt - PENDING_SECONDS * 1000)) : undefined;
  const fields = {
    kind: "channel", provider_class: "slack", phase: callback ? "exchange" : "start", entry_point: actor.entry,
    reason: result === "invalid_state" && expired ? "expired" : failureReasons[result],
    duration_ms: duration,
  };
  if (!actor.userId) return captureAnonymousConnection("waka_connection_failed", fields, pending?.state, at);
  captureProductEvent("waka_connection_failed", {
    userId: actor.userId, orgId: actor.orgId, key: pending?.state, at,
  }, fields);
}

/** Where an install that the native client opened ends: the result, and a button back to the app. */
function appResultUrl(base: string, result: keyof typeof failureReasons | "connected") {
  return new URL(`/connect/done?${new URLSearchParams({ state: result === "connected" ? "connected" : "failed", service: "Slack", svc: "slack", from: "app", code: result })}`, base).href;
}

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

/** Send the browser to Slack's consent page, keeping `pending` in a sealed cookie only the callback receives. */
function redirectToSlack(
  config: SlackSettings, base: string,
  pending: Omit<DirectPending, "state" | "expiresAt"> | Omit<z.input<typeof orgPendingSchema>, "state" | "expiresAt">,
) {
  const state = randomBytes(24).toString("base64url");
  const sealed = sealChannelSecret(JSON.stringify({ ...pending, state, expiresAt: Date.now() + PENDING_SECONDS * 1000 }));
  const url = authorizeUrl();
  url.search = new URLSearchParams({
    client_id: config.clientId,
    scope: SLACK_BOT_SCOPES.join(","),
    redirect_uri: slackCallbackUrl(CALLBACK_PATH),
    state,
    // Only a hint: Slack may preselect another workspace the admin is signed in to, so the callback checks the result.
    ...(pending.mode !== "direct_install" && pending.reconnectTeamId ? { team: pending.reconnectTeamId } : {}),
  }).toString();
  const response = redirect(url.href, pendingCookie(sealed, base, PENDING_SECONDS));
  const entry = pending.mode === "direct_install" ? directEntry(pending.fromStart) : entryPoint(pending);
  const fields = { kind: "channel", provider_class: "slack", method: "oauth", scope: "team", entry_point: entry };
  const orgId = pending.mode === "direct_install" ? undefined : pending.organizationId;
  if (pending.userId) captureProductEvent("waka_connection_started", { userId: pending.userId, orgId }, fields);
  else captureAnonymousConnection("waka_connection_started", fields, state);
  return response;
}

/** The page that shows the outcome: the one the admin started on. */
const resultPath = (result: string, from?: Pick<OrgOptions, "fromSetup" | "fromStart"> | null) =>
  `${from?.fromStart ? START_PATH : from?.fromSetup ? "/setup" : "/channels"}?slack=${result}`;

export async function startSlackOAuth(
  request: Request,
  orgId: string,
  options?: OrgOptions,
) {
  const base = authBaseURL();
  const entry = entryPoint(options);
  let userId: string | undefined;
  const done = (result: keyof typeof failureReasons) => {
    captureSlackFailure(result, { userId, orgId, entry });
    if (options?.connectCallbackUrl) {
      const state = result === "forbidden" ? "admin_required" : "error";
      return redirect(new URL(`/connect/done?state=${state}&service=Slack&svc=slack&code=${result}`, base).href);
    }
    if (options?.fromApp) return redirect(appResultUrl(base, result));
    return redirect(new URL(resultPath(result, options), base).href);
  };
  try {
    const ctx = await requireOrgAdmin(request, orgId);
    // The app has a session of its own, so the browser it opens may be signed out.
    if (!ctx.ok && ctx.status === 401 && options?.fromApp) {
      return redirect(new URL(loginHref(`/api/orgs/${encodeURIComponent(orgId)}/channels/slack/install?from=app`), base).href);
    }
    if (!ctx.ok) return done("forbidden");
    userId = ctx.actor.userId;
    const config = readSlackSettings();
    if (!config) return done("not_configured");
    // Every link starts here, so none of them can replace a connected workspace by mistake. To switch, disconnect first.
    const current = await db.query.slackConnection.findFirst({
      where: { organizationId: ctx.actor.organizationId }, columns: { slackTeamId: true },
    });

    return redirectToSlack(config, base, {
      organizationId: ctx.actor.organizationId,
      userId: ctx.actor.userId,
      ...(options?.connectCallbackUrl ? { connectCallbackUrl: options.connectCallbackUrl } : {}),
      ...(options?.fromSetup ? { fromSetup: true } : {}),
      ...(options?.fromApp ? { fromApp: true } : {}),
      ...(options?.fromStart ? { fromStart: true } : {}),
      ...(options?.directInstall ? { directInstall: true } : {}),
      ...(current ? { reconnectTeamId: current.slackTeamId } : {}),
    });
  } catch {
    return done("exchange_failed");
  }
}

/**
 * Where an install that started outside a team ends: in Chat apps, or on the page where someone who came from an ad picks
 * their first update. Signed-out visitors return to sign-in, which continues to the install or to that page when signing
 * in or trying again can fix the problem. Someone signed in to the wrong account has no team, so the pages of one would
 * make them another: the team creation page tells them, and signs them out.
 */
function directResultUrl(base: string, result: DirectResult, signedIn: boolean, fromStart = false) {
  if (result === "early_access_required") return new URL(APPLY_PATH, base).href;
  if (signedIn && result === "sign_in_required") {
    return new URL(`${createTeamHref(fromStart ? START_PATH : SLACK_INSTALL_PATH)}&slack=${result}`, base).href;
  }
  if (signedIn || result === "connected") return new URL(resultPath(result, { fromStart }), base).href;
  const final = result === "workspace_taken" || result === "team_limit" || result === "not_configured";
  return new URL(`/login?${new URLSearchParams({ ...(final ? {} : { next: fromStart ? START_PATH : SLACK_INSTALL_PATH }), slack: result })}`, base).href;
}

/**
 * The public install address, for Slack's own "Add to Slack" and the public Slack page. An admin whose active team has no
 * Slack yet gets the console's install for that team. Anyone else approves first; the callback then finds or creates their
 * account and team from the identity Slack confirms. The native client opens it with `?from=app` for a member without a team,
 * and the pages for people who come from an ad with `?from=start`.
 */
export async function startSlackDirectInstall(request: Request) {
  const base = authBaseURL();
  const from = new URL(request.url).searchParams.get("from");
  const fromApp = from === "app";
  const fromStart = from === "start" && await isPhoneOnboardingEnabled();
  let userId: string | null = null;
  const fail = (result: "not_configured" | "exchange_failed") => {
    captureSlackFailure(result, { userId, entry: directEntry(fromStart) });
    return redirect(fromApp ? appResultUrl(base, result) : directResultUrl(base, result, Boolean(userId), fromStart));
  };
  try {
    userId = await resolveRequestUserId(request);
    const config = readSlackSettings();
    if (!config) return fail("not_configured");
    const activeOrgId = userId && await resolveActiveOrganizationId(request);
    if (userId && activeOrgId && await isTeamAdmin(userId, activeOrgId) &&
        !await db.query.slackConnection.findFirst({ where: { organizationId: activeOrgId }, columns: { id: true } })) {
      return await startSlackOAuth(request, activeOrgId, { directInstall: true, fromApp, fromStart });
    }
    return redirectToSlack(config, base, {
      mode: "direct_install", userId, locale: requestLocale(request.headers), ...(fromApp ? { fromApp } : {}), ...(fromStart ? { fromStart } : {}),
    });
  } catch {
    return fail("exchange_failed");
  }
}

function slackPost(method: "oauth.v2.access" | "apps.uninstall" | "auth.revoke" | "users.info", body: URLSearchParams, authorization?: string) {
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

/** Best effort: drop an installation no team will use. A workspace that already has a team keeps its app and its token. */
async function discardInstallation({ access_token: botToken, team }: Installation) {
  try {
    const existing = await db.query.slackConnection.findFirst({ where: { slackTeamId: team.id }, columns: { botTokenSealed: true } });
    if (!existing) await uninstallSlack(sealChannelSecret(botToken));
    // Slack may return the incumbent installation's token for a repeat authorization.
    else if (openChannelSecret(existing.botTokenSealed) !== botToken) {
      await slackPost("auth.revoke", new URLSearchParams(), `Bearer ${botToken}`);
    }
  } catch {
    // The result is final even if cleanup fails.
  }
}

async function finishSlackOAuth(request: Request, base: string, pending: Pending | null): Promise<Result | "duplicate_state"> {
  const config = readSlackSettings();
  if (!config) return "not_configured";
  const query = new URL(request.url).searchParams;
  if (pending?.mode !== "org" || pending.expiresAt <= Date.now() || pending.state !== query.get("state") ||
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
  return exchangeSlackOAuth(query, base, config, ctx.actor, entryPoint(pending), pending.reconnectTeamId);
}

async function exchangeSlackCode(
  query: URLSearchParams, config: SlackSettings,
): Promise<Installation | "denied" | "exchange_failed"> {
  const error = query.get("error");
  if (error === "access_denied") return "denied";
  const code = query.get("code");
  if (error || !code) return "exchange_failed";

  const response = await slackPost("oauth.v2.access", new URLSearchParams({
    code,
    redirect_uri: slackCallbackUrl(CALLBACK_PATH),
  }), `Basic ${Buffer.from(`${config.clientId}:${config.clientSecret}`).toString("base64")}`);
  if (!response.ok) return "exchange_failed";
  return installationSchema.parse(await response.json());
}

async function exchangeSlackOAuth(
  query: URLSearchParams, base: string, config: SlackSettings, actor: { organizationId: string; userId: string }, entry: EntryPoint,
  reconnectTeamId?: string,
): Promise<"connected" | "denied" | "exchange_failed" | "workspace_taken" | "wrong_workspace"> {
  const installation = await exchangeSlackCode(query, config);
  if (typeof installation === "string") return installation;
  const result = reconnectTeamId && installation.team.id !== reconnectTeamId ? "wrong_workspace"
    : await saveSlackConnection(installation, actor, entry);
  if (result !== "connected") await discardInstallation(installation);
  return result;
}

/**
 * Connect or refresh the team's workspace. A workspace another team holds stays with that team. Connecting a different
 * workspace disconnects the previous one: its channel policies, cached threads and pending reviews go, the rest of its data
 * is scheduled for deletion, and Waka is uninstalled from it. Reconnecting a workspace cancels its scheduled deletion.
 */
async function saveSlackConnection(
  { access_token: botToken, team, app_id: appId, bot_user_id: botUserId, authed_user: installer }: Installation,
  { organizationId, userId }: { organizationId: string; userId: string }, entry: EntryPoint,
): Promise<"connected" | "workspace_taken"> {
  const data = {
    slackTeamId: team.id,
    slackTeamName: team.name,
    botUserId,
    appId,
    botTokenSealed: sealChannelSecret(botToken),
    createdById: userId,
  };
  const connection = tables.slackConnection;
  let connectionId: string;
  let replaced: { botTokenSealed: string } | undefined;
  try {
    [connectionId, replaced] = await db.transaction(async tx => {
      await cancelSlackDataPurge(organizationId, team.id, tx);
      const [previous] = await tx.select().from(connection).where(eq(connection.organizationId, organizationId)).for("update");
      const swapped = previous && previous.slackTeamId !== team.id ? previous : undefined;
      // A new installation ID also retires the old workspace's sessions, pending reviews and cache writes still in flight.
      // Replies without a mention were allowed for the old workspace's channels, like the policies cleared below.
      const [current] = await tx.insert(connection).values({ ...data, organizationId })
        .onConflictDoUpdate({ target: connection.organizationId, set: { ...data, ...(swapped && { id: randomUUID(), replyWithoutMention: false, defaultAllowExternalPrompt: false }) } })
        .returning({ id: connection.id });
      if (swapped) await forgetSlackWorkspace(swapped, tx);
      return [requireRow(current).id, swapped] as const;
    });
  } catch (error) {
    if (!(hasDatabaseError(error, "23505"))) throw error;
    const existing = await db.query.slackConnection.findFirst({ where: { slackTeamId: team.id } }).then((row) => row ?? null);
    if (!existing || existing.organizationId === organizationId) throw error;
    return "workspace_taken";
  }
  invalidateSlackConnections();
  if (installer) afterResponse(() => welcomeSlackUser({ ...data, id: connectionId, organizationId, botToken }, installer.id, userId, "install"));
  captureConversion("waka_channel_connected", userId, undefined, { org_id: organizationId, channel: "slack", entry_point: entry });
  if (replaced) {
    await clearOrgSlackReviews(organizationId).catch(() => {});
    await uninstallSlack(replaced.botTokenSealed);
  }
  return "connected";
}

/** The installer as Slack confirms them: a full member of this workspace with a confirmed email. Null for anyone else. */
async function confirmedInstaller({ access_token: botToken, team, authed_user: authedUser }: Installation): Promise<SlackInstaller | null> {
  if (!authedUser) return null;
  const response = await slackPost("users.info", new URLSearchParams({ user: authedUser.id }), `Bearer ${botToken}`);
  const { ok, user } = await response.json() as { ok?: unknown; user?: SlackUser };
  const profile = ok === true ? slackProfile(user, authedUser.id, team.id) : null;
  if (!user || !profile?.internalMember || user.is_email_confirmed !== true) return null;
  const email = z.email().safeParse(profile.email);
  if (!email.success || isPlaceholderEmail(email.data)) return null;
  return {
    email: email.data,
    name: slackUserName(user) ?? email.data.split("@")[0],
    timeZone: isIanaTimeZone(user.tz) ? user.tz : null,
  };
}

/** Find or create the installer's account and team, connect the workspace, and return the cookies that sign them in. */
async function connectInstaller(
  request: Request, pending: DirectPending, installation: Installation,
): Promise<{ result: DirectResult; cookies?: string[] }> {
  const installer = await confirmedInstaller(installation).catch(() => null);
  if (!installer) return { result: "email_required" };
  const existing = await db.query.slackConnection.findFirst({
    where: { slackTeamId: installation.team.id }, columns: { organizationId: true },
  });
  const account = pending.userId ? { id: pending.userId } : await findInstallerAccount(installer.email);
  if (existing) {
    if (!account || account === "unverified" || !await isTeamAdmin(account.id, existing.organizationId)) return { result: "workspace_taken" };
  } else if (account === "unverified") {
    return { result: "sign_in_required" };
  }
  const teamId = existing?.organizationId ?? (account && await soleTeamWithoutSlack(account.id));
  // Someone signed in with another address, such as the one Apple gives them, would get a second team here and never see
  // the first. Signing in to the account with their Slack address brings them to it.
  if (!teamId && pending.userId && await hasTeamElsewhere(pending.userId, installer.email)) return { result: "sign_in_required" };
  if (!teamId) {
    const user = account ? await db.query.user.findFirst({ where: { id: account.id } })
      : { email: installer.email, emailVerified: true, createdAt: new Date() };
    if (!user || !await hasEarlyAccess(user)) {
      if (account) captureProductEvent("waka_early_access_blocked", { userId: account.id }, { entry_point: "slack_install" });
      else captureAggregateEvent("waka_early_access_blocked", { entry_point: "slack_install" });
      return { result: "early_access_required" };
    }
  }
  if (!teamId && !await installerCanCreateTeam(account?.id ?? null)) return { result: "team_limit" };

  const session = await signInInstaller(
    request, account ? { userId: account.id } : { ...installer, locale: pending.locale }, teamId ?? undefined,
  );
  let result: DirectResult = "exchange_failed";
  try {
    const organizationId = teamId ?? await createInstallerTeam(session, installation.team.name, installer.timeZone);
    result = organizationId === "team_limit" || organizationId === "early_access_required" ? organizationId
      : await saveSlackConnection(installation, { organizationId, userId: session.userId }, directEntry(pending.fromStart));
  } finally {
    if (result !== "connected") await session.revoke();
    // Approval can expire between the preview and the locked creation check. Remove only the account this install made,
    // and only if no concurrent request has joined it to a team.
    if (!account && result === "early_access_required") {
      await db.delete(tables.user).where(sql`${tables.user.id} = ${session.userId} AND NOT EXISTS (
        SELECT 1 FROM member WHERE "userId" = ${session.userId}
      )`);
    }
  }
  return result === "connected" ? { result, cookies: session.cookies } : { result };
}

async function finishDirectInstall(request: Request, base: string, pending: DirectPending): Promise<{ result: DirectResult; cookies?: string[] }> {
  const config = readSlackSettings();
  if (!config) return { result: "not_configured" };
  const query = new URL(request.url).searchParams;
  if (pending.expiresAt <= Date.now() || pending.state !== query.get("state") ||
      (pending.userId && pending.userId !== await resolveRequestUserId(request))) return { result: "invalid_state" };
  const installation = await exchangeSlackCode(query, config);
  if (typeof installation === "string") return { result: installation };
  const outcome = await connectInstaller(request, pending, installation).catch(() => ({ result: "exchange_failed" as const }));
  if (outcome.result !== "connected") await discardInstallation(installation);
  return outcome;
}

async function completeDirectInstall(request: Request, base: string, pending: DirectPending, at: Date) {
  const { result, cookies = [] }: { result: DirectResult; cookies?: string[] } =
    await finishDirectInstall(request, base, pending).catch(() => ({ result: "exchange_failed" as const }));
  if (result !== "connected") {
    captureSlackFailure(result, { userId: pending.userId, entry: directEntry(pending.fromStart) }, { pending, at });
  }
  const signedIn = result !== "connected" && Boolean(await resolveRequestUserId(request));
  const response = redirect(pending.fromApp ? appResultUrl(base, result) : directResultUrl(base, result, signedIn, pending.fromStart), pendingCookie("", base, 0));
  for (const cookie of cookies) response.headers.append("set-cookie", cookie);
  return response;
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
  const at = new Date();
  const pending = readPending(request);
  if (pending?.mode === "direct_install") return completeDirectInstall(request, base, pending, at);
  const result = await finishSlackOAuth(request, base, pending).catch(() => "exchange_failed" as const);
  if (result !== "connected" && result !== "duplicate_state") {
    captureSlackFailure(result, {
      userId: pending?.userId, orgId: pending?.organizationId, entry: pending ? entryPoint(pending) : undefined,
    }, { pending, at });
  }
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
    const deliver = slackCallbackDeliverOverride ?? deliverChatConnectCallback;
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
  if (pending?.fromApp) return redirect(appResultUrl(base, result === "duplicate_state" ? "invalid_state" : result), clearCookie);
  // Without the sealed cookie the install could have started signed out, and Chat apps would drop the notice at sign-in.
  if (!pending && result === "invalid_state") {
    return redirect(directResultUrl(base, result, Boolean(await resolveRequestUserId(request))), clearCookie);
  }
  return redirect(new URL(resultPath(result, pending), base).href, clearCookie);
}

export async function disconnectSlack(actor: OrgActor) {
  const removed = await db.transaction(async tx => {
    const [row] = await tx.delete(tables.slackConnection)
      .where(eq(tables.slackConnection.organizationId, actor.organizationId)).returning();
    if (row) await forgetSlackWorkspace(row, tx);
    return row;
  });
  invalidateSlackConnections();
  if (removed) {
    await clearOrgSlackReviews(removed.organizationId).catch(() => {});
    captureConversion("waka_channel_disconnected", actor.userId, undefined, { org_id: actor.organizationId, channel: "slack" });
    await uninstallSlack(removed.botTokenSealed);
  }
}
