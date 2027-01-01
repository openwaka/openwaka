import { createHash, randomBytes } from "crypto";
import { appInfo, batch, cleanup, computed, effect, lifecycle, locale, network, openUrl, platform, signal, Storage, untracked, UrlScheme, wakeCount } from "nsh";
import { t } from "nsh/i18n";

import type { MemberContext, SignInMethod, SignInMethods, Transcript } from "../../../packages/protocol/src/api";

/** The local web app under `nsh run` and `nsh test`, the hosted one in a package. A `server` in the storage, which only a developer puts there, comes first. */
const DEFAULT_SERVER = appInfo().development ? "http://localhost:3000" : "https://setall.com";
/** Says who this is. A 401 from here always means signed out. */
const CONTEXT = "/api/me/context?user&goals&activity";
/** Kept from the first time the app is open on this device. */
const OPENED = "opened";
/** Where the session is kept. */
const TOKEN = "token";
/** Where this device keeps what the member wrote and has not sent. */
export const WRITTEN = "written";
/** Where the open sign-in is kept, because the system may close the app while the person is in the browser. */
const SIGN_IN = "sign-in";
/** The session the person has left, until the server has ended it. It would go on sending its news to this phone. */
const LEFT = "left";
/** Kept once it is known whether an older version left this server's session here. */
const SETTLED = "settled";

/**
 * Keeps a value on this device, or with null keeps it no longer, and says whether the disk took that. A full one takes nothing, and the
 * person goes on without: the app has the value until it closes. The log names what is missing and never its value, which can be the session.
 */
export const keep = (name: string, value: string | null) =>
  (value === null ? Storage.removeItem(name) : Storage.setItem(name, value)).then(() => true, (error: { code?: string }) => { console.error(`"${name}" is not on the disk: ${error.code}`); return false; });

let server = DEFAULT_SERVER;
/** The name of what belongs to one server. On a computer a package and `nsh run` share the storage, and neither may send or remove what the other has there. */
export const own = (name: string) => `${name}:${server}`;
/**
 * The session that an older version left here, of whoever is signed in or else of whoever has left. Its entries do not name their
 * server. Null when there is none, and as soon as this server has said whether it knows it.
 */
let old: string | null = null;
let settled: Promise<void> | null = null;
/** The first screen has its opening still to play. */
let fresh = false;
/** The sign-in that is open in the browser. */
let pending: { state: string; verifier: string; method?: SignInMethod; newTeam?: boolean } | null = null;

/** undefined while the stored session loads, null when signed out. */
export const token = signal<string | null | undefined>(undefined);
/** The session here has ended, whoever ended it, and with it what Setall tells the person. */
export const signedOut = signal(false);
export const signInError = signal(false);
/** Grows when the browser sends the person back to choose another way to sign in. */
export const startsOver = signal(0);

/** The member's teams and the one this session works in, null until the server says. */
export const me = signal<MemberContext | null>(null);
/** Grows when the member moves to another team. All that is on screen belongs to one team, so the app then starts over. */
export const moves = signal(0);

const base64url = (bytes: Buffer) => bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const secret = () => base64url(randomBytes(32));
/** Letters and digits nobody can guess or meet twice. */
export const randomId = (length: number) => Array.from(randomBytes(length), (byte) => "abcdefghijklmnopqrstuvwxyz0123456789"[byte % 36]).join("");

/** Whether the first screen plays its opening: the first time it shows, if this is the first time the app is open. */
export function takeOpening() {
  const opens = fresh;
  fresh = false;
  return opens;
}

export async function restoreSession() {
  fresh = !await Storage.getItem(OPENED);
  if (fresh) await keep(OPENED, "1");
  server = (await Storage.getItem("server")) ?? DEFAULT_SERVER;
  pending = JSON.parse(await Storage.getItem(own(SIGN_IN)) ?? "null");
  const asks = !await Storage.getItem(own(SETTLED));
  const session = asks ? await Storage.getItem(TOKEN) : null;
  old = session ?? (asks ? await Storage.getItem(LEFT) : null);
  if (asks && !old) await settle([]);
  token.set(await Storage.getItem(own(TOKEN)) ?? session);
  // The link that started the app comes now, too.
  UrlScheme.on("open", ({ url }) => void followLink(url));
  effect(() => { if (online()) untracked(() => void endLeft()); });
}

/**
 * Takes over these entries of an older version, because this server knows the session among them. With no names it does not, and they
 * stay for the one that does. Either way it is not asked again. An entry goes only when its copy is on the disk: if the disk is full, the
 * next start goes on from there.
 */
const settle = (names: string[]) => settled ??= (async () => {
  for (const name of names) {
    const [value, newer] = [await Storage.getItem(name), await Storage.getItem(own(name))];
    // The person may have signed out meanwhile.
    if (!old || value !== null && newer === null && !await keep(own(name), value) || !await keep(name, null)) return;
  }
  old = null;
  await keep(own(SETTLED), "1");
})();

/** Has the server end the session that the person has left. Tried again when the network is back and at the next start. */
async function endLeft() {
  // A server says that it has ended a session also when it never knew it.
  if (old && old !== token()) {
    const known = await api(CONTEXT, { as: old }).catch(() => null);
    if (known?.ok || known?.status === 401) await settle(known.ok ? [LEFT] : []);
  }
  const as = await Storage.getItem(own(LEFT));
  const response = as && await api("/api/auth/sign-out", { method: "POST", body: {}, as }).catch(() => null);
  if (response && response.status < 500) await keep(own(LEFT), null);
}

/**
 * The language of the app's text, as the member's region writes it. `locale()` alone is how that region writes dates and
 * numbers, which can be in another language, and dates stand in the app's sentences.
 */
export const language = () => {
  const own = t("common.language");
  return locale().split("-")[0] === own.split("-")[0] ? locale() : own;
};

/** Where the app itself loads a path from. `nsh run` on Android allows plain HTTP to 127.0.0.1, and not to "localhost". */
export const loadUrl = (path: string) => platform.os === "android" ? serverUrl(path).replace("http://localhost:", "http://127.0.0.1:") : serverUrl(path);

const DEVICES: Partial<Record<typeof platform.os, string>> = { ios: "iPhone", macos: "Mac", windows: "Windows", android: "Android" };
/**
 * Names this device in the person's list of signed-in devices. The server reads it at sign-in (apps/web/lib/device-name.ts), and
 * one from before the app was called Setall knows only the former name.
 */
const userAgent = () => `Waka (${platform.idiom === "pad" ? "iPad" : DEVICES[platform.os] ?? platform.os})`;

/** Calls the Setall API as the signed-in member, or with the session `as`, with JSON or the bytes of a `Blob`. Signs the app out when its session is over. */
export async function api(path: string, init: { method?: string; body?: unknown; signal?: AbortSignal; as?: string } = {}) {
  const sent = init.as ?? token();
  const bytes = init.body instanceof Blob ? init.body : null;
  const response = await fetch(loadUrl(path), {
    method: init.method ?? "GET",
    signal: init.signal,
    headers: {
      // iOS and macOS keep the server's cookies, and Better Auth checks the origin of requests that carry one.
      Origin: server,
      "Accept-Language": language(),
      "User-Agent": userAgent(),
      ...(sent ? { Authorization: `Bearer ${sent}` } : {}),
      ...(init.body === undefined ? {} : { "Content-Type": bytes ? bytes.type || "application/octet-stream" : "application/json" }),
    },
    body: bytes ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  });
  if (response.status === 401 && sent && sent === token()) {
    // The conversation answers 401 to a member without a team too.
    if (path !== CONTEXT) await loadMe().catch(() => null);
    else {
      if (sent === old) await settle([]);
      await forgetSession();
    }
  }
  return response;
}

/** Reads JSON from the Setall API, and throws unless it answers 200. */
export async function get<T>(path: string): Promise<T> {
  const response = await api(path);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return await response.json() as T;
}

export async function loadMe() {
  const context = await get<MemberContext>(CONTEXT);
  // The session goes last. Until then the next start takes over the rest.
  if (old && old === token()) await settle([WRITTEN, LEFT, TOKEN]);
  me.set(context);
}

/** A path of the team's API. Waits for the server to say which team this session works in. */
export async function teamPath(rest: string) {
  if (!me()?.orgId) await loadMe();
  const id = me()?.orgId;
  if (!id) throw new Error("No team");
  return `/api/orgs/${id}/${rest}`;
}

/** The team this session works in. */
export const myTeam = computed(() => me()?.organizations.find((organization) => organization.id === me()?.orgId) ?? null);
/** Admins connect the team's apps and invite people. */
export const isAdmin = () => myTeam()?.role === "admin";

/**
 * Scheduled tasks run in the member's own time zone, and Setall's own notices are in their language. Where the account has none
 * yet, it gets the phone's, as it gets the browser's on the first visit of the web console.
 */
export async function saveDefaults() {
  const user = (await get<{ user?: { timeZone?: string | null; locale?: string | null } } | null>("/api/auth/get-session"))?.user;
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  const missing = { ...(!user?.timeZone && timeZone && { timeZone }), ...(!user?.locale && { locale: t("common.language") }) };
  if (user && Object.keys(missing).length) await api("/api/auth/update-user", { method: "POST", body: missing });
}

/** A new team of the member's, which this session then works in. An error's message is the server's code for it, if there is one. */
export async function createTeam(name: string) {
  const { timeZone } = new Intl.DateTimeFormat().resolvedOptions();
  // Nobody sees the slug. It only has to be free.
  const response = await api("/api/auth/organization/create", { method: "POST", body: { name, slug: randomId(12), ...(timeZone ? { timeZone } : {}) } });
  if (!response.ok) throw new Error((await response.json().catch(() => null) as { code?: string } | null)?.code ?? `HTTP ${response.status}`);
  const active = await api("/api/auth/organization/set-active", { method: "POST", body: { organizationId: (await response.json() as { id: string }).id } });
  if (!active.ok) throw new Error(`HTTP ${active.status}`);
  await loadMe();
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

/** The device has a network, as far as it can tell. */
export const online = computed(() => network().online);
/** Grows when the server tells this phone of something new while the app is open. */
export const arrivals = signal(0);

/** How often the app reads while nobody can see it. */
const HIDDEN_MS = 60_000;

/**
 * Reads from the server now, whenever the person comes back to the app, the network to the device or something new to the
 * phone, and every `ms` while the app is open. `stays` says whether it goes on, less often, while the app is out of sight.
 */
export function whileOpen(ms: number, read: () => void, stays = () => false) {
  effect(() => {
    wakeCount();
    online();
    arrivals();
    const hidden = lifecycle() === "background";
    if (hidden && !stays()) return;
    untracked(read);
    const timer = setInterval(read, hidden ? Math.max(ms, HIDDEN_MS) : ms);
    cleanup(() => clearInterval(timer));
  });
}

/** Runs `act` a moment after the person comes back from somewhere else, such as the browser. The server may need that moment too. */
export function whenBack(act: () => void, ms = 4_000) {
  let away = false;
  effect(() => {
    if (lifecycle() !== "active") return void (away = true);
    if (!away) return;
    away = false;
    const timer = setTimeout(act, ms);
    cleanup(() => clearTimeout(timer));
  });
}

/** The words of a recording, empty when there were none. Null when the team has no credits left. */
export async function sendRecording(wav: Uint8Array, signal: AbortSignal) {
  const response = await api("/api/me/voice", { method: "POST", body: new Blob([wav], { type: "audio/wav" }), signal });
  if (response.status === 402) return null;
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return (await response.json() as Transcript).text;
}

/** How to sign in to this server, and what the person agrees to. */
export const signInMethods = () => get<SignInMethods>("/api/auth/native-app/methods");

/**
 * Opens the browser to sign in. The page answers with a `waka://signed-in` link (apps/web/lib/auth/native-app-plugin.ts). With
 * `newTeam` the person sets up a team there first.
 */
export async function startSignIn(method?: SignInMethod, newTeam = false) {
  pending = { state: secret(), verifier: secret(), method, newTeam };
  await keep(own(SIGN_IN), JSON.stringify(pending));
  await openSignIn();
}

/** The page that answers the open sign-in, in whichever browser. */
export function signInPage() {
  const { state, verifier, method, newTeam } = pending!;
  const challenge = base64url(createHash("sha256").update(verifier).digest());
  const page = `/native-sign-in?${new URLSearchParams({ challenge, state, ...(method && { method }) })}`;
  // The page for a new team leads on to `next`, by way of the login page when nobody is signed in (createTeamHref in apps/web).
  return server + (newTeam ? `/onboarding/org?next=${encodeURIComponent(page)}` : page);
}

export async function openSignIn() {
  signInError.set(false);
  await openUrl(signInPage());
}

/** Any page can open a `waka://` link, so only the one that answers this sign-in counts. */
async function followLink(url: string) {
  const link = new URL(url);
  if (token()) return;
  // The login page leads back here (NATIVE_START_LINK in apps/web/lib/auth/native-sign-in.ts). It changes nothing, so anyone may.
  if (link.host === "sign-in") return batch(() => { signInError.set(false); startsOver.update((count) => count + 1); });
  if (link.host !== "signed-in") return;
  if (!pending || link.searchParams.get("state") !== pending.state) return signInError.set(true);
  await finishSignIn(link.searchParams.get("code") ?? "");
}

/** Signs in with what the browser gave: the code in its link, or the six digits that the person types. */
export async function finishSignIn(code: string) {
  if (!pending) return;
  signInError.set(false);
  const response = await api("/api/auth/native-app/session", { method: "POST", body: { code, verifier: pending.verifier } }).catch(() => null);
  const issued = response?.ok ? response.headers.get("set-auth-token") : null;
  // The other way in may have come first.
  if (token()) return;
  if (!issued) return signInError.set(true);
  pending = null;
  await keep(own(SIGN_IN), null);
  await keep(own(TOKEN), issued);
  batch(() => { token.set(issued); signedOut.set(false); });
}

/** `gone` says that the account has ended, too. The next person on this device must not find what this one wrote. */
export async function forgetSession(gone = false) {
  const names = [own(TOKEN), own(WRITTEN)];
  // The next start would try an older version's session again. Once this server has refused it, it is another one's and stays.
  if (old && old === token()) { old = null; names.push(TOKEN, WRITTEN); }
  batch(() => { token.set(null); me.set(null); signedOut.set(!gone); });
  for (const name of names) await keep(name, null);
}

/** A path on the Setall server, or another site's address unchanged. */
export const serverUrl = (path: string) => new URL(path, server).toString();

/** A page of the web console in the team of this session, because the browser may have another one open. */
export function webPage(path: string) {
  const team = me()?.orgId;
  if (!team) return path;
  const [page, query] = path.split("?");
  const params = new URLSearchParams(query);
  params.set("org", team);
  return `${page}?${params}`;
}

/** Opens a link from a reply or a doc in the browser. Replies are untrusted, so other schemes do nothing. */
export function openLink(link: string) {
  const url = serverUrl(link);
  if (/^(?:https?|mailto):/.test(url)) void openUrl(url);
}

export async function signOut() {
  await keep(own(LEFT), token()!);
  await forgetSession();
  await endLeft();
}
