import { db, tables } from "@waka/db";
import { and, eq, gt, lte } from "drizzle-orm";
import { createHash } from "node:crypto";

import { captureProductEvent } from "../../lib/analytics/product-server";
import { captureConversion } from "../../lib/analytics/server";
import { deliverChatConnectCallback } from "../../lib/chat-connect-callback";
import type { AisaProduct } from "../../lib/connect-link";
import type { AskingSession } from "../../lib/connect-origin";
import { LOCALES, type Locale } from "../../lib/locale";
import { ownedConnection } from "./ads-client";
import { adsPlatformName } from "./ads-approval-copy";
import { aisaApiConfigFromEnv, aisaApiRequest, type AisaApiConfig } from "./aisa-api";
import { finishedLinkSignIn, linkSignIn, type GetToken } from "./connector-sign-in";
import { socialPlatformName } from "./social-approval-copy";
import { listTeamAccounts } from "./social-client";
import { record } from "./tool-support";

/**
 * Connecting an ad platform or a social media account from chat. The admin signs in on AIsa's page, which cannot send
 * the browser back to a self-hosted Waka. So each open sign-in keeps a row, and Waka asks AIsa how it went: while the
 * link's request lasts (watchAisaSignIn) and then with the reminder schedule (checkAisaSignIns). The admin can close the
 * browser as soon as they approved access.
 */
export type AisaSignInTarget = {
  product: AisaProduct;
  platform: string;
  orgId: string;
  userId: string;
  memberId: string;
  locale: Locale;
  callId: string;
  session?: AskingSession;
};

/** The sign-in as AIsa started it for the team's profile. */
export type AisaSession = { sessionId: string; authUrl: string; profileId: string; expiresAt: number };

/** The answer to a connect request, or null when it holds no usable sign-in page. */
export function parseAisaSession(result: Record<string, unknown> | null, profileId: string): AisaSession | null {
  const { authUrl, connectSessionId, expiresAt } = result ?? {};
  if (typeof authUrl !== "string" || !authUrl.startsWith("https://") || typeof connectSessionId !== "string" || !/^[A-Za-z0-9_-]{1,120}$/.test(connectSessionId)) return null;
  const ends = typeof expiresAt === "string" ? Date.parse(expiresAt) : NaN;
  return { authUrl, profileId, sessionId: connectSessionId, expiresAt: Number.isNaN(ends) ? Date.now() + SESSION_MS : ends };
}

const SERVICE = { ads: "AIsa Ads", social: "AIsa Social" } as const;
type Owner = { product: AisaProduct; orgId: string; profileId: string };

/** Ask AIsa for a sign-in page under the team's profile. Callers check that `reconnectAccountId` is one of the team's. */
export async function requestAisaSignIn(
  config: AisaApiConfig, { product, orgId, profileId }: Owner,
  { platform, reconnectAccountId, adAccountIds, force }: { platform: string; reconnectAccountId?: string; adAccountIds?: string[]; force?: boolean },
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ profileId });
  if (reconnectAccountId) query.set("reconnectAccountId", reconnectAccountId);
  if (adAccountIds) query.set("adAccountIds", adAccountIds.join(","));
  if (force) query.set("force", "true");
  const { body } = await aisaApiRequest(config, { service: SERVICE[product], method: "GET", path: `/apis/v1/${product}/connect/${platform}`, query, orgId, signal });
  return record(body);
}

/** Callers check that the account or connection is the team's, and that an admin asked. */
export async function disconnectAisaAccount(config: AisaApiConfig, { product, orgId, id }: { product: AisaProduct; orgId: string; id: string }, signal: AbortSignal) {
  const path = `/apis/v1/${product}/${product === "ads" ? "connections" : "accounts"}/${id}`;
  await aisaApiRequest(config, { service: SERVICE[product], method: "DELETE", path, change: true, orgId, signal });
}

type OpenSignIn = AisaSession & { product: AisaProduct; orgId: string; userId: string; callbackUrl: string };

const cache = tables.chatStateCache;
const PREFIX = "aisa-sign-in";
/** How long AIsa keeps a sign-in open when it does not say. */
const SESSION_MS = 30 * 60_000;
/** AIsa may settle a sign-in shortly after its page stopped taking new ones. */
const GRACE_MS = 5 * 60_000;
/** Our own words for the reasons that say what the person did. */
export const SIGN_IN_FAILURE: Record<string, string> = {
  expired: "expired", cancelled: "denied", canceled: "denied", denied: "denied", access_denied: "denied", not_found: "identity",
};
const FAILED = new Set(["failed", "expired", "cancelled", "canceled", "error"]);

const keyOf = (callbackUrl: string) => createHash("sha256").update(callbackUrl).digest("hex");
const row = (cacheKey: string) => and(eq(cache.keyPrefix, PREFIX), eq(cache.cacheKey, cacheKey));

export function aisaPlatformName(product: AisaProduct, platform: string): string {
  return product === "ads" ? adsPlatformName(platform) : socialPlatformName(platform);
}

/** The platform connects whichever account the browser is signed in to there, without asking which one.
 * X asks for more than posting, so its text names the rest of the access. */
const TEXT: Record<Locale, { open: (platform: string, after: string) => string; after: Record<AisaProduct | "x", string> }> = {
  en: {
    open: (platform, after) => `Open the link to connect ${platform} for the team. Check first which ${platform} account this browser is signed in to: that's the one that gets connected. ${after} The link works only for a short time and only for you, so don't forward it. Once you approve access, I'll carry on here.`,
    after: { ads: "Everyone on the team can then use its ad accounts in Setall, which asks before every change.", social: "Everyone on the team can then use it to post.",
      x: "Everyone on the team can then use it in Setall. X asks you to allow more than posting: also reading and sending direct messages, liking and bookmarking posts, following accounts and hiding replies." },
  },
  zh: {
    open: (platform, after) => `打开链接，为团队连接 ${platform}。先看清这个浏览器当前登录的是哪个 ${platform} 账号：连上的就是它。${after}链接很快会失效，只供你本人使用，请不要转发。你授权后，我会在这里接着做。`,
    after: { ads: "连接后，团队里的每个人都可以在 Setall 里使用它的广告账户，每次改动前 Setall 都会先问。", social: "连接后，团队里的每个人都可以用它发帖。",
      x: "连接后，团队里的每个人都可以在 Setall 里使用它。X 请你授权的不只是发帖，还包括读取和发送私信、点赞、加书签、关注，以及隐藏回复。" },
  },
  "pt-BR": {
    open: (platform, after) => `Abra o link para conectar ${platform} para a equipe. Confira antes em qual conta do ${platform} este navegador está conectado: é essa que será vinculada. ${after} O link vale por pouco tempo e só para você, então não o encaminhe. Depois que você autorizar, eu continuo aqui.`,
    after: { ads: "Depois disso, todos da equipe poderão usar as contas de anúncios dela na Setall, que pede confirmação antes de cada alteração.", social: "Depois disso, todos da equipe poderão usá-la para postar.",
      x: "Depois disso, todos da equipe poderão usá-la na Setall. O X pede permissão para mais do que postar: também para ler e enviar mensagens diretas, curtir e salvar posts, seguir contas e ocultar respostas." },
  },
  de: {
    open: (platform, after) => `Öffnen Sie den Link, um ${platform} für das Team zu verbinden. Prüfen Sie zuerst, mit welchem ${platform}-Konto dieser Browser angemeldet ist: Genau dieses wird verbunden. ${after} Der Link gilt nur kurze Zeit und nur für Sie, leiten Sie ihn also nicht weiter. Sobald Sie den Zugriff freigegeben haben, mache ich hier weiter.`,
    after: { ads: "Danach kann jeder im Team die zugehörigen Werbekonten in Setall verwenden. Vor jeder Änderung fragt Setall nach.", social: "Danach kann jeder im Team damit posten.",
      x: "Danach kann jeder im Team es in Setall verwenden. X bittet um mehr Rechte als nur zum Posten: auch zum Lesen und Senden von Direktnachrichten, zum Liken und Merken von Beiträgen, zum Folgen von Konten und zum Ausblenden von Antworten." },
  },
};

export function aisaSignInText(product: AisaProduct, platform: string, locale: Locale): string {
  return TEXT[locale].open(aisaPlatformName(product, platform), TEXT[locale].after[product === "social" && platform === "twitter" ? "x" : product]);
}

/** The language a card's text was written in, or null for any other text. */
export function aisaSignInLocale(product: AisaProduct, platform: string, text: string): Locale | null {
  return LOCALES.find((locale) => aisaSignInText(product, platform, locale) === text) ?? null;
}

export function aisaAuthKey({ product, platform, callId }: Pick<AisaSignInTarget, "product" | "platform" | "callId">): string {
  return `${product}:${platform}:${createHash("sha256").update(callId).digest("hex").slice(0, 16)}`;
}

/** `start` runs only when the sign-in is not finished yet. Returns the connection or account that it made. */
export function aisaSignIn(target: AisaSignInTarget, { sessionId, authUrl, profileId, expiresAt }: AisaSession, env?: Record<string, string | undefined>) {
  const { product, platform, orgId, userId, memberId, locale, session } = target;
  return linkSignIn(aisaAuthKey(target), {
    userId, locale, session, displayName: aisaPlatformName(product, platform), instructions: aisaSignInText(product, platform, locale),
    link: { kind: product, orgId, userId, memberId, service: platform, scope: "team", expiresAt },
    opened: (callbackUrl) => keep({ product, orgId, userId, profileId, sessionId, authUrl, callbackUrl, expiresAt }),
  }, env);
}

async function keep(open: OpenSignIn) {
  await db.insert(cache).values({
    keyPrefix: PREFIX, cacheKey: keyOf(open.callbackUrl), value: JSON.stringify(open), expiresAt: new Date(open.expiresAt + 24 * 60 * 60_000),
  });
}

export function finishedAisaSignIn(getToken: GetToken, target: Pick<AisaSignInTarget, "product" | "platform" | "callId">): Promise<string | null> {
  return finishedLinkSignIn(getToken, aisaAuthKey(target));
}

/** Where a link's sign-in goes on, or null once it is settled or too old. */
export async function aisaSignInUrl(callbackUrl: string): Promise<string | null> {
  const found = await db.query.chatStateCache.findFirst({ where: { keyPrefix: PREFIX, cacheKey: keyOf(callbackUrl) }, columns: { value: true } });
  const open = found && JSON.parse(found.value) as OpenSignIn;
  return open && open.expiresAt > Date.now() ? open.authUrl : null;
}

/** How a sign-in ended, or null while it is open. */
export async function aisaSignInResult(config: AisaApiConfig, open: Owner & { sessionId: string }, signal: AbortSignal): Promise<Record<string, string> | null> {
  const { product, orgId, profileId, sessionId } = open;
  const { body } = await aisaApiRequest(config, {
    service: SERVICE[product], method: "GET", path: `/apis/v1/${product}/connect/sessions/${sessionId}`, orgId, signal,
  });
  const session = record(body);
  if (session?.state === "completed") {
    const id = product === "ads" ? session.connectionId : session.accountId;
    // One key serves every team, so only what sits on this team's profile counts.
    const owned = typeof id === "string" && (product === "ads"
      ? await ownedConnection(config, orgId, profileId, id, signal)
      : (await listTeamAccounts(config, orgId, profileId, signal)).some((account) => account.id === id));
    return owned ? { outcome: "connected", connection: id } : { outcome: "failed", error: "not_found" };
  }
  if (typeof session?.state !== "string" || !FAILED.has(session.state)) return null;
  const code = record(session.error)?.code;
  return { outcome: "failed", error: typeof code === "string" && /^[a-z_]{1,60}$/.test(code) ? code : session.state };
}

/** Resume the chat once AIsa settled the sign-in. True when there is nothing left to wait for. */
async function checkAisaSignIn(cacheKey: string, open: OpenSignIn, signal: AbortSignal): Promise<boolean> {
  const config = aisaApiConfigFromEnv();
  if (!config) return false;
  const result = await aisaSignInResult(config, open, signal).catch(() => null) ??
    (open.expiresAt + GRACE_MS < Date.now() ? { outcome: "failed", error: "expired" } : null);
  if (!result) return false;
  // Two checks can see the same result. Whoever takes the row delivers it.
  const taken = await db.delete(cache).where(row(cacheKey)).returning({ key: cache.cacheKey });
  if (!taken.length) return true;
  const delivery = await deliverChatConnectCallback(open.callbackUrl, result);
  // The admin has no page that could say so, so the next check tries the chat again while the sign-in is recent.
  if (delivery === "failed" && open.expiresAt + GRACE_MS > Date.now()) {
    await keep(open);
    return false;
  }
  if (result.outcome === "connected") {
    captureConversion("waka_connector_connected", open.userId, undefined, {
      org_id: open.orgId, connector: open.product === "ads" ? "aisa_ads" : "aisa_social", auth: "oauth", scope: "team", reconnect: false,
    });
  } else {
    captureProductEvent("waka_connection_failed", { userId: open.userId, orgId: open.orgId }, {
      kind: "connector", provider_class: open.product, phase: "exchange", reason: SIGN_IN_FAILURE[result.error] ?? "provider", entry_point: "chat",
    });
  }
  return true;
}

/** Look for the result right after the link was opened, for as long as its request may run. */
export async function watchAisaSignIn(callbackUrl: string, { everyMs = 3000, forMs = 50_000 } = {}): Promise<void> {
  const until = Date.now() + forMs;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, everyMs));
    const found = await db.query.chatStateCache.findFirst({ where: { keyPrefix: PREFIX, cacheKey: keyOf(callbackUrl) }, columns: { value: true } });
    if (!found || await checkAisaSignIn(keyOf(callbackUrl), JSON.parse(found.value) as OpenSignIn, AbortSignal.timeout(20_000))) return;
  }
}

/** Every open sign-in, for admins who took longer or whose link's request ended early. */
export async function checkAisaSignIns(limit = 50): Promise<void> {
  await db.delete(cache).where(and(eq(cache.keyPrefix, PREFIX), lte(cache.expiresAt, new Date())));
  const open = await db.select({ key: cache.cacheKey, value: cache.value }).from(cache)
    .where(and(eq(cache.keyPrefix, PREFIX), gt(cache.expiresAt, new Date()))).orderBy(cache.expiresAt).limit(limit);
  await Promise.allSettled(open.map(({ key, value }) => checkAisaSignIn(key, JSON.parse(value) as OpenSignIn, AbortSignal.timeout(20_000))));
}
