import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";

const uuid = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i).toLowerCase();
const token = z.object({ access_token: z.string().min(1).regex(/^\S+$/), token_type: z.string().regex(/^bearer$/i),
  expires_in: z.number().int().positive().optional() });
const member = z.object({
  "@odata.type": z.literal("#microsoft.graph.aadUserConversationMember"),
  id: z.string().min(1),
  userId: uuid,
  tenantId: uuid,
  roles: z.array(z.string().toLowerCase().pipe(z.enum(["owner", "member", "guest"]))),
  email: z.string().nullish(),
});
const page = z.object({
  value: z.array(member),
  "@odata.count": z.number().int().nonnegative().optional(),
  "@odata.nextLink": z.string().min(1).optional(),
});
type ChannelMember = { aadObjectId: string; tenantId: string; roles: string[] };

const tokens = new Map<string, { value: string; expires: number }>();
const graphOptions = { redirect: "error", cache: "no-store", credentials: "omit" } as const;

// One check makes several directory reads in a row, and each can take seconds. A finished answer is discarded when time runs out.
export function teamsVerificationDeadline(caller?: AbortSignal) {
  const timeout = AbortSignal.timeout(20_000);
  return caller ? AbortSignal.any([caller, timeout]) : timeout;
}

async function applicationToken(key: string, tenant: string, app: string, password: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const now = Date.now();
  const cached = tokens.get(key);
  if (cached && cached.expires > now) return cached.value;
  tokens.delete(key);
  const response = await fetch(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/token`, {
    ...graphOptions, signal, method: "POST",
    body: new URLSearchParams({ client_id: app, client_secret: password,
      scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
  });
  if (response.status !== 200) throw new Error("Token request failed");
  const { access_token, expires_in } = token.parse(await response.json());
  signal.throwIfAborted();
  const expires = now + (Math.min(expires_in ?? 0, 3600) - 120) * 1000;
  if (expires > Date.now()) {
    if (tokens.size >= 512 && !tokens.has(key)) tokens.delete(tokens.keys().next().value!);
    tokens.set(key, { value: access_token, expires });
  }
  return access_token;
}

async function botToken(tenant: string, signal: AbortSignal) {
  const app = process.env.TEAMS_APP_ID?.trim();
  const password = process.env.TEAMS_APP_PASSWORD?.trim();
  if (!app || !password) throw new Error("Teams bot authentication unavailable");
  const key = createHash("sha256").update(JSON.stringify([tenant, app, password])).digest("hex");
  return { key, bearer: await applicationToken(key, tenant, app, password, signal) };
}

function continuation(link: string, endpoint: URL) {
  const url = new URL(link);
  const query = [...url.searchParams];
  const path = url.pathname.split("/");
  const expected = endpoint.pathname.split("/");
  if (url.origin !== endpoint.origin || url.username || url.password || url.hash ||
      path.length !== expected.length || path.some((segment, index) => decodeURIComponent(segment) !== decodeURIComponent(expected[index])) ||
      query.length !== 1 || !/^\$(skiptoken|skip)$/i.test(query[0][0]) || !query[0][1]) {
    throw new Error("Invalid Graph continuation");
  }
  return url.href;
}

const unansweredCheck = new AsyncLocalStorage<(retryAfterMs?: number) => void>();
/** `retryAfterMs`: how long Teams asked to be left alone. */
export const teamsUnanswered = (retryAfterMs?: number) => unansweredCheck.getStore()?.(retryAfterMs);

/**
 * Tells a check that Teams did not answer (a rate limit, an outage, a timeout) from one that it refused. Both otherwise
 * look like a person who is not in the room.
 */
export async function teamsChecked<T>(check: () => Promise<T>) {
  let unanswered = false, retryAfterMs = 0;
  const value = await unansweredCheck.run((ms = 0) => { unanswered = true; retryAfterMs = Math.max(retryAfterMs, ms); }, check);
  return { value, unanswered, retryAfterMs };
}

export const teamsWait = { sleep: (ms: number, signal?: AbortSignal) => sleep(ms, undefined, { signal }) };

/**
 * The same check for a scheduled run, which can wait: a rate limit lasts about a minute. Checks again while Teams does not
 * answer, and never passes without an answer. A refusal is final.
 */
export async function patientTeamsCheck<T>(check: () => Promise<T>, signal?: AbortSignal) {
  for (let tries = 1; ; tries++) {
    const result = await teamsChecked(check);
    if (result.value || !result.unanswered) return result;
    const delay = result.retryAfterMs || 20_000;
    if (tries === 3 || delay > 120_000 || signal?.aborted) {
      console.warn("Teams did not answer a scheduled run's membership check", { tries });
      return result;
    }
    await teamsWait.sleep(delay, signal);
  }
}

/** Read direct and indirect channel members under the installed Teams app's RSC grant. */
export async function channelMembers(tenant: string, teamId: string, channelId: string, signal = teamsVerificationDeadline()): Promise<ChannelMember[]> {
  let reason = "configuration", status: number | undefined;
  try {
    const tenantId = uuid.parse(tenant);
    const team = uuid.parse(teamId);
    if (!channelId || /[\s/?#\\%;]/.test(channelId) || channelId === "." || channelId === "..") {
      throw new Error("Invalid Teams configuration or channel");
    }
    reason = "authentication";
    const { key, bearer } = await botToken(tenantId, signal);
    const get = (url: string) => fetch(url, { ...graphOptions, signal, headers: { authorization: `Bearer ${bearer}` } });
    let retried = false;
    const endpoint = new URL(`https://graph.microsoft.com/v1.0/teams/${team}/channels/${encodeURIComponent(channelId)}/allMembers`);
    const result: ChannelMember[] = [];
    const identities = new Set<string>();
    const memberships = new Set<string>();
    const pages = new Set<string>();
    let url = endpoint.href;
    let count: number | undefined;
    while (pages.size < 100 && !pages.has(url)) {
      pages.add(url);
      reason = "graph_request";
      signal.throwIfAborted();
      let response: Response | undefined;
      try {
        response = await get(url);
      } catch (error) {
        if (!(error instanceof TypeError) || retried || signal.aborted) throw error;
      }
      // Retry one transient GET across the whole roster. Leave throttled or deferred reads to a later check.
      if (!response || (!retried && [502, 503, 504].includes(response.status) && !response.headers.has("retry-after"))) {
        retried = true;
        await response?.body?.cancel();
        await sleep(200, undefined, { signal });
        response = await get(url);
      }
      if (response.status === 401 && tokens.get(key)?.value === bearer) tokens.delete(key);
      status = response.status;
      if (response.status === 403) reason = "graph_forbidden";
      if (response.status !== 200) throw new Error("Graph request failed");
      reason = "invalid_page";
      const data = page.parse(await response.json());
      if (data["@odata.count"] !== undefined) {
        if (count !== undefined && count !== data["@odata.count"]) throw new Error("Inconsistent member count");
        count = data["@odata.count"];
      }
      for (const person of data.value) {
        const identity = person.tenantId + "/" + person.userId;
        if (identities.has(identity) || memberships.has(person.id)) throw new Error("Duplicate member");
        if (/#ext#/i.test(person.email ?? "") && !person.roles.includes("guest") && person.tenantId === tenantId) {
          throw new Error("Inconsistent guest identity");
        }
        identities.add(identity);
        memberships.add(person.id);
        result.push({ aadObjectId: person.userId, tenantId: person.tenantId, roles: person.roles });
      }
      if (!data["@odata.nextLink"]) {
        if (!result.length || (count !== undefined && count !== result.length)) throw new Error("Incomplete member list");
        signal.throwIfAborted();
        return result;
      }
      reason = "invalid_paging";
      url = continuation(data["@odata.nextLink"], endpoint);
    }
  } catch {
    // Never surface token responses, authorization headers, or provider-supplied error bodies.
  }
  if (reason === "authentication" || (reason === "graph_request" && status !== 404)) teamsUnanswered();
  console.warn("Teams channel verification failed", { reason });
  throw new Error("Unable to verify Teams channel membership");
}

/** Read messages with the consent given when Waka was installed. Callers verify the room and its audience first. */
export async function teamsGraphRead(tenant: string, segments: string[], query: URLSearchParams | string, signal: AbortSignal) {
  const { key, bearer } = await botToken(uuid.parse(tenant), signal);
  const url = new URL("https://graph.microsoft.com/v1.0/" + segments.map(encodeURIComponent).join("/"));
  url.search = query.toString();
  const response = await fetch(url, { ...graphOptions, signal, headers: { authorization: "Bearer " + bearer } });
  if (response.status === 401 && tokens.get(key)?.value === bearer) tokens.delete(key);
  if (response.status === 200) return { status: 200, body: await response.json() as unknown };
  await response.body?.cancel();
  return { status: response.status };
}

const message = z.object({
  id: z.string(), messageType: z.literal("message"), lastEditedDateTime: z.null(), deletedDateTime: z.null(),
  from: z.object({ user: z.object({ id: uuid, tenantId: uuid.nullish() }), application: z.null().optional() }),
  chatId: z.string().nullish(), channelIdentity: z.object({ teamId: uuid, channelId: z.string() }).nullish(),
  replyToId: z.string().nullish(),
  attachments: z.array(z.object({ contentType: z.string(), name: z.string().nullish(), contentUrl: z.string().nullish() })),
});

type RoomMessage = { room: string; id: string; author: string } & (
  { scope: "groupChat" } | { scope: "channel"; team: string; root: string }
);

// The caller has already verified the installation, internal roster and sender. Use the bot's
// resource-specific consent to read only the signed activity. File access is checked separately.
export async function teamsMessageReferences(tenant: string, target: RoomMessage) {
  try {
    const tenantId = uuid.parse(tenant);
    const author = uuid.parse(target.author);
    const segments = [target.room, target.id, ...(target.scope === "channel" ? [target.root] : [])];
    if (segments.some(part => !part || /[\s/?#\\%;]/.test(part) || part === "." || part === "..")) return [];
    const room = encodeURIComponent(target.room), id = encodeURIComponent(target.id);
    const path = target.scope === "groupChat" ? `chats/${room}/messages/${id}` :
      `teams/${uuid.parse(target.team)}/channels/${room}/messages/${encodeURIComponent(target.root)}` +
      (target.root === target.id ? "" : "/replies/" + id);
    const signal = AbortSignal.timeout(3000);
    const { key, bearer } = await botToken(tenantId, signal);
    const response = await fetch("https://graph.microsoft.com/v1.0/" + path, {
      ...graphOptions, signal, headers: { authorization: "Bearer " + bearer },
    });
    if (response.status !== 200) {
      if (response.status === 401 && tokens.get(key)?.value === bearer) tokens.delete(key);
      await response.body?.cancel();
      return [];
    }
    const data = message.parse(await response.json());
    if (data.id !== target.id || data.from.user.id !== author || (data.from.user.tenantId && data.from.user.tenantId !== tenantId)) return [];
    if (target.scope === "groupChat" ? data.chatId !== target.room || data.channelIdentity != null :
      data.channelIdentity?.teamId !== target.team.toLowerCase() || data.channelIdentity.channelId !== target.room ||
      (data.replyToId ?? data.id) !== target.root) return [];
    return data.attachments.filter(file => file.contentType === "reference").map(file => ({
      contentType: file.contentType, ...(file.name && { name: file.name }), ...(file.contentUrl && { contentUrl: file.contentUrl }),
    }));
  } catch {
    return [];
  }
}
