import { db } from "@waka/db";
import { createHash } from "node:crypto";
import {
  ConnectionAuthorizationFailedError,
  ConnectionAuthorizationRequiredError,
  defineInteractiveAuthorization,
} from "eve/connections";

import { connectLinkUrl, CONNECT_LINK_TTL_MS, type ConnectLink, type ConnectScope } from "../../lib/connect-link";
import { rememberConnectOrigin, type AskingSession } from "../../lib/connect-origin";
import { isLocale, type Locale } from "../../lib/locale";

/**
 * Connecting a connector account from chat. eve's interactive sign-in carries the turn: the chat shows the requester a
 * private link, the turn waits, and the /connect/callback page resumes it with the account the browser connected.
 * Nothing here holds a credential: the "token" handed back to the tool is the connection row's ID, read again from the
 * database before it is used.
 */

export type ConnectTarget = {
  orgId: string;
  userId: string;
  memberId: string;
  service: string;
  serviceName: string;
  scope: ConnectScope;
  /** Let the person pick the scope on the sign-in page; `scope` is only the preselected one. */
  chooseScope?: boolean;
  /** Reconnect this account instead of adding one. */
  connectionId?: string;
  /** That account works but lacks a permission, so using it as it is does not help. */
  missingAccess?: boolean;
  /** The session of the internal Slack room this new account was asked for in. Only the link carries it. */
  roomSession?: string;
  locale: Locale;
  /** The tool call that asked for the sign-in. */
  callId: string;
  /** The chat to tell when the sign-in finishes after the turn stopped waiting. */
  session?: AskingSession;
};

/** The scope a sign-in was asked for, or "choose" when the person picks it on the sign-in page. */
export type SignInScope = ConnectScope | "choose";

function signInScope(target: Pick<ConnectTarget, "scope" | "chooseScope">): SignInScope {
  return target.chooseScope ? "choose" : target.scope;
}

/**
 * One sign-in per tool call, service, scope and intent: a reconnect and a new account never share a pending sign-in, and
 * a finished sign-in is found again only by the call that started it (eve keeps the call's ID when it resumes it).
 */
export function connectAuthKey(target: Pick<ConnectTarget, "service" | "scope" | "chooseScope" | "connectionId" | "callId">): string {
  // Model call IDs may hold characters eve refuses in a key; a digest of the ID is just as unique.
  const call = createHash("sha256").update(target.callId).digest("hex").slice(0, 16);
  return `connector:${target.service}:${signInScope(target)}:${target.connectionId ?? "new"}:${call}`;
}

/** What a sign-in is for, from its authKey: the product or service, the scope and the account, without the call that asked. */
export const signInTarget = (authKey: string) => authKey.replace(/:[\da-f]{16}$/, "");

const SIGN_IN_TEXT: Record<Locale, Record<SignInScope, (service: string) => string>> = {
  zh: {
    personal: (service) => `打开链接，连接你自己的 ${service} 账号。链接 1 小时内有效，只供你本人使用，请不要转发。连接后我会接着把刚才的事做完。`,
    team: (service) => `打开链接，为团队连接 ${service}。链接 1 小时内有效，只供你本人使用，请不要转发。`,
    choose: (service) => `打开链接连接 ${service}，在页面上选仅自己用还是全团队用。链接 1 小时内有效，只供你本人使用，请不要转发。连接后我会接着把刚才的事做完。`,
  },
  en: {
    personal: (service) => `Open the link to connect your own ${service} account. It works for 1 hour and only for you, so don't forward it. Once you connect, I'll pick up where we left off.`,
    team: (service) => `Open the link to connect ${service} for the team. It works for 1 hour and only for you, so don't forward it.`,
    choose: (service) => `Open the link to connect ${service} and pick there whether it's only for you or for the whole team. It works for 1 hour and only for you, so don't forward it. Once you connect, I'll pick up where we left off.`,
  },
  "pt-BR": {
    personal: (service) => `Abra o link para conectar sua própria conta ${service}. Ele vale por 1 hora e só para você, então não o encaminhe. Depois de conectar, eu continuo de onde paramos.`,
    team: (service) => `Abra o link para conectar ${service} para a equipe. Ele vale por 1 hora e só para você, então não o encaminhe.`,
    choose: (service) => `Abra o link para conectar ${service} e escolha lá se é só para você ou para toda a equipe. Ele vale por 1 hora e só para você, então não o encaminhe. Depois de conectar, eu continuo de onde paramos.`,
  },
  de: {
    personal: (service) => `Öffnen Sie den Link, um Ihr eigenes ${service}-Konto zu verbinden. Er gilt 1 Stunde lang und nur für Sie, leiten Sie ihn also nicht weiter. Sobald die Verbindung steht, mache ich dort weiter, wo wir aufgehört haben.`,
    team: (service) => `Öffnen Sie den Link, um ${service} für das Team zu verbinden. Er gilt 1 Stunde lang und nur für Sie, leiten Sie ihn also nicht weiter.`,
    choose: (service) => `Öffnen Sie den Link, um ${service} zu verbinden, und wählen Sie dort, ob nur Sie oder das ganze Team es nutzen. Er gilt 1 Stunde lang und nur für Sie, leiten Sie ihn also nicht weiter. Sobald die Verbindung steht, mache ich dort weiter, wo wir aufgehört haben.`,
  },
};

export function signInInstructions(target: Pick<ConnectTarget, "locale" | "scope" | "chooseScope" | "serviceName">): string {
  return SIGN_IN_TEXT[target.locale][signInScope(target)](target.serviceName);
}

/** The language a sign-in's instructions were written in (they follow the chat), or null for any other text. */
export function instructionsLocale(instructions: string | undefined, service: string, scope: SignInScope): Locale | null {
  if (!instructions) return null;
  const locales = Object.keys(SIGN_IN_TEXT) as Locale[];
  return locales.find((locale) => SIGN_IN_TEXT[locale][scope](service) === instructions) ?? null;
}

export async function memberLocale(userId: string): Promise<Locale> {
  const user = await db.query.user.findFirst({ where: { id: userId }, columns: { locale: true } }).then((row) => row ?? null);
  return isLocale(user?.locale) ? user.locale : "en";
}

export type GetToken = (provider: ReturnType<typeof defineInteractiveAuthorization>, options: { authKey: string }) => Promise<{ token: string }>;

type LinkSignIn = {
  userId: string;
  locale: Locale;
  displayName: string;
  instructions: string;
  /** The chat to tell when the sign-in finishes after the turn stopped waiting. */
  session?: AskingSession;
  link: Omit<ConnectLink, "callbackUrl">;
  /** Runs once per sign-in, before its link is shown. */
  opened?(callbackUrl: string): Promise<void>;
};

/**
 * A sign-in that a `/connect` link finishes. It never has a token of its own: getToken always asks for a sign-in, and a
 * tool calls ctx.getToken only after the database showed no usable account. `name` is also its authKey.
 */
export function linkSignIn(name: string, input: LinkSignIn, env: Record<string, string | undefined> = process.env) {
  const { displayName, instructions } = input;
  return defineInteractiveAuthorization({
    displayName,
    async getToken() {
      throw new ConnectionAuthorizationRequiredError(name);
    },
    async startAuthorization({ principal, callbackUrl }) {
      if (principal.type !== "user" || principal.id !== input.userId) {
        throw new ConnectionAuthorizationFailedError(name, { reason: "identity_changed", retryable: false });
      }
      const url = connectLinkUrl({ ...input.link, callbackUrl }, env);
      if (!url) throw new ConnectionAuthorizationFailedError(name, { reason: "link_unavailable", retryable: false });
      await input.opened?.(callbackUrl);
      if (input.session) await rememberConnectOrigin(callbackUrl, input.session, { name: displayName, signIn: signInTarget(name), then: "ask", locale: input.locale }, signInEndsAt());
      return { challenge: { url, displayName, instructions } };
    },
    completeAuthorization: ({ callback }) => completeSignIn(name, callback.params),
  });
}

/** The sign-in for one connect request. */
export function connectorSignIn(target: ConnectTarget, env?: Record<string, string | undefined>) {
  const { orgId, userId, memberId, service, serviceName, scope, locale, session } = target;
  return linkSignIn(connectAuthKey(target), {
    userId, locale, session, displayName: serviceName, instructions: signInInstructions(target),
    link: {
      orgId, userId, memberId, service, scope,
      ...(target.chooseScope ? { chooseScope: true } : {}),
      ...(target.connectionId ? { connectionId: target.connectionId } : {}),
      ...(target.missingAccess ? { missingAccess: true } : {}),
      ...(target.roomSession ? { roomSession: target.roomSession } : {}),
      expiresAt: Date.now() + CONNECT_LINK_TTL_MS,
    },
  }, env);
}

/** A sign-in may start in the link's last minute and then has as long again. */
const signInEndsAt = () => new Date(Date.now() + 2 * CONNECT_LINK_TTL_MS);

async function completeSignIn(name: string, params: Record<string, string | undefined>) {
  const { outcome, connection, error } = params;
  if (outcome !== "connected" || !connection) {
    throw new ConnectionAuthorizationFailedError(name, {
      reason: error && /^[a-z_]{1,60}$/.test(error) ? error : "connect_failed",
      retryable: false,
    });
  }
  // Cached by eve for this step only; the tool reads the row again before using it.
  return { token: connection, expiresAt: Date.now() + 60_000 };
}

class NoFinishedSignIn extends Error {}

/**
 * What the sign-in with this name finished with in this tool call, or null. When a finished link resumes the turn, eve
 * runs the tool again; by then the account is already in the database, so the tool would pick it without asking eve.
 * This hands eve the finished sign-in without ever starting a new one.
 */
export async function finishedLinkSignIn(getToken: GetToken, name: string): Promise<string | null> {
  const probe = defineInteractiveAuthorization({
    async getToken() {
      throw new NoFinishedSignIn();
    },
    async startAuthorization() {
      throw new NoFinishedSignIn();
    },
    completeAuthorization: ({ callback }) => completeSignIn(name, callback.params),
  });
  try {
    return (await getToken(probe, { authKey: name })).token;
  } catch (error) {
    if (error instanceof NoFinishedSignIn) return null;
    throw error;
  }
}

/** The connection ID a connector's sign-in for this target finished with in this tool call, or null. */
export function finishedSignIn(getToken: GetToken, target: Pick<ConnectTarget, "service" | "scope" | "chooseScope" | "connectionId" | "callId">): Promise<string | null> {
  return finishedLinkSignIn(getToken, connectAuthKey(target));
}
