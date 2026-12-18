import { isLocale, type Locale } from "./locale";
import { loginHref } from "./auth/post-auth-destination";

// Only these reviewed instructions can start a conversation. Never send text from a URL or storage.
export const creatorPrompts: Record<Locale, string> = {
  zh: "我想参加 OpenWaka 创作者计划。请从我们在这个对话里做过的真实工作中推荐两三件适合分享的事，让我先选一件。没有足够的例子就问我，别编造。隐去敏感信息，等我确认哪些内容能公开、选好平台后再写草稿。提及 OpenWaka 并说明可能获得使用额度。只起草，不发布。",
  en: "Help me enter the OpenWaka Creator Program. Suggest two or three real tasks we worked on in this chat that could make a good post. Let me pick one. If you lack examples, ask me. Omit private details. Wait for me to confirm what I can share and choose a platform before drafting. Mention OpenWaka and disclose the possible credit reward. Do not publish.",
  "pt-BR": "Quero participar do programa de criadores da OpenWaka. Sugira duas ou três tarefas reais que fizemos nesta conversa para eu escolher uma. Se faltarem exemplos, pergunte. Omita dados privados. Aguarde minha confirmação sobre o que posso compartilhar e a plataforma antes de redigir. Mencione OpenWaka e avise que posso receber créditos. Não publique.",
  de: "Ich möchte beim OpenWaka Creator-Programm mitmachen. Schlage mir zwei bis drei echte Aufgaben aus diesem Chat vor und lass mich eine auswählen. Fehlen Beispiele, frag nach. Lass private Details weg. Warte mit dem Entwurf, bis ich die Inhalte freigegeben und eine Plattform gewählt habe. Erwähne OpenWaka und die möglichen Credits. Veröffentliche nichts.",
};

export type DraftIdentity = { userId: string; orgId: string };
const key = "waka.creator.draft";
const maxAge = 60_000;
const loginWindow = 10 * 60_000;

export function draftPrefill(locale: Locale) {
  return "/chat?" + new URLSearchParams({ prompt: creatorPrompts[locale] });
}

/** Bind the click to the member and team before a single request may be sent. */
export function prepareDraft(locale: Locale, account: DraftIdentity, storage: Pick<Storage, "setItem">, now: number) {
  const nonce = crypto.randomUUID();
  storage.setItem(key, JSON.stringify({ nonce, locale, userId: account.userId, orgId: account.orgId, now }));
  return "/chat?creatorDraft=" + nonce;
}

/** Keep the click in this tab across email verification or a provider redirect. */
export function draftLogin(locale: Locale, storage: Pick<Storage, "setItem">, now: number) {
  const login = crypto.randomUUID();
  storage.setItem(key, JSON.stringify({ login, locale, now }));
  return loginHref("/chat?creatorLogin=" + login);
}

/** Run only on a successful sign-in. A sign-in link by itself cannot start a request. */
export function resumeDraftLogin(
  path: string, userId: string | undefined, teamId: string | null,
  storage: Pick<Storage, "getItem" | "removeItem" | "setItem">, now: number,
) {
  if (!path.startsWith("/chat?creatorLogin=")) return path;
  const raw = storage.getItem(key);
  if (!raw) return "/chat";
  const saved = JSON.parse(raw);
  if (!saved?.login || path !== "/chat?creatorLogin=" + saved.login || !isLocale(saved.locale)) return "/chat";
  storage.removeItem(key);
  if (!Number.isFinite(saved.now) || now < saved.now || now - saved.now > loginWindow) return "/chat";
  // A member with several teams must confirm the target in chat before spending credits.
  if (!userId || !teamId) return draftPrefill(saved.locale);
  return prepareDraft(saved.locale, { userId, orgId: teamId }, storage, now);
}

export async function startCreatorDraft(locale: Locale) {
  const fallback = draftPrefill(locale);
  try {
    const response = await fetch("/api/me/context", { credentials: "same-origin", cache: "no-store" });
    if (response.status === 401) {
      try { return draftLogin(locale, window.sessionStorage, Date.now()); }
      catch { return loginHref(fallback); }
    }
    if (!response.ok) return fallback;
    const account = await response.json();
    if (!account.userId || !account.orgId) return loginHref(fallback);
    return prepareDraft(locale, account, window.sessionStorage, Date.now());
  } catch {
    // When the context cannot be verified, leave the final send to the member.
    return fallback;
  }
}

export function takeCreatorDraft(nonce: string, account: DraftIdentity, storage: Pick<Storage, "getItem" | "removeItem">, now: number) {
  const raw = storage.getItem(key);
  if (!raw) return null;
  storage.removeItem(key);
  try {
    const saved = JSON.parse(raw);
    const language: unknown = saved.locale;
    if (!nonce || saved.nonce !== nonce || !isLocale(language) ||
      !account.userId || saved.userId !== account.userId || !account.orgId || saved.orgId !== account.orgId ||
      !Number.isFinite(saved.now) || now < saved.now || now - saved.now > maxAge) return null;
    return creatorPrompts[language];
  } catch {
    return null;
  }
}
