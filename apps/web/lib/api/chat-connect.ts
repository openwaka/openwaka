import { captureProductEvent } from "../analytics/product-server";
import { connectionAccountStatus, db, listConnectionAccounts, readImessageSettings, readWhatsappSettings, requireRow, startTelegramBinding, visibleConnectionWhere, whatsappBindingView } from "@waka/db";
import { sql } from "drizzle-orm";
import { createHash } from "node:crypto";

import { pauseMorningUpdate, planFirstUpdate } from "../../agent/lib/first-update";
import { resolveSlackMember } from "../../agent/lib/slack-member";
import { appBaseURL } from "../auth/origin";
import { canLinkChat, isTeamPlaceholderEmail } from "../auth/placeholder-email";
import { loginHref, START_PATH } from "../auth/post-auth-destination";
import { ensureActiveOrganization, resolveRequestUserId } from "../auth/session-user";
import { signInInstaller } from "../auth/slack-installer";
import { slackConfigured } from "../chat-apps";
import {
  deliverChatConnectCallback,
  setConnectCallbackDeliveryForTests,
  storeAppLinkCallback,
} from "../chat-connect-callback";
import {
  CONNECT_COOKIE_PREFIX,
  CONNECT_LINK_TTL_MS,
  connectCookieName,
  isAisaProduct,
  isChatAppChannel,
  openConnectAttempt,
  openConnectLink,
  openHandoffLink,
  openToolsLink,
  sealConnectAttempt,
  type CallbackDelivery,
  type ChatAppChannel,
  type ConnectAttempt,
  type ConnectLink,
  type ConnectScope,
  type HandoffLink,
  type ToolsLink,
} from "../connect-link";
import { isDepartment, type Department } from "../departments";
import { requestLocale } from "../locale";
import { PLAID_SERVICE } from "../plaid/service";
import { slackConnectionForTeam, slackOpenUrl } from "../slack-connection";
import { isStartUpdate, updateHref } from "../start-updates";
import { ensureTelegramWebhook, telegramBotToken } from "../telegram-bot";
import { aisaPlatformName, aisaSignInAccess, aisaSignInUrl, watchAisaSignIn } from "../../agent/lib/aisa-sign-in";
import { connectorFingerprint } from "../../agent/lib/connector-batch";
import { rememberRoomSignIn } from "../connector-approval-target";
import {
  chatConnectSummary,
  finishChatAttempt,
  readApiKey,
  readCustomValues,
  saveCatalogApiKey,
  saveCatalogCustom,
  startCatalogOAuth,
  type ChatConnectSummary,
} from "./catalog-connection";
import { readOwnImessageBinding } from "./imessage-binding";
import { saveMemberDepartment } from "./member-department";
import { currentMember, findCurrentMember, type OrgActor } from "./org-context";
import { isOrgAdminRole } from "./org-role";
import { slackMessagesStopped, stopSlackMessages } from "./slack-invitations";
import { startSlackOAuth } from "./slack-oauth";

/**
 * The two server steps of a chat sign-in link. GET /connect/<token> only shows what the link is for (link previews
 * fetch it). POST /api/connect/start starts the sign-in, and GET /connect/callback settles it and resumes the chat.
 * When the browser is signed in as the person the link is for, the page skips itself through GET /api/connect/start.
 * A tools link takes the same steps, except that the person picks the service and comes back to the same page. So does a
 * member who connects what their first update needs, with no link (`/start`) or with one that goes on in another browser.
 */

type DoneState =
  | "connected" | "used" | "processing" | "failed" | "expired" | "admin_required" | "unavailable" | "unsupported" | "error";

export { setConnectCallbackDeliveryForTests };

function deliver(link: ConnectLink, params: Record<string, string>): Promise<CallbackDelivery> {
  return deliverChatConnectCallback(link.callbackUrl, params);
}

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" };

function donePath(state: DoneState, extra: Record<string, string> = {}): string {
  const params = new URLSearchParams({ state, ...extra });
  return `/connect/done?${params.toString()}`;
}

function redirect(location: string, cookies: string[] = []): Response {
  const headers = new Headers({ Location: location, ...NO_STORE });
  for (const cookie of cookies) headers.append("Set-Cookie", cookie);
  return new Response(null, { status: 303, headers });
}

function secureCookies(): boolean {
  return process.env.NODE_ENV === "production" || (appBaseURL() ?? "").startsWith("https:");
}

function attemptCookie(name: string, value: string, maxAgeSeconds: number): string {
  return [`${name}=${value}`, "Path=/connect", `Max-Age=${maxAgeSeconds}`, "HttpOnly", "SameSite=Lax", ...(secureCookies() ? ["Secure"] : [])].join("; ");
}

/** A cross-site page must not start a sign-in in this browser. Browsers send Origin on form posts. */
function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  const allowed = new Set([new URL(request.url).origin]);
  const base = appBaseURL();
  if (base) allowed.add(new URL(base).origin);
  return allowed.has(origin);
}

/**
 * A link is used once: the first start or account choice claims it until it expires, so a second click can neither
 * add another account nor restart (and revoke) a reconnect that just finished. Keyed by eve's callback, one per sign-in,
 * or by the ID of a link that goes on in another browser.
 */
const LINK_PREFIX = "connect-link";
type OnceLink = Pick<ConnectLink, "callbackUrl" | "expiresAt"> | HandoffLink;

function linkKey(link: OnceLink): string {
  return createHash("sha256").update("id" in link ? link.id : link.callbackUrl).digest("hex");
}

async function linkUsed(link: OnceLink): Promise<boolean> {
  const rows = await db.execute<{ used: number }>(sql`
    SELECT 1 AS used FROM chat_state_cache WHERE key_prefix = ${LINK_PREFIX} AND cache_key = ${linkKey(link)}
  `, "objects");
  return rows.length > 0;
}

async function claimLink(link: OnceLink): Promise<boolean> {
  // Claims of expired links are no longer needed: an expired link is refused before it is read here.
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${LINK_PREFIX} AND expires_at <= now()`);
  const rows = await db.execute<{ claimed: number }>(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${LINK_PREFIX}, ${linkKey(link)}, 'used', ${new Date(link.expiresAt).toISOString()})
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
    RETURNING 1 AS claimed
  `, "objects");
  return rows.length > 0;
}

/** The sign-in could not start: let the person try the same link again. */
async function releaseLink(link: ConnectLink): Promise<void> {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${LINK_PREFIX} AND cache_key = ${linkKey(link)}`);
}

type ChatConnectRead = {
  ok: true;
  link: ConnectLink;
  summary: ChatConnectSummary;
  adminRequired: boolean;
  /** The person the link is for is no admin of the team, so no sign-in opens it. */
  notForAdmin: boolean;
  signInRequired: boolean;
  signedInAsOther: boolean;
};

const CHAT_APP_NAMES: Record<ChatAppChannel, string> = { whatsapp: "WhatsApp", telegram: "Telegram", imessage: "iMessage", slack: "Slack" };

function chatAppConfigured(channel: ChatAppChannel): boolean {
  switch (channel) {
    case "telegram": return Boolean(telegramBotToken());
    case "whatsapp": return Boolean(readWhatsappSettings()?.displayNumber);
    case "imessage": return Boolean(readImessageSettings());
    case "slack": return slackConfigured();
  }
}

/** Whether the member already linked the app. WhatsApp and iMessage are linked in a dialog of the signed-in console. */
async function linkedInDialog(channel: "whatsapp" | "imessage", link: ConnectLink): Promise<boolean> {
  if (channel === "whatsapp") return (await whatsappBindingView(link.memberId, readWhatsappSettings()!.displayNumber)).linked;
  return Boolean((await readOwnImessageBinding({ organizationId: link.orgId, userId: link.userId }, readImessageSettings()))?.linked);
}

/** A link with nothing to choose: a chat app, or an account that AIsa connects for the team. */
async function plainConnectSummary(link: ConnectLink, token: string): Promise<ChatConnectSummary | null> {
  const channel = isChatAppChannel(link.service) && link.kind === "channel" ? link.service : null;
  const product = isAisaProduct(link.kind) ? link.kind : null;
  if (!channel && !product) return null;
  const member = await db.query.member.findFirst({
    where: { id: link.memberId, organizationId: link.orgId, userId: link.userId },
    columns: { role: true },
    with: {
      user: { columns: { name: true, email: true, emailVerified: true } },
      organization: { columns: { name: true } },
    },
  }).then((row) => row ?? null);
  if (!member) return null;
  if (channel && channel !== "slack" && (isTeamPlaceholderEmail(member.user.email) || !canLinkChat(member.user))) return null;
  return {
    actor: { organizationId: link.orgId, userId: link.userId, role: member.role },
    memberName: member.user.name,
    orgName: member.organization.name,
    serviceName: channel ? CHAT_APP_NAMES[channel] : aisaPlatformName(product!, link.service),
    iconUrl: `/connect/${token}/icon`,
    mode: !channel || chatAppConfigured(channel) ? "oauth" : "unsupported",
    credentials: null,
    account: null,
    usable: [],
    takenNames: [],
    adminApproval: null,
    chatOnly: isTeamPlaceholderEmail(member.user.email),
  };
}

/**
 * What the page and the start step both check, read again each time. `picked` is the scope chosen on the page, used only
 * when the link leaves it open. The checks below then apply to it as if the chat had asked for it.
 */
export async function readChatConnect(token: string, sessionUserId: string | null, picked?: ConnectScope): Promise<ChatConnectRead | { ok: false }> {
  const opened = openConnectLink(token);
  if (!opened || await linkUsed(opened) || (isAisaProduct(opened.kind) && !await aisaSignInUrl(opened.callbackUrl))) return { ok: false };
  const link = opened.chooseScope && picked ? { ...opened, scope: picked } : opened;
  const byAisa = isAisaProduct(link.kind);
  const summary = link.kind === "channel" || byAisa
    ? await plainConnectSummary(link, token)
    // The team's accounts are listed only to the person the link is for, not to whoever it was forwarded to.
    : await chatConnectSummary(link, Boolean(link.chooseScope) && sessionUserId === link.userId);
  if (!summary) return { ok: false };
  // Any member can add a team account, and whoever connected it can reconnect it. Other team reconnects need an admin.
  // For both the person who asked must be signed in to the web app, unless they are a member without a web login: that
  // link goes only to them, and they could as well connect a personal account and share it with the team.
  const reconnectsOwn = link.scope === "team" && Boolean(summary.account?.connectedByRequester);
  const addsToTeam = link.kind !== "channel" && link.scope === "team" && !link.connectionId;
  // AIsa's page takes whoever opens it, so the person's own standing is read again here.
  const adminRequired = byAisa ? await aisaSignInAccess(link.callbackUrl) !== "allowed" : link.scope === "team" && !reconnectsOwn && !addsToTeam && (sessionUserId !== link.userId || !isOrgAdminRole(summary.actor.role));
  // WhatsApp and iMessage go on in a dialog of the signed-in console (/channels?connect=…), so the link's own user must be signed in.
  const signInRequired = (((reconnectsOwn || addsToTeam) && !summary.chatOnly) || (link.kind === "channel" && (link.service === "whatsapp" || link.service === "imessage"))) && sessionUserId !== link.userId;
  const notForAdmin = adminRequired && !isOrgAdminRole(summary.actor.role);
  const signedInAsOther = (adminRequired || signInRequired) && Boolean(sessionUserId) && sessionUserId !== link.userId;
  return { ok: true, link, summary, adminRequired, notForAdmin, signInRequired, signedInAsOther };
}

/**
 * The link's page can skip itself: the browser is signed in as the person the link is for, and there is nothing to
 * choose (a chat app, or a reconnect of one named account). A new account always stops at the page, where the person
 * names it: a service the browser is already signed in to can approve without showing anything. So does an account that
 * works but lacks a permission: a new sign-in replaces the current one, and the page says what to approve. Link previews
 * and a forwarded link have no such session, so they still get the read-only page and the link stays unused.
 */
export function connectsDirectly(read: ChatConnectRead, sessionUserId: string | null): boolean {
  if (read.link.kind !== "channel" && read.link.service === PLAID_SERVICE) return false; // The page says where bank data goes.
  const nothingToChoose = read.link.kind === "channel" || isAisaProduct(read.link.kind) || Boolean(read.link.connectionId);
  return nothingToChoose && sessionUserId === read.link.userId && !read.adminRequired && !read.signInRequired && read.summary.mode === "oauth" && read.summary.usable.length === 0 && !read.link.missingAccess;
}

/**
 * Only the person opening the link themself may skip the page: a top-level GET of a document. Prefetches and prerenders
 * (which carry the session cookie), HEAD requests, Next.js router prefetches and embedded or script requests stay on
 * the page, so they never use the link up. Fetch Metadata headers are checked only when the browser sends them.
 */
export function isDirectNavigation(headers: Headers, method: string): boolean {
  if (method !== "GET") return false;
  const purpose = `${headers.get("sec-purpose") ?? ""} ${headers.get("purpose") ?? ""} ${headers.get("x-purpose") ?? ""}`.toLowerCase();
  if (purpose.includes("prefetch") || purpose.includes("prerender") || purpose.includes("preview")) return false;
  if (headers.has("next-router-prefetch") || headers.has("x-middleware-prefetch") || headers.has("rsc")) return false;
  const mode = headers.get("sec-fetch-mode");
  if (mode && mode !== "navigate") return false;
  const dest = headers.get("sec-fetch-dest");
  if (dest && dest !== "document") return false;
  return true;
}

export function directStartPath(token: string): string {
  return `/api/connect/start?${new URLSearchParams({ token }).toString()}`;
}

/**
 * Where someone who must sign in to Waka first goes. Whoever picked the team comes back to the same choice. One signed in
 * to another account goes back to the page, which says whose link it is.
 */
function signInFirst(read: ChatConnectRead, token: string, label?: string): string {
  const chosen = read.link.chooseScope ? new URLSearchParams({ scope: "team", ...(label ? { name: label } : {}) }) : null;
  const page = `/connect/${token}`;
  if (read.signedInAsOther) return `${page}?${chosen ?? "stay=1"}`;
  return `/login?next=${encodeURIComponent(chosen ? `${page}?${chosen}` : page)}`;
}

/** Work that goes on after the response, such as Next's after(). */
type Later = (work: () => Promise<void>) => void;

export async function startChatConnect(request: Request, later?: Later): Promise<Response> {
  if (!sameOrigin(request)) return new Response("forbidden", { status: 403, headers: NO_STORE });
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return redirect(donePath("expired"));
  }
  const token = form.get("token");
  const use = form.get("use");
  const label = form.get("label");
  const scope = form.get("scope");
  const update = form.get("update");
  if (typeof update === "string") return startForUpdate(request, update, form.get("service"), token);
  if (typeof token !== "string") return redirect(donePath("expired"));
  if (openToolsLink(token)) return answerToolsLink(token, form);
  const sessionUserId = await resolveRequestUserId(request);
  const read = await readChatConnect(token, sessionUserId, scope === "team" || scope === "personal" ? scope : undefined);
  if (!read.ok) return redirect(donePath("expired"));
  // The page is open to whoever holds the link. Someone else's browser must not agree for the person who asked.
  if (sessionUserId && sessionUserId !== read.link.userId) delete read.link.roomSession;
  return beginChatConnect(request, read, typeof use === "string" && use ? use : null, token, typeof label === "string" ? label : undefined, later);
}

/**
 * The page sent the link's own signed-in person straight here. Checked again: anyone else, a link that needs a choice,
 * or a request that is not the person opening it (a prefetch, HEAD, an embed) goes back to the page, which starts nothing.
 */
export async function startChatConnectDirect(request: Request, later?: Later): Promise<Response> {
  const token = new URL(request.url).searchParams.get("token");
  if (!token) return redirect(donePath("expired"));
  const sessionUserId = await resolveRequestUserId(request);
  const read = await readChatConnect(token, sessionUserId);
  if (!read.ok) return redirect(donePath("expired"));
  if (!isDirectNavigation(request.headers, request.method) || !connectsDirectly(read, sessionUserId)) {
    return redirect(`/connect/${token}?stay=1`);
  }
  return beginChatConnect(request, read, null, token, undefined, later);
}

async function beginChatConnect(request: Request, read: ChatConnectRead, use: string | null, token: string, label?: string, later?: Later): Promise<Response> {
  const { link, summary } = read;
  if (read.adminRequired) return redirect(donePath("admin_required"));
  if (read.signInRequired) return redirect(signInFirst(read, token, label));

  if (use) {
    const account = summary.usable.find((item) => item.id === use);
    if (!account || !await claimLink(link)) return redirect(donePath("expired"));
    const delivery = await deliver(link, { outcome: "connected", connection: account.id });
    return redirect(donePath("used", { delivery }));
  }
  // The page asks for the values itself and posts them to /api/connect/credentials.
  if (summary.mode === "credentials") return redirect(`/connect/${token}?stay=1`);
  if (summary.mode !== "oauth") return redirect(donePath(summary.mode === "setup_required" ? "unavailable" : "unsupported"));

  if (isAisaProduct(link.kind)) {
    // Not used up here: AIsa's page can be opened again until the sign-in is settled or too old.
    const url = await aisaSignInUrl(link.callbackUrl);
    if (!url) return redirect(donePath("expired"));
    // One sign-in, however often its page is opened.
    captureProductEvent("waka_connection_started", { orgId: link.orgId, userId: link.userId, key: link.callbackUrl }, {
      kind: "connector", provider_class: link.kind, method: "oauth", scope: "team", entry_point: "chat",
    });
    later?.(() => watchAisaSignIn(link.callbackUrl));
    return redirect(url);
  }

  if (link.kind === "channel" && (link.service === "whatsapp" || link.service === "imessage")) {
    if (await linkedInDialog(link.service, link)) {
      if (!await claimLink(link)) return redirect(donePath("expired"));
      const delivery = await deliver(link, { outcome: "connected", connection: link.memberId });
      return redirect(donePath("connected", { service: summary.serviceName, svc: link.service, delivery }));
    }
    // Keep the redirect link reusable until the binding finishes or expires, so closing the tab does not strand the card.
    await storeAppLinkCallback(link.service, link.memberId, link, new Date(link.expiresAt));
    await ensureActiveOrganization(request, link.userId, link.orgId);
    return redirect(`/channels?connect=${link.service}`);
  }

  if (!await claimLink(link)) return redirect(donePath("expired"));

  if (link.kind === "channel") {
    if (link.service === "telegram") {
      let username: string;
      try {
        username = await ensureTelegramWebhook();
      } catch {
        await releaseLink(link);
        return redirect(donePath("error", { code: "telegram_setup_failed" }));
      }
      const { code, expiresAt } = await startTelegramBinding(link.memberId);
      captureProductEvent("waka_connection_started", { orgId: link.orgId, userId: link.userId }, {
        kind: "channel", provider_class: "telegram", method: "link_code", scope: "personal", entry_point: "chat",
      });
      await storeAppLinkCallback("telegram", createHash("sha256").update(code).digest("hex"), link, expiresAt);
      return redirect(`https://t.me/${username}?start=${code}`);
    }
    if (link.service === "slack") {
      const response = await startSlackOAuth(request, link.orgId, { connectCallbackUrl: link.callbackUrl });
      const location = response.headers.get("location") ?? "";
      if (location.includes("/connect/done")) await releaseLink(link);
      return response;
    }
    await releaseLink(link);
    return redirect(donePath("unsupported"));
  }

  const started = await startCatalogOAuth(
    summary.actor,
    link.service,
    link.connectionId ? { connectionId: link.connectionId, scope: link.scope } : { scope: link.scope, label },
    { fromChat: true },
  );
  if (!started.ok) {
    await releaseLink(link);
    // Back to the name field, with the name that was refused.
    if (started.error === "label_taken" && label) {
      return redirect(`/connect/${token}?${new URLSearchParams({ stay: "1", taken: label, ...(link.chooseScope ? { scope: link.scope } : {}) })}`);
    }
    return redirect(donePath("error", { code: started.error }));
  }
  return goToSignIn(started.authorizationUrl, {
    ...link,
    connectionId: started.connectionId,
    attemptId: started.attemptId,
    requestId: started.connectionRequestId,
    ...(label && !link.connectionId ? { label } : {}),
    // The browser has the sign-in window to come back; the link's own expiry no longer matters.
    expiresAt: Date.now() + CONNECT_LINK_TTL_MS,
  });
}

function goToSignIn(authorizationUrl: string, attempt: ConnectAttempt, cookies: string[] = []): Response {
  return redirect(authorizationUrl, [...cookies, attemptCookie(connectCookieName(attempt.connectionId), sealConnectAttempt(attempt), CONNECT_LINK_TTL_MS / 1000)]);
}

type ToolsLinkRead = {
  link: ToolsLink;
  orgName: string;
  /** Back to their chat with Waka. */
  slackUrl: string | null;
  /** They asked Waka not to write to them. */
  stopped: boolean;
  /** Null while they are not on the team. */
  actor: (OrgActor & { memberId: string }) | null;
  /** Null until they said where they work or skipped that. */
  department: Department | null;
};

/**
 * Who a tools link is for. Null once it expired or their Slack workspace left the team. Link previews fetch the page, so
 * reading it adds nobody to the team. Pressing a button does (`join`), under the same rules as writing to Waka in Slack.
 */
export async function readToolsLink(token: string, join = false): Promise<ToolsLinkRead | null> {
  const link = openToolsLink(token);
  const connection = link && await slackConnectionForTeam(link.slackTeamId);
  if (!link || connection?.organizationId !== link.orgId) return null;
  const [person, team, stopped] = await Promise.all([
    resolveSlackMember(link.slackUserId, link.slackTeamId, join).catch((error: unknown) => {
      if (join) throw error;
      // The page still works while Slack does not answer. It only cannot show what is connected.
      return null;
    }),
    db.query.organization.findFirst({ where: { id: link.orgId }, columns: { name: true } }).then(requireRow),
    slackMessagesStopped(connection, link.slackUserId),
  ]);
  const member = person && await db.query.member.findFirst({ where: { id: person.memberId }, columns: { role: true, department: true } });
  return {
    link,
    orgName: team.name,
    slackUrl: slackOpenUrl(connection),
    stopped,
    actor: person && member ? { organizationId: person.orgId, userId: person.userId, memberId: person.memberId, role: member.role } : null,
    department: isDepartment(member?.department) ? member.department : null,
  };
}

const failedPath = (page: string, service: string) => `${page}?${new URLSearchParams({ failed: service })}`;

/**
 * Signs a member in to a service for their own use, and comes back to `page`. One account per service: a page left open
 * does not add a second one, and an expired login is signed in to again.
 */
async function startOwnAccount(actor: OrgActor & { memberId: string }, service: string, page: string, fromPage: "tools_page" | "start", cookies?: string[]): Promise<Response> {
  const { organizationId, userId, memberId } = actor;
  const accounts = await db.query.connection.findMany({
    where: { ...visibleConnectionWhere(organizationId, userId, "personal"), provider: service, accountLabel: { isNotNull: true } },
    orderBy: { createdAt: "asc", id: "asc" },
  });
  if (accounts.some((account) => connectionAccountStatus(account, new Date()) === "active")) return redirect(page, cookies);
  const started = await startCatalogOAuth(actor, service, { scope: "personal", connectionId: accounts[0]?.id }, { fromPage });
  if (!started.ok) return redirect(failedPath(page, service), cookies);
  return goToSignIn(started.authorizationUrl, {
    orgId: organizationId, userId, memberId, service, scope: "personal", returnTo: page,
    connectionId: started.connectionId,
    attemptId: started.attemptId,
    requestId: started.connectionRequestId,
    expiresAt: Date.now() + CONNECT_LINK_TTL_MS,
  }, cookies);
}

/** What someone does on the page of their tools link: say where they work or skip that, connect a service, or have Waka stop writing to them. */
async function answerToolsLink(token: string, form: FormData): Promise<Response> {
  const page = `/connect/${token}`;
  const [service, department, messages] = [form.get("service"), form.get("department"), form.get("messages")];
  let read: ToolsLinkRead | null;
  try {
    // Whoever wants no messages does not join the team for that.
    read = await readToolsLink(token, !messages);
  } catch {
    return redirect(failedPath(page, typeof service === "string" ? service : "role"));
  }
  if (!read) return redirect(donePath("expired"));
  const { link, actor } = read;
  const answered = (action: "role" | "skip" | "stop" | "undo") =>
    captureProductEvent("waka_slack_invitation_answered", { orgId: link.orgId, userId: actor?.userId }, { action });
  if (messages) {
    const stop = messages === "stop";
    await stopSlackMessages({ organizationId: link.orgId, slackTeamId: link.slackTeamId }, link.slackUserId, stop);
    if (actor) await pauseMorningUpdate(actor, stop);
    answered(stop ? "stop" : "undo");
    return redirect(page);
  }
  if (!actor) return redirect(donePath("expired"));
  const skipped = department === "skip";
  if (skipped || isDepartment(department)) {
    // Something is saved for whoever skips too, so the page does not ask again.
    await saveMemberDepartment(actor, { department: skipped ? "other" : department });
    answered(skipped ? "skip" : "role");
    return redirect(page);
  }
  return typeof service === "string" ? startOwnAccount(actor, service, page, "tools_page") : redirect(page);
}

/** Who goes on with a handoff link. Null once it was used or expired, or once the browser it was made in signed out. */
export async function readHandoffLink(token: string) {
  const link = openHandoffLink(token);
  if (!link || await linkUsed(link)) return null;
  const session = await db.query.session.findFirst({
    where: { id: link.sessionId, expiresAt: { gt: new Date() } },
    columns: { userId: true, activeOrganizationId: true, createdAt: true },
  });
  const member = session && await findCurrentMember(session.userId, session.activeOrganizationId);
  return member ? { link, member, signedInAt: session.createdAt } : null;
}

/** The first update of a member needs a service. In a browser that does not know them yet, a handoff link signs them in as well. */
async function startForUpdate(request: Request, update: string, service: FormDataEntryValue | null, token: FormDataEntryValue | null): Promise<Response> {
  if (!isStartUpdate(update) || typeof service !== "string") return redirect(START_PATH);
  if (typeof token !== "string") {
    const member = await currentMember(request);
    return member ? startOwnAccount(member, service, updateHref(update), "start") : redirect(loginHref(START_PATH));
  }
  const handoff = await readHandoffLink(token);
  if (!handoff || !await claimLink(handoff.link)) return redirect(START_PATH);
  const { member, signedInAt } = handoff;
  const { cookies } = await signInInstaller(request, { userId: member.userId, signedInAt }, member.organizationId);
  return startOwnAccount(member, service, updateHref(update), "start", cookies);
}

/**
 * The API key or other values the link's page asked for, checked and saved as the Integrations page does. The chat only
 * learns which account was connected. Answers with the page to show next, or an error that leaves the link usable.
 */
export async function saveChatCredentials(request: Request): Promise<Response> {
  const answer = (body: { location: string } | { error: string }, status = 200) => Response.json(body, { status, headers: NO_STORE });
  if (!sameOrigin(request)) return answer({ error: "forbidden" }, 403);
  const body = await request.json().catch(() => null) as Record<string, unknown> | null;
  const { token, scope, label, method } = body ?? {};
  if (typeof token !== "string") return answer({ error: "invalid_input" }, 400);
  const sessionUserId = await resolveRequestUserId(request);
  const read = await readChatConnect(token, sessionUserId, scope === "team" || scope === "personal" ? scope : undefined);
  if (!read.ok) return answer({ location: donePath("expired") });
  const { link, summary } = read;
  const name = typeof label === "string" ? label : undefined;
  if (read.adminRequired) return answer({ location: donePath("admin_required") });
  if (read.signInRequired) return answer({ location: signInFirst(read, token, name) });
  // Null for a service that signs in, which has nothing to enter.
  const offered = summary.credentials?.methods.find((item) => item === method);
  const key = offered === "api_key" ? readApiKey(body) : null;
  const values = offered === "custom" ? readCustomValues(body) : null;
  if (!key && !values) return answer({ error: "invalid_input" }, 400);
  if (!await claimLink(link)) return answer({ location: donePath("expired") });
  const target = link.connectionId ? { connectionId: link.connectionId, scope: link.scope } : { scope: link.scope, label: name };
  const saved = key
    ? await saveCatalogApiKey(summary.actor, link.service, { ...key, ...target }, { fromChat: true })
    : await saveCatalogCustom(summary.actor, link.service, values!, target, { fromChat: true });
  if (!saved.ok) {
    await releaseLink(link);
    return answer({ error: saved.error }, saved.status);
  }
  // Someone else's browser must not agree for the person who asked.
  if (!sessionUserId || sessionUserId === link.userId) await agreeToRoomReads(link, saved.connectionId);
  const delivery = await deliver(link, { outcome: "connected", connection: saved.connectionId });
  return answer({ location: donePath("connected", { service: summary.serviceName.slice(0, 80), svc: link.service, delivery }) });
}

function readCookies(request: Request): [string, string][] {
  const header = request.headers.get("cookie") ?? "";
  return header.split(";").flatMap((part) => {
    const index = part.indexOf("=");
    if (index < 0) return [];
    const name = part.slice(0, index).trim();
    return name.startsWith(CONNECT_COOKIE_PREFIX) ? [[name, part.slice(index + 1).trim()] as [string, string]] : [];
  });
}

/** The page said that everyone in the room sees the results, so an account connected as the person's own can be read there at once. */
async function agreeToRoomReads(link: ConnectLink, connectionId: string): Promise<void> {
  if (!link.roomSession || link.scope !== "personal") return;
  try {
    const [account] = await listConnectionAccounts(link.orgId, link.service, link.userId, connectionId);
    if (account?.isOwner) await rememberRoomSignIn(link.orgId, link.userId, link.roomSession, connectorFingerprint(null, account));
  } catch {
    // The chat shows its usual approval card instead.
    console.warn("Could not record a sign-in from a Slack room");
  }
}

/**
 * The browser came back from a sign-in started by a link. Settle each attempt this browser started, resume its chat turn
 * once or go back to its page, and forget the attempt. An attempt still waiting for the provider stays for the page's
 * next refresh.
 */
export async function finishChatConnect(request: Request): Promise<Response> {
  const cleared: string[] = [];
  let shown: { location: string; rank: number } | null = null;
  const show = (rank: number, location: string) => {
    if (!shown || rank > shown.rank) shown = { location, rank };
  };
  for (const [name, value] of readCookies(request)) {
    const attempt = openConnectAttempt(value);
    if (!attempt) {
      cleared.push(attemptCookie(name, "", 0));
      continue;
    }
    const result = await finishChatAttempt({
      organizationId: attempt.orgId,
      connectionId: attempt.connectionId,
      attemptId: attempt.attemptId,
      requestId: attempt.requestId,
      label: attempt.label,
    });
    if (result.state === "pending") {
      show(1, donePath("processing"));
      continue;
    }
    cleared.push(attemptCookie(name, "", 0));
    if (attempt.returnTo !== undefined) {
      if (result.state === "failed") show(2, failedPath(attempt.returnTo, attempt.service));
      else {
        const link = openToolsLink(attempt.returnTo.slice("/connect/".length));
        if (link) await planFirstUpdate(link, attempt, requestLocale(request.headers) ?? "en").catch(() => console.warn("Could not plan a first update"));
        show(3, attempt.returnTo);
      }
      continue;
    }
    if (result.state === "failed") {
      await deliver(attempt, { outcome: "failed", error: "connect_failed" });
      show(2, donePath("failed"));
      continue;
    }
    await agreeToRoomReads(attempt, attempt.connectionId);
    const delivery = await deliver(attempt, { outcome: "connected", connection: attempt.connectionId });
    show(3, donePath("connected", {
      service: result.serviceName.slice(0, 80),
      svc: attempt.service,
      delivery,
    }));
  }
  const final = shown as { location: string } | null;
  return redirect(final?.location ?? donePath("expired"), cleared);
}
