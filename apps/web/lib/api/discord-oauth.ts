import { db, hasDatabaseError, openChannelSecret, sealChannelSecret, tables, whereSql } from "@waka/db";
import { eq } from "drizzle-orm";
import { randomBytes } from "node:crypto";
import { z } from "zod";

import { captureConversion } from "../analytics/server";
import { authBaseURL } from "../auth/origin";
import { resolveRequestUserId } from "../auth/session-user";
import { discordOrigin, exchangeDiscordOAuthCode, fetchDiscordCurrentUser } from "../discord-api";
import { DISCORD_BOT_PERMISSIONS, readDiscordSettings } from "../discord-config";
import { clearDiscordGuildState, invalidateDiscordConnections, removeDiscordReviewFiles } from "../discord-connection";
import type { DiscordOAuthResult } from "../discord-connection-view";
import { isDiscordChannelEnabled } from "../feature-flags";
import { requireOrgAdmin, requireOrgMember } from "./org-context";
import { isOrgAdminRole } from "./org-role";

const CALLBACK_PATH = "/api/discord/oauth/callback";
const COOKIE_NAME = "waka_discord_oauth";
const PENDING_SECONDS = 600;

const pendingSchema = z.object({
  mode: z.enum(["install", "link"]),
  organizationId: z.string(),
  userId: z.string(),
  memberId: z.string(),
  state: z.string().min(1),
  expiresAt: z.number(),
});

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

async function startDiscordOAuth(request: Request, orgId: string, mode: "install" | "link") {
  const base = authBaseURL();
  const done = (result: DiscordOAuthResult) => redirect(new URL(`/channels?discord=${result}`, base).href);
  try {
    const requireAccess = mode === "install" ? requireOrgAdmin : requireOrgMember;
    const ctx = await requireAccess(request, orgId);
    if (!ctx.ok || !ctx.actor.memberId) return done("forbidden");
    const config = readDiscordSettings();
    if (!config || !await isDiscordChannelEnabled({ team: { id: orgId } })) return done("not_configured");

    const { organizationId, userId, memberId } = ctx.actor;
    const state = randomBytes(24).toString("base64url");
    const sealed = sealChannelSecret(JSON.stringify({
      mode, organizationId, userId, memberId, state, expiresAt: Date.now() + PENDING_SECONDS * 1000,
    }));
    const url = new URL("/oauth2/authorize", discordOrigin());
    url.search = new URLSearchParams({
      client_id: config.clientId,
      response_type: "code",
      redirect_uri: new URL(CALLBACK_PATH, base).href,
      state,
      scope: mode === "install" ? "bot applications.commands identify" : "identify",
    }).toString();
    if (mode === "install") url.searchParams.set("permissions", DISCORD_BOT_PERMISSIONS);
    return redirect(url.href, pendingCookie(sealed, base, PENDING_SECONDS));
  } catch {
    return done("exchange_failed");
  }
}

export function startDiscordInstallOAuth(request: Request, orgId: string) {
  return startDiscordOAuth(request, orgId, "install");
}

export function startDiscordLinkOAuth(request: Request, orgId: string) {
  return startDiscordOAuth(request, orgId, "link");
}

async function finishDiscordOAuth(request: Request, base: string): Promise<DiscordOAuthResult> {
  const query = new URL(request.url).searchParams;
  const pending = readPending(request);
  if (!pending || pending.expiresAt <= Date.now() || pending.state !== query.get("state") ||
      pending.userId !== await resolveRequestUserId(request)) return "invalid_state";

  const { mode, organizationId, userId, memberId } = pending;
  const requireAccess = mode === "install" ? requireOrgAdmin : requireOrgMember;
  const ctx = await requireAccess(request, organizationId);
  if (!ctx.ok) return "forbidden";
  if (ctx.actor.userId !== userId || ctx.actor.memberId !== memberId) return "invalid_state";
  const config = readDiscordSettings();
  if (!config || !await isDiscordChannelEnabled({ team: { id: organizationId } })) return "not_configured";
  if (query.get("error") === "access_denied") return "denied";
  const code = query.get("code");
  if (query.has("error") || !code) return "exchange_failed";

  // Only the server-to-server code exchange proves which guild authorized the installation.
  const token = await exchangeDiscordOAuthCode(config, code, new URL(CALLBACK_PATH, base).href);
  const guild = mode === "install" ? token.guild : undefined;
  if (mode === "install" && !guild) return "exchange_failed";
  const user = await fetchDiscordCurrentUser(token.access_token);
  try {
    const saved = await db.transaction(async tx => {
      // A membership can change while Discord processes the grant.
      const [member] = await tx.select({ role: tables.member.role }).from(tables.member)
        .where(whereSql("member", { id: memberId, organizationId, userId })).for("share");
      if (!member || (guild && !isOrgAdminRole(member.role))) return false;
      let discarded: { value: string }[] = [];
      if (guild) {
        const table = tables.discordConnection;
        const [existing] = await tx.select({ guildId: table.guildId }).from(table)
          .where(eq(table.organizationId, organizationId)).for("update");
        const data = { guildId: guild.id, guildName: guild.name, createdById: userId };
        await tx.insert(table).values({ ...data, organizationId })
          .onConflictDoUpdate({ target: table.organizationId, set: data });
        if (existing && existing.guildId !== guild.id) discarded = await clearDiscordGuildState(tx, organizationId);
      }
      const binding = { discordUserId: user.id, discordUsername: user.username, boundAt: new Date() };
      await tx.insert(tables.discordBinding).values({ ...binding, organizationId, memberId })
        .onConflictDoUpdate({ target: tables.discordBinding.memberId, set: binding });
      return discarded;
    });
    if (!saved) return "forbidden";
    await removeDiscordReviewFiles(organizationId, saved);
  } catch (error) {
    if (hasDatabaseError(error, "23505", "discord_connection_guild_id_key")) return "guild_taken";
    if (hasDatabaseError(error, "23505", "discord_binding_org_user_key")) return "user_taken";
    throw error;
  }
  if (!guild) return "linked";
  invalidateDiscordConnections();
  captureConversion("waka_channel_connected", userId, undefined, { org_id: organizationId, channel: "discord" });
  return "connected";
}

export async function handleDiscordOAuthCallback(request: Request) {
  const base = authBaseURL();
  const result = await finishDiscordOAuth(request, base).catch(() => "exchange_failed" as const);
  return redirect(new URL(`/channels?discord=${result}`, base).href, pendingCookie("", base, 0));
}
