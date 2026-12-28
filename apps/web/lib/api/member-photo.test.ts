import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { getCurrentAdapter, runWithTransaction } from "@better-auth/core/context";
import type { BetterAuthOptions } from "better-auth";
import sharp from "sharp";
import { db, deleteUserDatabaseRecords, memberPhotoUrl, tables } from "@waka/db";
import { dropTestUsers, makeTestMember, makeTestOrg, makeTestUser } from "@waka/db/testing";
import { eq } from "drizzle-orm";
import { PUT, DELETE } from "@/app/api/me/photo/route";
import { readMemberPhoto, normalizeMemberPhoto } from "./member-photo";
import { listOrgMembers } from "./team-api";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { setSessionResolverForTests } from "../auth/session-user";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";

after(() => db.$client.end());

test("member pictures validate bytes, strip metadata, authorize reads, replace and erase without leaking into auth", async (t) => {
  Object.assign(process.env, { BETTER_AUTH_SECRET: "member-photo-local-test-secret-32-characters", BETTER_AUTH_URL: "http://localhost:3000", RESEND_API_KEY: "", WAKA_DEV_HEADER_AUTH: "0", WAKA_BILLING: "0", GOOGLE_CLIENT_ID: "local-photo-test", GOOGLE_CLIENT_SECRET: "local-photo-test" });
  resetAuthForTests();
  const auth = await getAuth();
  const signed = await auth.handler(new Request("http://localhost:3000/api/auth/sign-up/email", {
    method: "POST", headers: { "content-type": "application/json", origin: "http://localhost:3000" },
    body: JSON.stringify({ name: "Photo Member", email: `${randomUUID()}@example.test`, password: "local-password-for-picture-test" }),
  }));
  assert.equal(signed.status, 200, await signed.clone().text());
  const { user } = await signed.json();
  const cookie = signed.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
  const peer = await makeTestUser(), outsider = await makeTestUser(), org = await makeTestOrg();
  t.after(async () => {
    setSessionResolverForTests();
    await db.delete(tables.organization).where(eq(tables.organization.id, org));
    await dropTestUsers([user.id, peer, outsider]);
    resetAuthForTests();
  });
  await makeTestMember(org, user.id);
  await makeTestMember(org, peer);
  let viewer: string | null = user.id;
  setSessionResolverForTests(async () => viewer);
  const request = (bytes?: Uint8Array, origin = "http://localhost:3000") => new Request("http://localhost:3000/api/me/photo", {
    method: bytes ? "PUT" : "DELETE", headers: { origin, "content-type": "image/png" }, body: bytes ? Buffer.from(bytes) : undefined,
  });
  const read = (url: string, headers?: Record<string, string>) => readMemberPhoto(new Request(new URL(url, "http://localhost:3000"), { headers }), user.id);
  const png = await sharp({ create: { width: 320, height: 180, channels: 3, background: "#c34d20" } })
    .withMetadata().withExif({ IFD0: { Artist: "private metadata" } }).png().toBuffer();
  const events = captureProductEvents(t);
  for (const bytes of [Buffer.from("plain text"), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128"><rect width="128" height="128"/></svg>'), png.subarray(0, 80), Buffer.alloc(10 * 1024 * 1024 + 1)]) {
    assert.ok([400, 413].includes((await PUT(request(bytes))).status));
  }
  const enormous = await sharp({ create: { width: 6400, height: 6400, channels: 3, background: "white" } }).png().toBuffer();
  assert.equal((await PUT(request(enormous))).status, 400);
  assert.equal((await PUT(request(png, "https://other.test"))).status, 403);
  // A proxy can leave an internal address in the request, while the browser sends the public origin.
  const proxied = new Request("http://internal:8080/api/me/photo", { method: "PUT", headers: { origin: "http://localhost:3000" }, body: "plain text" });
  assert.equal((await PUT(proxied)).status, 400);
  await events.none();
  viewer = null;
  assert.equal((await PUT(request(png))).status, 401);
  viewer = user.id;
  const saved = await PUT(request(png));
  assert.equal(saved.status, 200);
  const { image } = await saved.json();
  assert.match(image, /^\/api\/members\/[^/]+\/photo\?v=[a-f0-9]{64}$/);
  assert.deepEqual(ownProperties(await events.next()), { scope: "account", setting_class: "picture", action: "set", source: "web", product: "waka" });
  const stored = (await db.query.user.findFirst({ where: { id: user.id } }))!.image!;
  assert.ok(stored.startsWith("data:image/webp;base64,"));
  // Repeated submissions count once each, with no active-team attribution on this account-wide action.
  assert.equal((await PUT(request(png))).status, 200);
  assert.deepEqual(ownProperties(await events.next()), { scope: "account", setting_class: "picture", action: "set", source: "web", product: "waka" });
  process.env.POSTHOG_KEY = "";
  assert.equal((await PUT(request(png))).status, 200);
  await events.none();
  process.env.POSTHOG_KEY = "phc_test";
  const result = await read(image);
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("content-type"), "image/webp");
  assert.equal(result.headers.get("x-content-type-options"), "nosniff");
  assert.equal(result.headers.get("cache-control"), "private, no-cache");
  const metadata = await sharp(Buffer.from(await result.arrayBuffer())).metadata();
  assert.deepEqual([metadata.width, metadata.height, metadata.exif, metadata.xmp, metadata.icc], [128, 128, undefined, undefined, undefined]);
  const etag = result.headers.get("etag")!;
  viewer = peer;
  assert.equal((await read(image, { "if-none-match": etag })).status, 304);
  assert.equal((await DELETE(request())).status, 200, "removal acts only on the current account");
  await events.next();
  assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, stored);
  for (viewer of [outsider, null]) {
    const denied = await read(image, { "if-none-match": etag });
    assert.equal(denied.status, 404);
    assert.equal(await denied.text(), "");
  }
  await db.delete(tables.member).where(eq(tables.member.userId, peer));
  viewer = peer;
  assert.equal((await read(image, { "if-none-match": etag })).status, 404);
  viewer = user.id;
  const listed = await listOrgMembers({ organizationId: org, userId: user.id });
  assert.equal(listed.members[0]!.user.image, image);
  const session = await auth.handler(new Request("http://localhost:3000/api/auth/get-session", { headers: { cookie } }));
  assert.equal((await session.clone().json()).user.image, image);
  assert.ok(!(await session.text()).includes("base64"));
  assert.ok(!session.headers.getSetCookie().join("").includes("base64"));
  const ctx = await auth.$context;
  for (const path of ["list-members", "get-full-organization"]) {
    const response = await auth.handler(new Request(`http://localhost:3000/api/auth/organization/${path}?organizationId=${org}`, { headers: { cookie } }));
    assert.equal(response.status, 200);
    const text = await response.text();
    assert.ok(text.includes(image));
    assert.ok(!text.includes("base64"));
  }
  assert.notEqual((ctx.options as BetterAuthOptions).session?.cookieCache?.enabled, true, "sessions do not cache user data in cookies");
  const genericUpdate = await auth.handler(new Request("http://localhost:3000/api/auth/update-user", {
    method: "POST", headers: { cookie, origin: "http://localhost:3000", "content-type": "application/json" },
    body: JSON.stringify({ image: "https://provider.test/injected.jpg" }),
  }));
  assert.equal(genericUpdate.status, 200);
  assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, stored);
  // Exercise real linking and returning OAuth callbacks without contacting a provider.
  const provider = ctx.socialProviders.find(value => value.id === "google")!;
  t.mock.method(provider, "validateAuthorizationCode", async () => ({ accessToken: "local-token" }));
  t.mock.method(provider, "getUserInfo", async () => ({ user: { id: "photo-provider", email: user.email, name: user.name, emailVerified: true, image: "https://provider.test/avatar.jpg" }, data: { sub: "photo-provider" } }));
  for (const action of ["link-social", "sign-in/social"]) {
    const started = await auth.handler(new Request(`http://localhost:3000/api/auth/${action}`, {
      method: "POST", headers: { cookie, origin: "http://localhost:3000", "content-type": "application/json" },
      body: JSON.stringify({ provider: "google", callbackURL: "/account" }),
    }));
    assert.equal(started.status, 200, await started.clone().text());
    const state = new URL((await started.json()).url).searchParams.get("state")!;
    const stateCookies = started.headers.getSetCookie().map(value => value.split(";")[0]).join("; ");
    const finished = await auth.handler(new Request(`http://localhost:3000/api/auth/callback/google?code=local-code&state=${encodeURIComponent(state)}`, { headers: { cookie: cookie + "; " + stateCookies } }));
    assert.equal(finished.status, 302);
    assert.equal(new URL(finished.headers.get("location")!, "http://localhost:3000").pathname, "/account");
    assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, stored);
    assert.ok(finished.headers.getSetCookie().join("").length < 4000, "cookies never carry image bytes");
  }
  // Ignore unrelated sign-in analytics while collecting the picture events below.
  while ((await events.next()).event !== "waka_signed_in") { /* consume callback events */ }
  // OAuth sign-in/profile refresh and account linking use this same internal adapter method.
  await ctx.internalAdapter.updateUser(user.id, { image: "https://provider.test/picture.jpg" });
  assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, stored);
  // Better Auth hands transaction callbacks another adapter. It must hide and protect pictures too.
  const inside = await runWithTransaction(ctx.adapter, async () => {
    const adapter = await getCurrentAdapter(ctx.adapter), where = [{ field: "id", value: user.id }];
    await adapter.update({ model: "user", where, update: { name: "Photo Member", image: "https://provider.test/inside.jpg" } });
    return adapter.findOne<{ image: string | null }>({ model: "user", where });
  });
  assert.equal(inside!.image, image);
  assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, stored);
  const changed = await PUT(request(await sharp(png).negate().png().toBuffer()));
  const replacement = (await changed.json()).image;
  assert.notEqual(replacement, image);
  assert.equal((await read(image)).status, 404);
  assert.equal((await read(replacement)).status, 200);
  await events.next();
  assert.equal((await DELETE(request())).status, 200);
  assert.equal((await read(replacement)).status, 404);
  assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, null);
  assert.equal(ownProperties(await events.next()).action, "remove");
  await ctx.internalAdapter.updateUser(user.id, { image: "https://provider.test/new.jpg" });
  assert.equal((await db.query.user.findFirst({ where: { id: user.id } }))!.image, null);
  await db.update(tables.user).set({ image: "https://provider.test/legacy.jpg" }).where(eq(tables.user.id, user.id));
  assert.equal((await auth.api.getSession({ headers: new Headers({ cookie }) }))!.user.image, null);
  assert.equal(memberPhotoUrl(user.id, "https://provider.test/legacy.jpg"), null);
  await PUT(request(png));
  await events.next();
  await deleteUserDatabaseRecords({ userId: user.id, email: user.email, keptMemberships: [], waUserIds: [] });
  assert.equal(await db.query.user.findFirst({ where: { id: user.id } }), undefined);
  assert.equal((await read(image)).status, 404);
});

test("all picker formats become a small static WebP", async () => {
  for (const format of ["png", "jpeg", "webp", "gif"] as const) {
    const bytes = await sharp({ create: { width: 73, height: 140, channels: 3, background: "#167b42" } }).toFormat(format).toBuffer();
    const image = await normalizeMemberPhoto(bytes);
    const metadata = await sharp(Buffer.from(image.split(",")[1]!, "base64")).metadata();
    assert.deepEqual([metadata.format, metadata.width, metadata.height], ["webp", 128, 128]);
  }
});
