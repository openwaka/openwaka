import { db, managedConnectionWhere, visibleConnectionWhere } from "@waka/db";

import { escapeHtml } from "../../lib/email";
import type { ConnectScope } from "../../lib/connect-link";
import { type Locale } from "../../lib/locale";
import { memberLocale, type SignInScope } from "./connector-sign-in";

/**
 * How a connector sign-in looks in a private Telegram chat. eve's default is one English line ("Authorization required
 * for GitHub.") with a "Sign in with GitHub" button, later edited to "GitHub connected.". Waka sends a card in the member's
 * language instead and edits the same message when the sign-in ends: the button goes away and the card says the account
 * is connected (with its name) or why it is not. Other sign-ins keep eve's rendering.
 */

type Ending = "connected" | "cancelled" | "expired" | "failed";

/** A connector sign-in's eve name: connector:<service>:<scope>:<connection or new>:<call digest> (connectAuthKey). */
export function parseConnectorSignIn(name: string | undefined): { service: string; scope: SignInScope; connectionId?: string } | null {
  const parts = name?.split(":");
  if (parts?.length !== 5 || parts[0] !== "connector" || !parts[1] || !parts[3]) return null;
  const scope = parts[2];
  if (scope !== "personal" && scope !== "team" && scope !== "choose") return null;
  return { service: parts[1], scope, ...(parts[3] !== "new" && { connectionId: parts[3] }) };
}

const TEXT: Record<Locale, {
  title: Record<SignInScope, (service: string) => string>;
  body: Record<SignInScope, string>;
  note: Record<SignInScope, string>;
  button: (service: string) => string;
  scopeName: Record<ConnectScope, string>;
  ended: Record<Ending, (service: string) => string>;
  next: Record<Ending, string>;
}> = {
  zh: {
    title: { personal: (s) => `连接你的 ${s} 账号`, team: (s) => `为团队连接 ${s}`, choose: (s) => `连接 ${s}` },
    body: {
      personal: "点下面的按钮完成授权，连上后我会接着把刚才的事做完。",
      team: "点下面的按钮，用你自己的账号登录网页完成授权。",
      choose: "点下面的按钮，选好谁能用并完成授权，连上后我会接着把刚才的事做完。",
    },
    note: { personal: "链接 1 小时内有效，只供你本人使用，请不要转发。", team: "链接 1 小时内有效。", choose: "链接 1 小时内有效，只供你本人使用，请不要转发。" },
    button: (s) => `🔐 连接 ${s}`,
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
      failed: "跟我说「再连一次」，我就发新链接。",
    },
  },
  en: {
    title: { personal: (s) => `Connect your ${s} account`, team: (s) => `Connect ${s} for the team`, choose: (s) => `Connect ${s}` },
    body: {
      personal: "Tap the button below to authorize. Once you're connected, I'll pick up where we left off.",
      team: "Tap the button below and sign in to the web app with your own account to authorize.",
      choose: "Tap the button below, pick who can use it and authorize. Once you're connected, I'll pick up where we left off.",
    },
    note: { personal: "The link works for 1 hour and only for you, so don't forward it.", team: "The link works for 1 hour.", choose: "The link works for 1 hour and only for you, so don't forward it." },
    button: (s) => `🔐 Connect ${s}`,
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
      failed: "Say “connect again” and I'll send you a new link.",
    },
  },
  "pt-BR": {
    title: { personal: (s) => `Conecte sua conta ${s}`, team: (s) => `Conecte ${s} para a equipe`, choose: (s) => `Conecte ${s}` },
    body: {
      personal: "Toque no botão abaixo para autorizar. Depois de conectar, eu continuo de onde paramos.",
      team: "Toque no botão abaixo e entre no app web com a sua própria conta para autorizar.",
      choose: "Toque no botão abaixo, escolha quem pode usar e autorize. Depois de conectar, eu continuo de onde paramos.",
    },
    note: { personal: "O link vale por 1 hora e só para você, então não o encaminhe.", team: "O link vale por 1 hora.", choose: "O link vale por 1 hora e só para você, então não o encaminhe." },
    button: (s) => `🔐 Conectar ${s}`,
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
      failed: "Diga “conectar de novo” e eu envio um novo link.",
    },
  },
  de: {
    title: { personal: (s) => `${s}-Konto verbinden`, team: (s) => `${s} für das Team verbinden`, choose: (s) => `${s} verbinden` },
    body: {
      personal: "Tippen Sie unten auf die Schaltfläche, um die Verbindung freizugeben. Sobald sie steht, mache ich dort weiter, wo wir aufgehört haben.",
      team: "Tippen Sie unten auf die Schaltfläche und melden Sie sich mit Ihrem eigenen Konto in der Web-App an, um die Verbindung freizugeben.",
      choose: "Tippen Sie unten auf die Schaltfläche, wählen Sie, wer das Konto nutzen kann, und geben Sie die Verbindung frei. Sobald sie steht, mache ich dort weiter, wo wir aufgehört haben.",
    },
    note: { personal: "Der Link gilt 1 Stunde lang und nur für Sie, leiten Sie ihn also nicht weiter.", team: "Der Link gilt 1 Stunde lang.", choose: "Der Link gilt 1 Stunde lang und nur für Sie, leiten Sie ihn also nicht weiter." },
    button: (s) => `🔐 ${s} verbinden`,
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
      failed: "Schreiben Sie „noch einmal verbinden“, dann schicke ich Ihnen einen neuen Link.",
    },
  },
};

export type TelegramCard = {
  text: string;
  parse_mode: "HTML";
  reply_markup: { inline_keyboard: { text: string; url: string }[][] };
};

/** `instructions` replace the standard text: linking a chat app has its own steps. */
export function signInCard(input: { locale: Locale; scope: SignInScope; service: string; url: string; instructions?: string }): TelegramCard {
  const t = TEXT[input.locale];
  const service = escapeHtml(input.service);
  return {
    text: `🔗 <b>${t.title[input.scope](service)}</b>\n\n` +
      (input.instructions ? escapeHtml(input.instructions) : `${t.body[input.scope]}\n\n<i>${t.note[input.scope]}</i>`),
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: [[{ text: t.button(input.service), url: input.url }]] },
  };
}

/** eve's interaction outcomes, grouped the way a member reads them. */
export function signInEnding(outcome: string): Ending {
  if (outcome === "accepted") return "connected";
  if (outcome === "expired") return "expired";
  if (outcome === "declined" || outcome === "withdrawn" || outcome === "interrupted" || outcome === "abandoned") return "cancelled";
  return "failed";
}

const ICON: Record<Ending, string> = { connected: "✅", cancelled: "⚪️", expired: "⌛️", failed: "⚠️" };

export function signInEndedCard(input: {
  locale: Locale;
  scope: SignInScope;
  service: string;
  ending: Ending;
  account?: ConnectedAccount | null;
}): { text: string; parse_mode: "HTML"; reply_markup: { inline_keyboard: [] } } {
  const t = TEXT[input.locale];
  const service = escapeHtml(input.service);
  const lines = [`${ICON[input.ending]} <b>${t.ended[input.ending](service)}</b>`];
  if (input.ending === "connected") {
    const scope = input.account?.scope ?? input.scope;
    const detail = [input.account && escapeHtml(input.account.label), scope !== "choose" && t.scopeName[scope]].filter(Boolean).join(" · ");
    if (detail) lines.push(detail);
  }
  lines.push(t.next[input.ending]);
  return { text: lines.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: [] } };
}

/** How a sign-in ended, for a chat that shows no cards. */
export function signInEndedText(input: { locale: Locale; service: string; ending: Ending }): string {
  const t = TEXT[input.locale];
  return `${ICON[input.ending]} ${t.ended[input.ending](input.service)}\n${t.next[input.ending]}`;
}

/** Who a sign-in is for, from the turn's auth attributes. */
export type SignInMember = { orgId: string; userId: string };

export function signInMember(attributes: Record<string, unknown> | undefined): SignInMember | null {
  const orgId = attributes?.orgId;
  const userId = attributes?.userId;
  return typeof orgId === "string" && orgId && typeof userId === "string" && userId ? { orgId, userId } : null;
}

export async function signInLocale(member: SignInMember | null): Promise<Locale> {
  return member ? memberLocale(member.userId).catch(() => "en" as const) : "en";
}

/** An account as the connected card shows it. */
export type ConnectedAccount = { label: string; scope: ConnectScope };

/**
 * The account this sign-in connected, or null when it cannot be told apart. A reconnect names its row. A new sign-in may
 * also end on an account the member already had (picked again on the connect page, which leaves the row as it was), so
 * only an active row updated since the card was posted, or the only active account, is named. When the scope was picked
 * on the page, both scopes are searched; a teammate may touch a team account meanwhile, so two updated rows name neither.
 */
export async function connectedAccount(
  member: SignInMember,
  target: { service: string; scope: SignInScope; connectionId?: string },
  openedAt: Date,
): Promise<ConnectedAccount | null> {
  const visible = target.scope === "choose" ? managedConnectionWhere(member.orgId, member.userId) : visibleConnectionWhere(member.orgId, member.userId, target.scope);
  const where = { ...visible, provider: target.service, status: "active", accountLabel: { isNotNull: true as const } };
  const columns = { accountLabel: true, ownerMemberId: true, updatedAt: true } as const;
  try {
    const rows = target.connectionId
      ? await db.query.connection.findMany({ where: { ...where, id: target.connectionId }, columns, limit: 1 })
      : await db.query.connection.findMany({ where, orderBy: { updatedAt: "desc" }, columns, limit: 2 });
    const [newest, next] = rows;
    if (!newest?.accountLabel) return null;
    const updated = (row: { updatedAt: Date }) => row.updatedAt.getTime() >= openedAt.getTime();
    if (next && (!updated(newest) || (target.scope === "choose" && updated(next)))) return null;
    return { label: newest.accountLabel, scope: newest.ownerMemberId ? "personal" : "team" };
  } catch {
    return null;
  }
}
