import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import { CONNECT_LINK_TTL_MS, isAisaProduct, isChatAppChannel, type AisaProduct, type ChatAppChannel, type ConnectScope } from "../../lib/connect-link";
import type { Locale } from "../../lib/locale";
import { aisaSignInLocale } from "./aisa-sign-in";
import { chatAppSignInInstructions } from "./chat-app-sign-in";
import { instructionsLocale, type SignInScope } from "./connector-sign-in";
import { reviewModalCopy } from "./slack-review-modal";
import { parseConnectorSignIn, signInEnding, signInPageLabel, type ConnectedAccount, type SignInEnding, type SignInMember } from "./telegram-sign-in";

/**
 * Slack connect card rendering, cancellation, and settlement.
 *
 * - In DMs and internal rooms, Waka posts one normal Block Kit card into the thread via `chat.postMessage` (requires only
 *   `chat:write`, not `im:write`), and updates it in place via `chat.update` when the sign-in finishes, cancels, expires,
 *   or fails. In a room the card names the requester and holds no link. Pressing it opens a dialog with the link for
 *   that person only: Slack signs who pressed, so this also works for a member without a web login.
 * - Rooms requiring reply review send that card to the requester's DM by user ID, without the room's thread_ts.
 * - Failed sends fall back to a requester-only ephemeral card (`postEphemeral`). Clicking
 *   Connect or Cancel records Slack's `response_url` so the ephemeral card is replaced in place (`replace_original: true`)
 *   when settled, and a late click after settlement still replaces it immediately.
 */

export type ParsedSignInTarget =
  | { kind: "connector"; service: string; scope: SignInScope; connectionId?: string }
  | { kind: "chat-app"; channel: ChatAppChannel; scope: ConnectScope }
  | { kind: AisaProduct; service: string; scope: "team" };

export const SLACK_SIGN_IN_OPEN_ACTION_ID = "waka_sign_in:open";
export const SLACK_SIGN_IN_CANCEL_ACTION_ID = "waka_sign_in:cancel";

const SLACK_SIGN_IN_PAGE_ACTION_ID = "waka_sign_in:page";

const RESPONSE_URL_PREFIX = "slack-sign-in-response-url";
const SETTLED_CARD_PREFIX = "slack-sign-in-settled";
const LINK_PREFIX = "slack-sign-in-link";
const RESPONSE_URL_TTL_MS = 35 * 60 * 1000;
const SETTLED_CARD_TTL_MS = 60 * 60 * 1000;
/** Kept long after the link itself expired, so that pressing an old card can still say so. */
const LINK_ROW_TTL_MS = 30 * 24 * 60 * 60 * 1000;

export type SlackSignInCancelPayload = {
  channelId: string;
  threadTs?: string;
  turnId: string;
  interactionId: string;
  userId: string;
};

export type SlackSignInCardPayload = {
  blocks: Record<string, unknown>[];
  text: string;
};

type TrackedSlackSignIn = {
  /** "dm" is a posted message tracked by an earlier release. */
  mode: "message" | "dm" | "ephemeral";
  channelId: string;
  /** Message ts of the DM card (mode === "dm"). */
  ts?: string;
  kind: ParsedSignInTarget["kind"];
  provider: string;
  serviceName: string;
  scope: SignInScope;
  connectionId?: string;
  openedAt: string;
  locale: Locale;
  member: SignInMember | null;
  slackUserId?: string;
  /** The sign-in link of a card in a DM. A room's link stays out of the card (storeSlackSignInLink). */
  url?: string;
};

export type SlackSignInState = {
  wakaSignIns?: Record<string, TrackedSlackSignIn>;
};

export function parseChatAppSignIn(name: string | undefined): { channel: ChatAppChannel; scope: ConnectScope } | null {
  const parts = name?.split(":");
  if (parts?.length !== 3 || parts[0] !== "chat-app" || !parts[2]) return null;
  if (!isChatAppChannel(parts[1]!)) return null;
  return { channel: parts[1]!, scope: parts[1] === "slack" ? "team" : "personal" };
}

export function parseSignInTarget(name: string | undefined): ParsedSignInTarget | null {
  const connector = parseConnectorSignIn(name);
  if (connector) return { kind: "connector", ...connector };
  const chatApp = parseChatAppSignIn(name);
  if (chatApp) return { kind: "chat-app", ...chatApp };
  const [product, platform, call, ...rest] = name?.split(":") ?? [];
  if (isAisaProduct(product) && platform && call && !rest.length) return { kind: product, service: platform, scope: "team" };
  return null;
}

/** The service's ID when the sign-in brings no name of its own. */
export function signInProvider(target: ParsedSignInTarget): string {
  return target.kind === "chat-app" ? target.channel : target.service;
}

/** How product analytics name what a sign-in connects. */
export function signInClass(target: ParsedSignInTarget) {
  if (target.kind === "chat-app") return { kind: "channel", provider_class: target.channel } as const;
  return { kind: "connector", provider_class: target.kind === "connector" ? "catalog" : target.kind } as const;
}

export function resolveSignInLocale(
  instructions: string | undefined,
  target: ParsedSignInTarget,
  serviceName: string,
  fallback: Locale,
): Locale {
  if (target.kind === "connector") {
    return instructionsLocale(instructions, serviceName, target.scope) ?? fallback;
  }
  if (target.kind !== "chat-app") return aisaSignInLocale(target.kind, target.service, instructions ?? "") ?? fallback;
  if (instructions) {
    const locales: Locale[] = ["zh", "en", "pt-BR", "de"];
    const matched = locales.find((locale) => chatAppSignInInstructions(target.channel, locale) === instructions);
    if (matched) return matched;
  }
  return fallback;
}

function escapeMrkdwn(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function truncatePlainText(value: string, max = 75): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}

const COPY: Record<Locale, {
  title: Record<SignInScope, (service: string) => string>;
  connectButton: (service: string) => string;
  cancelButton: string;
  waiting: (requester: string) => string;
  scopeName: Record<ConnectScope, string>;
  ended: Record<SignInEnding, (service: string) => string>;
  next: Record<SignInEnding, string>;
  resumingStatus: (service: string) => string;
}> = {
  zh: {
    title: { personal: (s) => `连接你的 ${s} 账号`, team: (s) => `为团队连接 ${s}`, choose: (s) => `连接 ${s}` },
    connectButton: (s) => `连接 ${s}`,
    cancelButton: "取消",
    waiting: (who) => `等待 ${who} 点按钮连接，其他人点了不会打开。`,
    scopeName: { personal: "个人账号", team: "团队账号" },
    ended: {
      connected: (s) => `${s} 已连接`,
      cancelled: (s) => `已取消连接 ${s}`,
      expired: (s) => `连接 ${s} 的链接已过期`,
      failed: (s) => `没能连上 ${s}`,
      later: (s) => `${s} 还没连上`,
    },
    next: {
      connected: "正在接着处理你刚才的请求…",
      cancelled: "需要时再让我连接就行。",
      expired: "跟我说「再试一次」，我就重新发按钮。",
      failed: "跟我说「再试一次」，我就重新发按钮。",
      later: "我先看你的新消息。链接还能用，连好后我会在这里告诉你。",
    },
    resumingStatus: (s) => `已连接 ${s}，正在继续处理…`,
  },
  en: {
    title: { personal: (s) => `Connect your ${s} account`, team: (s) => `Connect ${s} for the team`, choose: (s) => `Connect ${s}` },
    connectButton: (s) => `Connect ${s}`,
    cancelButton: "Cancel",
    waiting: (who) => `Waiting for ${who} to connect. The button works only for them.`,
    scopeName: { personal: "Personal account", team: "Team account" },
    ended: {
      connected: (s) => `${s} connected`,
      cancelled: (s) => `${s} connection cancelled`,
      expired: (s) => `The ${s} link expired`,
      failed: (s) => `Couldn't connect ${s}`,
      later: (s) => `${s} isn't connected yet`,
    },
    next: {
      connected: "Picking up your request now…",
      cancelled: "Ask me again whenever you need it.",
      expired: "Say “try again” and I'll send a new button.",
      failed: "Say “try again” and I'll send a new button.",
      later: "I'm answering your new message first. The link still works, and I'll tell you here once it's connected.",
    },
    resumingStatus: (s) => `Connected to ${s}. Resuming…`,
  },
  "pt-BR": {
    title: { personal: (s) => `Conecte sua conta ${s}`, team: (s) => `Conecte ${s} para a equipe`, choose: (s) => `Conecte ${s}` },
    connectButton: (s) => `Conectar ${s}`,
    cancelButton: "Cancelar",
    waiting: (who) => `Aguardando ${who} conectar. O botão só funciona para essa pessoa.`,
    scopeName: { personal: "Conta pessoal", team: "Conta da equipe" },
    ended: {
      connected: (s) => `${s} conectado`,
      cancelled: (s) => `Conexão com ${s} cancelada`,
      expired: (s) => `O link do ${s} expirou`,
      failed: (s) => `Não foi possível conectar ${s}`,
      later: (s) => `${s} ainda não está conectado`,
    },
    next: {
      connected: "Continuando seu pedido agora…",
      cancelled: "É só me pedir de novo quando precisar.",
      expired: "Diga “tentar de novo” e eu envio um novo botão.",
      failed: "Diga “tentar de novo” e eu envio um novo botão.",
      later: "Vou responder primeiro à sua nova mensagem. O link continua valendo, e eu aviso aqui quando estiver conectado.",
    },
    resumingStatus: (s) => `${s} conectado. Continuando…`,
  },
  de: {
    title: { personal: (s) => `${s}-Konto verbinden`, team: (s) => `${s} für das Team verbinden`, choose: (s) => `${s} verbinden` },
    connectButton: (s) => `${s} verbinden`,
    cancelButton: "Abbrechen",
    waiting: (who) => `Wartet auf ${who}. Die Schaltfläche funktioniert nur für diese Person.`,
    scopeName: { personal: "Persönliches Konto", team: "Team-Konto" },
    ended: {
      connected: (s) => `${s} verbunden`,
      cancelled: (s) => `Verbindung mit ${s} abgebrochen`,
      expired: (s) => `Der Link für ${s} ist abgelaufen`,
      failed: (s) => `${s} konnte nicht verbunden werden`,
      later: (s) => `${s} ist noch nicht verbunden`,
    },
    next: {
      connected: "Ich mache mit Ihrer Anfrage weiter…",
      cancelled: "Fragen Sie einfach erneut, wenn Sie so weit sind.",
      expired: "Schreiben Sie „noch einmal versuchen“, dann schicke ich Ihnen eine neue Schaltfläche.",
      failed: "Schreiben Sie „noch einmal versuchen“, dann schicke ich Ihnen eine neue Schaltfläche.",
      later: "Ich antworte zuerst auf Ihre neue Nachricht. Der Link gilt weiter, und ich melde mich hier, sobald die Verbindung steht.",
    },
    resumingStatus: (s) => `${s} verbunden. Es geht weiter…`,
  },
};

const ICON: Record<SignInEnding, string> = {
  connected: ":white_check_mark:",
  cancelled: ":white_circle:",
  expired: ":hourglass:",
  failed: ":warning:",
  later: ":hourglass_flowing_sand:",
};

export function slackSignInOpenCard(input: {
  locale: Locale;
  scope: SignInScope;
  service: string;
  instructions?: string;
  url: string;
  interactionId?: string;
  cancel?: SlackSignInCancelPayload;
  /** In a shared room, the person it waits for. That card holds no link: pressing it opens slackSignInModal for them. */
  requester?: string;
}): SlackSignInCardPayload {
  const t = COPY[input.locale];
  const service = escapeMrkdwn(input.service);
  const title = t.title[input.scope](service);
  const body = [`*${title}*`, input.requester ? t.waiting(`<@${input.requester}>`) : input.instructions && escapeMrkdwn(input.instructions)]
    .filter(Boolean).join("\n\n");
  const elements: Record<string, unknown>[] = [
    {
      type: "button",
      action_id: SLACK_SIGN_IN_OPEN_ACTION_ID,
      text: { type: "plain_text", text: truncatePlainText(t.connectButton(input.service)) },
      ...(input.requester ? {} : { url: input.url }),
      ...(input.interactionId ? { value: input.interactionId } : {}),
      style: "primary",
    },
  ];
  if (input.cancel) {
    elements.push({
      type: "button",
      action_id: SLACK_SIGN_IN_CANCEL_ACTION_ID,
      text: { type: "plain_text", text: t.cancelButton },
      value: JSON.stringify(input.cancel),
    });
  }
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: body } },
      { type: "actions", elements },
    ],
    text: input.instructions && !input.requester ? `${title}: ${input.instructions}` : title,
  };
}

/** A room card's link, kept on the server because anyone in the room can read what the card itself holds. */
export type SlackSignInLink = {
  slackUserId: string; url: string; locale: Locale; scope: SignInScope; service: string; instructions?: string;
  expiresAt: number;
  /** The dialog last opened for the person, to finish along with the card. */
  viewId?: string;
};

function modalView(locale: Locale, blocks: Record<string, unknown>[]) {
  return { type: "modal", title: { type: "plain_text", text: "Setall" }, close: { type: "plain_text", text: reviewModalCopy[locale].close }, blocks };
}

/** What the requester alone sees after pressing a room card. */
export function slackSignInModal(link: SlackSignInLink) {
  return modalView(link.locale, slackSignInOpenCard(link).blocks);
}

export function slackSignInEndedModal(locale: Locale, ended: SlackSignInCardPayload) {
  return modalView(locale, ended.blocks);
}

export async function storeSlackSignInLink(interactionId: string, input: Omit<SlackSignInLink, "expiresAt">): Promise<void> {
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${LINK_PREFIX} AND expires_at <= now()`);
  const link: SlackSignInLink = { ...input, expiresAt: Date.now() + CONNECT_LINK_TTL_MS };
  const expiresAt = new Date(Date.now() + LINK_ROW_TTL_MS).toISOString();
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${LINK_PREFIX}, ${interactionId}, ${JSON.stringify(link)}, ${expiresAt})
    ON CONFLICT (key_prefix, cache_key) DO NOTHING
  `);
}

export async function readSlackSignInLink(interactionId: string): Promise<SlackSignInLink | null> {
  const rows = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache WHERE key_prefix = ${LINK_PREFIX} AND cache_key = ${interactionId} AND expires_at > now()
  `, "objects");
  return rows[0] ? JSON.parse(rows[0].value) as SlackSignInLink : null;
}

/** Remember the open dialog. A link that ended meanwhile is gone, and stays gone. */
export async function rememberSlackSignInView(interactionId: string, link: SlackSignInLink, viewId: string): Promise<void> {
  await db.execute(sql`
    UPDATE chat_state_cache SET value = ${JSON.stringify({ ...link, viewId })} WHERE key_prefix = ${LINK_PREFIX} AND cache_key = ${interactionId}
  `);
}

export async function takeSlackSignInLink(interactionId: string): Promise<SlackSignInLink | null> {
  const rows = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache WHERE key_prefix = ${LINK_PREFIX} AND cache_key = ${interactionId} RETURNING value
  `, "objects");
  return rows[0] ? JSON.parse(rows[0].value) as SlackSignInLink : null;
}

export function slackSignInEndedCard(input: {
  locale: Locale;
  scope: SignInScope;
  service: string;
  ending: SignInEnding;
  account?: ConnectedAccount | null;
  /** In a shared room, a personal account's name stays out: it is often an email address. So does every link. */
  shared?: boolean;
  /** The sign-in link while it still works ("later"), or the service's page (signInRetryPage). */
  url?: string | null;
  /** Finds a room card's link while it still works. */
  interactionId?: string;
}): SlackSignInCardPayload {
  const t = COPY[input.locale];
  const service = escapeMrkdwn(input.service);
  const headline = `${ICON[input.ending]} *${t.ended[input.ending](service)}*`;
  const lines = [headline];
  const label = input.shared && input.account?.scope === "personal" ? undefined : input.account?.label;
  if (input.ending === "connected") {
    const scope = input.account?.scope ?? input.scope;
    const detail = [label && escapeMrkdwn(label), scope !== "choose" && t.scopeName[scope]].filter(Boolean).join(" · ");
    if (detail) lines.push(detail);
  }
  lines.push(t.next[input.ending]);
  const url = input.shared ? undefined : input.url;
  const button = input.ending === "later"
    ? { action_id: SLACK_SIGN_IN_OPEN_ACTION_ID, label: t.connectButton(input.service), value: input.interactionId }
    : url && { action_id: SLACK_SIGN_IN_PAGE_ACTION_ID, label: signInPageLabel(input.locale, input.service), value: undefined };
  return {
    blocks: [
      { type: "section", text: { type: "mrkdwn", text: lines.join("\n") } },
      ...(button ? [{ type: "actions", elements: [{
        type: "button", action_id: button.action_id, text: { type: "plain_text", text: truncatePlainText(button.label) },
        ...(url && { url }), ...(button.value && { value: button.value }),
      }] }] : []),
    ],
    text: `${t.ended[input.ending](input.service)}${input.ending === "connected" && label ? ` (${label})` : ""}`,
  };
}

export function slackSignInResumingStatus(locale: Locale, service: string): string {
  return COPY[locale].resumingStatus(service);
}

export function parseSlackSignInCancelPayload(raw: string | undefined): SlackSignInCancelPayload | null {
  if (typeof raw !== "string") return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const { channelId, threadTs, turnId, interactionId, userId } = parsed as Record<string, unknown>;
  if (typeof channelId !== "string" || !channelId || typeof turnId !== "string" || !turnId ||
      typeof interactionId !== "string" || !interactionId || typeof userId !== "string" || !userId) {
    return null;
  }
  if (threadTs !== undefined && typeof threadTs !== "string") return null;
  return { channelId, ...(threadTs ? { threadTs } : {}), turnId, interactionId, userId };
}

export function isTrustedSlackResponseUrl(raw: string | undefined, env: NodeJS.ProcessEnv = process.env): raw is string {
  if (typeof raw !== "string" || !raw) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === "https:" && (url.hostname === "hooks.slack.com" || url.hostname.endsWith(".slack.com"))) {
    return true;
  }
  const fake = env.NODE_ENV !== "production" ? env.WAKA_E2E_SLACK_ORIGIN : undefined;
  if (!fake) return false;
  try {
    return url.origin === new URL(fake).origin;
  } catch {
    return false;
  }
}

export async function storeSlackSignInResponseUrl(
  interactionId: string,
  responseUrl: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  if (!interactionId || !isTrustedSlackResponseUrl(responseUrl, env)) return false;
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${RESPONSE_URL_PREFIX} AND expires_at <= now()`);
  const expiresAt = new Date(Date.now() + RESPONSE_URL_TTL_MS).toISOString();
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${RESPONSE_URL_PREFIX}, ${interactionId}, ${responseUrl}, ${expiresAt})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
  return true;
}

export async function consumeSlackSignInResponseUrl(interactionId: string): Promise<string | null> {
  if (!interactionId) return null;
  const rows = await db.execute<{ value: string }>(sql`
    DELETE FROM chat_state_cache
    WHERE key_prefix = ${RESPONSE_URL_PREFIX} AND cache_key = ${interactionId} AND expires_at > now()
    RETURNING value
  `, "objects");
  return typeof rows[0]?.value === "string" ? rows[0].value : null;
}

export async function storeSlackSignInSettled(interactionId: string, payload: SlackSignInCardPayload): Promise<void> {
  if (!interactionId) return;
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix = ${SETTLED_CARD_PREFIX} AND expires_at <= now()`);
  const expiresAt = new Date(Date.now() + SETTLED_CARD_TTL_MS).toISOString();
  await db.execute(sql`
    INSERT INTO chat_state_cache (key_prefix, cache_key, value, expires_at)
    VALUES (${SETTLED_CARD_PREFIX}, ${interactionId}, ${JSON.stringify(payload)}, ${expiresAt})
    ON CONFLICT (key_prefix, cache_key) DO UPDATE SET value = EXCLUDED.value, expires_at = EXCLUDED.expires_at
  `);
}

export async function readSlackSignInSettled(interactionId: string): Promise<SlackSignInCardPayload | null> {
  if (!interactionId) return null;
  const rows = await db.execute<{ value: string }>(sql`
    SELECT value FROM chat_state_cache
    WHERE key_prefix = ${SETTLED_CARD_PREFIX} AND cache_key = ${interactionId} AND expires_at > now()
  `, "objects");
  const raw = rows[0]?.value;
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as Partial<SlackSignInCardPayload>;
    return Array.isArray(parsed.blocks) && typeof parsed.text === "string"
      ? { blocks: parsed.blocks as Record<string, unknown>[], text: parsed.text }
      : null;
  } catch {
    return null;
  }
}

export async function postSlackSignInCard(input: {
  botToken: string;
  channelId: string;
  threadTs?: string;
  card: SlackSignInCardPayload;
  fetchFn?: typeof fetch;
  env?: Record<string, string | undefined>;
}): Promise<{ channelId: string; ts?: string } | null> {
  const apiBase = (input.env?.SLACK_API_URL?.trim() || "https://slack.com/api/").replace(/\/?$/, "/");
  const fetchFn = input.fetchFn ?? fetch;
  try {
    const response = await fetchFn(`${apiBase}chat.postMessage`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${input.botToken}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        channel: input.channelId,
        ...(input.threadTs ? { thread_ts: input.threadTs } : {}),
        blocks: input.card.blocks,
        text: input.card.text,
        unfurl_links: false,
        unfurl_media: false,
      }),
    });
    const data = await response.json().catch(() => null) as { ok?: unknown; channel?: unknown; ts?: unknown } | null;
    if (!response.ok || data?.ok !== true) return null;
    const channelId = typeof data.channel === "string" && data.channel ? data.channel : input.channelId;
    const ts = typeof data.ts === "string" && data.ts ? data.ts : undefined;
    return { channelId, ts };
  } catch {
    return null;
  }
}

async function postSlackResponse(responseUrl: string, body: Record<string, unknown>, fetchFn: typeof fetch, env: NodeJS.ProcessEnv): Promise<boolean> {
  if (!isTrustedSlackResponseUrl(responseUrl, env)) return false;
  try {
    const response = await fetchFn(responseUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export function deliverSlackSignInResponseUrl(
  responseUrl: string,
  payload: SlackSignInCardPayload,
  fetchFn: typeof fetch = fetch,
  env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return postSlackResponse(responseUrl, { replace_original: true, blocks: payload.blocks, text: payload.text }, fetchFn, env);
}

/** Tell only the person who pressed a button something, and leave the card as it is. */
export function postSlackResponseNotice(
  responseUrl: string, text: string, fetchFn: typeof fetch = fetch, env: NodeJS.ProcessEnv = process.env,
): Promise<boolean> {
  return postSlackResponse(responseUrl, { response_type: "ephemeral", replace_original: false, text }, fetchFn, env);
}

export { signInEnding };
