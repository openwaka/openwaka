import { openChannelSecret, sealChannelSecret } from "@waka/db";
import { randomUUID } from "node:crypto";

import { appBaseURL } from "./auth/origin";
import { SERVICE_ID_RE } from "./connector-connect-mode";

/**
 * A chat sign-in link (`/connect/<token>`) and the browser cookie that follows its sign-in. Both are encrypted, not just
 * signed: they carry eve's callback URL, which resumes the waiting chat turn for whoever holds it.
 */

/** How long a link stays usable, the same window as a sign-in attempt. */
export const CONNECT_LINK_TTL_MS = 60 * 60 * 1000;
export const CONNECT_COOKIE_PREFIX = "waka_connect_";

export type ConnectScope = "personal" | "team";
/** Accounts that AIsa holds for the team (agent/lib/aisa-sign-in.ts): `service` is the platform. */
export type AisaProduct = "ads" | "social";
export type ConnectKind = "connector" | "channel" | AisaProduct;
export type ChatAppChannel = "whatsapp" | "telegram" | "imessage" | "slack";

export function isAisaProduct(value: unknown): value is AisaProduct {
  return value === "ads" || value === "social";
}

export function isChatAppChannel(value: string): value is ChatAppChannel {
  return value === "whatsapp" || value === "telegram" || value === "imessage" || value === "slack";
}

/** The SVG icons of components/brand-icons.tsx for chat sign-in cards and landing pages. */
export function chatAppIconSvg(channel: ChatAppChannel): string {
  if (channel === "whatsapp") {
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
      `<path fill="#25D366" fill-rule="evenodd" clip-rule="evenodd" transform="translate(.177 0) scale(.176796)" d="M307.546 52.566C273.709 18.685 228.706.017 180.756 0 81.951 0 1.538 80.404 1.504 179.235c-.017 31.594 8.242 62.432 23.928 89.609L0 361.736l95.024-24.925c26.179 14.285 55.659 21.805 85.655 21.814h.077C279.544 358.625 359.966 278.212 360 179.381c.017-47.898-18.608-92.926-52.454-126.807v-.008Zm-126.79 275.788h-.06c-26.73-.008-52.952-7.194-75.831-20.765l-5.441-3.231-56.39 14.791 15.05-54.981-3.542-5.638c-14.911-23.721-22.793-51.139-22.776-79.286.035-82.14 66.867-148.973 149.051-148.973 39.793.017 77.198 15.53 105.328 43.695 28.131 28.157 43.61 65.596 43.593 105.398-.035 82.149-66.867 148.982-148.982 148.982Zm81.719-111.577c-4.478-2.243-26.497-13.073-30.606-14.568-4.108-1.496-7.09-2.243-10.073 2.243-2.982 4.487-11.568 14.577-14.181 17.559-2.613 2.991-5.226 3.361-9.704 1.117-4.477-2.243-18.908-6.97-36.02-22.226-13.313-11.878-22.304-26.54-24.916-31.027-2.613-4.486-.275-6.91 1.959-9.136 2.011-2.011 4.478-5.234 6.721-7.847 2.244-2.613 2.983-4.486 4.478-7.469 1.496-2.991.748-5.603-.369-7.847-1.118-2.243-10.073-24.289-13.812-33.253-3.636-8.732-7.331-7.546-10.073-7.692-2.613-.129-5.595-.155-8.586-.155-2.991 0-7.839 1.117-11.947 5.604-4.108 4.486-15.677 15.324-15.677 37.361s16.047 43.344 18.29 46.335c2.243 2.991 31.585 48.225 76.51 67.632 10.684 4.615 19.029 7.374 25.535 9.437 10.727 3.412 20.49 2.931 28.208 1.779 8.604-1.289 26.498-10.838 30.228-21.298 3.73-10.46 3.73-19.433 2.613-21.298-1.117-1.865-4.108-2.991-8.586-5.234Z"/>`,
      `</svg>`,
    ].join("");
  }
  if (channel === "telegram") {
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">`,
      `<defs><linearGradient id="tg" x1="50%" x2="50%" y1="0%" y2="99.258%"><stop offset="0%" stop-color="#2AABEE"/><stop offset="100%" stop-color="#229ED9"/></linearGradient></defs>`,
      `<circle cx="64" cy="64" r="64" fill="url(#tg)"/>`,
      `<path fill="#FFF" d="M28.9700376,63.3244248 C47.6273373,55.1957357 60.0684594,49.8368063 66.2934036,47.2476366 C84.0668845,39.855031 87.7600616,38.5708563 90.1672227,38.528 C90.6966555,38.5191258 91.8804274,38.6503351 92.6472251,39.2725385 C93.294694,39.7979149 93.4728387,40.5076237 93.5580865,41.0057381 C93.6433345,41.5038525 93.7494885,42.63857 93.6651041,43.5252052 C92.7019529,53.6451182 88.5344133,78.2034783 86.4142057,89.5379542 C85.5170662,94.3339958 83.750571,95.9420841 82.0403991,96.0994568 C78.3237996,96.4414641 75.5015827,93.6432685 71.9018743,91.2836143 C66.2690414,87.5912212 63.0868492,85.2926952 57.6192095,81.6896017 C51.3004058,77.5256038 55.3966232,75.2369981 58.9976911,71.4967761 C59.9401076,70.5179421 76.3155302,55.6232293 76.6324771,54.2720454 C76.6721165,54.1030573 76.7089039,53.4731496 76.3346867,53.1405352 C75.9604695,52.8079208 75.4081573,52.921662 75.0095933,53.0121213 C74.444641,53.1403447 65.4461175,59.0880351 48.0140228,70.8551922 C45.4598218,72.6091037 43.1463059,73.4636682 41.0734751,73.4188859 C38.7883453,73.3695169 34.3926725,72.1268388 31.1249416,71.0646282 C27.1169366,69.7617838 23.931454,69.0729605 24.208838,66.8603276 C24.3533167,65.7078514 25.9403832,64.5292172 28.9700376,63.3244248 Z"/>`,
      `</svg>`,
    ].join("");
  }
  if (channel === "imessage") {
    return [
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">`,
      `<rect width="64" height="64" rx="15" fill="#34C759"/>`,
      `<path fill="#FFF" d="M32 14c-11.6 0-21 7.3-21 16.3 0 5.4 3.4 10.2 8.6 13.2-.5 2.7-1.9 5.2-4.1 7.2 4.3-.1 8.1-1.6 11-4 1.8.4 3.6.6 5.5.6 11.6 0 21-7.3 21-16.3S43.6 14 32 14Z"/>`,
      `</svg>`,
    ].join("");
  }
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 128 128">`,
    `<path fill="#E01E5A" d="M26.8925 80.886C26.8925 88.2866 20.8469 94.3323 13.4463 94.3323C6.04561 94.3323 0 88.2866 0 80.886C0 73.4853 6.04561 67.4397 13.4463 67.4397H26.8925V80.886Z"/>`,
    `<path fill="#E01E5A" d="M33.6675 80.886C33.6675 73.4853 39.7131 67.4397 47.1137 67.4397C54.5144 67.4397 60.56 73.4853 60.56 80.886V114.554C60.56 121.954 54.5144 128 47.1137 128C39.7131 128 33.6675 121.954 33.6675 114.554V80.886Z"/>`,
    `<path fill="#36C5F0" d="M47.1137 26.8925C39.7131 26.8925 33.6675 20.8469 33.6675 13.4463C33.6675 6.0456 39.7131 0 47.1137 0C54.5144 0 60.56 6.0456 60.56 13.4463V26.8925H47.1137Z"/>`,
    `<path fill="#36C5F0" d="M47.114 33.6678C54.5147 33.6678 60.5603 39.7134 60.5603 47.114C60.5603 54.5147 54.5147 60.5603 47.114 60.5603H13.4463C6.0456 60.5603 0 54.5147 0 47.114C0 39.7134 6.0456 33.6678 13.4463 33.6678H47.114Z"/>`,
    `<path fill="#2EB67D" d="M101.107 47.114C101.107 39.7134 107.153 33.6678 114.554 33.6678C121.954 33.6678 128 39.7134 128 47.114C128 54.5147 121.954 60.5603 114.554 60.5603H101.107V47.114Z"/>`,
    `<path fill="#2EB67D" d="M94.3322 47.114C94.3322 54.5147 88.2866 60.5603 80.8859 60.5603C73.4853 60.5603 67.4397 54.5147 67.4397 47.114V13.4463C67.4397 6.0456 73.4853 0 80.8859 0C88.2866 0 94.3322 6.0456 94.3322 13.4463V47.114Z"/>`,
    `<path fill="#ECB22E" d="M80.8859 101.107C88.2866 101.107 94.3322 107.153 94.3322 114.554C94.3322 121.954 88.2866 128 80.8859 128C73.4853 128 67.4397 121.954 67.4397 114.554V101.107H80.8859Z"/>`,
    `<path fill="#ECB22E" d="M80.8859 94.3323C73.4853 94.3323 67.4397 88.2866 67.4397 80.886C67.4397 73.4853 73.4853 67.4397 80.8859 67.4397H114.554C121.954 67.4397 128 73.4853 128 80.886C128 88.2866 121.954 94.3323 114.554 94.3323H80.8859Z"/>`,
    `</svg>`,
  ].join("");
}

/** What a chat asked to connect, for whom, and where to report back. */
export type ConnectLink = {
  /** Defaults to "connector" when omitted (backward-compatible with earlier links). */
  kind?: ConnectKind;
  orgId: string;
  userId: string;
  memberId: string;
  service: string;
  scope: ConnectScope;
  /** The person did not say who the new account is for, so a team admin picks on the page. `scope` is preselected. */
  chooseScope?: boolean;
  /** Reconnect this account instead of adding one. */
  connectionId?: string;
  /** The account to reconnect works but lacks a permission: the page must not offer it as it is. */
  missingAccess?: boolean;
  /** The session of the internal Slack room that asked for a new account: its results go to everyone there. */
  roomSession?: string;
  callbackUrl: string;
  expiresAt: number;
};

/**
 * One sign-in, kept in an HttpOnly cookie until the browser comes back to /connect/callback. It then goes on in one of two
 * places: the chat turn that waits at `callbackUrl`, or `returnTo`, the page of this site it was started from.
 */
export type ConnectAttempt = Omit<ConnectLink, "connectionId" | "callbackUrl"> & ({ callbackUrl: string; returnTo?: undefined } | { returnTo: string; callbackUrl?: undefined }) & {
  connectionId: string;
  attemptId: string;
  requestId: string;
  /** The name the person gave a new account on the link's page. */
  label?: string;
};

/**
 * Who a tools link (`/connect/<token>`, like a chat sign-in link) is for: one person of a connected Slack workspace, who
 * may not be on the team yet. It connects any number of that person's own accounts and is only sent to their direct chat.
 */
export type ToolsLink = { orgId: string; slackTeamId: string; slackUserId: string; /** As Slack shows it. */ name: string; expiresAt: number };

/** People answer an invitation days later, and come back to connect another tool. */
const TOOLS_LINK_TTL_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * A member's start pages in another browser: an app such as Instagram opens its links in one where Google signs nobody in.
 * The phone's own browser does not know the member, so the link (`/connect/<token>`) also signs them in there. It does so
 * once, and not after they sign out where it was made.
 */
export type HandoffLink = { id: string; /** The session it was made in. */ sessionId: string; expiresAt: number };

/** The button of a Slack invitation that opens the person's tools link. */
export const SLACK_INVITATION_ACTION_ID = "waka_invitation:open";

const ID_RE = /^[A-Za-z0-9_:-]{1,200}$/;

function seal(purpose: string, value: object): string {
  return sealChannelSecret(JSON.stringify({ p: purpose, ...value })).slice(3);
}

function open(purpose: string, sealed: string): Record<string, unknown> | null {
  if (!/^[A-Za-z0-9_-]{40,4000}$/.test(sealed)) return null;
  try {
    const value = JSON.parse(openChannelSecret(`v1:${sealed}`)) as unknown;
    if (!value || typeof value !== "object" || Array.isArray(value)) return null;
    const record = value as Record<string, unknown>;
    return record.p === purpose ? record : null;
  } catch {
    return null;
  }
}

function readLink(value: Record<string, unknown> | null, now: number): Omit<ConnectLink, "callbackUrl"> | null {
  if (!value) return null;
  const { kind, orgId, userId, memberId, service, scope, chooseScope, connectionId, missingAccess, roomSession, expiresAt } = value;
  if ((kind !== undefined && kind !== "connector" && kind !== "channel" && !isAisaProduct(kind)) ||
      typeof orgId !== "string" || !ID_RE.test(orgId) || typeof userId !== "string" || !ID_RE.test(userId) ||
      typeof memberId !== "string" || !ID_RE.test(memberId) || typeof service !== "string" ||
      (scope !== "personal" && scope !== "team") ||
      (connectionId !== undefined && (typeof connectionId !== "string" || !ID_RE.test(connectionId))) ||
      typeof expiresAt !== "number" || expiresAt <= now) return null;
  if (kind === "channel") {
    if (!isChatAppChannel(service)) return null;
    if ((service !== "slack" && scope !== "personal") || (service === "slack" && scope !== "team")) return null;
  } else if (!SERVICE_ID_RE.test(service) || (isAisaProduct(kind) && scope !== "team")) return null;
  return {
    ...(kind ? { kind } : {}),
    orgId, userId, memberId, service, scope, ...(chooseScope === true && !connectionId ? { chooseScope } : {}), ...(connectionId ? { connectionId } : {}),
    ...(missingAccess === true && connectionId ? { missingAccess } : {}),
    // Only a wider grant hangs on it, so a value that cannot be used is dropped and the link still works.
    ...(typeof roomSession === "string" && ID_RE.test(roomSession) ? { roomSession } : {}), expiresAt,
  };
}

const isCallbackUrl = (value: unknown): value is string => typeof value === "string" && value.startsWith("http");

export function sealConnectLink(link: ConnectLink): string {
  if (link.kind !== "channel" && !SERVICE_ID_RE.test(link.service)) throw new Error("Invalid connector service.");
  return seal("connect-link", link);
}

export function openConnectLink(token: string, now = Date.now()): ConnectLink | null {
  const value = open("connect-link", token);
  const link = readLink(value, now);
  return link && isCallbackUrl(value?.callbackUrl) ? { ...link, callbackUrl: value.callbackUrl } : null;
}

export function sealToolsLink(link: ToolsLink): string {
  return seal("tools-link", link);
}

export function openToolsLink(token: string, now = Date.now()): ToolsLink | null {
  const value = open("tools-link", token);
  if (!value) return null;
  const { orgId, slackTeamId, slackUserId, name, expiresAt } = value;
  if (typeof orgId !== "string" || !ID_RE.test(orgId) || typeof slackTeamId !== "string" || !ID_RE.test(slackTeamId) ||
      typeof slackUserId !== "string" || !ID_RE.test(slackUserId) || typeof name !== "string" ||
      typeof expiresAt !== "number" || expiresAt <= now) return null;
  return { orgId, slackTeamId, slackUserId, name, expiresAt };
}

export function openHandoffLink(token: string, now = Date.now()): HandoffLink | null {
  const value = open("handoff-link", token);
  if (!value) return null;
  const { id, sessionId, expiresAt } = value;
  if (typeof id !== "string" || !ID_RE.test(id) || typeof sessionId !== "string" || !ID_RE.test(sessionId) ||
      typeof expiresAt !== "number" || expiresAt <= now) return null;
  return { id, sessionId, expiresAt };
}

/** The address of a sealed link. Null when the deployment has no public origin to build it from. */
function connectUrl(token: string, env: Record<string, string | undefined>): string | null {
  const base = appBaseURL(env) ?? (env.NODE_ENV === "production" ? undefined : "http://localhost:3000");
  if (!base) return null;
  const url = new URL(base);
  url.pathname = `/connect/${token}`;
  url.search = "";
  url.hash = "";
  return url.toString();
}

/** The link a chat shows. */
export function connectLinkUrl(link: ConnectLink, env: Record<string, string | undefined> = process.env): string | null {
  return connectUrl(sealConnectLink(link), env);
}

/** The link to the page where a person of the Slack workspace connects their tools. */
export function toolsLinkUrl(link: Omit<ToolsLink, "expiresAt">, env: Record<string, string | undefined> = process.env): string | null {
  return connectUrl(sealToolsLink({ ...link, expiresAt: Date.now() + TOOLS_LINK_TTL_MS }), env);
}

/** The link on which a member goes on in the phone's own browser. */
export function handoffLinkUrl(sessionId: string, env: Record<string, string | undefined> = process.env): string | null {
  return connectUrl(seal("handoff-link", { id: randomUUID(), sessionId, expiresAt: Date.now() + CONNECT_LINK_TTL_MS } satisfies HandoffLink), env);
}

export function sealConnectAttempt(attempt: ConnectAttempt): string {
  if (attempt.kind !== "channel" && !SERVICE_ID_RE.test(attempt.service)) throw new Error("Invalid connector service.");
  return seal("connect-attempt", attempt);
}

export function openConnectAttempt(sealed: string, now = Date.now()): ConnectAttempt | null {
  const value = open("connect-attempt", sealed);
  const link = readLink(value, now);
  if (!link || !value) return null;
  const { connectionId, attemptId, requestId, label, callbackUrl, returnTo } = value;
  if (typeof connectionId !== "string" || !ID_RE.test(connectionId) || typeof attemptId !== "string" || !ID_RE.test(attemptId) ||
      typeof requestId !== "string" || !ID_RE.test(requestId)) return null;
  // Browsers read "//host" and "/\host" as another site.
  const goesOn = typeof returnTo === "string" && /^\/(?![/\\])/.test(returnTo) ? { returnTo } : isCallbackUrl(callbackUrl) ? { callbackUrl } : null;
  return goesOn && { ...link, ...goesOn, connectionId, attemptId, requestId, ...(typeof label === "string" ? { label } : {}) };
}

/** Which chat to tell about a finished connection (connect-origin.ts), good for one request between our own servers. */
export function sealConnectFollowUp(key: string, now = Date.now()): string {
  return seal("connect-follow-up", { key, expiresAt: now + 5 * 60_000 });
}

export function openConnectFollowUp(sealed: string, now = Date.now()): string | null {
  const value = open("connect-follow-up", sealed);
  return typeof value?.key === "string" && typeof value.expiresAt === "number" && value.expiresAt > now ? value.key : null;
}

/** One cookie per attempt, so two sign-ins started in the same browser do not overwrite each other. */
export function connectCookieName(connectionId: string): string {
  return `${CONNECT_COOKIE_PREFIX}${connectionId.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** "asked": no turn waited any more, so the chat got a message of its own about it. */
export type CallbackDelivery = "delivered" | "asked" | "ended" | "failed";

/**
 * Tell the waiting chat turn how the sign-in ended. eve answers 404 both when the turn no longer waits (the person
 * moved on) and when it could not hand the result over, so a 404 is retried before it counts as ended.
 */
export async function deliverConnectCallback(
  callbackUrl: string,
  params: Record<string, string>,
  options: { fetch?: typeof fetch; attempts?: number; delayMs?: number } = {},
): Promise<CallbackDelivery> {
  const send = options.fetch ?? fetch;
  const attempts = options.attempts ?? 3;
  let last: CallbackDelivery = "failed";
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, (options.delayMs ?? 500) * attempt));
    try {
      const response = await send(callbackUrl, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams(params).toString(),
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      await response.body?.cancel().catch(() => undefined);
      if (response.ok) return "delivered";
      last = response.status === 404 ? "ended" : "failed";
      if (response.status >= 400 && response.status < 500 && response.status !== 404 && response.status !== 429) return last;
    } catch {
      last = "failed";
    }
  }
  return last;
}
