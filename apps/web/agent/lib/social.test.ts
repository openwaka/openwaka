import { db, tables, webThreadId } from "@waka/db";
import { sql, eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { AddressInfo } from "node:net";
import { createRequire } from "node:module";
import { after, before, test } from "node:test";

import { inferApprovalLocale } from "../../lib/approval-copy";
import dynamicSocial, { socialTools } from "../tools/social";
import { aisaApiConfigFromEnv, orgProfileId, resetAisaCachesForTests } from "./aisa-api";
import { buildSocialCatalog, postPlan, prepareSocialCall, publicationMicros } from "./social-catalog";
import { slackRoomFixture } from "./slack-room-fixture";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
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
    mediaItems: { type: ["array", "null"], items: { type: "object", properties: { url: { type: "string" }, mediaId: { type: "string" } } } },
    platforms: {
      type: ["array", "null"],
      items: { type: "object", properties: { accountId: { type: "string" }, platform: { type: "string" }, customContent: { type: "string" }, scheduledFor: { type: "string" }, platformSpecificData: { type: "object" } } },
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
const sessions = new Map<string, Record<string, unknown>>();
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
  const session = url.pathname.match(/^\/apis\/v1\/social\/connect\/sessions\/([^/]+)$/)?.[1];
  if (session) return sessions.has(session) ? send(200, sessions.get(session)) : fail(404, "not_found", "No such session.");
  if (/^\/apis\/v1\/social\/connect\/[a-z]+$/.test(url.pathname)) {
    return send(200, { authUrl: "https://connect.example.test/s/cs_1", connectSessionId: "cs_1", expiresAt: "2026-12-17T12:00:00Z" });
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
    ...(approved && { approval: { responder: { type: "user", id: session.auth.current.principalId } } }),
  });
};
const runWithoutResponse = (tool: LooseTool, session: Session, input: unknown, callId: string) =>
  tool.execute(input, { session, callId, abortSignal: signal, approval: { responder: { type: "user", id: session.auth.current.principalId } } });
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
  await db.execute(sql`DELETE FROM chat_state_cache WHERE key_prefix IN ('social-execute-target', 'social-disconnect-target')`);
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
    ["createPost", "deletePost", "getLinkedInPostAnalytics", "getPost", "listPosts", "replyToComment", "retryPost", "unpublishXPost", "updatePost"]);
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
  assert.deepEqual((listed.accounts as { accountId: string }[]).map((item) => item.accountId), ["acc_X1", "acc_L1"]);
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
    "Schedule this post?", "Accounts: X @acme, LinkedIn Acme Inc", "Text: \"Holiday sale starts now\"", "Media: 1 file",
    // Web chat renders Markdown, so the card escapes underscores.
    "When: 2026-12-24T09:00:00 (America/New\\_York)", "Price: up to US$0.025, charged by AIsa per platform once published",
  ]) assert.ok(card.includes(line), `${line}\n---\n${card}`);

  assert.equal((await respond(tools.social_execute, member, "call-schedule", peer)).status, "rejected");
  await assert.rejects(() => run(tools.social_execute, member, input, "call-schedule"), /needs the requesting member's approval/);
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

test("edits, deletes and replies check that the post and account are the team's", async () => {
  const member = makeSession(memberUserId, memberMemberId);
  const edit = { operationId: "updatePost", language: "de", pathParams: { postId: "pst_S1" }, body: { content: "Winterschlussverkauf" } };
  assert.equal(await ask(tools.social_execute, member, edit, "call-edit"), "user-approval");
  const de = prompt(edit, "call-edit");
  assert.match(de, /^Diesen geplanten Beitrag aktualisieren\?/);
  assert.match(de, /Konto: X @acme/);
  assert.match(de, /Zeitpunkt: 2026-12-24T09:00:00 \(America\/New\\_York\)/);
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

test("scheduled runs and Slack guests cannot change social accounts, and only admins connect or disconnect from a direct chat", async (t) => {
  const scheduled = makeSession(null, null, "waka-web", { scheduledOccurrenceId: "occ_social", threadId: "thread", scheduledSegmentId: "seg" });
  const change = { operationId: "createPost", body: { content: "Night post", publishNow: true, platforms: [{ accountId: "acc_X1" }] } };
  const before = seen.length;
  const denied = await ask(tools.social_execute, scheduled, change, "call-scheduled");
  assert.equal((denied as { type: string }).type, "denied");
  assert.match((denied as { reason: string }).reason, /needs approval/);
  await assert.rejects(() => run(tools.social_execute, scheduled, change, "call-scheduled", true), /needs approval/);
  const guest = makeSession(null, null, "waka-slack", { slackExternalSender: "true" });
  assert.match(await reason(tools.social_execute, guest, change, "call-guest"), /only by a team member/);
  assert.equal(seen.length, before, "nothing reached AIsa Social");

  t.mock.property(process, "env", testEnv);
  const scheduledSet = await dynamicEvaluate(dynamicSocial)({ session: scheduled });
  assert.deepEqual(Object.keys(scheduledSet).sort(), ["social_execute", "social_get_operation", "social_list_accounts", "social_search_operations"]);
  const admin = makeSession(adminUserId, adminMemberId);
  assert.ok("social_connect" in await dynamicEvaluate(dynamicSocial)({ session: admin }));

  const member = makeSession(memberUserId, memberMemberId);
  assert.equal((await run(tools.social_connect, member, { platform: "twitter" }, "call-connect-member")).status, "admin_required");
  const { attrs } = await slackRoomFixture(t, orgId, { USENDER: adminEmail });
  const room = makeSession(adminUserId, adminMemberId, "waka-slack", attrs("C123:123.45"));
  assert.equal((await run(tools.social_connect, room, { platform: "twitter" }, "call-connect-room")).status, "direct_chat_required");

  const link = await run(tools.social_connect, admin, { platform: "tiktok" }, "call-connect");
  assert.deepEqual([link.status, link.signInUrl, link.sessionId, link.platformName], ["sign_in_required", "https://connect.example.test/s/cs_1", "cs_1", "TikTok"]);
  const begin = sent("GET", /^\/apis\/v1\/social\/connect\/tiktok$/).at(-1)!;
  assert.equal(begin.query.get("profileId"), teamProfile);
  assert.equal(begin.query.has("redirectUrl"), false);
  await assert.rejects(() => run(tools.social_connect, admin, { platform: "twitter", reconnectAccountId: "acc_B1" }, "call-reconnect-foreign"), /not one of this team's/);
  await run(tools.social_connect, admin, { platform: "twitter", reconnectAccountId: "acc_X1" }, "call-reconnect");
  assert.equal(sent("GET", /^\/apis\/v1\/social\/connect\/twitter$/).at(-1)?.query.get("reconnectAccountId"), "acc_X1");

  sessions.set("cs_1", { id: "cs_1", state: "pending" });
  assert.equal((await run(tools.social_connect, admin, { sessionId: "cs_1" }, "call-poll")).status, "pending");
  sessions.set("cs_1", { id: "cs_1", state: "completed", accountId: "acc_B1", profileId: "prf_other_team" });
  assert.equal((await run(tools.social_connect, admin, { sessionId: "cs_1" }, "call-poll")).status, "not_found");
  accounts.set("acc_T1", { id: "acc_T1", platform: "tiktok", displayName: "Acme TikTok", username: "acmetok", profileId: teamProfile, status: "active" });
  sessions.set("cs_1", { id: "cs_1", state: "completed", accountId: "acc_T1", profileId: teamProfile });
  const done = await run(tools.social_connect, admin, { sessionId: "cs_1" }, "call-poll");
  assert.deepEqual([done.status, (done.account as { accountId: string }).accountId], ["connected", "acc_T1"]);
  sessions.set("cs_1", { id: "cs_1", state: "failed", error: { code: "denied", isUserFixable: true, message: "The admin declined access." } });
  assert.deepEqual(await run(tools.social_connect, admin, { sessionId: "cs_1" }, "call-poll"), { ok: false, status: "failed", error: "The admin declined access.", userFixable: true });

  const disconnect = tools.social_disconnect;
  assert.match(await reason(disconnect, member, { accountId: "acc_L1" }, "call-disc-member"), /Only a team admin/);
  assert.match(await reason(disconnect, room, { accountId: "acc_L1" }, "call-disc-room"), /direct chat/);
  await assert.rejects(() => run(disconnect, room, { accountId: "acc_L1" }, "call-disc-room", true), /direct chat/);
  assert.match(await reason(disconnect, admin, { accountId: "acc_B1" }, "call-disc-foreign"), /not one of this team's/);
  assert.equal(await ask(disconnect, admin, { accountId: "acc_L1", language: "de" }, "call-disc"), "user-approval");
  const de = disconnect.approval!.prompt({ input: { accountId: "acc_L1", language: "de" }, callId: "call-disc" });
  assert.equal(de, "LinkedIn-Konto „Acme Inc“ des Teams trennen?\nWaka verliert den Zugriff darauf, und es kann nicht mehr für neue Beiträge verwendet werden. Veröffentlichte Beiträge bleiben auf LinkedIn.");
  assert.equal(inferApprovalLocale(de), "de");
  await assert.rejects(() => run(disconnect, admin, { accountId: "acc_L1" }, "call-disc"), /confirmation/);
  const gone = await run(disconnect, admin, { accountId: "acc_L1" }, "call-disc", true);
  assert.equal(gone.status, "disconnected");
  assert.equal(accounts.get("acc_L1")?.status, "disconnected");
  assert.equal(accounts.get("acc_B1")?.status, "active");
});
