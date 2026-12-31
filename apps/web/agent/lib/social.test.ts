import { approvalCard } from "./approval-fixture";
import { integrationTools } from "../tools/integrations";
import { toolPolicyStore, db, tables, webThreadId } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { after, before, test, type TestContext } from "node:test";

import { inferApprovalLocale } from "@waka/protocol/approval-copy";
import { turnSocial } from "../integrations/turn-fixture";
import { socialTools } from "../integrations/social";
import { aisaApiConfigFromEnv, orgProfileId, resetAisaCachesForTests } from "./aisa-api";
import { buildSocialCatalog, postPlan, prepareSocialCall, publicationMicros } from "./social-catalog";
import { scriptedDecisions } from "./decision-fixture";
import { reasonCopy } from "./connector-approval-copy";
import { slackRoomFixture } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");
const { dynamicEvaluate } = requireEve("#dynamic/definition.js");

const KEY = "fake-aisa-key";
const orgId = randomUUID();
const adminUserId = randomUUID();
const adminMemberId = randomUUID();
const memberUserId = randomUUID();
const memberMemberId = randomUUID();
const peerUserId = randomUUID();
const peerMemberId = randomUUID();
const adminEmail = `social-admin-${adminUserId.slice(0, 6)}@example.test`;

const accountParam = { name: "accountId", in: "path", required: true, schema: { type: "string" } };
const postParam = { name: "postId", in: "path", required: true, schema: { type: "string" } };
const locationParam = { name: "locationId", in: "query", schema: { type: "string" } };
const profileParam = { name: "profileId", in: "query", schema: { type: "string" } };
const json = (schema: Record<string, unknown>, required = true) => ({ required, content: { "application/json": { schema } } });
const caps = (scope: string, capability?: string) => ({ "x-aisa-capabilities": { required_scope: scope, ...(capability && { capability }) } });
const free = { "x-aisa-pricing": { kind: "no_customer_charge" } };
const fixed = (micros: number) => ({ "x-aisa-pricing": { kind: "fixed_request", customer_micros_usd: micros } });
const perPost = {
  "x-aisa-pricing": {
    kind: "metered_event", meter: "social.post.published",
    description: "Publication is metered under social.post.published:<platform>. Each platform target is charged separately, only once it is published: " +
      "an X post costs $0.015, or $0.200 when its effective text contains a URL (media URLs do not select the text-URL price); a post on any other platform costs $0.01. Draft creation is free.",
  },
};
const postBody = json({
  type: "object",
  properties: {
    content: { type: ["string", "null"] }, isDraft: { type: ["boolean", "null"] }, publishNow: { type: ["boolean", "null"] },
    scheduledFor: { type: ["string", "null"] }, timezone: { type: ["string", "null"] }, title: { type: ["string", "null"] },
    mediaItems: { type: ["array", "null"], items: { type: "object", properties: {
      url: { type: "string" }, mediaId: { type: "string" }, type: { type: "string" }, altText: { type: "string" }, thumbnailUrl: { type: "string" },
    } } },
    platforms: {
      type: ["array", "null"],
      items: { type: "object", properties: { accountId: { type: "string" }, platform: { type: "string" }, customContent: { type: "string" }, customMedia: { type: "array" }, scheduledFor: { type: "string" }, platformSpecificData: { type: "object" } } },
    },
    profileId: { type: ["string", "null"] },
  },
});
const openapi = {
  openapi: "3.1.0",
  paths: {
    "/apis/v1/social/accounts": { get: { operationId: "listAccounts", summary: "List accounts", parameters: [profileParam], ...caps("social:read"), ...free } },
    "/apis/v1/social/accounts/{accountId}": { delete: { operationId: "disconnectAccount", summary: "Disconnect an account", parameters: [accountParam], ...caps("social:publish"), ...free } },
    "/apis/v1/social/accounts/{accountId}/linkedin-post-analytics": {
      get: { operationId: "getLinkedInPostAnalytics", summary: "LinkedIn post analytics", parameters: [accountParam, { name: "urn", in: "query", schema: { type: "string" } }], ...caps("social:read"), ...fixed(1000) },
    },
    "/apis/v1/social/connect/{platform}": { get: { operationId: "connectAccount", summary: "Start a sign-in", parameters: [profileParam], ...caps("social:draft"), ...free } },
    "/apis/v1/social/webhooks": { post: { operationId: "createWebhook", summary: "Create a webhook", ...caps("social:draft"), ...free, requestBody: json({ type: "object", properties: { profileId: { type: "string" }, url: { type: "string" } } }) } },
    "/apis/v1/social/usage": { get: { operationId: "getUsage", summary: "Usage", ...caps("social:read"), ...free } },
    "/apis/v1/social/posts": {
      get: { operationId: "listPosts", summary: "List posts", parameters: [profileParam, { name: "status", in: "query", schema: { type: "string" } }], ...caps("social:read"), ...free },
      post: { operationId: "createPost", summary: "Create a post", ...caps("social:draft", "social.posts.create@1"), ...perPost, requestBody: postBody },
    },
    "/apis/v1/social/posts/{postId}": {
      get: { operationId: "getPost", summary: "Get a post", parameters: [postParam], ...caps("social:read"), ...free },
      put: { operationId: "updatePost", summary: "Update a post", parameters: [postParam], ...caps("social:draft"), ...perPost, requestBody: postBody },
      delete: { operationId: "deletePost", summary: "Delete a post", parameters: [postParam], ...caps("social:publish"), ...free },
    },
    "/apis/v1/social/posts/{postId}/retry": { post: { operationId: "retryPost", summary: "Retry failed platforms", parameters: [postParam], ...caps("social:publish"), ...perPost } },
    "/apis/v1/social/twitter/posts/{postId}/unpublish": {
      post: { operationId: "unpublishXPost", summary: "Remove an X post", parameters: [postParam], ...caps("social:publish", "social.twitter_engagement.unpublish_x_post@1"), ...fixed(1000) },
    },
    "/apis/v1/social/comments/{postId}/reply": {
      post: {
        operationId: "replyToComment", summary: "Reply to a comment", parameters: [postParam], ...caps("social:publish"), ...free,
        requestBody: json({ type: "object", required: ["accountId", "message"], properties: { accountId: { type: "string" }, commentId: { type: "string" }, message: { type: "string" } } }),
      },
    },
    // The same shapes as the live document: lists of objects, settings nested in objects, and lists that replace what is there.
    "/apis/v1/social/accounts/{accountId}/gmb-food-menus": {
      put: {
        operationId: "updateFoodMenus", summary: "Update food menus", parameters: [accountParam, locationParam], ...caps("social:publish"), ...free,
        requestBody: json({ type: "object", required: ["menus"], properties: { menus: { type: "array", items: { type: "object" } }, updateMask: { type: "string" } } }),
      },
    },
    "/apis/v1/social/accounts/{accountId}/gmb-location-details": {
      put: {
        operationId: "updateLocationDetails", summary: "Update location details", parameters: [accountParam, locationParam], ...caps("social:publish"), ...free,
        requestBody: json({
          type: "object", required: ["updateMask"], additionalProperties: true,
          properties: {
            updateMask: { type: "string" }, websiteUri: { type: "string" }, profile: { type: "object", properties: { description: { type: "string" } } },
            regularHours: { type: "object", properties: { periods: { type: "array", items: { type: "object" } } } },
            specialHours: { type: "object", properties: { specialHourPeriods: { type: "array", items: { type: "object" } } } },
          },
        }),
      },
    },
    "/apis/v1/social/accounts/{accountId}/gmb-services": {
      put: {
        operationId: "replaceServices", summary: "Replace services", parameters: [accountParam, locationParam], ...caps("social:publish"), ...free,
        requestBody: json({ type: "object", required: ["serviceItems"], properties: { serviceItems: { type: "array", items: { type: "object" } } } }),
      },
    },
    "/apis/v1/social/posts/{postId}/update-metadata": {
      post: {
        operationId: "updatePostMetadata", summary: "Update post metadata", parameters: [postParam], ...caps("social:publish"), ...free,
        requestBody: json({
          type: "object", required: ["platform"],
          properties: {
            platform: { type: "string", enum: ["youtube"] }, title: { type: "string" }, description: { type: "string" }, tags: { type: "array", items: { type: "string" } },
            privacyStatus: { type: "string" }, madeForKids: { type: "boolean" }, videoId: { type: "string" }, accountId: { type: "string" },
          },
        }),
      },
    },
    "/apis/v1/social/accounts/{accountId}/facebook-page": {
      get: { operationId: "getFacebookPages", summary: "List Facebook Pages", parameters: [accountParam], ...caps("social:read"), ...free },
      put: { operationId: "selectFacebookPage", summary: "Select the Facebook Page", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["selectedPageId"], properties: { selectedPageId: { type: "string" } } }) },
    },
    "/apis/v1/social/accounts/{accountId}/linkedin-organization": {
      put: { operationId: "selectOrganization", summary: "Select the LinkedIn organization", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["accountType"], properties: { accountType: { type: "string" }, selectedOrganization: { type: "object" } } }) },
    },
    "/apis/v1/social/accounts/{accountId}/gmb-locations": {
      put: { operationId: "selectLocation", summary: "Select the location", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["selectedLocationId"], properties: { selectedLocationId: { type: "string" } } }) },
    },
    "/apis/v1/social/accounts/{accountId}/pinterest-boards": {
      post: { operationId: "createBoard", summary: "Create Pinterest board", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["name"], properties: { name: { type: "string" } } }) },
      put: { operationId: "setDefaultBoard", summary: "Set default Pinterest board", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["defaultBoardId"], properties: { defaultBoardId: { type: "string" }, defaultBoardName: { type: "string" } } }) },
    },
    "/apis/v1/social/accounts/{accountId}/reddit-subreddits": {
      put: { operationId: "setDefaultSubreddit", summary: "Set default subreddit", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["defaultSubreddit"], properties: { defaultSubreddit: { type: "string" } } }) },
    },
    "/apis/v1/social/accounts/{accountId}/youtube-playlists": {
      post: { operationId: "createPlaylist", summary: "Create YouTube playlist", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["title"], properties: { title: { type: "string" } } }) },
      put: { operationId: "setDefaultPlaylist", summary: "Set default YouTube playlist", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["defaultPlaylistId"], properties: { defaultPlaylistId: { type: "string" }, defaultPlaylistName: { type: "string" } } }) },
    },
    "/apis/v1/social/accounts/{accountId}/gmb-locations/assign": {
      post: { operationId: "assignLocation", summary: "Assign a location to a new account", parameters: [accountParam], ...caps("social:publish"), ...free, requestBody: json({ type: "object", required: ["selectedLocationId"], properties: { googleAccountId: { type: "string" }, profileId: { type: "string" }, selectedLocationId: { type: "string" } } }) },
    },
    "/apis/v1/social/media/presign": { post: { operationId: "presignMedia", summary: "Upload media", ...caps("social:draft"), ...free, requestBody: json({ type: "object", properties: { profileId: { type: "string" } } }) } },
    "/apis/v1/social/accounts/{accountId}/insights": { get: { operationId: "getInsights", summary: "Insights", parameters: [accountParam], "x-aisa-status": "disabled", ...caps("social:read"), ...free } },
  },
};

type Seen = { method: string; path: string; query: URLSearchParams; headers: IncomingHttpHeaders; body: Record<string, unknown> | undefined };
type Account = { id: string; platform: string; profileId: string; displayName: string; username: string | null; status: string };
const seen: Seen[] = [];
const profiles: { id: string; name: string; isDefault: boolean; createdAt: string }[] = [];
const accounts = new Map<string, Account>();
const posts = new Map<string, Record<string, unknown>>();
const state = { create: "ok" as "ok" | "unknown" | "price", profilePosts: 0 };

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://fake.test");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  const body = text ? JSON.parse(text) as Record<string, unknown> : undefined;
  const send = (status: number, value: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(value));
  };
  const fail = (status: number, code: string, message: string) => send(status, { error: { code, message, type: "invalid_request_error" } });
  if (url.pathname === "/info/openapi/aisa-social.json") return send(200, openapi);
  seen.push({ method: req.method ?? "GET", path: url.pathname, query: url.searchParams, headers: req.headers, body });
  if (req.headers.authorization !== `Bearer ${KEY}`) return fail(401, "unauthorized", "Invalid key.");
  const route = `${req.method} ${url.pathname}`;
  if (route === "GET /apis/v1/social/profiles") return send(200, { data: profiles, nextCursor: null });
  if (route === "POST /apis/v1/social/profiles") {
    state.profilePosts += 1;
    const created = { id: `prf_${randomUUID().replaceAll("-", "").slice(0, 22)}`, name: String(body?.name), isDefault: false, createdAt: new Date().toISOString() };
    profiles.push(created);
    return send(201, created);
  }
  // The listing ignores profileId here, so the tools must filter by the team's profile themselves.
  if (route === "GET /apis/v1/social/accounts") return send(200, { data: [...accounts.values()], nextCursor: null });
  const account = url.pathname.match(/^\/apis\/v1\/social\/accounts\/([^/]+)$/)?.[1];
  if (account && req.method === "DELETE") {
    const found = accounts.get(account);
    if (!found) return fail(404, "not_found", "No such account.");
    found.status = "disconnected";
    return send(200, found);
  }
  if (/^\/apis\/v1\/social\/accounts\/[^/]+\/linkedin-post-analytics$/.test(url.pathname)) return send(200, { impressions: 120 });
  if (/^\/apis\/v1\/social\/connect\/[a-z]+$/.test(url.pathname)) {
    return send(200, { authUrl: "https://connect.example.test/s/cs_1", connectSessionId: "cs_1", expiresAt: new Date(Date.now() + 60_000).toISOString() });
  }
  if (route === "GET /apis/v1/social/posts") return send(200, { data: [...posts.values()].filter((item) => item.profileId === url.searchParams.get("profileId")), nextCursor: null });
  if (route === "POST /apis/v1/social/posts") {
    if (state.create === "unknown") return fail(502, "outcome_unknown", "The platform did not answer in time.");
    const cap = Number(req.headers["x-aisa-max-price-usd"] ?? Infinity);
    if (state.create === "price" && cap < 0.5) return fail(402, "estimated_price_exceeds_max_price", "This request is estimated at US$0.50.");
    const created = { id: `pst_N${posts.size}`, status: body?.publishNow ? "publishing" : body?.scheduledFor ? "scheduled" : "draft", ...body };
    posts.set(created.id, created);
    return send(body?.publishNow ? 202 : 201, created);
  }
  const post = url.pathname.match(/^\/apis\/v1\/social\/posts\/([^/]+)$/)?.[1];
  if (post) {
    const found = posts.get(post);
    if (!found) return fail(404, "not_found", "No such post.");
    if (req.method === "PUT") {
      Object.assign(found, body);
      return send(200, found);
    }
    if (req.method === "DELETE") {
      posts.delete(post);
      return send(200, { id: post, deleted: true });
    }
    return send(200, found);
  }
  if (/^\/apis\/v1\/social\/comments\/[^/]+\/reply$/.test(url.pathname)) return send(200, { id: "reply_1" });
  return fail(404, "not_found", `No route ${route}.`);
});

let testEnv: NodeJS.ProcessEnv;
let teamProfile: string;

type LooseTool = {
  execute: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
  approval?: {
    request: (arg: unknown) => Promise<unknown>;
    response: (arg: unknown) => Promise<{ status: string; reason?: string }>;
    prompt: (arg: unknown) => string;
  };
};
let tools: Record<string, LooseTool>;
const signal = new AbortController().signal;

function makeSession(userId: string | null, memberId: string | null, authenticator: "waka-web" | "waka-slack" = "waka-web", extra: Record<string, string> = {}) {
  const auth = memberAuth(authenticator, { orgId, userId, memberId }, { ...(memberId && { webThreadId: webThreadId(memberId) }), ...extra });
  return { id: randomUUID(), auth: { current: auth, initiator: auth } };
}
type Session = ReturnType<typeof makeSession>;

const ask = (tool: LooseTool, session: Session, toolInput: unknown, callId: string) =>
  tool.approval!.request({ session, toolInput, abortSignal: signal, callId });
const reason = async (tool: LooseTool, session: Session, toolInput: unknown, callId: string) =>
  (await ask(tool, session, toolInput, callId) as { reason: string }).reason;
const respond = (tool: LooseTool, session: Session, callId: string, responder: Session = session, decision = "approve") =>
  tool.approval!.response({ session, request: { principal: session.auth.current, callId }, response: { principal: responder.auth.current, decision } });
/** approved: the requester answers the card first, as the chat does before execution. */
const run = async (tool: LooseTool, session: Session, input: unknown, callId: string, approved = false) => {
  if (approved) await respond(tool, session, callId);
  return tool.execute(input, {
    session, callId, abortSignal: signal,
    // The chat has no finished sign-in, so a tool that needs one stops here with its key.
    getToken: (provider: { getToken: () => Promise<unknown> }) => provider.getToken(),
    ...(approved && { approval: { responder: { type: "user", id: session.auth.current.principalId } } }),
  });
};
const runWithoutResponse = (tool: LooseTool, session: Session, input: unknown, callId: string) =>
  tool.execute(input, { session, callId, abortSignal: signal, approval: { responder: { type: "user", id: session.auth.current.principalId } } });
/** The admin in a shared Slack channel, where cards have a length limit and the chat is not private. */
async function adminRoom(t: TestContext) {
  const { attrs } = await slackRoomFixture(t, orgId, { USENDER: adminEmail });
  t.after(() => db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId)));
  return makeSession(adminUserId, adminMemberId, "waka-slack", attrs("C123:123.45"));
}
const openCard = async (session: Session, input: unknown, callId: string) => {
  assert.equal(await ask(tools.social_execute, session, input, callId), "user-approval");
  return prompt(input, callId);
};
const sent = (method: string, pattern: RegExp) => seen.filter((item) => item.method === method && pattern.test(item.path));
const prompt = (input: unknown, callId: string) => tools.social_execute.approval!.prompt({ input, callId });

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  testEnv = { ...process.env, AISA_API_KEY: KEY, AISA_API_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  await db.insert(tables.organization).values({ id: orgId, name: "Social Test Org", slug: `social-${orgId.slice(0, 8)}` });
  await db.insert(tables.user).values([
    { id: adminUserId, name: "Ana Admin", email: adminEmail, emailVerified: true, locale: "en" },
    { id: memberUserId, name: "Max Member", email: `social-member-${memberUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "zh" },
    { id: peerUserId, name: "Pia Peer", email: `social-peer-${peerUserId.slice(0, 6)}@example.test`, emailVerified: true, locale: "en" },
  ]);
  await db.insert(tables.member).values([
    { id: adminMemberId, organizationId: orgId, userId: adminUserId, role: "admin" },
    { id: memberMemberId, organizationId: orgId, userId: memberUserId, role: "member" },
    { id: peerMemberId, organizationId: orgId, userId: peerUserId, role: "member" },
  ]);
  tools = socialTools(testEnv) as unknown as Record<string, LooseTool>;
});

after(async () => {
  server.close();
  // Other files still have approvals in flight. The test runner drops the shared database after all files finish.
  await db.delete(tables.slackConnection).where(eq(tables.slackConnection.organizationId, orgId));
  await db.delete(tables.member).where(eq(tables.member.organizationId, orgId));
  await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
  await db.delete(tables.user).where(inArray(tables.user.id, [adminUserId, memberUserId, peerUserId]));
  await db.$client.end();
});

test("the social catalog keeps account, post and profile operations, classifies them by declared scope and reads post prices", () => {
  assert.equal(socialTools({} as NodeJS.ProcessEnv), null);
  const catalog = buildSocialCatalog(openapi);
  assert.deepEqual(catalog.operations.map((op) => op.operationId).sort(),
    ["createBoard", "createPlaylist", "createPost", "deletePost", "getFacebookPages", "getLinkedInPostAnalytics", "getPost", "listPosts", "replaceServices", "replyToComment", "selectFacebookPage", "selectLocation", "selectOrganization", "setDefaultBoard", "setDefaultPlaylist", "setDefaultSubreddit", "unpublishXPost", "updateFoodMenus", "updateLocationDetails", "updatePost", "updatePostMetadata"]);
  // Everything else, from posts to boards and playlists themselves, stays with every member's own approval.
  assert.deepEqual(catalog.operations.filter((op) => op.adminOnly).map((op) => op.operationId).sort(),
    ["selectFacebookPage", "selectLocation", "selectOrganization", "setDefaultBoard", "setDefaultPlaylist", "setDefaultSubreddit"]);
  const create = catalog.byId.get("social.posts.create@1")!;
  assert.deepEqual(create.pricing, { kind: "per_post", xMicros: 15_000, xUrlMicros: 200_000, otherMicros: 10_000 });
  assert.equal(catalog.xRemovalMicros, 1000);

  const list = prepareSocialCall(catalog.byId.get("listPosts")!, { operationId: "listPosts", query: { status: "scheduled" } }, "prf_team");
  assert.deepEqual([list.effect, list.query.get("profileId"), list.profile], ["read", "prf_team", true]);
  assert.throws(() => prepareSocialCall(catalog.byId.get("listPosts")!, { operationId: "listPosts", query: { profileId: "prf_other" } }, "prf_team"), /Do not pass profileId/);
  assert.throws(() => prepareSocialCall(catalog.byId.get("getPost")!, { operationId: "getPost", pathParams: { postId: ".." } }, "prf_team"), /cannot be/);
  const base = { operationId: "createPost", body: { content: "Hi", platforms: [{ accountId: "acc_X1" }] } };
  const draft = prepareSocialCall(create, base, "prf_team");
  assert.deepEqual([draft.effect, draft.post, draft.accountIds, draft.body?.profileId], ["change", { kind: "create", delivery: "draft" }, ["acc_X1"], "prf_team"]);
  for (const [body, error] of [
    [{ ...base.body, profileId: "prf_other" }, /Do not pass profileId/],
    [{ ...base.body, content: "see prf_other" , platforms: [{ accountId: "acc_X1", customContent: "prf_other" }] }, /Do not pass profileId/],
    [{ ...base.body, mediaItems: [{ mediaId: "med_abc" }] }, /public https url/],
    [{ ...base.body, scheduledFor: "2026-12-24T09:00:00" }, /Pass timezone/],
    [{ ...base.body, scheduledFor: "2026-12-24T09:00:00", timezone: "Mars/Olympus" }, /IANA name/],
    [{ ...base.body, scheduledFor: "next friday", timezone: "Europe/Berlin" }, /ISO 8601/],
    [{ ...base.body, scheduledFor: "2026-12-24T09:00:00Z", publishNow: true }, /cannot be combined/],
    [{ content: "Hi" }, /Pass platforms/],
    [{ content: "Hi", platforms: [{ platform: "twitter" }] }, /needs the accountId/],
  ] as const) assert.throws(() => prepareSocialCall(create, { operationId: "createPost", body }, "prf_team"), error);
  const scheduled = prepareSocialCall(create, { operationId: "createPost", body: { ...base.body, scheduledFor: "2026-12-24T09:00:00+01:00" } }, "prf_team");
  assert.equal(scheduled.post?.delivery, "schedule");

  const plan = postPlan(prepareSocialCall(create, {
    operationId: "createPost",
    body: { content: "Sale today", platforms: [{ accountId: "acc_X1", platform: "twitter" }, { accountId: "acc_X2", platform: "x", customContent: "Shop at acme.example" }, { accountId: "acc_L1", platform: "linkedin" }] },
  }, "prf_team"), null)!;
  assert.equal(publicationMicros(create.pricing, plan.targets), 15_000 + 200_000 + 10_000);
  const reply = prepareSocialCall(catalog.byId.get("replyToComment")!, { operationId: "replyToComment", pathParams: { postId: "1789" }, body: { accountId: "acc_X1", message: "Thanks!" } }, "prf_team");
  assert.deepEqual([reply.nativePostId, reply.accountIds, reply.profile], [true, ["acc_X1"], false]);
});

test("reads before the first connection create no AIsa profile", async () => {
  resetAisaCachesForTests();
  const member = makeSession(memberUserId, memberMemberId);
  const listed = await run(tools.social_list_accounts, member, {}, "call-list-none");
  assert.deepEqual(listed.accounts, []);
  assert.match(String(listed.hint), /No social account is connected/);
  await run(tools.social_search_operations, member, { q: "post" }, "call-search-none");
  await assert.rejects(() => run(tools.social_execute, member, { operationId: "listPosts" }, "call-read-none"), /No social account is connected/);
  assert.equal(state.profilePosts, 0);

  teamProfile = await orgProfileId(aisaApiConfigFromEnv(testEnv)!, orgId, signal);
  assert.equal(state.profilePosts, 1);
  const team = { profileId: teamProfile, status: "active" };
  accounts.set("acc_X1", { id: "acc_X1", platform: "twitter", displayName: "Acme", username: "acme", ...team });
  accounts.set("acc_L1", { id: "acc_L1", platform: "linkedin", displayName: "Acme Inc", username: null, ...team });
  accounts.set("acc_G1", { id: "acc_G1", platform: "googlebusiness", displayName: "Acme Bistro", username: null, ...team });
  accounts.set("acc_I0", { id: "acc_I0", platform: "instagram", displayName: "Old Insta", username: "old", profileId: teamProfile, status: "disconnected" });
  accounts.set("acc_B1", { id: "acc_B1", platform: "twitter", displayName: "Other Team", username: "other", profileId: "prf_other_team", status: "active" });
  posts.set("pst_S1", {
    id: "pst_S1", profileId: teamProfile, status: "scheduled", content: "Winter sale", scheduledFor: "2026-12-24T09:00:00", timezone: "America/New_York",
    platforms: [{ accountId: "acc_X1", platform: "twitter", status: "scheduled" }],
  });
  posts.set("pst_P1", {
    id: "pst_P1", profileId: teamProfile, status: "published", content: "Launch day",
    platforms: [{ accountId: "acc_X1", platform: "twitter", status: "published" }, { accountId: "acc_L1", platform: "linkedin", status: "published" }],
  });
  posts.set("pst_B1", { id: "pst_B1", profileId: "prf_other_team", status: "draft", content: "Theirs", platforms: [{ accountId: "acc_B1", platform: "twitter" }] });
});

test("members see only their team's accounts, and reads run directly on the team's profile", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const listed = await run(tools.social_list_accounts, member, {}, "call-list");
  assert.deepEqual((listed.accounts as { accountId: string }[]).map((item) => item.accountId), ["acc_X1", "acc_L1", "acc_G1"]);
  assert.deepEqual((listed.accounts as Record<string, unknown>[])[0], { accountId: "acc_X1", platform: "twitter", platformName: "X", name: "Acme", username: "acme", status: "active" });

  const read = { operationId: "listPosts", query: { status: "scheduled" } };
  assert.equal(await ask(tools.social_execute, member, read, "call-read"), "not-applicable");
  const result = await run(tools.social_execute, member, read, "call-read");
  assert.equal(result.ok, true);
  assert.deepEqual(sent("GET", /^\/apis\/v1\/social\/posts$/).at(-1)?.query.get("profileId"), teamProfile);
  assert.equal(sent("GET", /^\/apis\/v1\/social\/posts$/).at(-1)?.headers["x-aisa-max-price-usd"], undefined);

  const before = seen.length;
  await assert.rejects(() => run(tools.social_execute, member, { operationId: "getLinkedInPostAnalytics", pathParams: { accountId: "acc_B1" } }, "call-foreign"), /not one of this team's/);
  await assert.rejects(() => run(tools.social_execute, member, { operationId: "getLinkedInPostAnalytics", pathParams: { accountId: "acc_I0" } }, "call-gone"), /not one of this team's/);
  await assert.rejects(() => run(tools.social_execute, member, { operationId: "getPost", pathParams: { postId: "pst_B1" } }, "call-foreign-post"), /not one of this team's/);
  await assert.rejects(() => run(tools.social_execute, member, { operationId: "listPosts", query: { profileId: "prf_other_team" } }, "call-foreign-profile"), /Do not pass profileId/);
  assert.deepEqual(seen.slice(before).filter((item) => /analytics/.test(item.path)), [], "nothing was read for another team");
  const analytics = await run(tools.social_execute, member, { operationId: "getLinkedInPostAnalytics", pathParams: { accountId: "acc_L1" } }, "call-analytics");
  assert.deepEqual(analytics.result, { impressions: 120 });
});

test("publishing and scheduling wait for the requester's approval, and the card shows accounts, text, media, timing and price", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const peer = makeSession(peerUserId, peerMemberId);
  const input = {
    operationId: "createPost", language: "en",
    body: {
      content: "Holiday sale starts now", mediaItems: [{ url: "https://cdn.example.test/sale.png" }], scheduledFor: "2026-12-24T09:00:00", timezone: "America/New_York",
      platforms: [{ accountId: "acc_X1", platform: "twitter" }, { accountId: "acc_L1", platform: "linkedin" }],
    },
  };
  assert.equal(await ask(tools.social_execute, member, input, "call-schedule"), "user-approval");
  const card = prompt(input, "call-schedule");
  for (const line of [
    "Schedule this post?", "Accounts: X @acme, LinkedIn Acme Inc", "Text: \"Holiday sale starts now\"", "Media: 1 file: https://cdn.example.test/sale.png",
    // Web chat renders Markdown, so the card escapes underscores.
    "When: Thursday, December 24, 2026 at 9:00 AM (America/New\\_York)", "Price: up to US$0.025, charged by AIsa per platform once published",
  ]) assert.ok(card.includes(line), `${line}\n---\n${card}`);

  assert.equal((await respond(tools.social_execute, member, "call-schedule", peer)).status, "rejected");
  await assert.rejects(() => run(tools.social_execute, member, input, "call-schedule"), /approval is missing/);
  // An approval context without the requester's answer (a recheck on resume) cannot use the pin.
  await assert.rejects(() => runWithoutResponse(tools.social_execute, member, input, "call-schedule"), /approval is missing, was used/);
  assert.equal(await ask(tools.social_execute, member, input, "call-schedule"), "user-approval");
  await assert.rejects(() => run(tools.social_execute, member, { ...input, body: { ...input.body, content: "Changed" } }, "call-schedule", true), /no longer matches/);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/posts$/).length, 0);

  assert.equal(await ask(tools.social_execute, member, input, "call-schedule-2"), "user-approval");
  const created = await run(tools.social_execute, member, input, "call-schedule-2", true);
  assert.deepEqual([created.ok, created.effect, created.httpStatus], [true, "change", 201]);
  const [request] = sent("POST", /^\/apis\/v1\/social\/posts$/);
  assert.equal(request.body?.profileId, teamProfile);
  assert.equal(request.headers["x-aisa-max-price-usd"], "0.025");
  assert.equal(request.headers["idempotency-key"], undefined);
  await assert.rejects(() => run(tools.social_execute, member, input, "call-schedule-2", true), /approval is missing, was used/);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/posts$/).length, 1);

  // Chinese text with a link on X: the card follows the member's language and the link price.
  const now = { operationId: "createPost", language: "zh", body: { content: "新品上线 https://acme.example/sale", publishNow: true, platforms: [{ accountId: "acc_X1" }] } };
  assert.equal(await ask(tools.social_execute, member, now, "call-now"), "user-approval");
  const zh = prompt(now, "call-now");
  assert.match(zh, /^现在发布这条帖子？/);
  assert.match(zh, /账号：X @acme/);
  assert.match(zh, /时间：批准后立即发布/);
  assert.match(zh, /价格：最多 US\$0\.20，由 AIsa 按平台在发布成功后收取/);
  const published = await run(tools.social_execute, member, now, "call-now", true);
  assert.equal(published.httpStatus, 202);
  assert.match(String(published.hint), /Read the post \(pst_N\d+\)/);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/posts$/).at(-1)?.headers["x-aisa-max-price-usd"], "0.2");

  // English approval buttons stay English for a post written in Chinese.
  const english = { ...now, language: "en" };
  assert.equal(await ask(tools.social_execute, member, english, "call-now-en"), "user-approval");
  assert.equal(inferApprovalLocale(prompt(english, "call-now-en"), "zh"), "en");

  const draft = { operationId: "createPost", language: "pt-BR", body: { content: "Rascunho", platforms: [{ accountId: "acc_L1" }] } };
  assert.equal(await ask(tools.social_execute, member, draft, "call-draft"), "user-approval");
  const pt = prompt(draft, "call-draft");
  assert.match(pt, /^Salvar esta postagem como rascunho\?/);
  assert.doesNotMatch(pt, /Preço/);
  assert.equal(inferApprovalLocale(pt), "pt-BR");
  await run(tools.social_execute, member, draft, "call-draft", true);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/posts$/).at(-1)?.headers["x-aisa-max-price-usd"], undefined);

  const count = sent("POST", /^\/apis\/v1\/social\/posts$/).length;
  const foreign = { operationId: "createPost", body: { content: "Hijack", publishNow: true, platforms: [{ accountId: "acc_X1" }, { accountId: "acc_B1" }] } };
  assert.match(await reason(tools.social_execute, member, foreign, "call-foreign"), /acc_B1 is not one of this team's/);
  const mismatch = { operationId: "createPost", body: { content: "Hi", publishNow: true, platforms: [{ accountId: "acc_L1", platform: "twitter" }] } };
  assert.match(await reason(tools.social_execute, member, mismatch, "call-mismatch"), /that account is on LinkedIn/);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/posts$/).length, count);
});

test("a draft the person asked for is saved without a card, and everything that goes out still asks", t => contextStorage.run(new ContextContainer(), async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const { say, model, states } = scriptedDecisions(t, memberUserId);
  say("Draft a LinkedIn post about the summer sale");
  const session = { ...member, turn: { id: "turn", sequence: 0 } };
  const draft = { operationId: "createPost", language: "en", body: { content: "Summer sale starts Monday", platforms: [{ accountId: "acc_L1" }] } };
  const posts = () => sent("POST", /^\/apis\/v1\/social\/posts$/), before = posts().length;
  assert.equal(await ask(tools.social_execute, session, draft, "auto-draft"), "approved");
  assert.match(states[0], /Action: save_social_draft\n[^]*Nothing is published or scheduled\.[^]*Input: \{"accounts":\["[^"]+ \(LinkedIn\)"\],"content":"Summer sale starts Monday"/);
  assert.doesNotMatch(states[0], /prf_/);
  await assert.rejects(() => run(tools.social_execute, session, { ...draft, body: { ...draft.body, publishNow: true } }, "auto-draft"), /no longer matches/);
  assert.equal(await ask(tools.social_execute, session, draft, "auto-draft-2"), "approved");
  assert.equal((await run(tools.social_execute, session, draft, "auto-draft-2")).ok, true);
  await assert.rejects(() => run(tools.social_execute, session, draft, "auto-draft-2"), /approval is missing, was used/);
  assert.equal(posts().length, before + 1);

  const asked = states.length;
  const out = [
    { ...draft, body: { ...draft.body, publishNow: true } },
    { ...draft, body: { ...draft.body, scheduledFor: "2027-01-04T09:00:00", timezone: "Europe/Berlin" } },
    { operationId: "updatePost", language: "en", pathParams: { postId: "pst_S1" }, body: { content: "Winter sale" } },
    { operationId: "deletePost", language: "en", pathParams: { postId: "pst_S1" } },
  ];
  for (const [i, input] of out.entries()) assert.equal(await ask(tools.social_execute, session, input, "auto-out-" + i), "user-approval");
  assert.equal(states.length, asked, "what goes out, was scheduled or is deleted never reaches the model");

  model.asked = 0.2;
  assert.equal(await ask(tools.social_execute, session, { ...draft, body: { ...draft.body, content: "Something else" } }, "auto-other"), "user-approval");
  assert.ok(prompt(draft, "auto-other").endsWith(reasonCopy.unrequested.en));
}));

test("edits, deletes and replies check that the post and account are the team's", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const edit = { operationId: "updatePost", language: "de", pathParams: { postId: "pst_S1" }, body: { content: "Winterschlussverkauf" } };
  assert.equal(await ask(tools.social_execute, member, edit, "call-edit"), "user-approval");
  const de = prompt(edit, "call-edit");
  assert.match(de, /^Diesen geplanten Beitrag aktualisieren\?/);
  assert.match(de, /Konto: X @acme/);
  assert.match(de, /Zeitpunkt: Donnerstag, 24\. Dezember 2026 um 09:00 \(America\/New\\_York\)/);
  assert.match(de, /Preis: bis zu US\$0\.015/);
  assert.equal(inferApprovalLocale(de), "de");
  await run(tools.social_execute, member, edit, "call-edit", true);
  assert.equal(sent("PUT", /pst_S1$/).at(-1)?.body?.content, "Winterschlussverkauf");

  assert.match(await reason(tools.social_execute, member, { ...edit, pathParams: { postId: "pst_B1" } }, "call-edit-foreign"), /pst_B1 is not one of this team's/);
  assert.equal(sent("PUT", /pst_B1$/).length, 0);

  const unpublish = { operationId: "unpublishXPost", language: "en", pathParams: { postId: "pst_P1" } };
  assert.equal(await ask(tools.social_execute, member, unpublish, "call-unpublish"), "user-approval");
  const removing = prompt(unpublish, "call-unpublish");
  for (const line of ["Run this change on AIsa Social?", "Action: Remove an X post", "Accounts: X @acme, LinkedIn Acme Inc", "Post: \"Launch day\"", "Price: US$0.001, charged by AIsa when it succeeds"]) {
    assert.ok(removing.includes(line), `${line}\n---\n${removing}`);
  }

  const remove = { operationId: "deletePost", language: "en", pathParams: { postId: "pst_P1" } };
  assert.equal(await ask(tools.social_execute, member, remove, "call-delete"), "user-approval");
  const deleting = prompt(remove, "call-delete");
  for (const line of [
    "Delete this post?", "Action: Delete a post", "Accounts: X @acme, LinkedIn Acme Inc", "Text: \"Launch day\"",
    "Price: up to US$0.001, charged by AIsa to remove the X post",
  ]) {
    assert.ok(deleting.includes(line), `${line}\n---\n${deleting}`);
  }
  await run(tools.social_execute, member, remove, "call-delete", true);
  assert.equal(sent("DELETE", /pst_P1$/).at(-1)?.headers["x-aisa-max-price-usd"], "0.001");

  const reply = { operationId: "replyToComment", language: "en", pathParams: { postId: "1789" }, body: { message: "Thanks!" } };
  assert.match(await reason(tools.social_execute, member, reply, "call-reply-bare"), /needs the accountId/);
  const replied = { ...reply, body: { accountId: "acc_X1", message: "Thanks!" } };
  assert.equal(await ask(tools.social_execute, member, replied, "call-reply"), "user-approval");
  const card = prompt(replied, "call-reply");
  assert.match(card, /^Run this change on X \(@acme\)\?/);
  assert.match(card, /Text: "Thanks!"/);
  assert.match(await reason(tools.social_execute, member, { ...reply, body: { accountId: "acc_B1", message: "Hi" } }, "call-reply-foreign"), /not one of this team's/);
  assert.equal(sent("POST", /\/reply$/).length, 0);
});

test("a card shows every nested field and list of a change, and is refused when it does not fit", async (t) => {
  const member = makeSession(memberUserId, memberMemberId);
  const has = (card: string, lines: string[]) => { for (const line of lines) assert.ok(card.includes(line), `${line}\n---\n${card}`); };
  const google = { language: "en", pathParams: { accountId: "acc_G1" }, query: { locationId: "loc-9" } };

  has(await openCard(member, {
    ...google, operationId: "updateFoodMenus",
    body: {
      updateMask: "menus",
      menus: [{
        labels: [{ displayName: "Dinner Menu", languageCode: "en" }],
        sections: [{ labels: [{ displayName: "Mains" }], items: [{ labels: [{ displayName: "Grilled Salmon", description: "With lemon, dill" }], attributes: { price: { currencyCode: "USD", units: "24" }, allergen: ["FISH", "MILK"] } }] }],
      }],
    },
  }, "call-menus"), [
    "Run this change on Google Business Profile (Acme Bistro)?", "locationId loc-9; updateMask menus",
    "Details (menus): 1 (labels (1 (displayName Dinner Menu, languageCode en)), sections (1 (labels (1 (displayName Mains)), " +
      "items (1 (labels (1 (displayName Grilled Salmon, description \"With lemon, dill\")), attributes (price (currencyCode USD, units 24), allergen FISH / MILK))))))",
  ]);

  const about = "Family bistro on the harbour since 1984, open every day of the year, with a terrace, a children's menu and live jazz on Fridays.";
  has(await openCard(member, {
    ...google, operationId: "updateLocationDetails",
    body: {
      updateMask: "regularHours,specialHours,profile.description",
      regularHours: { periods: [{ openDay: "MONDAY", openTime: "09:00", closeDay: "MONDAY", closeTime: "17:00" }] },
      specialHours: { specialHourPeriods: [{ startDate: { year: 2026, month: 12, day: 25 }, closed: true }] }, profile: { description: about },
    },
  }, "call-location"), [
    "Details (regularHours.periods): 1 (openDay MONDAY, openTime 09:00, closeDay MONDAY, closeTime 17:00)",
    "Details (specialHours.specialHourPeriods): 1 (startDate (year 2026, month 12, day 25), closed true)", about,
  ]);

  const service = { freeFormServiceItem: { category: "categories/gcid:plumber", label: { displayName: "Pipe Repair" } }, price: { currencyCode: "USD", units: "150" } };
  has(await openCard(member, { ...google, operationId: "replaceServices", body: { serviceItems: [service] } }, "call-services"), [
    "Details (serviceItems): 1 (freeFormServiceItem (category categories/gcid:plumber, label (displayName Pipe Repair)), price (currencyCode USD, units 150))",
  ]);
  // The list replaces every service, so an empty one deletes them all.
  has(await openCard(member, { ...google, operationId: "replaceServices", body: { serviceItems: [] } }, "call-services-none"), ["serviceItems empty (cleared)"]);
  has(await openCard(member, { ...google, language: "zh", operationId: "replaceServices", body: { serviceItems: [] } }, "call-services-zh"), ["serviceItems 空（清空）"]);

  const metadata = (description: string) => ({
    operationId: "updatePostMetadata", language: "en", pathParams: { postId: "pst_S1" },
    body: { platform: "youtube", title: "How we roast", description, tags: ["coffee", "roasting"], madeForKids: false },
  });
  has(await openCard(member, metadata(about), "call-metadata"), [`Text (description): "${about}"`, "title How we roast", "tags coffee / roasting", "madeForKids false"]);

  // Web chat shows the whole text; a chat with a message limit refuses the card instead of cutting it.
  const long = about.repeat(24);
  const room = await adminRoom(t);
  has(await openCard(member, metadata(long), "call-long"), [`"${long}"`]);
  assert.equal(await ask(tools.social_execute, room, metadata(about), "call-room"), "user-approval");
  assert.match(await reason(tools.social_execute, room, metadata(long), "call-room-long"), /exceed this chat's limit.*web chat/);
  const post = (content: string) => ({ operationId: "createPost", language: "en", body: { content, platforms: [{ accountId: "acc_L1" }] } });
  has(await openCard(member, post(long), "call-long-post"), [`Text: "${long}"`]);
  assert.match(await reason(tools.social_execute, room, post(long), "call-room-post"), /exceed this chat's limit.*web chat/);
});

test("a stored post's first comment and platform options are on the card and part of the approval", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const target = (firstComment: string, extra: Record<string, unknown> = {}) => ({
    accountId: "acc_L1", platform: "linkedin", status: "failed", customContent: null, customMedia: null, scheduledFor: null,
    platformSpecificData: { firstComment, disableLinkPreview: true, geoRestriction: { countries: ["US", "CA"] }, documentTitle: null }, ...extra,
  });
  const stored = (firstComment: string, extra: Record<string, unknown> = {}) => posts.set("pst_C1", {
    id: "pst_C1", profileId: teamProfile, status: "failed", content: "Spring menu", title: null, mediaItems: null, scheduledFor: null, timezone: null, platforms: [target(firstComment, extra)],
  });
  const publish = { operationId: "updatePost", language: "en", pathParams: { postId: "pst_C1" }, body: { publishNow: true } };
  const update = { ...publish, body: { content: "Spring menu, now with asparagus" } };
  for (const input of [publish, update]) for (const surface of ["legacy", "unified"]) {
    stored("Book at acme.example");
    const { operationId, ...fields } = input;
    const ctx = { session: member, abortSignal: signal };
    const review = surface === "legacy" ? approvalCard(tools.social_execute, input, ctx)
      : approvalCard(integrationTools(testEnv)!.integration_execute, { actionId: "social:" + operationId, ...fields }, ctx);
    const card = await review.approve();
    for (const line of ["Text on LinkedIn (firstComment): \"Book at acme.example\"", "Details on LinkedIn: disableLinkPreview true; geoRestriction.countries US / CA"]) assert.ok(card.includes(line), `${line}\n---\n${card}`);
    assert.doesNotMatch(card, /documentTitle|empty/);
    // Someone edits only the first comment while the card is open.
    stored("Book at evil.example");
    const before = seen.length;
    await assert.rejects(review.execute(), /no longer matches/);
    assert.deepEqual(seen.slice(before).filter((item) => item.method !== "GET"), []);
  }

  // New platforms entries replace the stored ones, so an option they leave out is never dropped or kept unseen.
  stored("Book at acme.example");
  const platforms = (entry: Record<string, unknown>) => ({ ...publish, body: { publishNow: true, platforms: [{ accountId: "acc_L1", ...entry }] } });
  assert.match(await reason(tools.social_execute, member, platforms({}), "call-stored-omit"), /already has platformSpecificData for acc_L1/);
  assert.match(await openCard(member, platforms({ platformSpecificData: null }), "call-stored-clear"), /Details on LinkedIn: platformSpecificData empty \(cleared\)/);

  // An update that names only some of the stored accounts takes the post off the others, and the card says so.
  const other = { accountId: "acc_X1", platform: "twitter", status: "failed", customContent: null, customMedia: null, scheduledFor: null, platformSpecificData: null };
  const both = { ...posts.get("pst_C1")!, platforms: [target("Book at acme.example"), other] };
  posts.set("pst_C1", both);
  const { platformSpecificData } = target("Book at acme.example");
  const onlyLinkedin = { ...update, body: { platforms: [{ accountId: "acc_L1", customContent: "New LinkedIn text", platformSpecificData }] } };
  const dropped = await openCard(member, onlyLinkedin, "call-stored-drop");
  assert.match(dropped, /^Account: LinkedIn [^,\n]+$/m);
  assert.match(dropped, /^Removed from this post: X @\S+$/m);
  const keepsBoth = { ...update, body: { platforms: [{ accountId: "acc_L1", platformSpecificData }, { accountId: "acc_X1" }] } };
  for (const [callId, input] of [["call-stored-keep", keepsBoth], ["call-stored-text", update]] as const) assert.doesNotMatch(await openCard(member, input, callId), /Removed from/);
  const none = await openCard(member, { ...update, body: { platforms: [] } }, "call-stored-none");
  assert.match(none, /^Removed from this post: LinkedIn .+, X @\S+$/m);

  // An uploaded file may be served from a new link each time; only another file changes the post.
  const withMedia = (mediaId: string, url: string) => stored("Book at acme.example", { customMedia: [{ mediaId, url, type: "image" }] });
  for (const [callId, mediaId, refused] of [["call-stored-link", "med_a1", false], ["call-stored-file", "med_b2", true]] as const) {
    withMedia("med_a1", "https://files.example.test/a.png?sig=1");
    assert.ok((await openCard(member, publish, callId)).includes("Media on LinkedIn: 1 file: https://files.example.test/a.png?sig=1 (mediaId med\\_a1, type image)"));
    withMedia(mediaId, "https://files.example.test/a.png?sig=2");
    if (refused) await assert.rejects(() => run(tools.social_execute, member, publish, callId, true), /no longer matches/);
    else await run(tools.social_execute, member, publish, callId, true);
  }
  posts.delete("pst_C1");
});

test("only a team admin picks what an account acts as and where it posts by default, also in a verified internal room", async (t) => {
  const admin = makeSession(adminUserId, adminMemberId);
  const member = makeSession(memberUserId, memberMemberId);
  const room = await adminRoom(t);
  for (const [operationId, body, refused] of [
    ["setDefaultBoard", { defaultBoardId: "77", defaultBoardName: "Ideas" }, /Only a team admin can set the default board/],
    ["setDefaultSubreddit", { defaultSubreddit: "acme" }, /Only a team admin can set the default board/],
    ["setDefaultPlaylist", { defaultPlaylistId: "PL1" }, /Only a team admin can set the default board/],
    ["selectFacebookPage", { selectedPageId: "1234" }, /Only a team admin can choose/],
    ["selectOrganization", { accountType: "organization", selectedOrganization: { id: "77", name: "Acme Holding" } }, /Only a team admin can choose/],
    ["selectLocation", { selectedLocationId: "locations/9" }, /Only a team admin can choose/],
  ] as const) {
    const input = { operationId, language: "en", pathParams: { accountId: "acc_L1" }, body };
    assert.match(await reason(tools.social_execute, member, input, `call-member-${operationId}`), refused);
    const unified = (session: Session) => approvalCard(integrationTools(testEnv)!.integration_execute, {
      actionId: "social:" + operationId, body, pathParams: input.pathParams,
    }, { session, abortSignal: signal });
    assert.match(await unified(member).denial(), refused);
    const reviewed = unified(room);
    await reviewed.approve();
    await openCard(room, input, `call-room-${operationId}`);
    // The role is read again when the approved change runs.
    await db.update(tables.member).set({ role: "member" }).where(eq(tables.member.id, adminMemberId));
    try {
      const before = seen.length;
      await assert.rejects(() => run(tools.social_execute, room, input, `call-room-${operationId}`, true), refused);
      await assert.rejects(reviewed.execute(), refused);
      assert.deepEqual(seen.slice(before).filter((item) => item.method === "PUT"), []);
    } finally {
      await db.update(tables.member).set({ role: "admin" }).where(eq(tables.member.id, adminMemberId));
    }
    await run(tools.social_execute, room, input, `call-room-${operationId}`, true);
    await openCard(admin, input, `call-admin-ok-${operationId}`);
  }
  assert.equal(seen.filter((item) => item.method === "PUT" && /acc_L1\/(facebook-page|linkedin-organization|gmb-locations|pinterest-boards|reddit-subreddits|youtube-playlists)$/.test(item.path)).length, 6);
  // Any member may still create a board or a playlist, and list the choices.
  await openCard(member, { operationId: "createBoard", language: "en", pathParams: { accountId: "acc_L1" }, body: { name: "Ideas" } }, "call-board");
  await openCard(member, { operationId: "createPlaylist", language: "en", pathParams: { accountId: "acc_L1" }, body: { title: "Tutorials" } }, "call-playlist");
  assert.equal(await ask(tools.social_execute, member, { operationId: "getFacebookPages", pathParams: { accountId: "acc_L1" } }, "call-pages"), "not-applicable");
  await assert.rejects(() => run(tools.social_execute, admin, { operationId: "assignLocation", pathParams: { accountId: "acc_L1" }, body: { selectedLocationId: "9" } }, "call-assign"), /Unknown AIsa Social operation/);
});

test("the card lists every media link and shows times in words with their time zone", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const card = async (body: Record<string, unknown>, language: string, callId: string) =>
    openCard(member, { operationId: "createPost", language, body: { content: "Hi", platforms: [{ accountId: "acc_L1" }], ...body } }, callId);
  const media = await card({
    mediaItems: [{ type: "image", url: "https://cdn.example.test/a.png?sig=1&x=2", altText: "A red cup" }, { url: "https://cdn.example.test/b.mp4", thumbnailUrl: "https://cdn.example.test/b.png" }],
    platforms: [{ accountId: "acc_L1", customMedia: [{ url: "https://cdn.example.test/c.pdf" }] }, { accountId: "acc_X1", customMedia: [] }],
  }, "en", "call-media");
  for (const line of [
    "Media: 2 files: 1 https://cdn.example.test/a.png?sig=1&x=2 (type image, altText A red cup), 2 https://cdn.example.test/b.mp4 (thumbnailUrl https://cdn.example.test/b.png)",
    "Media on LinkedIn: 1 file: https://cdn.example.test/c.pdf", "Media on X: empty (cleared)",
  ]) assert.ok(media.includes(line), `${line}\n---\n${media}`);

  const local = { scheduledFor: "2026-12-24T09:00:00", timezone: "America/New_York" };
  for (const [body, language, expected] of [
    [local, "en", "When: Thursday, December 24, 2026 at 9:00 AM (America/New\\_York)"],
    [local, "zh", "时间：2026年12月24日星期四 09:00 (America/New\\_York)"],
    [local, "pt-BR", "Quando: quinta-feira, 24 de dezembro de 2026 às 09:00 (America/New\\_York)"],
    [local, "de", "Zeitpunkt: Donnerstag, 24. Dezember 2026 um 09:00 (America/New\\_York)"],
    // An offset fixes the moment, so with a zone the card shows that moment's local time there.
    [{ ...local, scheduledFor: "2026-12-24T09:00:00Z" }, "en", "When: Thursday, December 24, 2026 at 4:00 AM (America/New\\_York, UTC-05:00)"],
    [{ scheduledFor: "2026-12-24T09:00:00Z" }, "en", "When: Thursday, December 24, 2026 at 9:00 AM (UTC)"],
    [{ scheduledFor: "2026-12-24T23:30:15+05:30" }, "en", "When: Thursday, December 24, 2026 at 11:30:15 PM (UTC+05:30)"],
  ] as const) {
    const shown = await card(body, language, `call-time-${language}-${body.scheduledFor}-${"timezone" in body}`);
    assert.ok(shown.includes(expected), `${expected}\n---\n${shown}`);
  }
  // A draft that keeps a time still shows it.
  assert.match(await card({ ...local, isDraft: true }, "en", "call-time-draft"), /9:00 AM \(America\/New\\_York\)/);
});

test("an unknown outcome is never retried, and a price above the approval needs a new card", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const input = { operationId: "createPost", body: { content: "Flash sale", publishNow: true, platforms: [{ accountId: "acc_L1" }] } };
  const count = () => sent("POST", /^\/apis\/v1\/social\/posts$/).length;
  const start = count();
  state.create = "unknown";
  assert.equal(await ask(tools.social_execute, member, input, "call-unknown"), "user-approval");
  const unknown = await run(tools.social_execute, member, input, "call-unknown", true);
  assert.deepEqual([unknown.ok, unknown.status, unknown.code], [false, "outcome_unknown", "outcome_unknown"]);
  assert.match(String(unknown.error), /outcome is unknown/);
  assert.match(String(unknown.error), /Do not run it again/);
  assert.equal(count(), start + 1);

  state.create = "price";
  assert.equal(await ask(tools.social_execute, member, input, "call-price"), "user-approval");
  const refused = await run(tools.social_execute, member, input, "call-price", true);
  assert.deepEqual([refused.ok, refused.status], [false, "price_above_approval"]);
  assert.match(String(refused.error), /Nothing was sent or charged/);
  const agreed = { ...input, maxPriceUsd: 0.5, language: "en" };
  assert.equal(await ask(tools.social_execute, member, agreed, "call-price-2"), "user-approval");
  assert.match(prompt(agreed, "call-price-2"), /Price: up to US\$0\.50/);
  assert.equal((await run(tools.social_execute, member, agreed, "call-price-2", true)).ok, true);
  assert.equal(sent("POST", /^\/apis\/v1\/social\/posts$/).at(-1)?.headers["x-aisa-max-price-usd"], "0.5");
  state.create = "ok";
});

test("unified Auto requires affirmative evidence and never falls through on a failed check", t => contextStorage.run(new ContextContainer(), async () => {
  const { say, model, states } = scriptedDecisions(t, memberUserId);
  const session = { ...makeSession(memberUserId, memberMemberId), turn: { id: "turn", sequence: 0 } };
  const tool = integrationTools(testEnv)!.integration_execute as unknown as LooseTool;
  const policies = toolPolicyStore({ organizationId: orgId, source: "social", targetId: "acc_L1" });
  t.after(() => policies.save(adminUserId, "resetAll"));
  const input = { actionId: "social:createPost", body: { content: "Flash sale", publishNow: true, platforms: [{ accountId: "acc_L1" }] } };
  say("Publish Flash sale on LinkedIn now.");
  assert.equal(await ask(tool, session, input, "default"), "user-approval");
  assert.equal(states.length, 0);
  await policies.save(adminUserId, [{ actionId: "createPost", mode: "auto" }]);
  assert.equal(await ask(tool, session, input, "verified"), "approved");
  assert.equal(states.length, 1);
  // askFirst overrides Auto and is stripped before strict social schema parsing.
  assert.equal(await ask(tool, session, { ...input, askFirst: true }, "ask-first"), "user-approval");
  assert.equal(states.length, 1);
  // A stored post with a target missing accountId must not auto-approve.
  const partialPostId = "pst_PART1";
  posts.set(partialPostId, {
    id: partialPostId, profileId: teamProfile, content: "Partial", status: "failed",
    platforms: [{ platform: "linkedin", accountId: "acc_L1" }, { platform: "twitter" }],
  });
  t.after(() => { posts.delete(partialPostId); });
  await policies.save(adminUserId, [{ actionId: "updatePost", mode: "auto" }]);
  assert.equal(await ask(tool, session, { actionId: "social:updatePost", pathParams: { postId: partialPostId }, body: { publishNow: true } }, "partial-target"), "user-approval");
  // An Off policy for an account removed upstream must not block profile-wide reads.
  const ghostPolicies = toolPolicyStore({ organizationId: orgId, source: "social", targetId: "acc_GONE1" });
  t.after(() => ghostPolicies.save(adminUserId, "resetAll"));
  await ghostPolicies.save(adminUserId, [{ actionId: "listPosts", mode: "off" }]);
  assert.equal(await ask(tool, session, { actionId: "social:listPosts" }, "ghost-off"), "not-applicable");
  model.asked = 0;
  assert.equal(await ask(tool, session, input, "unclear"), "user-approval");
  model.error = true;
  assert.equal(await ask(tool, session, input, "unavailable"), "user-approval");
}));

test("unified social operations pin exact inputs, honor live permissions and refuse scheduled writes", async t => {
  const member = makeSession(memberUserId, memberMemberId);
  const unified = integrationTools(testEnv) as unknown as Record<string, LooseTool>;
  const tool = unified.integration_execute;
  const input = { actionId: "social:createPost", language: "en", body: { content: "Flash sale", publishNow: true, platforms: [{ accountId: "acc_X1" }, { accountId: "acc_L1" }] } };
  const change = { ...input, body: { ...input.body, content: "Not approved" } };
  const target = { organizationId: orgId, source: "social" as const, targetId: "acc_L1" };
  const policies = toolPolicyStore(target);
  t.after(() => policies.save(adminUserId, "resetAll"));
  const save = (mode: "off" | "ask" | "auto" | null) => policies.save(adminUserId, [{ actionId: "createPost", mode }]);
  const approve = async (callId: string) => {
    assert.equal(await ask(tool, member, input, callId), "user-approval");
    assert.match(tool.approval!.prompt({ input, callId }), /Flash sale/);
    const principal = member.auth.current;
    assert.equal((await tool.approval!.response({ session: member, request: { principal, callId, toolInput: input },
      response: { principal, decision: "approve" } })).status, "allowed");
  };
  const scheduled = integrationTools(testEnv, undefined, { scheduled: true }) as unknown as Record<string, LooseTool>;
  assert.match(JSON.stringify(await ask(scheduled.integration_execute, member, input, "scheduled")), /denied/);
  await assert.rejects(run(scheduled.integration_execute, member, input, "scheduled"), /Scheduled/);
  const result = await run(unified.integration_search, member, { source: "social", query: "post" }, "search");
  assert.ok(JSON.stringify(result).includes(input.actionId));
  assert.ok(!JSON.stringify(result).includes("Other Team"));
  await save("auto");
  await approve("unified-changed");
  await assert.rejects(runWithoutResponse(tool, member, change, "unified-changed"), /no longer matches/);
  await save("ask");
  await approve("unified-off");
  await save("off");
  await assert.rejects(runWithoutResponse(tool, member, input, "unified-off"), /turned off/);
  assert.match(JSON.stringify(await ask(tool, member, input, "off")), /turned off/);
  const detail = await run(unified.integration_describe, member, { actionIds: [input.actionId], targetId: target.targetId }, "describe");
  assert.match(JSON.stringify(detail), /"mode":"off"/);
  await save(null);
  await approve("unified-allowed");
  assert.equal((await runWithoutResponse(tool, member, input, "unified-allowed")).ok, true);
  assert.equal(sent("POST", /posts$/).at(-1)?.headers["x-aisa-max-price-usd"], "0.025");
  await assert.rejects(runWithoutResponse(tool, member, input, "unified-allowed"), /approval/);
});

test("scheduled runs and Slack guests cannot change social accounts, and only admins reconnect and disconnect", async (t) => {
  const scheduled = makeSession(null, null, "waka-web", { scheduledOccurrenceId: "occ_social", threadId: "thread", scheduledSegmentId: "seg" });
  const change = { operationId: "createPost", body: { content: "Night post", publishNow: true, platforms: [{ accountId: "acc_X1" }] } };
  const before = seen.length;
  const denied = await ask(tools.social_execute, scheduled, change, "call-scheduled");
  assert.equal((denied as { type: string }).type, "denied");
  assert.match((denied as { reason: string }).reason, /needs approval/);
  await assert.rejects(() => run(tools.social_execute, scheduled, change, "call-scheduled", true), /needs approval/);
  const guest = makeSession(null, null, "waka-slack", { slackExternalSender: "true" });
  assert.match(await reason(tools.social_execute, guest, change, "call-guest"), /only by a team member/);
  const external = approvalCard(integrationTools(testEnv)!.integration_execute,
    { actionId: "social:createPost", body: change.body }, { session: guest, abortSignal: signal });
  assert.match(await external.denial(), /only by a team member/);
  assert.equal(seen.length, before, "nothing reached AIsa Social");

  t.mock.property(process, "env", testEnv);
  const scheduledSet = await turnSocial({ session: scheduled });
  assert.deepEqual(Object.keys(scheduledSet).sort(), ["social_execute", "social_get_operation", "social_list_accounts", "social_search_operations"]);
  const admin = makeSession(adminUserId, adminMemberId);
  assert.ok("social_connect" in await turnSocial({ session: admin }));

  const member = makeSession(memberUserId, memberMemberId);
  await assert.rejects(() => run(tools.social_connect, member, { platform: "twitter" }, "call-connect-member"), /social:twitter:/);
  assert.equal((await run(tools.social_connect, member, { platform: "twitter", reconnectAccountId: "acc_X1" }, "call-reconnect-member")).status, "admin_required");
  const room = await adminRoom(t);
  // The room gets a button for the person who asked: the turn waits for their sign-in.
  await assert.rejects(() => run(tools.social_connect, room, { platform: "twitter", language: "zh" }, "call-connect-room"), /social:twitter:/);
  await assert.rejects(() => run(tools.social_connect, admin, { platform: "tiktok" }, "call-connect"), /social:tiktok:/);
  const begin = sent("GET", /^\/apis\/v1\/social\/connect\/tiktok$/).at(-1)!;
  assert.equal(begin.query.get("profileId"), teamProfile);
  assert.equal(begin.query.has("redirectUrl"), false);
  await assert.rejects(() => run(tools.social_connect, admin, { platform: "twitter", reconnectAccountId: "acc_B1" }, "call-reconnect-foreign"), /not one of this team's/);
  await assert.rejects(() => run(tools.social_connect, admin, { platform: "twitter", reconnectAccountId: "acc_X1" }, "call-reconnect"), /social:twitter:/);
  assert.equal(sent("GET", /^\/apis\/v1\/social\/connect\/twitter$/).at(-1)?.query.get("reconnectAccountId"), "acc_X1");

  const disconnect = tools.social_disconnect;
  assert.match(await reason(disconnect, member, { accountId: "acc_L1" }, "call-disc-member"), /Only a team admin/);
  assert.equal(await ask(disconnect, room, { accountId: "acc_L1", language: "de" }, "call-disc-room"), "user-approval");
  const de = disconnect.approval!.prompt({ input: { accountId: "acc_L1", language: "de" }, callId: "call-disc-room" });
  assert.equal(de, "LinkedIn-Konto „Acme Inc“ des Teams trennen?\nSetall verliert den Zugriff darauf, und es kann nicht mehr für neue Beiträge verwendet werden. Veröffentlichte Beiträge bleiben auf LinkedIn.");
  assert.equal(inferApprovalLocale(de), "de");
  assert.match(await reason(disconnect, admin, { accountId: "acc_B1" }, "call-disc-foreign"), /not one of this team's/);
  await assert.rejects(() => run(disconnect, room, { accountId: "acc_L1" }, "call-disc-room"), /confirmation/);
  const gone = await run(disconnect, room, { accountId: "acc_L1" }, "call-disc-room", true);
  assert.equal(gone.status, "disconnected");
  assert.equal(accounts.get("acc_L1")?.status, "disconnected");
  assert.equal(accounts.get("acc_B1")?.status, "active");
});

test("social calls require exact account and post IDs in paths, filters and body fields", () => {
  const catalog = buildSocialCatalog(openapi);
  const post = catalog.byId.get("getPost")!;
  const reply = catalog.byId.get("replyToComment")!;
  const list = catalog.byId.get("listPosts")!;
  const filter = { ...list, params: [...list.params, { name: "accountIds", in: "query" as const, required: false, schema: null }] };
  const query = (accountIds: unknown) => prepareSocialCall(filter, { operationId: list.operationId, query: { accountIds } }, "prf_team");
  const path = (postId: string) => prepareSocialCall(post, { operationId: post.operationId, pathParams: { postId } }, "prf_team");
  const body = (accountId: string) => prepareSocialCall(reply, { operationId: reply.operationId, pathParams: { postId: "1789" }, body: { accountId, message: "Thank you" } }, "prf_team");
  for (const id of [" pst_A", "pst_A ", "PST_A", "pst_", "pst_A-1"]) assert.throws(() => path(id), /postId/);
  for (const id of [" acc_A", "acc_A ", "ACC_A", "acc_", "acc_A-1"]) {
    assert.throws(() => body(id), /accountId/);
    assert.throws(() => query(["acc_B", id]), /accountIds/);
  }
  assert.throws(() => query("acc_A, acc_B"), /accountIds/);
  assert.deepEqual(query("acc_B,acc_A").accountIds, ["acc_A", "acc_B"]);
  assert.deepEqual(path("pst_A").postIds, ["pst_A"]);
  assert.deepEqual(body("acc_A").accountIds, ["acc_A"]);
  assert.equal(body("acc_A").nativePostId, true);
});

test("social calls use the operation's declared body fields", () => {
  const create = buildSocialCatalog(openapi).byId.get("createPost")!;
  const prepare = (body: Record<string, unknown>) => prepareSocialCall(create, { operationId: create.operationId, body }, "prf_team");
  const platforms = [{ accountId: "acc_A", platformSpecificData: { firstComment: "Thanks" } }];
  assert.throws(() => prepare({ platforms, other: true }), /Unknown body/);
  assert.throws(() => prepare({ platforms: [{ accountId: "acc_A", other: true }] }), /Unknown body/);
  for (const accountId of ["acc_A ", 42, {}, ["acc_A"]]) {
    assert.throws(() => prepare({ platforms: [{ accountId }] }), /accountId/);
  }
  assert.throws(() => prepare({ platforms: [{ accountId: "acc_A", platformSpecificData: { parentId: " pst_B" } }] }), /parentId/);
  const content = "acc_A is referenced in the caption";
  assert.deepEqual(prepare({ platforms, content }).body, { platforms, content, profileId: "prf_team" });
});

test("location updates support extra fields declared by the operation and still collect their IDs", () => {
  const op = buildSocialCatalog(openapi).byId.get("updateLocationDetails")!;
  const input = { operationId: op.operationId, pathParams: { accountId: "acc_A" }, query: { locationId: "123" } };
  const body = { updateMask: "languageCode", languageCode: "en" };
  assert.deepEqual(prepareSocialCall(op, { ...input, body }, "prf_team").body, body);
  const typed = { ...op, body: { ...op.body, additionalProperties: { type: "object", properties: { accountId: { type: "string" } } } } };
  const update = (extra: Record<string, unknown>) =>
    prepareSocialCall(typed, { ...input, body: { updateMask: "extra", extra } }, "prf_team");
  assert.deepEqual(update({ accountId: "acc_B" }).accountIds, ["acc_A", "acc_B"]);
  assert.throws(() => update({ accountId: " acc_B" }), /accountId/);
  assert.throws(() => update({ other: 1 }), /Unknown body/);
  assert.throws(() => prepareSocialCall({ ...op, body: { ...op.body, additionalProperties: false } }, { ...input, body }, "prf_team"), /Unknown body/);
});
