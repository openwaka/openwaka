import { createHash, randomBytes } from "crypto";
import { batch, cleanup, effect, lifecycle, locale, openUrl, platform, signal, Storage, untracked, UrlScheme, wakeCount } from "nsh";

import type { MemberContext, Transcript } from "../../../packages/protocol/src/api";

/** The local web app. A release build needs the hosted address here, and no `android.usesCleartextTraffic` in nsh.json. */
const DEFAULT_SERVER = "http://localhost:3000";
/** Says who this is. A 401 from here always means signed out. */
const CONTEXT = "/api/me/context";
/** Where the open sign-in is kept, because the system may close the app while the person is in the browser. */
const SIGN_IN = "sign-in";

let server = DEFAULT_SERVER;
/** The sign-in that is open in the browser. */
let pending: { state: string; verifier: string } | null = null;

/** undefined while the stored session loads, null when signed out. */
export const token = signal<string | null | undefined>(undefined);
export const signInError = signal(false);

/** The member's teams and the one this session works in, null until the server says. */
export const me = signal<MemberContext | null>(null);
/** Grows when the member moves to another team. All that is on screen belongs to one team, so the app then starts over. */
export const moves = signal(0);

const base64url = (bytes: Buffer) => bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const secret = () => base64url(randomBytes(32));

export async function restoreSession() {
  server = (await Storage.getItem("server")) ?? DEFAULT_SERVER;
  pending = JSON.parse(await Storage.getItem(SIGN_IN) ?? "null");
  token.set(await Storage.getItem("token"));
  // The link that started the app comes now, too.
  UrlScheme.on("open", ({ url }) => void finishSignIn(url));
}

/** Where the app itself loads a path from. `nsh run` on Android allows plain HTTP to 127.0.0.1, and not to "localhost". */
export const loadUrl = (path: string) => platform.os === "android" ? serverUrl(path).replace("http://localhost:", "http://127.0.0.1:") : serverUrl(path);

/** Calls the Waka API as the signed-in member. Signs the app out when the session is over. */
export async function api(path: string, init: { method?: string; body?: unknown; audio?: Uint8Array; signal?: AbortSignal } = {}) {
  const sent = token();
  const response = await fetch(loadUrl(path), {
    method: init.method ?? "GET",
    signal: init.signal,
    headers: {
      // iOS and macOS keep the server's cookies, and Better Auth checks the origin of requests that carry one.
      Origin: server,
      "Accept-Language": locale(),
      ...(sent ? { Authorization: `Bearer ${sent}` } : {}),
      ...(init.audio ? { "Content-Type": "audio/wav" } : init.body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: init.audio ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  if (response.status === 401 && sent && sent === token()) {
    // The conversation answers 401 to a member without a team too.
    if (path === CONTEXT) await forgetSession();
    else await loadMe().catch(() => null);
  }
  return response;
}

/** Reads JSON from the Waka API, and throws unless it answers 200. */
export async function get<T>(path: string): Promise<T> {
  const response = await api(path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json() as T;
}

export async function loadMe() {
  me.set(await get<MemberContext>(CONTEXT));
}

/** Moves this app to another of the member's teams. The browser keeps the team it has. */
export async function switchTeam(organizationId: string) {
  const response = await api("/api/auth/organization/set-active", { method: "POST", body: { organizationId } });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  batch(() => {
    me.update((current) => current && { ...current, orgId: organizationId });
    moves.update((count) => count + 1);
  });
}

/** Reads from the server now, whenever the person comes back to the app, and every `ms` while it is open. */
export function whileOpen(ms: number, read: () => void) {
  effect(() => {
    wakeCount();
    if (lifecycle() === "background") return;
    untracked(read);
    const timer = setInterval(read, ms);
    cleanup(() => clearInterval(timer));
  });
}

/** The words of a recording, empty when there were none. */
export async function sendRecording(wav: Uint8Array, signal: AbortSignal) {
  const response = await api("/api/me/voice", { method: "POST", audio: wav, signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json() as Transcript).text;
}

/** Opens the browser to sign in. The page answers with a `waka://signed-in` link (apps/web/lib/auth/native-app-plugin.ts). */
export async function startSignIn() {
  signInError.set(false);
  pending = { state: secret(), verifier: secret() };
  await Storage.setItem(SIGN_IN, JSON.stringify(pending));
  const query = new URLSearchParams({
    challenge: base64url(createHash("sha256").update(pending.verifier).digest()),
    state: pending.state,
  });
  await openUrl(`${server}/native-sign-in?${query}`);
}

/** Any page can open a `waka://` link, so only the one that answers this sign-in counts. */
async function finishSignIn(url: string) {
  const link = new URL(url);
  if (link.host !== "signed-in" || token()) return;
  const request = pending;
  if (!request || link.searchParams.get("state") !== request.state) return signInError.set(true);
  pending = null;
  await Storage.removeItem(SIGN_IN);
  const response = await api("/api/auth/native-app/session", {
    method: "POST", body: { code: link.searchParams.get("code"), verifier: request.verifier },
  }).catch(() => null);
  const issued = response?.ok ? response.headers.get("set-auth-token") : null;
  if (!issued) return signInError.set(true);
  await Storage.setItem("token", issued);
  batch(() => { signInError.set(false); token.set(issued); });
}

async function forgetSession() {
  batch(() => { token.set(null); me.set(null); });
  await Storage.removeItem("token");
}

/** A path on the Waka server, or another site's address unchanged. */
export const serverUrl = (path: string) => new URL(path, server).toString();

/** Opens a link from a reply or a doc in the browser. Replies are untrusted, so other schemes do nothing. */
export function openLink(link: string) {
  const url = serverUrl(link);
  if (/^(?:https?|mailto):/.test(url)) void openUrl(url);
}

export async function signOut() {
  await api("/api/auth/sign-out", { method: "POST", body: {} }).catch(() => null);
  await forgetSession();
}
