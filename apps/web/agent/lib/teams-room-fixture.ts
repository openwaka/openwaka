import { createHash, randomUUID } from "node:crypto";
import type { TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq } from "drizzle-orm";
import type { DynamicContext, ToolContext } from "eve/tools";

import { slackWorkspace } from "./slack-room-fixture";
import { teamsChannelHost } from "./teams-history";
import { teamsMembership } from "./teams-member";
import { memberAuth } from "./whatsapp-auth";

type Scope = "personal" | "groupChat" | "channel";
export const scopes = ["personal", "groupChat", "channel"] as const;
export const serviceUrl = "https://smba.trafficmanager.net/emea/";

export async function teamsWorkspace(t: TestContext) {
  const f = await slackWorkspace(t);
  const { orgId, userId } = f;
  const tenant = randomUUID(), installation = randomUUID();
  const email = userId + "@example.test";
  const sender = { id: "sender", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", email, userPrincipalName: email };
  const peer = { id: "peer", tenantId: tenant, aadObjectId: randomUUID(), userRole: "user", name: "Alex" };
  Object.assign(process.env, { WAKA_FLAG_TEAMS_CHANNEL: orgId, TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: randomUUID(),
    BETTER_AUTH_URL: "https://example.test", OOMOL_PERSONAL_API_KEY: "fixture" });
  await db.insert(tables.teamsConnection).values({ id: installation, organizationId: orgId, teamsTenantId: tenant, botId: "bot", serviceUrl });
  await teamsChannelHost({ orgId, connectionId: installation, room: "channel" }, { channelData: { team: { aadGroupId: randomUUID() } } });
  t.after(() => db.delete(tables.chatStateCache).where(eq(tables.chatStateCache.keyPrefix, "openwaka:teams-history:" + orgId)));
  const state = { mode: "ok" as "ok" | "guest" | "denied" | "hang" | "down" | "no token", /** The peer went out of the room. */ alone: false, /** The sender did. */ gone: false, lookups: 0, replies: [] as string[], posts: [] as { path: string; text: string }[],
    cards: [] as { path: string; contentType: string; name?: string; content?: unknown }[], /** Teams refuses new cards. */ noCards: false, /** The error for every new message. */ fails: 0,
    /** What replaced a card that was already sent. */ updates: [] as { path: string; content: unknown }[] };
  t.mock.method(teamsMembership, "channelMembers", async () => (state.alone ? [sender] : state.gone ? [peer] : [sender, peer]).map(person => ({
    tenantId: tenant, aadObjectId: person.aadObjectId, roles: person === peer && state.mode === "guest" ? ["guest"] : [],
  })));
  const fetch = globalThis.fetch;
  t.mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === "login.microsoftonline.com" && state.mode === "no token") return new Response(null, { status: 503 });
    if (url.hostname === "login.microsoftonline.com") return Response.json({ access_token: "fixture", token_type: "Bearer", expires_in: 3600 });
    if (url.hostname !== "smba.trafficmanager.net") return fetch(input, init);
    if (url.pathname.includes("/activities")) {
      const activity = JSON.parse(String(init?.body));
      if (state.fails && init?.method !== "PUT") return new Response(null, { status: state.fails });
      if (activity.text && !activity.attachments?.length) {
        state.replies.push(activity.text);
        state.posts.push({ path: decodeURIComponent(url.pathname), text: activity.text });
        return Response.json({ id: "receipt" });
      }
      const [attachment] = activity.attachments;
      if (init?.method === "PUT") {
        state.updates.push({ path: decodeURIComponent(url.pathname), content: attachment.content });
        return Response.json({ id: "card" });
      }
      if (state.noCards) return new Response(null, { status: 413 });
      state.cards.push({ path: url.pathname, contentType: attachment.contentType, name: attachment.name, content: attachment.content });
      return Response.json({ id: "card" });
    }
    if (state.mode === "hang") {
      init!.signal!.throwIfAborted();
      return new Promise<Response>((_, reject) => init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true }));
    }
    if (state.mode === "denied") return new Response(null, { status: 403 });
    if (state.mode === "down") return new Response(null, { status: 503 });
    if (url.pathname.endsWith("/v3/conversations")) return Response.json({ id: "personal" });
    if (url.pathname.endsWith("/members/sender")) {
      state.lookups++;
      if (state.gone) return new Response(null, { status: 404 });
      return Response.json(sender);
    }
    if (url.pathname.endsWith("/members/peer") && !state.alone) return Response.json(peer);
    // Only the room gets a guest. A private chat has the person and Waka.
    const members = url.pathname.includes("/conversations/personal/") || state.alone ? [sender]
      : [...state.gone ? [] : [sender], state.mode === "guest" ? { ...peer, userRole: "guest" } : peer];
    if (url.pathname.endsWith("/pagedmembers")) return Response.json({ members });
    if (url.pathname.endsWith("/members")) return Response.json(members);
    throw new Error("Unexpected Teams request: " + url.pathname);
  });
  const attrs = (scope: Scope) => ({ teamsConnectionId: installation, teamsTenantId: tenant, teamsUserId: sender.id,
    teamsAadObjectId: sender.aadObjectId, teamsConversationType: scope, teamsServiceUrl: serviceUrl,
    teamsConversationId: scope === "channel" ? "channel;messageid=root" : scope, teamsReplyToId: scope === "personal" ? "" : "root" });
  function context(scope: Scope, extra: Record<string, unknown> = {}) {
    const ctx = f.makeContext("CPUBLIC");
    const current = memberAuth("waka-teams", f, { ...attrs(scope), ...extra } as Record<string, string>);
    ctx.session.auth = { current, initiator: current };
    return ctx as typeof ctx & DynamicContext & ToolContext;
  }
  const teamsOnly = () => db.update(tables.user).set({ emailVerified: false,
    email: createHash("sha256").update(JSON.stringify([tenant, sender.aadObjectId])).digest("hex") + "@teams.invalid" })
    .where(eq(tables.user.id, userId));
  return { ...f, state, context, teamsOnly, tenant, sender, peer };
}
