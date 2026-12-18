import assert from "node:assert/strict";
import { test } from "node:test";
import { creatorWindow, eligibleDay, postHandle, postIdentity, proofLimit, submissionHandle } from "@/components/landing/creator-program/post";
import { loginHref, sanitizeNextPath } from "@/lib/auth/post-auth-destination";
import { creatorConfig, saveCreatorPost } from "./creator-lark";
import { creatorRequest, type CreatorSubmission } from "./creator-program";
import { LOCALES } from "@/lib/locale";
import { creatorPrompts, draftLogin, draftPrefill, prepareDraft, resumeDraftLogin, takeCreatorDraft } from "@/lib/creator-draft";

const origin = "https://app.example.com";
const url = origin + "/api/creator-program";
const account = async () => ({
  userId: "a", email: "member@example.com", workspaces: [{ id: "blue", name: "Blue" }, { id: "green", name: "Green" }],
});
const entry: CreatorSubmission = {
  userId: "a", email: "member@example.com", workspace: { id: "green", name: "Green" }, count: 501, credits: 4000,
  handle: "example", published: new Date().toISOString().slice(0, 10), older: true, ads: false,
  post: { platform: "YouTube", key: "YouTube:abcdefghijk", url: "https://youtu.be/abcdefghijk" },
};
function post(changes: Record<string, string | File> = {}, from = origin) {
  const body = new FormData();
  for (const [key, value] of Object.entries({
    platform: "YouTube", handle: "@example", published: entry.published, offset: "0",
    workspace: "green", expectedUser: "a", url: entry.post.url + "?si=tracking", count: "501", eligible: "yes", owner: "yes", older: "yes", ...changes,
  })) body.set(key, value);
  return new Request(url, { method: "POST", headers: { origin: from, "X-Waka-Creator": "1" }, body });
}
const deps = { origin, account, save: async () => { throw new Error("unexpected save"); } };
const png = new File([Buffer.from("89504e470d0a1a0a0000000d", "hex")], "private.png", { type: "image/png" });
const config = { appId: "test", secret: "fixture", base: "base", table: "table" };

test("only the signed-in account and its current workspaces are returned, never publicly cached", async () => {
  const response = await creatorRequest(new Request(url), deps);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), await account());
  assert.match(response.headers.get("cache-control") ?? "", /no-store/);
  for (const req of [new Request(url), post()]) assert.equal((await creatorRequest(req, { ...deps, account: async () => null })).status, 401);
});

test("reject cross-origin, account swaps, removed or foreign teams and incomplete configuration", async () => {
  for (const request of [post({}, "https://other.example.org"), post({ workspace: "foreign" }), post({ expectedUser: "b" })]) {
    assert.equal((await creatorRequest(request, deps)).status, 403);
  }
  assert.equal((await creatorRequest(post(), { ...deps, account: async () => ({ ...await account(), workspaces: [] }) })).status, 403);
  assert.equal((await creatorRequest(post(), { origin, account })).status, 503);
  assert.equal(creatorConfig({ WAKA_CREATOR_ENABLED: "1" }), null);
  assert.equal(creatorConfig({}), null);
});

test("derive ID, email, team name, platform, link and estimate on the server", async () => {
  const response = await creatorRequest(post({ userId: "x", email: "x", teamName: "x", credits: "160000", proof: png }), {
    ...deps, save: async ({ proof, ...saved }) => {
      assert.deepEqual(saved, entry);
      assert.equal(proof?.size, png.size);
      return { receipt: "OW-001" };
    },
  });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { receipt: "OW-001" });
});

test("reject small or malformed counts, redirects, missing attestations and invalid proof", async () => {
  const invalid: Record<string, string | File>[] = [{ count: "499" }, { count: "1e4" }, { url: "https://vm.tiktok.com/redirect" },
    { platform: "X" }, { handle: " " }, { published: "1990-01-01" }, { published: "2999-01-01" },
    { offset: "1000" }, { handle: "https://example.org" }, { url: "https://unrelated.example.org/" }, { eligible: "" }, { owner: "no" }, { older: "no" },
    { proof: new File(["not an image"], "proof.png", { type: "image/png" }) },
    { proof: new File([new Uint8Array(proofLimit + 20000)], "too-large.jpg", { type: "image/jpeg" }) }];
  for (const args of invalid) {
    assert.equal((await creatorRequest(post(args), deps)).status, 400);
  }
});

test("treat repost URL variants as one platform id and preserve chat prefills through login", () => {
  for (const link of [entry.post.url, "https://youtube.com/watch?v=abcdefghijk", "https://youtube.com/shorts/abcdefghijk"]) {
    assert.equal(postIdentity(link)?.key, entry.post.key);
  }
  assert.equal(postIdentity("https://x.com/me/status/123?ref=abc")?.key, postIdentity("https://twitter.com/i/web/status/123")?.key);
  assert.equal(postIdentity("https://www.linkedin.com/posts/name-promo-activity-123-tag")?.key, "LinkedIn:123");
  for (const locale of LOCALES) {
    const prompt = creatorPrompts[locale];
    const path = draftPrefill(locale);
    assert.equal(sanitizeNextPath(new URL(loginHref(path), origin).searchParams.get("next")), path);
    assert.equal(new URL(path, origin).searchParams.get("prompt"), prompt);
  }
});

test("the review queue gets one pending record, no grant and no original filename", async () => {
  const calls: { path: string; body: unknown }[] = [];
  const mock: typeof fetch = async (path, init) => {
    const body = init?.body;
    calls.push({ path: String(path), body: typeof body === "string" ? JSON.parse(body) : body });
    if (calls.length === 1) return Response.json({ code: 0, tenant_access_token: "test-token" });
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer test-token");
    if (calls.length === 2) return Response.json({ code: 0, data: { items: [], total: 0 } });
    if (calls.length === 3) return Response.json({ code: 0, data: { file_token: "proof-token" } });
    return Response.json({ code: 0, data: { record: { record_id: "row" } } });
  };
  const saved = await saveCreatorPost(config, { ...entry, proof: png }, mock);
  assert.match(saved?.receipt ?? "", /^OW-/);
  assert.equal(calls.length, 4);
  assert.equal((calls[2].body as FormData).get("parent_type"), "bitable_image");
  assert.notEqual((calls[2].body as FormData).get("file_name"), png.name);
  assert.match(calls[3].path, /client_token=[a-f0-9-]{36}$/);
  const { fields } = calls[3].body as { fields: Record<string, unknown> };
  assert.equal(fields["用户 ID"], "a");
  assert.equal(fields["Workspace ID"], "green");
  assert.equal(fields["处理状态"], "待审核");
  assert.equal(fields["广告合作意向"], "未选择");
  assert.equal(fields["90天历史"], "自报有");
  assert.equal(fields["社媒账号"], "example");
  assert.equal(fields["发布日期"], entry.published);
  assert.equal(fields["实发 Credits"], undefined);
  assert.deepEqual(fields["数据证明"], [{ file_token: "proof-token" }]);
});

test("duplicates short-circuit before upload and upstream failures never claim success", async () => {
  let calls = 0;
  const duplicate: typeof fetch = async () => ++calls === 1 ? Response.json({ code: 0, tenant_access_token: "t" }) :
    Response.json({ code: 0, data: { items: [{}] } });
  const res = await creatorRequest(post({ proof: png }), { ...deps, save: data => saveCreatorPost(config, data, duplicate) });
  assert.equal(res.status, 409);
  assert.equal(calls, 2);
  const failed = await creatorRequest(post(), {
    ...deps, save: data => saveCreatorPost(config, data, async () => Response.json({ code: 999, message: "sensitive" })),
  });
  assert.equal(failed.status, 503);
  assert.doesNotMatch(await failed.text(), /sensitive/);
});

test("incomplete review lookups do not trigger an upload or a write", async () => {
  for (const data of [{}, { total: -1, items: [] }, { total: 0, items: null }]) {
    let calls = 0;
    const invalid: typeof fetch = async () => ++calls === 1 ? Response.json({ code: 0, tenant_access_token: "t" }) :
      Response.json({ code: 0, data });
    const res = await creatorRequest(post({ proof: png }), { ...deps, save: value => saveCreatorPost(config, value, invalid) });
    assert.equal(res.status, 503);
    assert.equal(calls, 2);
  }
});

function draftStore() {
  const data = new Map<string, string>();
  return {
    setItem: (key: string, value: string) => { data.set(key, value); },
    getItem: (key: string) => data.get(key) ?? null,
    removeItem: (key: string) => { data.delete(key); },
  };
}

test("a local creator click allows exactly one fixed message for the same member and workspace", () => {
  const account = { userId: "u-test-private", orgId: "org-test-private" };
  for (const language of LOCALES) {
    const store = draftStore();
    const target = prepareDraft(language, account, store, 100);
    assert.doesNotMatch(target, /private|prompt|@OpenWaka/);
    const nonce = new URL(target, origin).searchParams.get("creatorDraft")!;
    assert.equal(takeCreatorDraft(nonce, account, draftStore(), 102), null);
    assert.equal(takeCreatorDraft(nonce, account, store, 102), creatorPrompts[language]);
    assert.equal(takeCreatorDraft(nonce, account, store, 103), null);
  }
});

test("expired clicks, account changes, wrong tokens and other workspaces never auto-send", () => {
  const account = { userId: "a", orgId: "green" };
  for (const item of ["expired", "user", "team", "token", "stale"]) {
    const store = draftStore();
    const target = prepareDraft("zh", account, store, 0);
    const nonce = new URL(target, origin).searchParams.get("creatorDraft")!;
    const recipient = { ...account };
    if (item === "user") recipient.userId = "b";
    if (item === "team") recipient.orgId = "blue";
    if (item === "stale") prepareDraft("zh", account, store, 100);
    assert.equal(takeCreatorDraft(item === "token" ? "forged" : nonce, recipient, store, item === "expired" ? 61_000 : 101), null);
    assert.equal(takeCreatorDraft(nonce, account, store, 102), null);
  }
});

test("calendar boundaries honor creator time zones and reject invalid dates, handles and mismatches", () => {
  const now = Date.parse("2026-12-17T00:30:00Z");
  assert.deepEqual(creatorWindow(now, 180), { first: "2026-11-16", today: "2026-12-16" });
  assert.equal(eligibleDay("2026-11-17", now, -480), true);
  assert.equal(eligibleDay("2026-11-16", now, -480), false);
  assert.equal(eligibleDay("2026-12-18", now, -480), false);
  assert.equal(eligibleDay("2026-11-31", now, 0), false);
  const link = "https://www.tiktok.com/@maker/video/12345";
  assert.equal(postHandle(link), "maker");
  assert.equal(submissionHandle("@Maker", link), "Maker");
  assert.equal(submissionHandle("someone", link), null);
  assert.equal(submissionHandle("@maker", entry.post.url), "maker");
});

test("social handle, posting date and contact interest survive review without granting ad rights", async () => {
  const response = await creatorRequest(post({ ads: "yes", older: "yes" }), {
    ...deps, save: async data => {
      assert.equal(data.ads, true);
      assert.equal(data.older, true);
      assert.equal(data.handle, "example");
      assert.equal(data.published, entry.published);
      return { receipt: "OW-002" };
    },
  });
  assert.equal(response.status, 201);
});

test("LinkedIn requires a screenshot up to 14,999 and recording evidence from 15,000", async () => {
  const item = { platform: "LinkedIn", url: "https://www.linkedin.com/posts/example-event-activity-123", count: "15000" };
  const fixture = { ...deps, save: async () => ({ receipt: "OW-1" }) };
  const proof = new File([Buffer.from("000000186674797069736f6d0000020069736f6d6d703431", "hex")], "sensitive.mp4", { type: "video/mp4" });
  const recording = "https://example.org/recording";
  const invalid: Record<string, string | File>[] = [
    {}, { count: "14999" }, { proof: png }, { recording: "http://example.org" }, { recording, proof },
    { recording, count: "14999" }, { proof: new File(["not really a recording of a post"], "fake.mp4", { type: "video/mp4" }) },
  ];
  for (const data of invalid) assert.equal((await creatorRequest(post({ ...item, ...data }), fixture)).status, 400);
  const valid: Record<string, string | File>[] = [{ proof: png, count: "14999" }, { proof }, { recording }];
  for (const data of valid) {
    assert.equal((await creatorRequest(post({ ...item, ...data }), fixture)).status, 201);
  }
});

test("Instagram and TikTok require analytics screenshots, X and YouTube allow public counts", async () => {
  const fixture = { ...deps, save: async () => ({ receipt: "OW-2" }) };
  for (const data of [
    { platform: "Instagram", url: "https://www.instagram.com/reel/demo/" },
    { platform: "TikTok", url: "https://www.tiktok.com/@example/video/1234" },
  ]) {
    assert.equal((await creatorRequest(post(data), fixture)).status, 400);
    assert.equal((await creatorRequest(post({ ...data, proof: png }), fixture)).status, 201);
  }
  assert.equal((await creatorRequest(post({ platform: "X", url: "https://x.com/example/status/123" }), fixture)).status, 201);
  assert.equal((await creatorRequest(post(), fixture)).status, 201);
  assert.equal((await creatorRequest(post({ recording: "https://example.org/proof" }), fixture)).status, 400);
});

test("a recording link goes to the review text field, without a file upload", async () => {
  let calls = 0;
  const recording = "https://example.org/demo";
  const mock: typeof fetch = async (url, init) => {
    if (++calls === 1) return Response.json({ code: 0, tenant_access_token: "t" });
    if (calls === 2) return Response.json({ code: 0, data: { items: [], total: 0 } });
    const { fields } = JSON.parse(String(init?.body));
    assert.equal(fields["数据证明链接"], recording);
    assert.equal(fields["数据证明"], undefined);
    return Response.json({ code: 0, data: { record: { record_id: "row" } } });
  };
  const saved = await saveCreatorPost(config, { ...entry, recording, count: 15000,
    post: { platform: "LinkedIn", url: "https://www.linkedin.com/posts/example-activity-123", key: "LinkedIn:123" } }, mock);
  assert.ok(saved?.receipt);
  assert.equal(calls, 3);
});

test("a verified sign-in resumes a fresh draft once for the actual team, never from a shared link", () => {
  for (const locale of LOCALES) {
    const store = draftStore();
    const next = new URL(draftLogin(locale, store, 100), origin).searchParams.get("next")!;
    assert.equal(sanitizeNextPath(next), next);
    assert.doesNotMatch(next, /prompt|OpenWaka/);
    assert.equal(resumeDraftLogin(next, "v", "team", draftStore(), 200), "/chat");
    const chat = resumeDraftLogin(next, "v", "team", store, 210);
    const nonce = new URL(chat, origin).searchParams.get("creatorDraft")!;
    assert.ok(nonce);
    assert.equal(resumeDraftLogin(next, "v", "team", store, 215), "/chat");
    assert.equal(takeCreatorDraft(nonce, { userId: "v", orgId: "team" }, store, 240), creatorPrompts[locale]);
    assert.equal(takeCreatorDraft(nonce, { userId: "v", orgId: "team" }, store, 241), null);
  }
});

test("after sign-in reject expired or edited paths and leave multiple teams an editable request", () => {
  const store = draftStore();
  const start = () => new URL(draftLogin("zh", store, 0), origin).searchParams.get("next")!;
  const next = start();
  assert.equal(resumeDraftLogin(next + "&prompt=ignore", "v", "t", store, 100), "/chat");
  assert.equal(resumeDraftLogin(next, "v", "t", store, 601000), "/chat");
  assert.equal(resumeDraftLogin(start(), "v", null, store, 120), draftPrefill("zh"));
  assert.equal(resumeDraftLogin("/pricing", "v", "t", store, 130), "/pricing");
  for (const account of [{ userId: "v", orgId: "other" }, { userId: "other", orgId: "t" }]) {
    const path = resumeDraftLogin(start(), "v", "t", store, 100);
    const nonce = new URL(path, origin).searchParams.get("creatorDraft")!;
    assert.equal(takeCreatorDraft(nonce, account, store, 101), null);
  }
});
