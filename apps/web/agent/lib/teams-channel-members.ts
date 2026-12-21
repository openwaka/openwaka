import { z } from "zod";

const uuid = z.string().regex(/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i).toLowerCase();
const token = z.object({ access_token: z.string().min(1).regex(/^\S+$/), token_type: z.string().regex(/^bearer$/i) });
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

/** Read direct and indirect channel members under the installed Teams app's RSC grant. */
export async function channelMembers(tenant: string, teamId: string, channelId: string): Promise<ChannelMember[]> {
  let reason = "configuration";
  try {
    const app = process.env.TEAMS_APP_ID?.trim();
    const password = process.env.TEAMS_APP_PASSWORD?.trim();
    const tenantId = uuid.parse(tenant);
    const team = uuid.parse(teamId);
    if (!app || !password || !channelId || /[\s/?#\\%;]/.test(channelId) || channelId === "." || channelId === "..") {
      throw new Error("Invalid Teams configuration or channel");
    }
    const options = { signal: AbortSignal.timeout(5000), redirect: "error", cache: "no-store", credentials: "omit" } as const;
    reason = "authentication";
    const tokenResponse = await fetch(`https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`, {
      ...options, method: "POST",
      body: new URLSearchParams({ client_id: app, client_secret: password,
        scope: "https://graph.microsoft.com/.default", grant_type: "client_credentials" }),
    });
    if (tokenResponse.status !== 200) throw new Error("Token request failed");
    const bearer = token.parse(await tokenResponse.json()).access_token;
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
      const response = await fetch(url, { ...options, headers: { authorization: `Bearer ${bearer}` } });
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
        options.signal.throwIfAborted();
        return result;
      }
      reason = "invalid_paging";
      url = continuation(data["@odata.nextLink"], endpoint);
    }
  } catch {
    // Never surface token responses, authorization headers, or provider-supplied error bodies.
  }
  console.warn("Teams channel verification failed", { reason });
  throw new Error("Unable to verify Teams channel membership");
}
