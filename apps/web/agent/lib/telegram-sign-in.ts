import { db, visibleConnectionWhere } from "@waka/db";

import { escapeHtml } from "../../lib/email";
import { type Locale } from "../../lib/locale";
import { memberLocale } from "./connector-sign-in";

/**
 * How a connector sign-in looks in a private Telegram chat. eve's default is one English line ("Authorization required
 * for GitHub.") with a "Sign in with GitHub" button, later edited to "GitHub connected.". Waka sends a card in the member's
 * language instead and edits the same message when the sign-in ends: the button goes away and the card says the account
 * is connected (with its name) or why it is not. Other sign-ins keep eve's rendering.
 */

type Scope = "personal" | "team";
type Ending = "connected" | "cancelled" | "expired" | "failed";

/** A connector sign-in's eve name: connector:<service>:<scope>:<connection or new>:<call digest> (connectAuthKey). */
export function parseConnectorSignIn(name: string | undefined): { service: string; scope: Scope; connectionId?: string } | null {
  const parts = name?.split(":");
  if (parts?.length !== 5 || parts[0] !== "connector" || !parts[1] || !parts[3]) return null;
  const scope = parts[2];
  if (scope !== "personal" && scope !== "team") return null;
  return { service: parts[1], scope, ...(parts[3] !== "new" && { connectionId: parts[3] }) };
}

const TEXT: Record<Locale, {
  title: Record<Scope, (service: string) => string>;
  body: Record<Scope, string>;
  note: Record<Scope, string>;
  button: (service: string) => string;
  scopeName: Record<Scope, string>;
  ended: Record<Ending, (service: string) => string>;
  next: Record<Ending, string>;
}> = {
  zh: {
    title: { personal: (s) => `连接你的 ${s} 账号`, team: (s) => `为团队连接 ${s}` },
    body: {
      personal: "点下面的按钮完成授权，连上后我会接着把刚才的事做完。",
      team: "点下面的按钮，用你自己的账号登录网页完成授权。",
    },
    note: { personal: "链接 1 小时内有效，只供你本人使用，请不要转发。", team: "链接 1 小时内有效。" },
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
      failed: "可以再试一次，或者在网页的集成页里连接。",
    },
  },
  en: {
    title: { personal: (s) => `Connect your ${s} account`, team: (s) => `Connect ${s} for the team` },
    body: {
      personal: "Tap the button below to authorize. Once you're connected, I'll pick up where we left off.",
      team: "Tap the button below and sign in to the web app with your own account to authorize.",
    },
    note: { personal: "The link works for 1 hour and only for you, so don't forward it.", team: "The link works for 1 hour." },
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
      failed: "Try again, or connect it from Integrations in the web app.",
    },
  },
  "pt-BR": {
    title: { personal: (s) => `Conecte sua conta ${s}`, team: (s) => `Conecte ${s} para a equipe` },
    body: {
      personal: "Toque no botão abaixo para autorizar. Depois de conectar, eu continuo de onde paramos.",
      team: "Toque no botão abaixo e entre no app web com a sua própria conta para autorizar.",
    },
    note: { personal: "O link vale por 1 hora e só para você, então não o encaminhe.", team: "O link vale por 1 hora." },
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
      failed: "Tente de novo ou conecte pela página Integrações do app web.",
    },
  },
  de: {
    title: { personal: (s) => `${s}-Konto verbinden`, team: (s) => `${s} für das Team verbinden` },
    body: {
      personal: "Tippen Sie unten auf die Schaltfläche, um die Verbindung freizugeben. Sobald sie steht, mache ich dort weiter, wo wir aufgehört haben.",
      team: "Tippen Sie unten auf die Schaltfläche und melden Sie sich mit Ihrem eigenen Konto in der Web-App an, um die Verbindung freizugeben.",
    },
    note: { personal: "Der Link gilt 1 Stunde lang und nur für Sie, leiten Sie ihn also nicht weiter.", team: "Der Link gilt 1 Stunde lang." },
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
      failed: "Versuchen Sie es erneut oder verbinden Sie den Dienst auf der Seite „Integrationen“ in der Web-App.",
    },
  },
};

export type TelegramCard = {
  text: string;
  parse_mode: "HTML";
  reply_markup: { inline_keyboard: { text: string; url: string }[][] };
};

export function signInCard(input: { locale: Locale; scope: Scope; service: string; url: string }): TelegramCard {
  const t = TEXT[input.locale];
  const service = escapeHtml(input.service);
  return {
    text: `🔗 <b>${t.title[input.scope](service)}</b>\n\n${t.body[input.scope]}\n\n<i>${t.note[input.scope]}</i>`,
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
  scope: Scope;
  service: string;
  ending: Ending;
  account?: string | null;
}): { text: string; parse_mode: "HTML"; reply_markup: { inline_keyboard: [] } } {
  const t = TEXT[input.locale];
  const service = escapeHtml(input.service);
  const lines = [`${ICON[input.ending]} <b>${t.ended[input.ending](service)}</b>`];
  if (input.ending === "connected") {
    lines.push(input.account ? `${escapeHtml(input.account)} · ${t.scopeName[input.scope]}` : t.scopeName[input.scope]);
  }
  lines.push(t.next[input.ending]);
  return { text: lines.join("\n"), parse_mode: "HTML", reply_markup: { inline_keyboard: [] } };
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

/**
 * The name of the account this sign-in connected, or null when it cannot be told apart. A reconnect names its row. A new
 * sign-in may also end on an account the member already had (picked again on the connect page, which leaves the row as it
 * was), so only an active row updated since the card was posted, or the only active account, is named.
 */
export async function connectedAccountLabel(
  member: SignInMember,
  target: { service: string; scope: Scope; connectionId?: string },
  openedAt: Date,
): Promise<string | null> {
  const where = { ...visibleConnectionWhere(member.orgId, member.userId, target.scope), provider: target.service, status: "active", accountLabel: { isNotNull: true as const } };
  try {
    if (target.connectionId) {
      const row = await db.query.connection.findFirst({ where: { ...where, id: target.connectionId }, columns: { accountLabel: true } });
      return row?.accountLabel ?? null;
    }
    const rows = await db.query.connection.findMany({ where, orderBy: { updatedAt: "desc" }, columns: { accountLabel: true, updatedAt: true }, limit: 2 });
    const [newest] = rows;
    if (!newest) return null;
    return newest.updatedAt.getTime() >= openedAt.getTime() || rows.length === 1 ? newest.accountLabel : null;
  } catch {
    return null;
  }
}
