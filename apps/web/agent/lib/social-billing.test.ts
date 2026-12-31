import { claimDueAisaAsyncJobs, claimDueSocialPosts, db, expireAisaAsyncJobs, grantManualCredits, holdSocialPost, readAvailableCredits, readCreditBalance, tables, toolPolicyStore } from "@waka/db";
import { eq, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { createServer, type IncomingHttpHeaders } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, test, type TestContext } from "node:test";

import { socialTools } from "../integrations/social";
import { integrationTools } from "../tools/integrations";
import { pollAisaAsyncJobs } from "./aisa-async-poll";
import { aloneInBackground } from "./aisa-background-fixture";
import { scriptedDecisions } from "./decision-fixture";
import { pollSocialPosts } from "./social-billing";
import { memberAuth } from "./whatsapp-auth";

const requireEve = createRequire(createRequire(import.meta.url).resolve("eve/tools"));
const { ContextContainer, contextStorage } = requireEve("#context/container.js");

const KEY = "fake-aisa-key";
const X = 15_000;
const OTHER = 10_000;
const DAY = 24 * 60 * 60_000;

const param = (name: string) => ({ name, in: "path", required: true, schema: { type: "string" } });
const op = (operationId: string, scope: string, pricing: Record<string, unknown>, extra: Record<string, unknown> = {}, capability?: string) =>
  ({ operationId, summary: operationId, "x-aisa-capabilities": { required_scope: scope, ...(capability && { capability }) }, "x-aisa-pricing": pricing, ...extra });
const free = { kind: "no_customer_charge" };
const perPost = {
  kind: "metered_event", meter: "social.post.published",
  description: "an X post costs $0.015, or $0.200 when its effective text contains a URL (media URLs do not select the text-URL price); a post on any other platform costs $0.01.",
};
const postBody = {
  requestBody: { required: true, content: { "application/json": { schema: { type: "object", properties: Object.fromEntries(
    ["content", "title", "mediaItems", "platforms", "scheduledFor", "timezone", "publishNow", "isDraft", "profileId"].map((key) => [key, {}]),
  ) } } } },
};
const openapi = {
  openapi: "3.1.0",
  paths: {
    "/apis/v1/social/posts": { post: op("createPost", "social:draft", perPost, postBody, "social.posts.create@1") },
    "/apis/v1/social/posts/{postId}": {
      get: op("getPost", "social:read", free, { parameters: [param("postId")] }),
      put: op("updatePost", "social:draft", perPost, { parameters: [param("postId")], ...postBody }),
      delete: op("deletePost", "social:publish", free, { parameters: [param("postId")] }),
    },
    "/apis/v1/social/twitter/posts/{postId}/unpublish": {
      post: op("unpublishXPost", "social:publish", { kind: "fixed_request", customer_micros_usd: 1000 }, { parameters: [param("postId")] }, "social.twitter_engagement.unpublish_x_post@1"),
    },
    "/apis/v1/social/accounts/{accountId}/analytics": { get: op("getAnalytics", "social:read", { kind: "fixed_request", customer_micros_usd: 1000 }, { parameters: [param("accountId")] }) },
  },
};

type Charge = { status: string; reservedMicrosUsd: number; customerCostMicrosUsd: number | null };
type Target = { accountId: string; platform: string; status: string; charge?: Charge } & Record<string, unknown>;
type Post = { id: string; profileId: string; status: string; scheduledFor?: string | null; platforms: Target[] } & Record<string, unknown>;
type Seen = { method: string; path: string; headers: IncomingHttpHeaders; body?: Record<string, unknown> };
const posts = new Map<string, Post>();
const accounts: { id: string; platform: string; profileId: string; displayName: string; status: string }[] = [];
const profiles: { id: string; name: string; createdAt: string }[] = [];
let seen: Seen[] = [];
/** `cost` is the charge header of the next priced calls; undefined leaves it out. */
let fake: { onSubmit?: () => Promise<void>; cost?: string; change: "ok" | "unknown" | "refused"; socialOff: boolean };

const price = (platform: string) => (platform === "twitter" ? X : OTHER);
const pendingCharge = (platform: string): Charge => ({ status: "pending", reservedMicrosUsd: price(platform), customerCostMicrosUsd: null });
/** Applies a request the way AIsa does: every submission of a draft or a failed post reserves its price again. */
function apply(post: Post, body: Record<string, unknown>) {
  const submits = post.status === "draft" || post.status === "failed";
  Object.assign(post, structuredClone(body));
  if (body.isDraft) post.status = "draft";
  else if (body.publishNow) post.status = "publishing";
  else if (body.scheduledFor) post.status = "scheduled";
  for (const target of post.platforms) {
    if (post.status === "draft") delete target.charge;
    else if (submits) Object.assign(target, { status: "pending", charge: pendingCharge(target.platform) });
  }
}

const server = createServer(async (req, res) => {
  const { pathname: path } = new URL(req.url ?? "/", "http://fake.test");
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(chunk as Buffer);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString("utf8")) as Record<string, unknown> : undefined;
  const send = (status: number, value: unknown, cost?: string) => {
    res.writeHead(status, { "content-type": "application/json", ...(cost !== undefined && { "x-aisa-customer-cost-micros-usd": cost }) });
    res.end(JSON.stringify(value));
  };
  const fail = (status: number, code: string, cost?: string) => send(status, { error: { code, message: code } }, cost);
  if (path === "/info/openapi/aisa-social.json") return send(200, openapi);
  if (path === "/apis/v1/social/profiles") return send(200, { data: profiles, nextCursor: null });
  if (path === "/apis/v1/social/accounts") return send(200, { data: accounts, nextCursor: null });
  const method = req.method ?? "GET";
  seen.push({ method, path, headers: req.headers, body });
  if (path.endsWith("/analytics")) return fake.change === "ok" ? send(200, { likes: 3 }, fake.cost) : fail(400, "invalid_request");
  if (method === "POST") {
    if (req.headers["x-aisa-cost-mode"] === "quote") {
      const media = [body!, ...body!.platforms as Record<string, unknown>[]].flatMap((item) => (item.mediaItems ?? item.customMedia ?? []) as Record<string, unknown>[]);
      // AIsa takes a file by its id or its link, never both, and no field it does not know.
      if (media.some((item) => item.mediaId && item.url) || (body!.platforms as object[]).some((item) => "status" in item || "charge" in item)) return fail(400, "invalid_request");
      return send(200, { estimated_cost_micros_usd: (body!.platforms as Target[]).reduce((sum, item) => sum + price(item.platform), 0) });
    }
    await fake.onSubmit?.();
    if (fake.change !== "ok") return fake.change === "unknown" ? fail(502, "outcome_unknown") : fail(422, "invalid_request");
    const post = { ...body, id: "pst_" + randomUUID().replaceAll("-", ""), status: "draft" } as unknown as Post;
    post.platforms = post.platforms.map((target) => ({ ...target, status: "pending" }));
    apply(post, body!);
    posts.set(post.id, post);
    return send(post.status === "publishing" ? 202 : 201, post);
  }
  const post = posts.get(path.split("/").at(-1)!);
  if (fake.socialOff) return fail(404, "endpoint_not_found");
  if (!post) return fail(404, "not_found");
  if (method === "GET") return send(200, post);
  if (method === "PUT") {
    // The submission arrives although its answer is lost.
    if (fake.change !== "refused") apply(post, body!);
    return fake.change === "ok" ? send(200, post) : fail(fake.change === "unknown" ? 502 : 422, fake.change);
  }
  if (fake.change === "ok") posts.delete(post.id);
  return fake.change === "ok" ? send(200, { id: post.id, deleted: true }, fake.cost) : fail(fake.change === "unknown" ? 502 : 422, fake.change, fake.cost);
});

type LooseTool = {
  execute: (input: unknown, ctx: unknown) => Promise<Record<string, unknown>>;
  approval: { request: (arg: unknown) => Promise<unknown>; response: (arg: unknown) => Promise<unknown>; prompt: (arg: unknown) => string };
};
let execute: LooseTool;
const signal = new AbortController().signal;
const env = { billing: process.env.WAKA_BILLING, markup: process.env.WAKA_CREDIT_MARKUP, key: process.env.AISA_API_KEY, url: process.env.AISA_API_URL };
const restore = (key: string, value: string | undefined) => {
  if (value === undefined) delete process.env[key];
  else process.env[key] = value;
};

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  process.env.AISA_API_KEY = KEY;
  process.env.AISA_API_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  execute = (socialTools(process.env) as unknown as { social_execute: LooseTool }).social_execute;
});
beforeEach(() => {
  process.env.WAKA_BILLING = "1";
  process.env.WAKA_CREDIT_MARKUP = "1";
  seen = [];
  fake = { change: "ok", socialOff: false };
});
after(async () => {
  server.close();
  restore("WAKA_BILLING", env.billing);
  restore("WAKA_CREDIT_MARKUP", env.markup);
  restore("AISA_API_KEY", env.key);
  restore("AISA_API_URL", env.url);
  // Other files still have approvals in flight. The test runner drops the shared database after all files finish.
  await db.$client.end();
});

async function team(t: TestContext, credits = 1_000_000) {
  const orgId = randomUUID(), userId = randomUUID(), memberId = randomUUID(), id = randomUUID().slice(0, 8);
  await db.insert(tables.organization).values({ id: orgId, name: "Social billing", slug: orgId });
  await db.insert(tables.user).values({ id: userId, name: "Member", email: `${userId}@example.test`, locale: "en" });
  await db.insert(tables.member).values({ id: memberId, organizationId: orgId, userId, role: "member" });
  if (credits > 0) await grantManualCredits(orgId, BigInt(credits));
  t.after(async () => {
    await db.delete(tables.organization).where(eq(tables.organization.id, orgId));
    await db.delete(tables.user).where(eq(tables.user.id, userId));
  });
  const profileId = `prf_${id}`;
  profiles.push({ id: profileId, name: `waka-org-${orgId}`, createdAt: new Date().toISOString() });
  const x = { accountId: `acc_X${id}`, platform: "twitter" }, linkedin = { accountId: `acc_L${id}`, platform: "linkedin" };
  for (const { accountId, platform } of [x, linkedin]) accounts.push({ id: accountId, platform, profileId, displayName: platform, status: "connected" });
  const auth = memberAuth("waka-web", { orgId, userId, memberId }, { webThreadId: `web:${memberId}:chat` });
  const session = { id: randomUUID(), turn: { id: "turn" }, auth: { current: auth, initiator: auth } };

  /** Runs a call the way the chat does: a change shows its card, the member approves, then it runs. */
  async function run(input: Record<string, unknown>, { callId = randomUUID(), meanwhile, abortSignal = signal }: { callId?: string; meanwhile?: () => void; abortSignal?: AbortSignal } = {}) {
    // A free draft is first checked against what the member asked for, which reads the state of the turn.
    const asked = await contextStorage.run(new ContextContainer(), () => execute.approval.request({ session, toolInput: input, abortSignal: signal, callId }));
    if (asked === "user-approval") await execute.approval.response({ session, request: { principal: auth, callId }, response: { principal: auth, decision: "approve" } });
    meanwhile?.();
    return execute.execute(input, { session, callId, abortSignal, ...(asked === "user-approval" && { approval: { responder: { type: "user", id: auth.principalId } } }) });
  }
  /** Publishes now unless the body says otherwise. */
  const create = async (body: Record<string, unknown> = {}) => {
    const result = await run({ operationId: "createPost", body: { content: "Hello", platforms: [x, linkedin], ...(!body.isDraft && !body.scheduledFor && { publishNow: true }), ...body } });
    return (result.result as Post | undefined)?.id ?? "";
  };
  const update = (postId: string, body: Record<string, unknown>) => run({ operationId: "updatePost", pathParams: { postId }, body });
  const remove = (postId: string) => run({ operationId: "deletePost", pathParams: { postId } });
  const analytics = (callId?: string) => run({ operationId: "getAnalytics", pathParams: { accountId: x.accountId } }, { callId });
  const creditsNow = async () => {
    const { balance, held } = await readAvailableCredits(orgId);
    return [Number(balance), Number(held)];
  };
  return { orgId, userId, profileId, x, linkedin, session, run, create, update, remove, analytics, credits: creditsNow };
}

function warnings(t: TestContext) {
  const lines: Record<string, unknown>[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    try {
      lines.push(JSON.parse(String(args[0])));
    } catch {
      // Not a structured record.
    }
  });
  return () => lines.filter((line) => line.event === "waka.billing.aisa_unreconciled").map((line) => line.reason);
}

const row = (jobId: string) => db.query.aisaAsyncJob.findFirst({ where: { jobId } });
const status = async (jobId: string) => (await row(jobId))?.status;
const charges = async (orgId: string) => (await db.query.message.findMany({ where: { organizationId: orgId, role: "assistant" }, columns: { costMicrosUsd: true } }))
  .map((item) => Number(item.costMicrosUsd)).filter(Boolean).sort((a, b) => a - b);
/** Lets time pass: the post was due this long ago, and its next read is now. */
const passed = (jobId: string, ms = 60_000) => db.update(tables.aisaAsyncJob).set({
  readCall: { tool: "social.posts.get", arguments: { dueAt: new Date(Date.now() - ms).toISOString() } }, nextPollAt: sql`now() - interval '1 second'`,
}).where(eq(tables.aisaAsyncJob.jobId, jobId));
const poll = async (jobId: string, ms?: number) => {
  await passed(jobId, ms);
  await pollSocialPosts();
};
const reads = (postId: string) => seen.filter((item) => item.method === "GET" && item.path.endsWith(postId)).length;
const quotes = () => seen.filter((item) => item.headers["x-aisa-cost-mode"] === "quote");
/** What became of the post at AIsa. `null` leaves the platform without the `charge` field. */
function became(postId: string, state: string, targets: Record<string, [status: string, charge: string, micros?: number] | [status: string, charge: null]>) {
  const post = posts.get(postId)!;
  post.status = state;
  for (const target of post.platforms) {
    const [targetStatus, charge, micros] = targets[target.platform] ?? [];
    if (!targetStatus) continue;
    target.status = targetStatus;
    if (charge === null) delete target.charge;
    else target.charge = { status: charge!, reservedMicrosUsd: price(target.platform), customerCostMicrosUsd: charge === "charged" ? micros ?? price(target.platform) : null };
  }
}
const published = { twitter: ["published", "charged"], linkedin: ["published", "charged"] } as const satisfies Record<string, [string, string]>;

test("a post published now is held at its quote and charged once, for the platforms that published it", async (t) => {
  process.env.WAKA_CREDIT_MARKUP = "2";
  const a = await team(t);
  const id = await a.create();
  // Asked first and for free, with what is then sent.
  const [quote, sent] = seen.filter((item) => item.method === "POST");
  assert.equal(quote!.headers["x-aisa-cost-mode"], "quote");
  assert.equal(sent!.headers["x-aisa-cost-mode"], undefined);
  assert.deepEqual(quote!.body, sent!.body);
  assert.deepEqual(await a.credits(), [1_000_000, 2 * (X + OTHER)]);
  assert.equal((await db.execute(sql`SELECT 1 FROM chat_state_cache WHERE key_prefix LIKE ${"%:" + a.orgId}`, "objects")).length, 0);
  // Not read in its first minute.
  await pollSocialPosts();
  assert.equal(reads(id), 0);

  // Published, but one platform's cost is still open.
  became(id, "partial", { twitter: ["published", "pending"], linkedin: ["failed", "released"] });
  await poll(id);
  assert.deepEqual([reads(id), await status(id), await charges(a.orgId)], [1, "pending", []]);
  became(id, "partial", { twitter: ["published", "charged", 14_000] });
  await passed(id);
  await Promise.all([pollSocialPosts(), pollSocialPosts(), pollSocialPosts()]);
  await pollSocialPosts();
  assert.deepEqual([await status(id), await charges(a.orgId), await a.credits()], ["settled", [14_000], [1_000_000 - 28_000, 0]]);
  // A later delete by the team does not pay for the post again.
  await a.remove(id);
  assert.deepEqual(await charges(a.orgId), [14_000]);
});

test("a post whose platforms all failed is free", async (t) => {
  const a = await team(t);
  const id = await a.create();
  became(id, "failed", { twitter: ["failed", "released"], linkedin: ["failed", "released"] });
  await poll(id);
  // This one failed before AIsa billed any platform.
  const unbilled = await a.create();
  became(unbilled, "failed", { twitter: ["failed", null], linkedin: ["failed", null] });
  await poll(unbilled);
  assert.deepEqual([await status(id), await status(unbilled), await charges(a.orgId), await a.credits()], ["settled", "settled", [], [1_000_000, 0]]);
});

test("a scheduled post is not read before it is due, and moving it moves the read", async (t) => {
  const a = await team(t);
  const at = (days: number) => new Date(Date.now() + days * DAY).toISOString();
  const nextRead = async (postId: string) => (await row(postId))!.nextPollAt!.toISOString();
  const minuteAfter = (iso: string) => new Date(Date.parse(iso) + 60_000).toISOString();
  const first = at(20), second = at(30), third = at(40);
  const id = await a.create({ scheduledFor: first });
  assert.deepEqual([await nextRead(id), await a.credits()], [minuteAfter(first), [1_000_000, X + OTHER]]);

  // Editing it costs nothing more.
  await a.update(id, { scheduledFor: second });
  assert.deepEqual([await nextRead(id), quotes().length, await a.credits()], [minuteAfter(second), 1, [1_000_000, X + OTHER]]);

  // Moved outside Waka: the read that finds it still scheduled waits for the new time.
  posts.get(id)!.scheduledFor = third;
  await poll(id);
  assert.deepEqual([await status(id), await nextRead(id)], ["pending", minuteAfter(third)]);
  // A platform with a later time of its own decides.
  posts.get(id)!.platforms[0]!.scheduledFor = at(50);
  await poll(id);
  assert.equal(await nextRead(id), minuteAfter(String(posts.get(id)!.platforms[0]!.scheduledFor)));

  became(id, "published", published);
  await poll(id);
  assert.deepEqual([await status(id), await charges(a.orgId)], ["settled", [X + OTHER]]);
});

test("drafts are free, and every submission of one holds its quote again until it was charged", async (t) => {
  const warns = warnings(t);
  const a = await team(t);
  const media = [{ mediaId: "med_1", url: "https://files.example.test/1.png", type: "image" }];
  const id = await a.create({ isDraft: true });
  assert.deepEqual([quotes().length, await row(id)], [0, undefined]);
  posts.get(id)!.mediaItems = media;

  await a.update(id, { publishNow: false, scheduledFor: new Date(Date.now() + DAY).toISOString() });
  // AIsa quotes only new posts, so the stored draft is sent as one, with its media by id.
  assert.deepEqual([quotes()[0]!.body!.content, quotes()[0]!.body!.mediaItems, quotes()[0]!.body!.publishNow], ["Hello", [{ mediaId: "med_1", type: "image" }], true]);
  assert.deepEqual(await a.credits(), [1_000_000, X + OTHER]);

  // Back to a draft: AIsa would keep its charge pending for ever.
  await a.update(id, { isDraft: true });
  const closed = (await row(id))!;
  assert.deepEqual([closed.status, closed.chargedMicros, await a.credits()], ["settled", BigInt(0), [1_000_000, 0]]);

  // The next submission reopens the row, with the platforms it has now.
  await a.update(id, { publishNow: true, platforms: [a.x] });
  const reopened = (await row(id))!;
  assert.deepEqual([reopened.status, reopened.heldMicros, reopened.chargedMicros, reopened.closedAt], ["pending", BigInt(X), null, null]);
  assert.ok(reopened.createdAt > closed.createdAt);

  // So does one that closed at its deadline.
  await db.execute(sql`UPDATE aisa_async_job SET status = 'expired', "closedAt" = now(), "readCall" = NULL, "nextPollAt" = NULL WHERE "jobId" = ${id}`);
  became(id, "failed", { twitter: ["failed", "released"] });
  await a.update(id, { publishNow: true });
  assert.deepEqual([await status(id), await a.credits()], ["pending", [1_000_000, X]]);
  became(id, "published", published);
  await poll(id);
  assert.deepEqual([await charges(a.orgId), warns()], [[X], []]);

  // A charged post is never held or charged again.
  const again = { postId: id, organizationId: a.orgId, anchorMessageId: (await row(id))!.anchorMessageId!, heldMicros: BigInt(1), dueAt: new Date() };
  assert.equal(await holdSocialPost(again), false);
  assert.deepEqual([await status(id), await a.credits()], ["settled", [1_000_000 - X, 0]]);
});

test("deleting a post releases it, or charges the platforms that published it", async (t) => {
  const warns = warnings(t);
  const a = await team(t);
  // Nobody published it: free at once.
  const scheduled = await a.create({ scheduledFor: new Date(Date.now() + DAY).toISOString() });
  await a.remove(scheduled);
  assert.deepEqual([await status(scheduled), await charges(a.orgId), warns()], ["settled", [], []]);

  // One platform failed and the other has not settled: what AIsa reserved for it, not the whole hold. The removal costs extra.
  const live = await a.create();
  became(live, "partial", { twitter: ["published", "pending"], linkedin: ["failed", "released"] });
  fake.cost = "1000";
  await a.remove(live);
  assert.deepEqual([await status(live), await charges(a.orgId), warns()], ["settled", [1000, X], []]);

  // The answer to the delete is lost. The post was out, so it is charged; what the removal cost is not known.
  fake = { change: "ok", socialOff: false };
  const unknown = await a.create({ platforms: [a.x] });
  became(unknown, "published", published);
  fake.change = "unknown";
  const answer = await a.remove(unknown);
  assert.deepEqual([answer.status, await charges(a.orgId), warns()], ["outcome_unknown", [1000, X, X], ["cost_missing"]]);

  // An unpublished post whose delete was lost may still go out: the background read decides.
  fake.change = "ok";
  const waiting = await a.create({ scheduledFor: new Date(Date.now() + DAY).toISOString() });
  fake.change = "unknown";
  await a.remove(waiting);
  assert.equal(await status(waiting), "pending");
  // A refused delete changes nothing, but it still names what the platforms removed so far cost.
  fake.change = "ok";
  const half = await a.create({ platforms: [a.x] });
  became(half, "published", published);
  fake = { change: "refused", cost: "700", socialOff: false };
  await a.remove(half);
  assert.deepEqual([await status(half), await charges(a.orgId)], ["pending", [700, 1000, X, X]]);
});

test("a published post deleted before AIsa names its cost is reported, not charged at a guess", async (t) => {
  const warns = warnings(t);
  const a = await team(t);
  const id = await a.create({ platforms: [a.linkedin] });
  became(id, "published", { linkedin: ["published", null] });
  await a.remove(id);
  assert.deepEqual([await status(id), await charges(a.orgId), warns()], ["settled", [], ["post_charge_missing"]]);
  // This one was still on its way out, so AIsa may publish it after the delete.
  const publishing = await a.create({ platforms: [a.linkedin] });
  await a.remove(publishing);
  assert.deepEqual([await status(publishing), await charges(a.orgId), warns()], ["settled", [], ["post_charge_missing", "post_charge_missing"]]);
});

test("a post cancelled or deleted outside Setall is released and reported, and an outage is not mistaken for that", async (t) => {
  const warns = warnings(t);
  const a = await team(t);
  const deleted = await a.create();
  fake.socialOff = true;
  await poll(deleted);
  assert.deepEqual([await status(deleted), warns()], ["pending", []]);
  fake.socialOff = false;
  posts.delete(deleted);
  await poll(deleted);
  assert.deepEqual([await status(deleted), warns()], ["settled", ["post_gone"]]);

  // AIsa leaves the charge of a cancelled post pending.
  const cancelled = await a.create();
  became(cancelled, "cancelled", { twitter: ["cancelled", "pending"], linkedin: ["cancelled", "pending"] });
  await poll(cancelled);
  assert.deepEqual([await status(cancelled), warns(), await a.credits()], ["settled", ["post_gone", "post_gone"], [1_000_000, 0]]);
});

test("a published post without any charge data waits, and one platform without it was never billed", async (t) => {
  const a = await team(t);
  const none = await a.create();
  became(none, "published", { twitter: ["published", null], linkedin: ["published", null] });
  await poll(none);
  assert.deepEqual([await status(none), await charges(a.orgId)], ["pending", []]);
  const one = await a.create();
  became(one, "published", { twitter: ["published", "charged"], linkedin: ["published", null] });
  await poll(one);
  assert.deepEqual([await status(one), await charges(a.orgId)], ["settled", [X]]);
});

test("a post closes 7 days after it was due, and the 24-hour rule of other jobs does not touch it", async (t) => {
  await aloneInBackground(t);
  const warns = warnings(t);
  const a = await team(t);
  const unavailable = async () => ({ status: "unavailable" as const });
  const old = (jobId: string, interval: string) => db.execute(sql`UPDATE aisa_async_job SET "createdAt" = now() - ${interval}::interval WHERE "jobId" = ${jobId}`);
  const scheduled = await a.create({ scheduledFor: new Date(Date.now() + DAY).toISOString() });
  const open = await a.create(), late = await a.create(), odd = await a.create(), oddOld = await a.create();
  for (const id of [scheduled, open, late]) await old(id, "60 days");
  // A stored time that is not one counts as due at the submission, and does not stop the run for everybody else.
  for (const id of [odd, oddOld]) await db.execute(sql`UPDATE aisa_async_job SET "readCall" = '{"tool":"social.posts.get","arguments":{"dueAt":"2026-99-99"}}', "nextPollAt" = now() + interval '1 day' WHERE "jobId" = ${id}`);
  await old(odd, "6 days");
  await old(oddOld, "8 days");
  await passed(open, 7 * DAY - 60_000);
  await passed(late, 7 * DAY + 60_000);

  const result = await pollAisaAsyncJobs(unavailable);
  assert.ok(result.expired >= 2);
  assert.deepEqual(await Promise.all([scheduled, open, late, odd, oddOld].map(status)), ["pending", "pending", "expired", "pending", "expired"]);
  // Read once more right before it closed.
  assert.deepEqual([reads(scheduled), reads(open), reads(late)], [0, 1, 1]);
  assert.deepEqual(warns(), ["expired", "expired"]);
  assert.deepEqual([await charges(a.orgId), await a.credits()], [[], [1_000_000, 3 * (X + OTHER)]]);

  // Posts are never sent to the router, whatever their row says.
  await passed(open);
  const claimed = await claimDueAisaAsyncJobs(500);
  assert.ok(!claimed.some((job) => job.jobId.startsWith("pst_")));
  assert.ok(!(await expireAisaAsyncJobs([open])).some((job) => job.jobId === open));
});

test("one run reads 20 posts at most", async (t) => {
  const a = await team(t);
  // Finish every submission before the team is removed, even when one fails.
  const submissions = await Promise.allSettled(Array.from({ length: 23 }, () => a.create({ platforms: [a.linkedin] })));
  const ids = submissions.map(result => {
    if (result.status === "rejected") throw result.reason;
    return result.value;
  });
  for (const id of ids) await passed(id);
  // The limit holds under a plan that repeats a subquery for every row, which Postgres may pick for a small table.
  let taken = 0;
  await assert.rejects(db.transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config(name, 'off', true) FROM unnest(ARRAY['enable_hashjoin', 'enable_mergejoin', 'enable_hashagg', 'enable_sort', 'enable_material', 'enable_memoize']) AS name`);
    taken = (await claimDueSocialPosts(20, tx)).length;
    tx.rollback();
  }), { name: "TransactionRollbackError" });
  assert.equal(taken, 20);
  assert.equal((await pollSocialPosts()).read, 20);
  assert.equal(ids.reduce((sum, id) => sum + reads(id), 0), 20);
});

test("a stopped submission keeps one reservation until the post takes it over", { timeout: 10_000 }, async t => {
  const a = await team(t);
  const stop = new AbortController();
  const sent = Promise.withResolvers<void>();
  const receipt = Promise.withResolvers<void>();
  fake.onSubmit = () => { sent.resolve(); return receipt.promise; };
  const input = { operationId: "createPost", body: { content: "Hello", publishNow: true, platforms: [a.x, a.linkedin] } };
  const caller = a.run(input, { abortSignal: stop.signal });
  try {
    await sent.promise;
    stop.abort();
    await assert.rejects(caller, { name: "AbortError" });
    assert.deepEqual(await a.credits(), [1_000_000, X + OTHER]);
  } finally {
    receipt.resolve();
  }
  for (let attempt = 0; attempt < 200; attempt++) {
    if (await db.query.aisaAsyncJob.findFirst({ where: { organizationId: a.orgId } })) break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  const pending = await db.query.aisaAsyncJob.findMany({ where: { organizationId: a.orgId } });
  assert.equal(pending.length, 1);
  assert.deepEqual(await a.credits(), [1_000_000, X + OTHER]);
  assert.equal(seen.filter(item => item.method === "POST" && !item.headers["x-aisa-cost-mode"]).length, 1);
});

test("a submission without a usable answer is reported, and a draft that may have gone out is followed", async (t) => {
  const warns = warnings(t);
  const a = await team(t);
  fake.change = "refused";
  await a.create();
  assert.deepEqual([warns(), await a.credits()], [[], [1_000_000, 0]]);
  fake.change = "unknown";
  await a.create();
  assert.deepEqual([warns(), await a.credits()], [["post_outcome_unknown"], [1_000_000, X + OTHER]]);
  // The temporary reservation expires without charging the estimate.
  await db.execute(sql`UPDATE chat_state_cache SET expires_at = now() - interval '1 second' WHERE key_prefix = ${"aisa-credit-hold:" + a.orgId}`);
  assert.deepEqual(await a.credits(), [1_000_000, 0]);

  fake.change = "ok";
  const draft = await a.create({ isDraft: true });
  fake.change = "unknown";
  await a.update(draft, { publishNow: true });
  assert.deepEqual([await status(draft), await a.credits(), warns().length], ["pending", [1_000_000, X + OTHER], 1]);
  // It never went out: the read finds a draft and frees the credits.
  posts.get(draft)!.status = "draft";
  await poll(draft);
  assert.deepEqual([await status(draft), await a.credits()], ["settled", [1_000_000, 0]]);
});

test("without enough credits nothing is sent, and two posts at once cannot spend the same credits", async (t) => {
  const cost = X + OTHER;
  const a = await team(t, cost - 1);
  const before = posts.size;
  await assert.rejects(a.create(), /does not have enough credits for this AIsa quote: it needs 10 and the team can use 9 now/);
  assert.equal(posts.size, before);
  await grantManualCredits(a.orgId, BigInt(1 + 100));
  const both = await Promise.allSettled([a.create(), a.create()]);
  assert.deepEqual(both.map((item) => item.status).sort(), ["fulfilled", "rejected"]);
  assert.deepEqual([posts.size, await a.credits()], [before + 1, [cost + 100, cost]]);
  // A scheduled post can hold them for weeks, so the message names it.
  await assert.rejects(a.create(), /are on hold for jobs still running, such as a video, or for scheduled posts/);
  // Drafts are free and stay possible.
  assert.ok(await a.create({ isDraft: true }));
});

test("a post that runs on Auto without a card is held and charged the same way, and refused without credits", (t) => contextStorage.run(new ContextContainer(), async () => {
  const a = await team(t);
  const gateway = process.env.AI_GATEWAY_API_KEY;
  t.after(() => restore("AI_GATEWAY_API_KEY", gateway));
  scriptedDecisions(t, a.userId).say("Publish Hello on X and LinkedIn now");
  for (const { accountId } of [a.x, a.linkedin]) {
    await toolPolicyStore({ organizationId: a.orgId, source: "social", targetId: accountId }).save(a.userId, [{ actionId: "createPost", mode: "auto" }]);
  }
  const tool = integrationTools(process.env)!.integration_execute as unknown as LooseTool;
  const input = { actionId: "social:createPost", body: { content: "Hello", platforms: [a.x, a.linkedin], publishNow: true } };
  const session = { ...a.session, turn: { id: "turn", sequence: 0 } };
  const publish = async () => {
    const callId = randomUUID();
    assert.equal(await tool.approval.request({ session, toolInput: input, abortSignal: signal, callId }), "approved");
    return tool.execute(input, { session, callId, abortSignal: signal });
  };
  const id = ((await publish()).result as Post).id;
  const [balance, held] = await a.credits();
  assert.deepEqual([quotes().length, held, await status(id)], [1, X + OTHER, "pending"]);
  became(id, "published", published);
  await poll(id);
  assert.deepEqual([await status(id), await a.credits()], ["settled", [balance! - X - OTHER, 0]]);

  // Less than the next post needs. Nobody saw a card, and still nothing is sent.
  await db.update(tables.creditGrant).set({ remainingMicros: BigInt(X) }).where(eq(tables.creditGrant.organizationId, a.orgId));
  seen = [];
  await assert.rejects(publish(), /does not have enough credits/);
  assert.equal(seen.filter((item) => item.method === "POST").length, quotes().length);
}));

test("a team never reads, holds or pays for another team's post", async (t) => {
  const warns = warnings(t);
  const a = await team(t), b = await team(t);
  const id = await a.create({ isDraft: true });
  await assert.rejects(b.update(id, { publishNow: true }), /not one of this team's/);
  await assert.rejects(b.remove(id), /not one of this team's/);
  await a.update(id, { publishNow: true });
  const anchorMessageId = (await row(id))!.anchorMessageId!;
  assert.equal(await holdSocialPost({ postId: id, organizationId: b.orgId, anchorMessageId, heldMicros: BigInt(1), dueAt: new Date() }), false);
  became(id, "published", published);
  await poll(id);
  assert.deepEqual([await charges(a.orgId), await charges(b.orgId), await b.credits(), warns()], [[X + OTHER], [], [1_000_000, 0], []]);
});

test("a post submitted before teams paid is never charged", async (t) => {
  const warns = warnings(t);
  const a = await team(t);
  process.env.WAKA_BILLING = "0";
  const id = await a.create({ platforms: [a.linkedin], scheduledFor: new Date(Date.now() + DAY).toISOString() });
  process.env.WAKA_BILLING = "1";
  await a.update(id, { scheduledFor: new Date(Date.now() + 2 * DAY).toISOString() });
  became(id, "published", { linkedin: ["published", "charged"] });
  await a.run({ operationId: "getPost", pathParams: { postId: id } });
  await a.remove(id);
  assert.deepEqual([await row(id), await charges(a.orgId), warns()], [undefined, [], []]);
});

test("without billing there is no quote, hold, row or charge", async (t) => {
  process.env.WAKA_BILLING = "0";
  const warns = warnings(t);
  const a = await team(t, 0);
  const id = await a.create();
  became(id, "published", published);
  fake.cost = "1000";
  await a.analytics();
  await a.remove(id);
  assert.deepEqual([quotes().length, await row(id), await charges(a.orgId), warns()], [0, undefined, [], []]);
});

test("a call with a price is charged once for what it cost, and a missing cost is reported", async (t) => {
  process.env.WAKA_CREDIT_MARKUP = "2";
  const warns = warnings(t);
  const a = await team(t, 10_000);
  fake.cost = "1200";
  const callId = randomUUID();
  await a.analytics(callId);
  await a.analytics(callId);
  assert.deepEqual([await charges(a.orgId), await readCreditBalance(a.orgId)], [[1200], BigInt(10_000 - 2400)]);
  fake.cost = "0";
  await a.analytics();
  assert.deepEqual([await charges(a.orgId), warns()], [[1200], []]);
  // Refused by AIsa: it did not run.
  fake = { change: "refused", socialOff: false };
  await assert.rejects(a.analytics());
  assert.deepEqual(warns(), []);
  // Without the header, or with one that is not a number, the cost is unknown. The quote is not used instead.
  fake.change = "ok";
  await a.analytics();
  fake.cost = "1.5";
  await a.analytics();
  assert.deepEqual([await charges(a.orgId), warns()], [[1200], ["cost_missing", "cost_missing"]]);

  // A free call has no cost to miss. A delete has one only for a post that is live on X.
  fake = { change: "ok", socialOff: false };
  const linkedin = await a.create({ isDraft: true, platforms: [a.linkedin] }), x = await a.create({ isDraft: true, platforms: [a.x] });
  for (const id of [linkedin, x]) became(id, "published", { twitter: ["published", "charged"], linkedin: ["published", "charged"] });
  await a.run({ operationId: "getPost", pathParams: { postId: x } });
  await a.remove(linkedin);
  assert.equal(warns().length, 2);
  await a.remove(x);
  assert.equal(warns().length, 3);
});

test("a team without credits cannot start a call with a price, and free calls still run", async (t) => {
  const a = await team(t, 0);
  await assert.rejects(a.analytics(), /does not have enough credits for this AIsa quote/);
  assert.equal(seen.length, 0);
  const id = await a.create({ isDraft: true });
  assert.equal((await a.run({ operationId: "getPost", pathParams: { postId: id } })).ok, true);
  became(id, "published", published);
  await assert.rejects(a.remove(id), /does not have enough credits/);
  assert.ok(posts.has(id));
});

test("a cost that settles while the card is open does not end the approval, and the card names credits", async (t) => {
  const a = await team(t);
  const id = await a.create();
  became(id, "published", { twitter: ["published", "pending"], linkedin: ["published", "pending"] });
  const input = { operationId: "deletePost", pathParams: { postId: id } };
  const result = await a.run(input, { meanwhile: () => became(id, "published", published) });
  assert.equal(result.ok, true);
  assert.deepEqual(await charges(a.orgId), [X + OTHER]);

  const callId = randomUUID();
  const toolInput = { operationId: "createPost", body: { content: "Hello", publishNow: true, platforms: [a.x, a.linkedin] } };
  await execute.approval.request({ session: a.session, toolInput, abortSignal: signal, callId });
  assert.match(execute.approval.prompt({ input: toolInput, callId }), /Price: up to 10 credits, taken from your team's credits per platform once published/);
});
