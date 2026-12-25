import { db } from "@waka/db";
import { sql } from "drizzle-orm";

import { isChatAppChannel, type ChatAppChannel, type ConnectScope } from "../../lib/connect-link";
import type { Locale } from "../../lib/locale";
import { chatAppSignInInstructions } from "./chat-app-sign-in";
import { instructionsLocale, type SignInScope } from "./connector-sign-in";
import { parseConnectorSignIn, signInEnding, type ConnectedAccount, type SignInMember } from "./telegram-sign-in";

/**
 * Slack connect card rendering, cancellation, and settlement.
 *
 * - In DMs and internal rooms, Waka posts one normal Block Kit card into the thread via `chat.postMessage` (requires only
 *   `chat:write`, not `im:write`), and updates it in place via `chat.update` when the sign-in finishes, cancels, expires,
 *   or fails. In a room the card names the requester. The web page refuses the link to anyone else.
 * - Rooms requiring reply review send that card to the requester's DM by user ID, without the room's thread_ts.
 * - Failed sends fall back to a requester-only ephemeral card (`postEphemeral`). Clicking
 *   Connect or Cancel records Slack's `response_url` so the ephemeral card is replaced in place (`replace_original: true`)
 *   when settled, and a late click after settlement still replaces it immediately.
 * - A connector card holds no link: Connect creates one for the requester when pressed (slack-connect.ts), so the card
 *   works for as long as the turn waits.
 */

export type SignInEnding = "connected" | "cancelled" | "expired" | "failed";

export type ParsedSignInTarget =
  | { kind: "connector"; service: string; scope: SignInScope; connectionId?: string }
  | { kind: "chat-app"; channel: ChatAppChannel; scope: ConnectScope };

export const SLACK_SIGN_IN_OPEN_ACTION_ID = "waka_sign_in:open";
/** The link button in the private message that pressing Connect creates. Its value is the link's nonce. */
export const SLACK_SIGN_IN_PAGE_ACTION_ID = "waka_sign_in:page";
export const SLACK_SIGN_IN_CANCEL_ACTION_ID = "waka_sign_in:cancel";

const RESPONSE_URL_PREFIX = "slack-sign-in-response-url";
const SETTLED_CARD_PREFIX = "slack-sign-in-settled";
const RESPONSE_URL_TTL_MS = 35 * 60 * 1000;
const SETTLED_CARD_TTL_MS = 60 * 60 * 1000;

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
  kind: "connector" | "chat-app";
  provider: string;
  serviceName: string;
  scope: SignInScope;
  connectionId?: string;
  openedAt: string;
  locale: Locale;
  member: SignInMember | null;
  slackUserId?: string;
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
  return null;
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
  /** Under the title of a card whose link is created when Connect is pressed. */
  hint: Record<SignInScope, string>;
  connectButton: (service: string) => string;
  cancelButton: string;
  waiting: (requester: string) => string;
  scopeName: Record<ConnectScope, string>;
  ended: Record<SignInEnding, (service: string) => string>;
  next: Record<SignInEnding, string>;
  /** Connected, but by the web account the person just got, which the waiting turn cannot use. */
  resend: string;
  resumingStatus: (service: string) => string;
}> = {
  zh: {
    title: { personal: (s) => `连接你的 ${s} 账号`, team: (s) => `为团队连接 ${s}`, choose: (s) => `连接 ${s}` },
    hint: {
      personal: "点「连接」获取只供你本人使用的登录链接。连接后我会接着把刚才的事做完。",
      team: "点「连接」获取登录链接，用你自己的 Waka 账号登录网页，为团队连接。",
      choose: "点「连接」获取只供你本人使用的登录链接，在页面上选仅自己用还是全团队用。连接后我会接着把刚才的事做完。",
    },
    connectButton: (s) => `连接 ${s}`,
    cancelButton: "取消",
    waiting: (who) => `等待 ${who} 连接，链接只对本人有效。`,
    scopeName: { personal: "个人账号", team: "团队账号" },
    ended: {
      connected: (s) => `${s} 已连接`,
      cancelled: (s) => `已取消连接 ${s}`,
      expired: (s) => `连接 ${s} 的链接已过期`,
      failed: (s) => `没能连上 ${s}`,
    },
    next: {
      connected: "正在接着处理你刚才的请求…",
      cancelled: "需要时再让我连接就行。",
      expired: "需要时让我再发一个新链接。",
      failed: "可以再试一次，或者在网页的集成页里连接。",
    },
    resend: "把刚才的请求再发一次，我就会用上它。",
    resumingStatus: (s) => `已连接 ${s}，正在继续处理…`,
  },
  en: {
    title: { personal: (s) => `Connect your ${s} account`, team: (s) => `Connect ${s} for the team`, choose: (s) => `Connect ${s}` },
    hint: {
      personal: "Press Connect to get a sign-in link that works only for you. Once you connect, I'll pick up where we left off.",
      team: "Press Connect to get a sign-in link, then sign in to the web app with your own Waka account to connect it for the team.",
      choose: "Press Connect to get a sign-in link that works only for you, and pick there whether it's only for you or for the whole team. Once you connect, I'll pick up where we left off.",
    },
    connectButton: (s) => `Connect ${s}`,
    cancelButton: "Cancel",
    waiting: (who) => `Waiting for ${who} to connect. The link works only for them.`,
    scopeName: { personal: "Personal account", team: "Team account" },
    ended: {
      connected: (s) => `${s} connected`,
      cancelled: (s) => `${s} connection cancelled`,
      expired: (s) => `The ${s} link expired`,
      failed: (s) => `Couldn't connect ${s}`,
    },
    next: {
      connected: "Picking up your request now…",
      cancelled: "Ask me again whenever you need it.",
      expired: "Ask me for a new link whenever you need it.",
      failed: "Try again, or connect it from Integrations in the web app.",
    },
    resend: "Send me your request again and I'll use it.",
    resumingStatus: (s) => `Connected to ${s}. Resuming…`,
  },
  "pt-BR": {
    title: { personal: (s) => `Conecte sua conta ${s}`, team: (s) => `Conecte ${s} para a equipe`, choose: (s) => `Conecte ${s}` },
    hint: {
      personal: "Clique em Conectar para receber um link de login que só funciona para você. Depois de conectar, eu continuo de onde paramos.",
      team: "Clique em Conectar para receber um link de login e entre no app web com a sua própria conta Waka para conectar para a equipe.",
      choose: "Clique em Conectar para receber um link de login que só funciona para você e escolha lá se é só para você ou para toda a equipe. Depois de conectar, eu continuo de onde paramos.",
    },
    connectButton: (s) => `Conectar ${s}`,
    cancelButton: "Cancelar",
    waiting: (who) => `Aguardando ${who} conectar. O link só funciona para essa pessoa.`,
    scopeName: { personal: "Conta pessoal", team: "Conta da equipe" },
    ended: {
      connected: (s) => `${s} conectado`,
      cancelled: (s) => `Conexão com ${s} cancelada`,
      expired: (s) => `O link do ${s} expirou`,
      failed: (s) => `Não foi possível conectar ${s}`,
    },
    next: {
      connected: "Continuando seu pedido agora…",
      cancelled: "É só me pedir de novo quando precisar.",
      expired: "Peça um novo link quando precisar.",
      failed: "Tente de novo ou conecte pela página Integrações do app web.",
    },
    resend: "Envie seu pedido de novo e eu uso esta conta.",
    resumingStatus: (s) => `${s} conectado. Continuando…`,
  },
  de: {
    title: { personal: (s) => `${s}-Konto verbinden`, team: (s) => `${s} für das Team verbinden`, choose: (s) => `${s} verbinden` },
    hint: {
      personal: "Klicken Sie auf „Verbinden“, um einen Anmeldelink zu erhalten, der nur für Sie gilt. Sobald die Verbindung steht, mache ich dort weiter, wo wir aufgehört haben.",
      team: "Klicken Sie auf „Verbinden“, um einen Anmeldelink zu erhalten, und melden Sie sich mit Ihrem eigenen Waka-Konto in der Web-App an, um das Konto für das Team zu verbinden.",
      choose: "Klicken Sie auf „Verbinden“, um einen Anmeldelink zu erhalten, der nur für Sie gilt, und wählen Sie dort, ob nur Sie oder das ganze Team das Konto nutzen. Sobald die Verbindung steht, mache ich dort weiter, wo wir aufgehört haben.",
    },
    connectButton: (s) => `${s} verbinden`,
    cancelButton: "Abbrechen",
    waiting: (who) => `Wartet auf ${who}. Der Link funktioniert nur für diese Person.`,
    scopeName: { personal: "Persönliches Konto", team: "Team-Konto" },
    ended: {
      connected: (s) => `${s} verbunden`,
      cancelled: (s) => `Verbindung mit ${s} abgebrochen`,
      expired: (s) => `Der Link für ${s} ist abgelaufen`,
      failed: (s) => `${s} konnte nicht verbunden werden`,
    },
    next: {
      connected: "Ich mache mit Ihrer Anfrage weiter…",
      cancelled: "Fragen Sie einfach erneut, wenn Sie so weit sind.",
      expired: "Fordern Sie einen neuen Link an, wenn Sie so weit sind.",
      failed: "Versuchen Sie es erneut oder verbinden Sie den Dienst auf der Seite „Integrationen“ in der Web-App.",
    },
    resend: "Senden Sie mir Ihre Anfrage noch einmal, dann nutze ich es.",
    resumingStatus: (s) => `${s} verbunden. Es geht weiter…`,
  },
};

const ICON: Record<SignInEnding, string> = {
  connected: ":white_check_mark:",
  cancelled: ":white_circle:",
  expired: ":hourglass:",
  failed: ":warning:",
};

export function slackSignInOpenCard(input: {
  locale: Locale;
  scope: SignInScope;
  service: string;
  instructions?: string;
  /** Left out when pressing Connect creates the link. */
  url?: string;
  interactionId: string;
  cancel?: SlackSignInCancelPayload;
  /** In a shared room, the person the link works for. */
  requester?: string;
}): SlackSignInCardPayload {
  const t = COPY[input.locale];
  const service = escapeMrkdwn(input.service);
  const title = t.title[input.scope](service);
  const instructions = input.url ? input.instructions : t.hint[input.scope];
  const body = [`*${title}*`, instructions && escapeMrkdwn(instructions), input.requester && t.waiting(`<@${input.requester}>`)]
    .filter(Boolean).join("\n\n");
  const elements: Record<string, unknown>[] = [
    {
      type: "button",
      action_id: SLACK_SIGN_IN_OPEN_ACTION_ID,
      text: { type: "plain_text", text: truncatePlainText(t.connectButton(input.service)) },
      ...(input.url && { url: input.url }),
      value: input.interactionId,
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
    text: instructions ? `${title}: ${instructions}` : title,
  };
}

export function slackSignInEndedCard(input: {
  locale: Locale;
  scope: SignInScope;
  service: string;
  ending: SignInEnding;
  account?: ConnectedAccount | null;
  /** The turn stopped although the account is connected: the person sends the request again. */
  resend?: boolean;
}): SlackSignInCardPayload {
  const t = COPY[input.locale];
  const service = escapeMrkdwn(input.service);
  const headline = `${ICON[input.ending]} *${t.ended[input.ending](service)}*`;
  const lines = [headline];
  if (input.ending === "connected") {
    const scope = input.account?.scope ?? input.scope;
    const detail = [input.account && escapeMrkdwn(input.account.label), scope !== "choose" && t.scopeName[scope]].filter(Boolean).join(" · ");
    if (detail) lines.push(detail);
  }
  lines.push(input.resend ? t.resend : t.next[input.ending]);
  return {
    blocks: [{ type: "section", text: { type: "mrkdwn", text: lines.join("\n") } }],
    text: `${t.ended[input.ending](input.service)}${input.ending === "connected" && input.account ? ` (${input.account.label})` : ""}`,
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
