import assert from "node:assert/strict";
import { createPublicKey, generateKeyPairSync, randomUUID } from "node:crypto";
import { after, afterEach, before, test, type TestContext } from "node:test";
import { db, tables } from "@waka/db";
import { eq, inArray } from "drizzle-orm";
import { jwtVerify, SignJWT } from "jose";

import { captureProductEvents } from "../analytics/capture-fixture";
import { deleteAccountForUser } from "../api/deletion";
import { appleSignInProvider, appleSignInSettings, validateAppleSignIn } from "./apple";
import { getAuth, resetAuthForTests } from "./auth";
import { offeredMethods } from "./native-sign-in";
import { socialProviders } from "./social-providers";
import { canClaimStarterCredits } from "./team-limit";

const base = "https://app.example.test";
const apple = "https://appleid.apple.com";
const saved = { ...process.env };
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
const pem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
const idTokenKey = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
const settings = { APPLE_CLIENT_ID: "test.waka.signin", APPLE_TEAM_ID: "TEAM000001", APPLE_KEY_ID: "KEY0000001", APPLE_PRIVATE_KEY: pem.replaceAll("\n", "\\n") };
const emails = new Set<string>();

function newEmail(domain = "example.test") {
  const email = `apple-${randomUUID()}@${domain}`;
  emails.add(email);
  return email;
}

async function addUser(email: string, emailVerified = true) {
  const id = randomUUID();
  await db.insert(tables.user).values({ id, name: "Existing", email, emailVerified });
  return id;
}

/** What Apple says about a person. `name` is in the form it posts, and only the first time. */
type Person = { sub: string; email?: string; email_verified?: boolean | string; is_private_email?: boolean | string };
const person = (email?: string, more: Partial<Person> = {}): Person => ({ sub: `001.${randomUUID()}`, email, email_verified: "true", ...more });

const checkSecret = (secret: string | null) => jwtVerify(secret ?? "", createPublicKey(privateKey), {
  issuer: settings.APPLE_TEAM_ID, audience: apple, subject: settings.APPLE_CLIENT_ID, algorithms: ["ES256"],
});
const cookiesOf = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]!).filter((pair) => !pair.endsWith("="));

/** Press Continue with Apple and come back. Apple posts a form from its own site, so the browser leaves the state cookie out of it. */
async function visitApple(t: TestContext, claims: Person | null, { name, browser = "", otherBrowser = false }: { name?: { firstName?: string; lastName?: string }; browser?: string; otherBrowser?: boolean } = {}) {
  const outer = globalThis.fetch;
  const mock = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (new URL(request.url).origin !== apple) return outer(input, init);
    assert.equal(request.url, `${apple}/auth/token`);
    const form = new URLSearchParams(await request.text());
    assert.deepEqual([form.get("code"), form.get("client_id"), form.get("redirect_uri")], ["code", settings.APPLE_CLIENT_ID, `${base}/api/auth/callback/apple`]);
    assert.equal((await checkSecret(form.get("client_secret"))).protectedHeader.kid, settings.APPLE_KEY_ID);
    return Response.json({
      access_token: "apple-access", refresh_token: "apple-refresh", token_type: "Bearer", expires_in: 3600,
      id_token: await new SignJWT(claims!).setProtectedHeader({ alg: "RS256", kid: "fake" }).setIssuer(apple).setAudience(settings.APPLE_CLIENT_ID)
        .setIssuedAt().setExpirationTime("5m").sign(idTokenKey),
    });
  });
  try {
    const auth = await getAuth();
    const started = await auth.handler(new Request(`${base}/api/auth/sign-in/social`, {
      method: "POST", headers: { "content-type": "application/json", origin: base, cookie: browser },
      body: JSON.stringify({ provider: "apple", callbackURL: "/login?done=1", errorCallbackURL: "/login?via=apple" }),
    }));
    assert.equal(started.status, 200, await started.clone().text());
    const authorize = new URL((await started.json()).url);
    assert.equal(authorize.origin + authorize.pathname, `${apple}/auth/authorize`);
    assert.deepEqual(["client_id", "response_mode", "scope", "redirect_uri"].map((key) => authorize.searchParams.get(key)),
      [settings.APPLE_CLIENT_ID, "form_post", "email name", `${base}/api/auth/callback/apple`]);
    for (const line of started.headers.getSetCookie()) assert.match(line, /SameSite=Lax/i);
    const state = authorize.searchParams.get("state")!;
    const posted = await auth.handler(new Request(`${base}/api/auth/callback/apple`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", origin: apple, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", ...(browser ? { cookie: "waka_locale=en" } : {}) },
      body: new URLSearchParams(claims ? { state, code: "code", ...(name && { user: JSON.stringify({ name, email: "someone-else@example.test" }) }) } : { state, error: "user_cancelled_authorize" }),
    }));
    assert.equal(posted.status, 302, await posted.clone().text());
    const back = new URL(posted.headers.get("location")!, base);
    assert.equal(back.origin + back.pathname, `${base}/api/auth/callback/apple`);
    const finished = await auth.handler(new Request(back, { headers: { cookie: otherBrowser ? "" : [browser, ...cookiesOf(started)].filter(Boolean).join("; ") } }));
    assert.equal(finished.status, 302);
    const location = new URL(finished.headers.get("location")!, base);
    const cookie = cookiesOf(finished).join("; ");
    const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
    if (session) emails.add(session.user.email);
    return { location, error: location.searchParams.get("error"), cookie, session, user: session?.user };
  } finally {
    mock.mock.restore();
  }
}

before(() => {
  Object.assign(process.env, settings, { BETTER_AUTH_URL: base, BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars", CHANNEL_SECRET_KEY: "apple-test-key", WAKA_MULTI_TEAM: "1" });
  delete process.env.DUB_API_KEY;
  resetAuthForTests();
});

afterEach(async () => {
  if (emails.size) await db.delete(tables.user).where(inArray(tables.user.email, [...emails]));
  emails.clear();
  resetAuthForTests();
});

after(async () => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  resetAuthForTests();
  await db.$client.end();
});

test("Apple is off without its settings, and half of them stop the start with their names", async (t) => {
  assert.deepEqual([appleSignInSettings({}), validateAppleSignIn({})], [null, undefined]);
  assert.doesNotThrow(() => validateAppleSignIn(settings));
  for (const name of Object.keys(settings)) {
    const half = { ...settings, [name]: " " };
    assert.equal(appleSignInSettings(half), null, name);
    assert.throws(() => validateAppleSignIn(half), new RegExp(`half configured: ${name} missing`));
  }
  const otherKey = generateKeyPairSync("ec", { namedCurve: "P-384" }).privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  for (const key of ["not a key", otherKey]) {
    assert.throws(() => validateAppleSignIn({ ...settings, APPLE_PRIVATE_KEY: key }), (error: Error) => /APPLE_PRIVATE_KEY is not/.test(error.message) && !error.message.includes(key));
  }

  assert.equal(offeredMethods(socialProviders()).includes("apple"), true);
  t.mock.property(process, "env", { ...process.env, APPLE_KEY_ID: "" });
  resetAuthForTests();
  assert.equal(offeredMethods(socialProviders()).includes("apple"), false);
  const refused = await (await getAuth()).handler(new Request(`${base}/api/auth/sign-in/social`, {
    method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ provider: "apple", callbackURL: "/login" }),
  }));
  assert.equal(refused.status, 404);
});

test("the client secret renews itself in a server that runs for a long time", async (t) => {
  const provider = appleSignInProvider(appleSignInSettings()!);
  const first = provider.clientSecret!;
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() + 400 * 24 * 60 * 60_000 });
  const later = provider.clientSecret!;
  assert.notEqual(later, first);
  await checkSecret(later);
  await assert.rejects(checkSecret(first), /exp/);
});

test("a first sign-in keeps the name Apple gives once, and later ones open the same account without it", async (t) => {
  const events = captureProductEvents(t);
  const ada = person(newEmail());
  const first = await visitApple(t, ada, { name: { firstName: "Ada", lastName: "Lovelace" } });
  assert.equal(first.location.href, `${base}/login?done=1`);
  assert.deepEqual([first.user?.name, first.user?.email, first.user?.emailVerified], ["Ada Lovelace", ada.email, true], "the address comes from the signed token, not from the form");
  const sent = [await events.next(), await events.next()];
  assert.equal(sent.find(({ event }) => event === "waka_signed_up")?.properties.method, "apple");

  const account = await db.query.account.findFirst({ where: { userId: first.user!.id } });
  assert.deepEqual([account?.providerId, account?.accountId, account?.refreshToken], ["apple", ada.sub, "apple-refresh"]);
  for (const claims of [ada, person(undefined, { sub: ada.sub, email_verified: undefined })]) {
    const again = await visitApple(t, claims);
    assert.deepEqual([again.user?.id, again.user?.name, again.user?.email], [first.user!.id, "Ada Lovelace", ada.email]);
  }
});

test("without a name the account takes one from the address, except from one that Apple made up", async (t) => {
  const plain = newEmail();
  assert.equal((await visitApple(t, person(plain))).user?.name, plain.split("@")[0]);
  for (const domain of ["private.icloud.com", "privaterelay.appleid.com"]) {
    assert.equal((await visitApple(t, person(newEmail(domain), { is_private_email: "true" }))).user?.name, "");
  }
});

test("an address that Apple does not name, for an account nobody knows, opens nothing", async (t) => {
  const unknown = person();
  const { error, session } = await visitApple(t, unknown);
  assert.deepEqual([error, session], ["email_not_found", null]);
  assert.equal(await db.$count(tables.account, eq(tables.account.accountId, unknown.sub)), 0);
});

test("cancelling returns to the login page, where another try works", async (t) => {
  const cancelled = await visitApple(t, null);
  assert.deepEqual([cancelled.location.pathname, cancelled.location.searchParams.get("via"), cancelled.error, cancelled.session], ["/login", "apple", "user_cancelled_authorize", null]);
  assert.ok((await visitApple(t, person(newEmail()))).session);
});

test("a browser with cookies here accepts Apple's form post, and another site's is refused", async (t) => {
  const first = await visitApple(t, person(newEmail()));
  assert.ok((await visitApple(t, person(newEmail()), { browser: first.cookie })).session);
  const evil = await (await getAuth()).handler(new Request(`${base}/api/auth/callback/apple`, {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example", cookie: "waka_locale=en" }, body: "code=code&state=state",
  }));
  assert.equal(evil.status, 403);
  const elsewhere = await visitApple(t, person(newEmail()), { otherBrowser: true });
  assert.equal(elsewhere.session, null, "the answer counts only in the browser that asked");
});

test("the same verified address is the same account, and an unproven one is not handed over", async (t) => {
  const email = newEmail();
  const userId = await addUser(email);
  const signedIn = await visitApple(t, person(email), { name: { firstName: "Other" } });
  assert.deepEqual([signedIn.user?.id, signedIn.user?.name], [userId, "Existing"]);

  const unproven = newEmail();
  const victim = await addUser(unproven, false);
  assert.equal((await visitApple(t, person(unproven))).error, "account_not_linked");
  assert.equal((await visitApple(t, person(email, { email_verified: "false" }))).error, "account_not_linked");
  assert.equal(await db.$count(tables.account, eq(tables.account.userId, victim)), 0);
});

test("a hidden address is an account of its own and brings no starter credits", async (t) => {
  t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1" });
  const own = await visitApple(t, person(newEmail()));
  assert.equal(await canClaimStarterCredits(own.user!.id), true);
  for (const domain of ["private.icloud.com", "privaterelay.appleid.com"]) {
    const hidden = await visitApple(t, person(newEmail(domain)));
    assert.notEqual(hidden.user!.id, own.user!.id);
    assert.equal(await canClaimStarterCredits(hidden.user!.id), false);
  }
});

test("deleting the account takes back the permission at Apple, and goes through when Apple does not answer", async (t) => {
  t.mock.method(console, "error", () => {});
  for (const status of [200, 503]) {
    const { user, session } = await visitApple(t, person(newEmail()));
    const revoked: URLSearchParams[] = [];
    const mock = t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      assert.equal(request.url, `${apple}/auth/revoke`);
      revoked.push(new URLSearchParams(await request.text()));
      return new Response(null, { status });
    });
    const result = await deleteAccountForUser({
      session: { userId: user!.id, sessionCreatedAt: new Date(session!.session.createdAt) }, acknowledgeOrgsToDelete: [], confirmText: "DELETE",
    });
    mock.mock.restore();
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.equal(await db.$count(tables.user, eq(tables.user.id, user!.id)), 0);
    assert.deepEqual(revoked.map((form) => [form.get("token"), form.get("token_type_hint"), form.get("client_id")]), [["apple-refresh", "refresh_token", settings.APPLE_CLIENT_ID]]);
    await checkSecret(revoked[0]!.get("client_secret"));
  }
});
