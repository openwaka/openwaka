import { db, deleteUserDatabaseRecords, requireRow, starterClaimHashes, starterSubjectHashes, tables } from "@waka/db";
import type { MemberContext } from "@waka/protocol/api";
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { after, describe, it, mock } from "node:test";
import { POST as joinLink } from "@/app/api/join/[token]/route";
import { GET as billing } from "@/app/api/orgs/[orgId]/billing/route";
import { DELETE as deleteTeam } from "@/app/api/orgs/[orgId]/route";
import { previewStarterRewards } from "../api/starter-rewards";
import { canCreateTeam } from "./team-limit";
import { GET as meContext } from "@/app/api/me/context/route";
import { POST as pushDevice } from "@/app/api/me/push-device/route";

import { captureProductEvents } from "../analytics/capture-fixture";
import { paymentAttribution } from "../analytics/attribution";
import { CLICK_COOKIES, consentedClick } from "../analytics/ad-click";
import { createDubClient } from "../analytics/dub";
import { validDubClick } from "../analytics/dub-click";
import { continueAfterSignIn } from "./after-sign-in";
import { emailSenderFromEnv } from "../email";
import { setSignInCodeEmailLimiterForTests, signInCodeEmailKey } from "./sign-in-code-limit";
import { getAuth, resetAuthForTests } from "./auth";
import { mintSignInCode } from "./sign-in-code";
import { browserTimeZone } from "../time-zone";

process.env.BETTER_AUTH_SECRET ||= "local-test-secret-at-least-32-chars";
process.env.BETTER_AUTH_URL ||= "http://localhost:3000";
// Tests create many teams. "one team per deployment" below checks the default (lib/auth/team-limit.ts).
process.env.WAKA_MULTI_TEAM = "1";
process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
resetAuthForTests();
const BASE = process.env.BETTER_AUTH_URL;

const emails: string[] = [];
const organizationIds: string[] = [];

function cookieHeader(response: Response): string {
  const cookies = response.headers.getSetCookie?.() ?? [];
  const joined = cookies.map((value) => value.split(";")[0]).filter(Boolean).join("; ");
  if (!joined) throw new Error("Expected a session cookie");
  return joined;
}

// Nobody can register a .test domain, so these accounts do not share one organization's starter offer.
function newEmail(label: string, domain = "example.test"): string {
  const email = `waka.${label}.${randomUUID()}@${domain}`;
  emails.push(email);
  return email;
}

/** Use the HTTP entry point so the request goes through hooks and disabledPaths as it would in the browser. */
async function post(path: string, body: unknown, extra: Record<string, string> = {}): Promise<Response> {
  return (await getAuth()).handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: BASE,
        ...extra,
      },
      body: JSON.stringify(body),
    }),
  );
}

async function finishSignIn(cookie: string, next: string | null) {
  const auth = await getAuth();
  // Carry the browser's session cookie to the real routes without starting Next.js.
  const fetch = mock.method(globalThis, "fetch", async (input: string, init?: RequestInit) => {
    const headers = new Headers(init?.headers);
    headers.set("cookie", cookie);
    headers.set("origin", BASE);
    const request = new Request(new URL(input, BASE), { ...init, headers });
    return new URL(request.url).pathname === "/api/me/context" ? meContext(request) : auth.handler(request);
  });
  try {
    return await continueAfterSignIn({ next });
  } finally {
    fetch.mock.restore();
  }
}

function memberships(email: string) {
  return db.query.member.findMany({ where: { user: { email } }, columns: { organizationId: true, role: true } });
}

async function createInvitingTeam() {
  const id = randomUUID();
  const inviter = await db.insert(tables.user).values({ id: randomUUID(), email: newEmail("inviter"), name: "Inviter" }).returning().then(([row]) => requireRow(row));
  const team = await db.insert(tables.organization).values({
      id, name: "Inviting Team", slug: id, inviteToken: randomUUID(),
    }).returning().then(([row]) => requireRow(row));
  await db.insert(tables.member).values({ id: randomUUID(), userId: inviter.id, organizationId: id, role: "admin" });
  organizationIds.push(id);
  return { ...team, inviterId: inviter.id };
}

/** Capture console.info output during the callback. Outside production, with no Resend configuration, it includes the code. */
async function captureLogs(run: () => Promise<void>): Promise<string[]> {
  const lines: string[] = [];
  const original = console.info;
  console.info = (...args: unknown[]) => void lines.push(args.map(String).join(" "));
  try {
    await run();
  } finally {
    console.info = original;
  }
  return lines;
}

after(async () => {
  if (organizationIds.length > 0) {
    await db.delete(tables.invitation).where(inArray(tables.invitation.organizationId, organizationIds));
    await db.delete(tables.member).where(inArray(tables.member.organizationId, organizationIds));
    await db.delete(tables.organization).where(inArray(tables.organization.id, organizationIds));
  }
  await db.delete(tables.verification).where(inArray(tables.verification.identifier, emails.map((email) => `sign-in-otp-${email}`)));
  await db.delete(tables.user).where(inArray(tables.user.email, emails));
  await db.$client.end();
});

describe("email code sign-in", () => {
  it("serves no WhatsApp web sign-in endpoints when the channel is configured", async (t) => {
    t.mock.property(process, "env", {
      ...process.env,
      WHATSAPP_PHONE_NUMBER_ID: "test-id",
      WHATSAPP_DISPLAY_NUMBER: "15550001111",
      WHATSAPP_ACCESS_TOKEN: "test-token",
      WHATSAPP_APP_SECRET: "test-secret",
      WHATSAPP_VERIFY_TOKEN: "test-verify",
    });
    for (const endpoint of ["start", "status", "claim"]) {
      const response = await post(`/whatsapp-login/${endpoint}`, { locale: "en", token: "test-token" });
      assert.equal(response.status, 404, endpoint);
      assert.equal(response.headers.getSetCookie().length, 0);
    }
  });

  it("lets an existing placeholder session verify an email on the same account", async () => {
    const email = newEmail("existing-session");
    const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    const cookie = cookieHeader(signedIn);
    const { user } = await signedIn.json();
    const placeholder = `wa-${randomUUID()}@whatsapp.invalid`;
    emails.push(placeholder);
    await db.update(tables.user).set({ email: placeholder, emailVerified: false }).where(eq(tables.user.id, user.id));

    const newAddress = newEmail("verified");
    const sent = await captureEmails(async () => {
      const response = await post("/email-otp/request-email-change", { newEmail: newAddress }, { cookie });
      assert.equal(response.status, 200);
    });
    assert.deepEqual(sent.map(message => message.to), [[newAddress]]);
    const otp = /^(\d{6}) /.exec(sent[0]!.subject)?.[1];
    assert.ok(otp);
    await captureEmails(async () => {
      const changed = await post("/email-otp/change-email", { newEmail: newAddress, otp }, { cookie });
      assert.equal(changed.status, 200, await changed.text());
    });
    const updated = await db.query.user.findFirst({ where: { email: newAddress } }).then(requireRow);
    assert.equal(updated.id, user.id);
    assert.equal(updated.emailVerified, true);
  });

  it("tells the Waka app which ways to sign in the login page offers and what the person agrees to, without a session", async (t) => {
    const legal = { terms: "https://example.com/terms", privacy: null };
    const env: NodeJS.ProcessEnv = {
      ...process.env, SLACK_CLIENT_ID: "", GOOGLE_CLIENT_ID: "", AISA_OAUTH_CLIENT_ID: "", TEAMS_SIGN_IN: "", WAKA_TERMS_URL: legal.terms, WAKA_PRIVACY_URL: "",
    };
    t.mock.property(process, "env", env);
    const methods = async () => {
      const response = await (await getAuth()).handler(new Request(`${BASE}/api/auth/native-app/methods`));
      assert.equal(response.status, 200, await response.clone().text());
      return response.json();
    };
    assert.deepEqual(await methods(), { methods: ["email"], legal });
    Object.assign(env, { SLACK_CLIENT_ID: "client", SLACK_CLIENT_SECRET: "" });
    assert.deepEqual(await methods(), { methods: ["email"], legal }, "half a configuration shows no button on the login page either");
    Object.assign(env, { SLACK_CLIENT_SECRET: "secret" });
    assert.deepEqual(await methods(), { methods: ["slack", "email"], legal });
    // The login page starts what the address names. What this list leaves out has nowhere to send the browser.
    resetAuthForTests();
    t.after(resetAuthForTests);
    for (const [provider, status] of [["slack", 200], ["google", 404], ["microsoft", 404], ["aisa", 404]] as const) {
      const started = await post("/sign-in/social", { provider, callbackURL: "/login", errorCallbackURL: "/login" });
      assert.equal(started.status, status, `${provider}: ${await started.clone().text()}`);
      assert.equal("url" in await started.json(), status === 200, provider);
    }
    Object.assign(env, { AISA_OAUTH_CLIENT_ID: "client", AISA_OAUTH_CLIENT_SECRET: "secret" });
    assert.deepEqual(await methods(), { methods: ["slack", "aisa", "email"], legal });
    Object.assign(env, {
      GOOGLE_CLIENT_ID: "client", GOOGLE_CLIENT_SECRET: "secret",
      TEAMS_SIGN_IN: "1", TEAMS_APP_ID: randomUUID(), TEAMS_APP_PASSWORD: "secret", TEAMS_TENANT_ID: "", TEAMS_ALLOWED_TENANTS: "",
      BETTER_AUTH_URL: "https://app.example.test",
    });
    assert.deepEqual(await methods(), { methods: ["slack", "google", "microsoft", "aisa", "email"], legal });
  });

  /** A browser that is signed in, and an app that asks it for a session. */
  async function nativeSignIn(name: string) {
    const email = newEmail(name);
    const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    assert.equal(signedIn.headers.get("set-auth-token"), null, "page scripts must not see the browser's token");
    const cookie = cookieHeader(signedIn);
    const verifier = randomBytes(32).toString("base64url");
    const issue = async () => {
      const response = await post("/native-app/code", { challenge: createHash("sha256").update(verifier).digest("base64url") }, { cookie });
      assert.equal(response.status, 200, await response.clone().text());
      return await response.json() as { code: string; digits: string };
    };
    return { email, cookie, issue, redeem: (code: string, using = verifier) => post("/native-app/session", { code, verifier: using }) };
  }

  it("gives the Waka app a session of its own, only for the code and verifier it asked with", async () => {
    const { email, cookie, issue, redeem } = await nativeSignIn("native-app");
    const team = await createInvitingTeam();
    const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    await db.insert(tables.member).values({ id: randomUUID(), userId: user.id, organizationId: team.id, role: "member" });
    const signedInAt = new Date(Date.now() - 60 * 60 * 1000);
    await db.update(tables.session).set({ createdAt: signedInAt }).where(eq(tables.session.userId, user.id));
    const context = (token: string) => meContext(new Request(`${BASE}/api/me/context`, { headers: { authorization: `Bearer ${token}` } }));

    const anonymous = await post("/native-app/code", { challenge: randomBytes(32).toString("base64url") });
    assert.equal(anonymous.status, 401);

    const { code, digits } = await issue();
    const other = randomBytes(32).toString("base64url");
    assert.equal((await redeem(code, other)).status, 400, "another app may see the link");
    assert.equal((await redeem(digits, other)).status, 400, "and someone may read the page");
    const redeemed = await redeem(code);
    assert.equal(redeemed.status, 200, await redeemed.clone().text());
    const token = redeemed.headers.get("set-auth-token");
    assert.ok(token);
    assert.equal((await redeem(code)).status, 400, "a code works once");
    assert.equal((await redeem(digits)).status, 400, "and takes the digits with it");
    const me = await context(token);
    assert.equal(me.status, 200);
    assert.equal((await me.json() as { orgId: string }).orgId, team.id);

    const sessions = await db.query.session.findMany({ where: { userId: user.id } });
    assert.equal(sessions.length, 2);
    // Opening the app must not count as a recent sign-in, which unlocks account changes.
    assert.ok(sessions.every((session) => session.createdAt.getTime() === signedInAt.getTime()));
    for (const session of sessions) assert.equal((await context(session.token)).status, 401, "a token as the database stores it is refused");

    const late = await issue();
    assert.equal((await post("/sign-out", {}, { cookie })).status, 200);
    assert.equal((await redeem(late.code)).status, 400, "signing out in the browser cancels an unredeemed code");
    assert.equal((await context(token)).status, 200, "and leaves the app signed in");
  });

  it("takes the six digits that the page shows, and ends the request after five wrong codes", async () => {
    const { issue, redeem } = await nativeSignIn("native-digits");
    const wrong = (digits: string) => String((Number(digits) + 1) % 1_000_000).padStart(6, "0");

    const { digits } = await issue();
    assert.match(digits, /^\d{6}$/);
    for (let guess = 1; guess < 5; guess++) assert.equal((await redeem(wrong(digits))).status, 400);
    const redeemed = await redeem(digits);
    assert.equal(redeemed.status, 200, await redeemed.clone().text());
    assert.ok(redeemed.headers.get("set-auth-token"));

    const guessed = await issue();
    for (let guess = 1; guess <= 5; guess++) assert.equal((await redeem(wrong(guessed.digits))).status, 400);
    assert.equal((await redeem(guessed.digits)).status, 400);
    assert.equal((await redeem(guessed.code)).status, 400, "the link goes with it");

    const first = await issue();
    const second = await issue();
    assert.equal((await redeem(first.code)).status, 400, "a page that asks again replaces what it showed");
    assert.equal((await redeem(second.digits)).status, 200);
  });

  it("opens the Waka app only to someone in a team that has it", async (t) => {
    t.after(() => { process.env.WAKA_FLAG_NATIVE_CLIENT = "1"; });
    const { email, cookie } = await nativeSignIn("native-flag");
    const ask = async (flag: string) => {
      process.env.WAKA_FLAG_NATIVE_CLIENT = flag;
      const response = await post("/native-app/code", { challenge: randomBytes(32).toString("base64url") }, { cookie });
      const { code } = await response.json() as { code: string };
      return response.status === 200 ? 200 : [response.status, code];
    };
    const [first, second] = [await createInvitingTeam(), await createInvitingTeam()];
    const closed = [403, "NATIVE_APP_NOT_OPEN"];
    assert.deepEqual(await ask(""), closed);
    assert.deepEqual(await ask(second.id), closed, "this person has no team");
    const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    await db.insert(tables.member).values([first, second].map(({ id }) => ({ id: randomUUID(), userId: user.id, organizationId: id, role: "member" })));
    assert.deepEqual(await ask(""), closed);
    assert.equal(await ask(second.id), 200, "one of their teams is enough");
  });

  it("keeps a phone with the one sign-in that is on it, until that ends", async (t) => {
    const [first, team] = [await createInvitingTeam(), await createInvitingTeam()];
    const signIn = async (name: string, teams: string[]) => {
      const { email, issue, redeem } = await nativeSignIn(name);
      const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
      for (const organizationId of teams) await db.insert(tables.member).values({ id: randomUUID(), userId: user.id, organizationId, role: "member" });
      return { userId: user.id, app: (await redeem((await issue()).code)).headers.get("set-auth-token")! };
    };
    const [ana, ben, nobody] = [await signIn("push-ana", [first.id, team.id]), await signIn("push-ben", [team.id]), await signIn("push-nobody", [])];
    const register = async (app: string | null, body: unknown) => (await pushDevice(new Request(`${BASE}/api/me/push-device`, {
      method: "POST", headers: { "content-type": "application/json", ...(app && { authorization: `Bearer ${app}` }) }, body: JSON.stringify(body),
    }))).status;
    const [phone, renewed] = [randomBytes(32).toString("hex"), randomBytes(80).toString("hex")];
    const kept = async () => (await db.select({ token: tables.pushDevice.token, userId: tables.session.userId, team: tables.session.activeOrganizationId })
      .from(tables.pushDevice).innerJoin(tables.session, eq(tables.session.id, tables.pushDevice.sessionId))
      .where(inArray(tables.session.userId, [ana.userId, ben.userId, nobody.userId]))).sort((a, b) => a.token.length - b.token.length);
    const ios = (token: unknown) => ({ platform: "ios", token });

    // iOS asks a person only once, so the app has it ask only where something can come.
    const comes = async () => ((await (await meContext(new Request(`${BASE}/api/me/context?user`, { headers: { authorization: `Bearer ${ana.app}` } }))).json()) as MemberContext).push;
    assert.equal(await comes(), undefined);
    t.mock.property(process, "env", { ...process.env, APNS_KEY_ID: "KEY1234567", APNS_TEAM_ID: "TEAM123456", APNS_PRIVATE_KEY: "key" });
    assert.equal(await comes(), true);
    for (const body of [ios("abc"), ios(phone.toUpperCase()), ios(`${phone}/../${phone}`), ios(phone + "\n"), ios(null), { platform: "android", token: phone }, { ...ios(phone), userId: ben.userId }, null]) {
      assert.equal(await register(ana.app, body), 400, JSON.stringify(body));
    }
    assert.deepEqual([await register(null, ios(phone)), await register(ana.app.split(".")[0]!, ios(phone)), await register(nobody.app, ios(phone))], [401, 401, 403]);
    assert.deepEqual(await kept(), []);

    assert.equal(await register(ana.app, ios(phone)), 204);
    assert.deepEqual(await kept(), [{ token: phone, userId: ana.userId, team: first.id }], "the app shows her first team, so the phone gets its news");
    assert.equal((await post("/organization/set-active", { organizationId: team.id }, { authorization: `Bearer ${ana.app}` })).status, 200);
    assert.deepEqual([await register(ana.app, ios(phone)), await kept()], [204, [{ token: phone, userId: ana.userId, team: team.id }]]);
    assert.deepEqual([await register(ana.app, ios(renewed)), await kept()], [204, [{ token: renewed, userId: ana.userId, team: team.id }]], "a new token takes the old one's place");

    assert.deepEqual([await register(ben.app, ios(renewed)), await kept()], [204, [{ token: renewed, userId: ben.userId, team: team.id }]], "the phone is his once he signs in on it");
    assert.equal(await register(ana.app, ios(phone)), 204);
    assert.deepEqual((await kept()).map(({ userId }) => userId), [ana.userId, ben.userId]);
    assert.equal((await post("/sign-out", {}, { authorization: `Bearer ${ben.app}` })).status, 200);
    assert.deepEqual((await kept()).map(({ userId }) => userId), [ana.userId]);

    process.env.WAKA_FLAG_NATIVE_CLIENT = "";
    try {
      assert.equal(await register(ana.app, ios(phone)), 404, "the app is not open to this team");
    } finally {
      process.env.WAKA_FLAG_NATIVE_CLIENT = "1";
    }
  });

  it("asks self-registered users to name a team, and gives each a separate Default team on a deep link", async () => {
    const passwordEmail = newEmail("self-password");
    const codeEmail = newEmail("self-otp");
    const teamIds: string[] = [];

    for (const email of [passwordEmail, codeEmail]) {
      const registered = email === passwordEmail
        ? await post("/sign-up/email", { name: "New User", email, password: "test-password-long-enough" })
        : await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
      assert.equal(registered.status, 200, await registered.clone().text());

      const cookie = cookieHeader(registered);
      // A plain sign-in opens team creation, which asks for the team's name, and creates nothing yet.
      assert.deepEqual(await finishSignIn(cookie, null), { ok: true, path: "/onboarding/org" });
      const before = await meContext(new Request(`${BASE}/api/me/context`, { headers: { cookie } }));
      assert.deepEqual((await before.json()).organizations, []);
      // A deep link still opens at once, in a Default team.
      assert.deepEqual(await finishSignIn(cookie, "/channels"), { ok: true, path: "/channels" });
      const context = await meContext(new Request(`${BASE}/api/me/context`, { headers: { cookie } }));
      assert.equal(context.status, 200);
      const { orgId, organizations } = await context.json();
      assert.equal(typeof orgId, "string");
      organizationIds.push(orgId);
      teamIds.push(orgId);
      assert.deepEqual(organizations, [{ id: orgId, name: "Default", role: "admin", logo: null, timeZone: browserTimeZone() }]);
      const session = await (await getAuth()).api.getSession({ headers: new Headers({ cookie }) });
      assert.equal(session?.session.activeOrganizationId, orgId);
    }

    const [first, second] = teamIds;
    assert.notEqual(first, second);
    assert.deepEqual(await memberships(passwordEmail), [{ organizationId: first, role: "admin" }]);
    assert.deepEqual(await memberships(codeEmail), [{ organizationId: second, role: "admin" }]);
  });

  it("sends a code, registers an account, and signs it in again", async () => {
    const email = newEmail("otp");
    let sent: Response | undefined;
    const lines = await captureLogs(async () => {
      sent = await post("/email-otp/send-verification-otp", { email, type: "sign-in" });
    });
    assert.equal(sent?.status, 200);
    // Without Resend outside production, the sign-in code appears only in server logs.
    const code = lines.map((line) => /^\[dev\] sign-in code for (\S+): (\d{6})$/.exec(line)).find(Boolean);
    assert.equal(code?.[1], email);
    const otp = code?.[2] ?? "";

    // The database stores only the hash, so a database read cannot recover the code.
    const stored = await db.query.verification.findFirst({ where: { identifier: `sign-in-otp-${email}` } }).then(requireRow);
    assert.ok(!stored.value.startsWith(`${otp}:`));

    const signedIn = await post("/sign-in/email-otp", { email, otp, timeZone: "Asia/Tokyo" });
    assert.equal(signedIn.status, 200);
    assert.ok(cookieHeader(signedIn));
    const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    assert.equal(user.emailVerified, true);
    // Default the name to the part before @ in the email address.
    assert.equal(user.name, email.split("@")[0]);
    assert.equal(user.timeZone, "Asia/Tokyo");
    assert.equal(await db.$count(tables.account, and(eq(tables.account.userId, user.id), isNotNull(tables.account.password))), 0);

    // The code expires after use.
    const reused = await post("/sign-in/email-otp", { email, otp });
    assert.equal(reused.status, 400);

    const again = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    assert.equal(again.status, 200);
    assert.equal(await db.$count(tables.user, eq(tables.user.email, email)), 1);
  });

  it("rejects wrong codes and burns the code after three wrong tries", async () => {
    const email = newEmail("wrong");
    const otp = await mintSignInCode(email);
    const wrong = otp === "000000" ? "111111" : "000000";
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      const rejected = await post("/sign-in/email-otp", { email, otp: wrong });
      assert.equal(rejected.status, 400);
      assert.equal(((await rejected.json()) as { code?: string }).code, "INVALID_OTP", `attempt ${attempt}`);
    }
    const burned = await post("/sign-in/email-otp", { email, otp });
    assert.equal(burned.status, 403);
    assert.equal(((await burned.json()) as { code?: string }).code, "TOO_MANY_ATTEMPTS");
    assert.equal(await db.$count(tables.user, eq(tables.user.email, email)), 0);
  });

  it("keeps password recovery and unused OTP routes disabled", async () => {
    const email = newEmail("password");
    for (const path of [
      "/request-password-reset",
      "/reset-password",
      "/change-password",
      "/verify-password",
      "/email-otp/request-password-reset",
      "/email-otp/reset-password", "/forget-password/email-otp"]) {
      const response = await post(path, { email, otp: "000000", password: "local-pass-1" });
      assert.equal(response.status, 404, path);
    }
    // Send only sign-in codes. Other code types generate no email.
    const lines = await captureLogs(async () => {
      const other = await post("/email-otp/send-verification-otp", { email, type: "forget-password" });
      assert.notEqual(other.status, 200);
    });
    assert.ok(lines.every((line) => !line.includes(email)));
    assert.equal(await db.$count(tables.user, eq(tables.user.email, email)), 0);
  });

  it("registers and signs in with a password when Resend is unset", async () => {
    const email = newEmail("password");
    const password = "test-password-long-enough";
    const registered = await post("/sign-up/email", { email, password, name: "Password User" });
    assert.equal(registered.status, 200);
    assert.ok(cookieHeader(registered));
    const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    assert.equal(user.emailVerified, false);
    const account = await db.query.account.findFirst({ where: { userId: user.id } }).then(requireRow);
    assert.notEqual(account.password, password);
    assert.ok(account.password);
    assert.equal((await post("/sign-in/email", { email, password: "incorrect" })).status, 401);
    assert.equal((await post("/sign-in/email", { email, password })).status, 200);
  });

  it("registers new Google, Slack and AIsa accounts through the regular sign-in callback", async (t) => {
    const issuer = "https://identity.example.test";
    const providerEnv = {
      DUB_API_KEY: "dub_test_oauth",
      WAKA_GOOGLE_ADS_ATTRIBUTION: "1",
      NEXT_PUBLIC_META_PIXEL_ID: "123456789012345",
      RESEND_API_KEY: "re_oauth",
      RESEND_EMAIL_DOMAIN: "example.test",
      GOOGLE_CLIENT_ID: "test-google",
      GOOGLE_CLIENT_SECRET: "test-google-secret",
      SLACK_CLIENT_ID: "test-slack",
      SLACK_CLIENT_SECRET: "test-slack-secret",
      AISA_OAUTH_CLIENT_ID: "test-aisa",
      AISA_OAUTH_CLIENT_SECRET: "test-aisa-secret",
      AISA_OAUTH_ISSUER: issuer,
    };
    const saved = Object.keys(providerEnv).map((key) => [key, process.env[key]] as const);
    Object.assign(process.env, providerEnv);
    resetAuthForTests();
    t.after(() => {
      for (const [key, value] of saved) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      resetAuthForTests();
    });
    const deferred: { clickId: string; customerExternalId: string; mode: string }[] = [];
    const welcomed: string[] = [];
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      if (req.url === "https://api.resend.com/emails") {
        welcomed.push(...(await req.json()).to);
        return Response.json({});
      }
      if (req.url === "https://api.dub.co/track/lead") {
        const { clickId, customerExternalId, mode } = await req.json();
        deferred.push({ clickId, customerExternalId, mode });
        return Response.json({ click: { id: clickId }, link: null, customer: { externalId: customerExternalId, name: null, email: null, avatar: null } });
      }
      assert.equal(req.url, `${issuer}/.well-known/openid-configuration`);
      return Response.json({
        issuer, authorization_endpoint: `${issuer}/authorize`, token_endpoint: `${issuer}/token`,
      });
    });

    const product = captureProductEvents(t);
    const auth = await getAuth();
    const { socialProviders } = await auth.$context;
    for (const [provider, destination] of [
      ["google", "/login?done=1"], ["slack", "/login?done=1"], ["aisa", "/login?done=1"], ["google", "/join/private"], ["slack", "/join/private"],
    ]) {
      const email = newEmail(provider);
      const social = socialProviders.find(({ id }) => id === provider);
      assert.ok(social);
      t.mock.method(social, "validateAuthorizationCode", async () => ({ accessToken: "test-token" }));
      t.mock.method(social, "getUserInfo", async () => ({
        user: { email, name: "OAuth User", emailVerified: true },
        data: { sub: email, id: email, "https://slack.com/user_id": email },
      }));
      const started = await post("/sign-in/social", { provider, callbackURL: destination, errorCallbackURL: "/login" });
      assert.equal(started.status, 200, await started.clone().text());
      const redirect = new URL((await started.json()).url);
      const params = new URLSearchParams({ code: "test-code", state: redirect.searchParams.get("state")! });
      const click = consentedClick({ key: "gclid", id: `test-${provider}` }, Date.now() - 1000);
      const finished = await auth.handler(new Request(`${BASE}/api/auth/callback/${provider}?${params}`, {
        headers: { cookie: `${cookieHeader(started)}; dub_id=click-${provider}; ${CLICK_COOKIES.google}=${click}` },
      }));
      assert.equal(finished.status, 302);
      const callback = new URL(finished.headers.get("location")!, BASE);
      assert.equal(callback.pathname + callback.search, destination, provider);
      const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
      assert.equal(user.emailVerified, true);
      assert.deepEqual(await memberships(email), []);
      assert.deepEqual(deferred.at(-1), { clickId: `click-${provider}`, customerExternalId: user.id, mode: "deferred" });
      const cookies = finished.headers.getSetCookie();
      assert.ok(cookies.some((line) => /^dub_id=;/.test(line) && /Path=\//.test(line)), provider);
      assert.ok(cookies.some((line) => line.startsWith("waka_dub_signup=1;")), provider);
      assert.ok(cookies.some(line => line.startsWith(`${CLICK_COOKIES.google}=;`) && line.includes("Path=/api/auth")));
      const conversions = [await product.next(), await product.next()];
      const signup = conversions.find(e => e.event === "waka_signed_up")!;
      assert.equal(signup.properties.method, provider);
      // Slack accounts get no welcome email, ad attribution or analytics profile. The other providers keep all of them.
      const publicSignup = !destination.startsWith("/join");
      const fromSlack = provider === "slack";
      assert.equal(signup.properties.gclid, publicSignup && !fromSlack ? `test-${provider}` : undefined);
      assert.deepEqual(signup.properties.$set, fromSlack ? undefined : { email });
      assert.deepEqual(welcomed.splice(0), fromSlack ? [] : [email]);
      if (fromSlack) assert.ok(!JSON.stringify(conversions).includes(email));
      assert.equal(cookies.some(line => line.startsWith("waka_meta_reg=1;")), !fromSlack);
      assert.equal(signup.distinct_id, user.id);
      assert.equal(signup.properties.event_id, signup.uuid);
      assert.equal(new Date(signup.timestamp!).getTime(), user.createdAt.getTime());
      assert.equal((await paymentAttribution(user.id, new Date()))?.gclid, signup.properties.gclid);
      await product.none();
    }
  });

  it("attributes only new, consenting accounts and never changes their click on a later login", async (t) => {
    t.mock.property(process, "env", { ...process.env, WAKA_GOOGLE_ADS_ATTRIBUTION: "1" });
    const product = captureProductEvents(t);
    const clicked = Date.now() - 5_000;
    const cookie = `${CLICK_COOKIES.google}=${consentedClick({ key: "gbraid", id: "qa-opt-in" }, clicked)}`;
    const email = newEmail("ads");
    const signIn = async (email: string, headers: Record<string, string>) => {
      const response = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }, headers);
      assert.equal(response.status, 200, await response.clone().text());
      return response;
    };
    const response = await signIn(email, { cookie });
    const { user } = await response.json();
    const signup = [await product.next(), await product.next()].find(e => e.event === "waka_signed_up")!;
    assert.equal(signup.properties.method, "email_otp");
    assert.equal(signup.properties.gbraid, "qa-opt-in");
    assert.equal(signup.properties.click_time, new Date(clicked).toISOString());
    const returning = await signIn(email, { cookie: cookie.replace("qa-opt-in", "new-click") });
    assert.ok(returning.headers.getSetCookie().some(line => line.startsWith(`${CLICK_COOKIES.google}=;`)));
    assert.equal((await product.next()).event, "waka_signed_in");
    assert.equal((await paymentAttribution(user.id, new Date()))?.gbraid, "qa-opt-in");
    await product.none();

    for (const headers of [{}, { cookie, "sec-gpc": "1" }, { cookie, referer: `${BASE}/join/private` }] as Record<string, string>[]) {
      await signIn(newEmail("organic"), headers);
      const event = [await product.next(), await product.next()].find(e => e.event === "waka_signed_up")!;
      assert.ok(event.properties.event_id);
      assert.equal(event.properties.gbraid, undefined);
      assert.equal(event.properties.click_time, undefined);
    }
    const password = await post("/sign-up/email", { name: "Test", email: newEmail("ads-pass"), password: "test-password-long-enough" }, { cookie });
    assert.equal(password.status, 200);
    const created = [await product.next(), await product.next()].find(e => e.event === "waka_signed_up")!;
    assert.equal(created.properties.method, "password");
    assert.equal(created.properties.gbraid, "qa-opt-in");
    await product.none();
  });

  it("keeps only the most recent consented landing and shares the Meta registration ID with Pixel", async (t) => {
    t.mock.property(process, "env", {
      ...process.env, WAKA_GOOGLE_ADS_ATTRIBUTION: "1", WAKA_META_ADS_ATTRIBUTION: "1", NEXT_PUBLIC_META_PIXEL_ID: "123456789012345",
    });
    const product = captureProductEvents(t);
    const time = Date.now() - 10_000;
    const meta = `${CLICK_COOKIES.meta}=${time}.fbclid.Meta_AbC`;
    const both = (offset: number) => `${meta}; ${CLICK_COOKIES.google}=${time + offset}.gclid.Google-456`;
    for (const [cookie, headers, expected] of [
      [both(-1000), {}, "meta"], [both(0), {}, "google"], [both(1000), {}, "google"], [meta, {}, "meta"],
      [meta, { dnt: "1" }, null], [meta, { "sec-gpc": "1" }, null], [meta, { referer: `${BASE}/join/private` }, null],
      ["", {}, null],
    ] as const) {
      const email = newEmail("meta");
      const response = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }, { ...headers, cookie });
      assert.equal(response.status, 200);
      const signup = [await product.next(), await product.next()].find(e => e.event === "waka_signed_up")!;
      assert.equal(signup.properties.fbc, expected === "meta" ? `fb.1.${time}.Meta_AbC` : undefined);
      assert.equal(signup.properties.gclid, expected === "google" ? "Google-456" : undefined);
      const set = response.headers.getSetCookie();
      const marker = set.find(line => line.startsWith("waka_meta_reg="));
      assert.equal(marker?.split(";")[0], expected === "meta" ? `waka_meta_reg=${signup.uuid}` : undefined);
      for (const name of Object.values(CLICK_COOKIES)) {
        if (cookie.includes(name)) assert.ok(set.some(line => line.startsWith(`${name}=;`) && line.includes("Path=/api/auth")));
      }
      const payment = await paymentAttribution(signup.distinct_id, new Date());
      assert.equal(payment?.fbc, signup.properties.fbc);
      assert.equal(payment?.gclid, signup.properties.gclid);
    }
    await product.none();
  });

  it("requires recent authoritative sessions for provider linking and email changes", async (t) => {
    const issuer = "https://identity.example.test";
    t.mock.property(process, "env", {
      ...process.env, RESEND_API_KEY: "fixture", RESEND_EMAIL_DOMAIN: "example.test",
      GOOGLE_CLIENT_ID: "fixture", GOOGLE_CLIENT_SECRET: "fixture",
      AISA_OAUTH_CLIENT_ID: "fixture", AISA_OAUTH_CLIENT_SECRET: "fixture", AISA_OAUTH_ISSUER: issuer,
    });
    resetAuthForTests();
    t.after(() => { resetAuthForTests(); setSignInCodeEmailLimiterForTests(null); });
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request) => {
      if (String(url) === `${issuer}/.well-known/openid-configuration`) {
        return Response.json({ issuer, authorization_endpoint: issuer + "/authorize", token_endpoint: issuer + "/token" });
      }
      assert.equal(String(url), "https://api.resend.com/emails");
      return Response.json({});
    });
    const email = newEmail("fresh-session");
    const cookie = cookieHeader(await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }));
    const placeholder = randomUUID() + "@whatsapp.invalid";
    emails.push(placeholder);
    const [user] = await db.update(tables.user).set({ email: placeholder }).where(eq(tables.user.email, email)).returning();
    const keys: string[] = [];
    setSignInCodeEmailLimiterForTests(async key => { keys.push(key); return { limited: false }; });
    const routes = [
      { path: "/link-social", body: { provider: "google", callbackURL: "/account" } },
      { path: "/link-social", body: { provider: "aisa", callbackURL: "/account" } },
      { path: "/email-otp/request-email-change", body: { newEmail: email } },
    ];
    for (const { path, body } of routes) {
      assert.equal((await post(path, body)).status, 401, path);
      const fresh = await post(path, body, { cookie });
      assert.equal(fresh.status, 200, await fresh.text());
    }
    assert.deepEqual(keys, [signInCodeEmailKey(email, process.env.BETTER_AUTH_SECRET!)]);
    await db.update(tables.session).set({ createdAt: new Date(Date.now() - 16 * 60_000) }).where(eq(tables.session.userId, user.id));
    for (const { path, body } of routes) {
      const stale = await post(path, body, { cookie });
      assert.equal(stale.status, 403, path);
      assert.equal((await stale.json()).code, "FRESH_SESSION_REQUIRED");
    }
    assert.equal(keys.length, 1);
    // The installed generic OAuth plugin registers its providers on /link-social.
    assert.equal((await post("/oauth2/link", { providerId: "aisa" }, { cookie })).status, 404);
  });

  it("grants early access only after successful team creation, including automatic deep-link creation", async t => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
    const email = newEmail("approved-activation");
    const [application] = await db.insert(tables.earlyAccessApplication).values({
      email, company: "Example", role: "operations", companySize: "1-10", companyKind: "agency", chatApps: ["Slack"],
      tools: ["Notion"], firstTask: "Prepare a report", locale: "en", sourcePage: "direct", status: "approved", reviewedAt: new Date(),
    }).returning();
    const unused = async () => {
      const row = await db.query.earlyAccessApplication.findFirst({ where: { id: application.id } }).then(requireRow);
      assert.equal(row.claimedAt, null);
      assert.equal(row.organizationId, null);
      assert.deepEqual(await memberships(email), []);
    };
    try {
      assert.notEqual((await post("/sign-in/email-otp", { email, otp: "invalid" })).status, 200);
      await unused();
      const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
      assert.equal(signedIn.status, 200);
      const cookie = cookieHeader(signedIn);
      assert.deepEqual(await finishSignIn(cookie, null), { ok: true, path: "/onboarding/org" });
      await unused();
      const existing = await createInvitingTeam();
      const team = await db.query.organization.findFirst({ where: { id: existing.id } }).then(requireRow);
      assert.notEqual((await post("/organization/create", { name: "Duplicate", slug: team.slug }, { cookie })).status, 200);
      await unused();
      assert.deepEqual(await finishSignIn(cookie, "/channels"), { ok: true, path: "/channels" });
      const [membership] = await memberships(email);
      organizationIds.push(membership.organizationId);
      const grants = await db.query.creditGrant.findMany({ where: { organizationId: membership.organizationId } });
      assert.equal(grants.length, 1);
      assert.equal(grants[0].source, "early_access");
      assert.equal(grants[0].amountMicros, BigInt(200_000_000));
      assert.deepEqual(await finishSignIn(cookie, "/channels"), { ok: true, path: "/channels" });
      assert.equal((await db.query.creditGrant.findMany({ where: { organizationId: membership.organizationId } })).length, 1);
    } finally {
      await db.delete(tables.earlyAccessApplication).where(eq(tables.earlyAccessApplication.id, application.id));
    }
  });

  it("registers with an email invitation and joins only the inviting team with the invited role", async t => {
    t.mock.property(process, "env", { ...process.env, WAKA_EARLY_ACCESS_SINCE: "2020-01-01T00:00:00Z", WAKA_EARLY_ACCESS_OPEN: "" });
    const { id: organizationId, inviterId } = await createInvitingTeam();
    const email = newEmail("invited-admin");
    const invitation = await db.insert(tables.invitation).values({
        id: randomUUID(), email, organizationId, inviterId,
        role: "admin", expiresAt: new Date(Date.now() + 60_000),
      }).returning().then(([row]) => requireRow(row));
    const registered = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    assert.equal(registered.status, 200, await registered.clone().text());
    const cookie = cookieHeader(registered);
    const path = `/invite/${invitation.id}`;
    assert.deepEqual(await finishSignIn(cookie, path), { ok: true, path });
    assert.deepEqual(await memberships(email), []);
    const accepted = await post("/organization/accept-invitation", { invitationId: invitation.id }, { cookie });
    assert.equal(accepted.status, 200, await accepted.clone().text());
    assert.deepEqual(await memberships(email), [{ organizationId, role: "admin" }]);
  });

  it("registers with a shared join link and joins only the inviting team as a member", async () => {
    const { id: organizationId, inviteToken } = await createInvitingTeam();
    assert.ok(inviteToken);
    const email = newEmail("shared-link");
    const registered = await post("/sign-up/email", { name: "New Member", email, password: "test-password-long-enough" });
    assert.equal(registered.status, 200, await registered.clone().text());
    const { emailVerified } = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    assert.equal(emailVerified, false);
    const path = `/join/${inviteToken}`;
    const cookie = cookieHeader(registered);
    assert.deepEqual(await finishSignIn(cookie, path), { ok: true, path });
    assert.deepEqual(await memberships(email), []);
    const joined = await joinLink(new Request(`${BASE}/api${path}`, { method: "POST", headers: { cookie } }), {
      params: Promise.resolve({ token: inviteToken }),
    });
    assert.equal(joined.status, 200, await joined.clone().text());
    assert.deepEqual(await joined.json(), { organizationId, joined: true });
    assert.deepEqual(await memberships(email), [{ organizationId, role: "member" }]);
  });

  it("keeps password registration and sign-in disabled with Resend", async () => {
    await captureEmails(async () => {
      resetAuthForTests();
      const email = newEmail("email-only");
      for (const path of ["/sign-up/email", "/sign-in/email"]) {
        assert.equal((await post(path, { email, name: "Email User", password: "test-password-long-enough" })).status, 404);
      }
    });
    resetAuthForTests();
  });

  it("keeps password auth disabled while Resend discovery is pending or temporarily unavailable", async (t) => {
    const env = process.env as Record<string, string | undefined>;
    const saved = { key: env.RESEND_API_KEY, domain: env.RESEND_EMAIL_DOMAIN };
    env.RESEND_API_KEY = "re_auth_discovery";
    delete env.RESEND_EMAIL_DOMAIN;
    t.after(() => {
      if (saved.key === undefined) delete env.RESEND_API_KEY;
      else env.RESEND_API_KEY = saved.key;
      if (saved.domain === undefined) delete env.RESEND_EMAIL_DOMAIN;
      else env.RESEND_EMAIL_DOMAIN = saved.domain;
    });
    let now = Date.now();
    t.mock.method(Date, "now", () => now);
    let ready = false;
    let unavailable = false;
    const from: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url) === "https://api.resend.com/domains") {
        if (unavailable) return Response.json({}, { status: 503 });
        return Response.json({ data: [{ name: "discovered.example", status: ready ? "verified" : "pending" }] });
      }
      assert.equal(String(url), "https://api.resend.com/emails");
      from.push(JSON.parse(String(init?.body)).from);
      return Response.json({});
    });
    const email = newEmail("mode-switch");
    const password = "test-password-long-enough";
    const credentials = { email, password };
    assert.equal((await post("/sign-up/email", { ...credentials, name: "Mode Switch" })).status, 404);
    assert.equal(await emailSenderFromEnv(), null);
    ready = true;
    now += 60_000;
    assert.equal((await post("/sign-in/email", credentials)).status, 404);
    const codeEmail = newEmail("discovered-sender");
    assert.equal((await post("/email-otp/send-verification-otp", { email: codeEmail, type: "sign-in" })).status, 200);
    assert.deepEqual(from, ["Waka <noreply@discovered.example>"]);

    unavailable = true;
    now += 5 * 60_000;
    assert.equal((await post("/sign-in/email", credentials)).status, 404);
    assert.equal((await post("/sign-up/email", { ...credentials, name: "Test" })).status, 404);
    assert.equal((await post("/email-otp/send-verification-otp", { email: codeEmail, type: "sign-in" })).status, 200);
    assert.deepEqual(from, Array(2).fill("Waka <noreply@discovered.example>"));
    assert.equal(await emailSenderFromEnv({ RESEND_API_KEY: "another-key" }), null);
    now += 60_000;
    unavailable = false;
    ready = false;
    assert.equal(await emailSenderFromEnv(), null);
  });

  it("in production checks BotID before sending: a bot gets 403, a human goes on, and an unreachable check refuses", async () => {
    // In production checkBotId calls Vercel. Point botid's OVERRIDE_BOTID_SERVER_URL at a local fake here.
    // Return the chosen verdict and record the request body to verify the check level.
    let verdict = { isBot: true };
    const checks: Array<{ forceCheckLevel?: string }> = [];
    const fake = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += chunk));
      request.on("end", () => {
        checks.push(JSON.parse(body));
        response.setHeader("content-type", "application/json");
        response.end(JSON.stringify({ ...verdict, isVerifiedBot: false, bypassed: false }));
      });
    });
    await new Promise<void>((resolve) => fake.listen(0, "127.0.0.1", resolve));
    const env = process.env as Record<string, string | undefined>;
    const saved = { NODE_ENV: env.NODE_ENV, OVERRIDE_BOTID_SERVER_URL: env.OVERRIDE_BOTID_SERVER_URL, VERCEL_OIDC_TOKEN: env.VERCEL_OIDC_TOKEN };
    env.NODE_ENV = "production";
    env.OVERRIDE_BOTID_SERVER_URL = `http://127.0.0.1:${(fake.address() as AddressInfo).port}`;
    env.VERCEL_OIDC_TOKEN = "test-oidc-token";
    // checkBotId reads request headers and writes response headers through Vercel's per-request context.
    const vercelContext = Symbol.for("@vercel/request-context");
    const globals = globalThis as Record<symbol, unknown>;
    globals[vercelContext] = {
      get: () => ({ headers: { "x-is-human": "{}" }, url: `${BASE}/api/auth/email-otp/send-verification-otp`, mutateResponseHeadersBeforeFlush: () => {} }),
    };
    const quiet = { warn: console.warn, error: console.error };
    console.warn = () => {};
    console.error = () => {};
    try {
      const lines = await captureLogs(async () => {
        const bot = newEmail("bot");
        const refused = await post("/email-otp/send-verification-otp", { email: bot, type: "sign-in" });
        assert.equal(refused.status, 403);
        assert.equal(((await refused.json()) as { code?: string }).code, "VERIFICATION_FAILED");
        assert.equal(await db.$count(tables.verification, eq(tables.verification.identifier, `sign-in-otp-${bot}`)), 0, "no code for a bot");

        // A human passes the check and reaches delivery, which returns 503 without Resend in production.
        verdict = { isBot: false };
        const response = await post("/email-otp/send-verification-otp", { email: newEmail("prod"), type: "sign-in" });
        const body = await response.json();
        assert.equal(response.status, 503, JSON.stringify(body));
        assert.equal(body.code, "SIGN_IN_CODE_NOT_SENT");

        // Deny requests when BotID is unreachable, e.g. outside Vercel without an OIDC token.
        delete env.VERCEL_OIDC_TOKEN;
        const unchecked = await post("/email-otp/send-verification-otp", { email: newEmail("unchecked"), type: "sign-in" });
        assert.equal(unchecked.status, 500);
      });
      assert.ok(lines.every((line) => !/\d{6}/.test(line)));
      // Use Basic only. Deep Analysis is optional.
      assert.deepEqual(checks.map((check) => check.forceCheckLevel), ["basic", "basic"]);
    } finally {
      Object.assign(console, quiet);
      delete globals[vercelContext];
      for (const [name, value] of Object.entries(saved)) {
        if (value === undefined) delete env[name];
        else env[name] = value;
      }
      resetAuthForTests();
      await new Promise((resolve) => fake.close(resolve));
    }
  });

  it("takes over an unverified account only by proving the email, dropping its old links and sessions", async () => {
    const email = newEmail("unverified");
    const user = await db.insert(tables.user).values({ id: randomUUID(), name: "Squatter", email, emailVerified: false }).returning().then(([row]) => requireRow(row));
    await db.insert(tables.account).values({ id: randomUUID(), userId: user.id, accountId: "x", providerId: "aisa" });
    const memberIds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const id = randomUUID();
      organizationIds.push(id);
      await db.insert(tables.organization).values({ id, name: "Team", slug: id });
      await db.insert(tables.member).values({ id, userId: user.id, organizationId: id, role: "member" });
      await db.insert(tables.whatsappBinding).values({ memberId: id, waUserId: id, boundAt: new Date() });
      await db.insert(tables.telegramBinding).values({ memberId: id, telegramUserId: id, boundAt: new Date() });
      await db.insert(tables.imessageBinding).values({ memberId: id, handle: `${id}@example.com`, threadId: id, line: "+15550002222", boundAt: new Date() });
      memberIds.push(id);
    }
    const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    assert.equal(signedIn.status, 200);
    const after = await db.query.user.findFirst({ where: { id: user.id } }).then(requireRow);
    assert.equal(after.emailVerified, true);
    assert.equal(await db.$count(tables.account, eq(tables.account.userId, user.id)), 0);
    assert.equal(await db.$count(tables.whatsappBinding, inArray(tables.whatsappBinding.memberId, memberIds)), 0);
    assert.equal(await db.$count(tables.telegramBinding, inArray(tables.telegramBinding.memberId, memberIds)), 0);
    assert.equal(await db.$count(tables.imessageBinding, inArray(tables.imessageBinding.memberId, memberIds)), 0);
    await db.insert(tables.telegramBinding).values({ memberId: memberIds[0], telegramUserId: randomUUID(), boundAt: new Date() });
    assert.equal((await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) })).status, 200);
    assert.equal(await db.$count(tables.telegramBinding, inArray(tables.telegramBinding.memberId, memberIds)), 1);
  });

  it("creates an organization with the signed-in user as its admin", async () => {
    const auth = await getAuth();
    const email = newEmail("org");
    const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    assert.equal(signedIn.status, 200);
    const cookie = cookieHeader(signedIn);

    const slug = `org-${randomUUID().slice(0, 8)}`;
    const created = await auth.api.createOrganization({
      body: { name: "Local Org", slug },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    assert.equal(created.status, 200);
    const body = (await created.json()) as { id?: string; slug?: string };
    assert.equal(body.slug, slug);
    assert.equal(typeof body.id, "string");
    if (body.id) organizationIds.push(body.id);

    // The only roles are admin and member. The creator gets admin.
    const user = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    const member = await db.query.member.findFirst({ where: { organizationId: body.id!, userId: user.id } }).then(requireRow);
    assert.equal(member.role, "admin");

    // Better Auth uses creatorRole to prevent the last admin from leaving the team.
    const left = await auth.api.leaveOrganization({
      body: { organizationId: body.id! },
      headers: new Headers({ cookie }),
      asResponse: true,
    });
    assert.equal(left.status, 400);
    assert.ok(await db.query.member.findFirst({ where: { id: member.id } }).then((row) => row ?? null));
  });
});

/**
 * Configure Resend temporarily and intercept its fetch calls to capture sent emails (subject, text and to).
 * Inspect which language Better Auth chose for each message.
 */
async function captureEmails(run: () => Promise<void>): Promise<Array<{ to: string[]; subject: string; text: string }>> {
  const env = process.env as Record<string, string | undefined>;
  const saved = { key: env.RESEND_API_KEY, domain: env.RESEND_EMAIL_DOMAIN, fetch: globalThis.fetch };
  const sent: Array<{ to: string[]; subject: string; text: string }> = [];
  env.RESEND_API_KEY = "re_test";
  env.RESEND_EMAIL_DOMAIN = "example.test";
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input) !== "https://api.resend.com/emails") return saved.fetch(input, init);
    sent.push(JSON.parse(String(init?.body)));
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  try {
    await captureLogs(run);
  } finally {
    if (saved.key === undefined) delete env.RESEND_API_KEY;
    else env.RESEND_API_KEY = saved.key;
    if (saved.domain === undefined) delete env.RESEND_EMAIL_DOMAIN;
    else env.RESEND_EMAIL_DOMAIN = saved.domain;
    globalThis.fetch = saved.fetch;
  }
  return sent;
}

const hasChinese = (value: string) => /[一-鿿]/.test(value);

describe("one team per deployment", () => {
  it("refuses another team, sends a new account to the invitation notice and still joins by link", async () => {
    const { id: organizationId, inviteToken } = await createInvitingTeam();
    assert.ok(inviteToken);
    const email = newEmail("one-team");
    const registered = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) });
    assert.equal(registered.status, 200, await registered.clone().text());
    const cookie = cookieHeader(registered);
    const canCreateTeam = async () => {
      const context = await meContext(new Request(`${BASE}/api/me/context`, { headers: { cookie } }));
      return ((await context.json()) as { canCreateTeam: boolean }).canCreateTeam;
    };

    process.env.WAKA_MULTI_TEAM = "";
    try {
      assert.deepEqual(await finishSignIn(cookie, null), { ok: true, path: "/onboarding/org" });
      assert.deepEqual(await memberships(email), []);
      assert.equal(await canCreateTeam(), false);
      const created = await post("/organization/create", { name: "Second", slug: `second-${randomUUID()}` }, { cookie });
      assert.equal(created.status, 403);
      assert.equal(((await created.json()) as { code?: string }).code, "TEAM_LIMIT_REACHED");

      const joined = await joinLink(new Request(`${BASE}/api/join/${inviteToken}`, { method: "POST", headers: { cookie } }), {
        params: Promise.resolve({ token: inviteToken }),
      });
      assert.equal(joined.status, 200, await joined.clone().text());
      assert.deepEqual(await memberships(email), [{ organizationId, role: "member" }]);
    } finally {
      process.env.WAKA_MULTI_TEAM = "1";
    }
    assert.equal(await canCreateTeam(), true);
  });
});

describe("hosted team creation", () => {
  async function account(email = newEmail("hosted")) {
    const password = "test-password-long-enough";
    const registered = await post("/sign-up/email", { name: "Creator", email, password });
    assert.equal(registered.status, 200, await registered.clone().text());
    const cookie = cookieHeader(registered);
    const { id } = await db.query.user.findFirst({ where: { email } }).then(requireRow);
    const create = (headers: Record<string, string> = {}) =>
      post("/organization/create", { name: "Hosted team", slug: randomUUID(), starterCreditsEligible: true }, { cookie, ...headers });
    return { id, cookie, password, create };
  }

  async function created(response: Response) {
    assert.equal(response.status, 200, await response.clone().text());
    const { id } = await response.json();
    organizationIds.push(id);
    return id as string;
  }

  async function checkBilling(cookie: string, orgId: string, micros: string) {
    const response = await billing(new Request(`${BASE}/api/orgs/${orgId}/billing`, { headers: { cookie } }), { params: Promise.resolve({ orgId }) });
    assert.equal(response.status, 200);
    const report = await response.json();
    assert.equal(report.balanceMicros, micros);
    assert.equal(report.periodMicros, micros);
    assert.equal(report.subscription, null);
    assert.deepEqual(report.grants.map((g: { source: string }) => g.source), micros === "0" ? [] : ["starter"]);
  }

  it("counts administered teams, serializes the last slot and keeps the claim after deletion", async (t) => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1" });
    const { id, cookie, password, create } = await account();
    for (let i = 0; i < 3; i++) {
      const { inviteToken } = await createInvitingTeam();
      const joined = await joinLink(new Request(`${BASE}/api/join/${inviteToken}`, { method: "POST", headers: { cookie } }), {
        params: Promise.resolve({ token: inviteToken! }),
      });
      assert.equal(joined.status, 200);
    }
    const contextAllowsCreation = async () => {
      const context = await meContext(new Request(`${BASE}/api/me/context`, { headers: { cookie } }));
      return (await context.json()).canCreateTeam;
    };
    assert.equal(await contextAllowsCreation(), true);
    // Before the first team, the create page can say what it brings. Reading that claims nothing.
    assert.deepEqual(await previewStarterRewards(id), [
      { stage: "signup", credits: 1_000, unlockedAt: null },
      { stage: "slack", credits: 4_000, unlockedAt: null },
      { stage: "chat_app", credits: 1_000, unlockedAt: null },
      { stage: "team", credits: 4_000, unlockedAt: null },
    ]);
    const first = await created(await create());
    assert.equal(await previewStarterRewards(id), null);
    const second = await created(await create());
    // Read the second team's billing first. Only creation order determines eligibility.
    await checkBilling(cookie, second, "0");
    await checkBilling(cookie, first, "2500000");

    const attempts = await Promise.all([create(), create()]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 403]);
    const third = await created(attempts.find(r => r.ok)!);
    assert.equal((await attempts.find(r => !r.ok)!.json()).code, "USER_TEAM_LIMIT_REACHED");
    assert.equal(await contextAllowsCreation(), false);
    await checkBilling(cookie, third, "0");

    const deletion = await deleteTeam(new Request(`${BASE}/api/orgs/${first}`, {
      method: "DELETE", headers: { cookie }, body: JSON.stringify({ confirmName: "Hosted team", password }),
    }), { params: Promise.resolve({ orgId: first }) });
    assert.equal(deletion.status, 200, await deletion.clone().text());
    assert.equal(await canCreateTeam(id), true);
    await checkBilling(cookie, await created(await create()), "0");
    assert.equal(await contextAllowsCreation(), false);
  });

  it("allows alias accounts to create teams without consuming starter credits or an IP slot", async t => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1" });
    const email = randomUUID() + "@sub.simplelogin.com";
    emails.push(email);
    const alias = await account(email);
    const headers = { "x-vercel-forwarded-for": "192.0.2.41" };
    assert.equal(await previewStarterRewards(alias.id), null);
    await checkBilling(alias.cookie, await created(await alias.create(headers)), "0");
    const other = await account();
    await checkBilling(other.cookie, await created(await other.create(headers)), "2500000");
    const direct = await account();
    await checkBilling(direct.cookie, await created(await direct.create({ "x-forwarded-for": "192.0.2.41" })), "2500000");
  });

  it("allows up to two new teams per trusted address in 24 hours across accounts, secret rotation, and expiry", async t => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_STARTER_CLAIM_SECRET: randomUUID() });
    const accounts = [await account(), await account(), await account()];
    await db.update(tables.user).set({ emailVerified: true }).where(inArray(tables.user.id, accounts.map(a => a.id)));
    const ip = "2001:db8::a";
    const headers = { "x-vercel-forwarded-for": ip };
    const ids = await Promise.all(accounts.map(async (a, i) =>
      created(await a.create(i ? headers : { "x-vercel-forwarded-for": " 2001:DB8::A , 192.0.2.1" }))));
    const teams = await db.query.organization.findMany({ where: { id: { in: ids } } });
    assert.deepEqual(teams.map(team => team.starterCreditsEligible).sort(), [false, true, true]);
    const loser = accounts[ids.indexOf(teams.find(team => !team.starterCreditsEligible)!.id)]!;
    assert.equal(await previewStarterRewards(loser.id, new Headers(headers)), null);
    assert.ok(await previewStarterRewards(loser.id, new Headers({ "x-vercel-forwarded-for": "198.51.100.9" })));
    assert.ok(await previewStarterRewards(loser.id));
    const cache = tables.chatStateCache;
    const key = starterSubjectHashes(["ip:" + ip]).primaryHashes[0]!;
    const row = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "starter-ip-24h", cacheKey: key } }).then(requireRow);
    assert.equal(row.value, "2");
    assert.ok(Math.abs(row.expiresAt!.getTime() - Date.now() - 86_400_000) < 60_000);
    process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET = process.env.WAKA_STARTER_CLAIM_SECRET;
    process.env.WAKA_STARTER_CLAIM_SECRET = randomUUID();
    await checkBilling(loser.cookie, await created(await loser.create(headers)), "0");
    // Switch back to exercise renewal of the expired row under the original key.
    process.env.WAKA_STARTER_CLAIM_SECRET = process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET;
    await db.update(cache).set({ expiresAt: new Date(0) }).where(eq(cache.cacheKey, key));
    await checkBilling(loser.cookie, await created(await loser.create(headers)), "2500000");
    const renewed = await db.query.chatStateCache.findFirst({ where: { keyPrefix: "starter-ip-24h", cacheKey: key } }).then(requireRow);
    assert.equal(renewed.value, "1");
    assert.ok(renewed.expiresAt!.getTime() > Date.now());

    // Sum active counts across secret rotation: 1 under previous key + 1 under new key = 2, blocking the 3rd.
    const rotatedIp = { "x-vercel-forwarded-for": "2001:db8::b" };
    const [r1, r2, r3] = [await account(), await account(), await account()];
    await db.update(tables.user).set({ emailVerified: true }).where(inArray(tables.user.id, [r1.id, r2.id, r3.id]));
    await checkBilling(r1.cookie, await created(await r1.create(rotatedIp)), "2500000");
    process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET = process.env.WAKA_STARTER_CLAIM_SECRET;
    process.env.WAKA_STARTER_CLAIM_SECRET = randomUUID();
    await checkBilling(r2.cookie, await created(await r2.create(rotatedIp)), "2500000");
    await checkBilling(r3.cookie, await created(await r3.create(rotatedIp)), "0");
  });

  it("gives one starter offer per organization email domain, also after deletion and secret rotation", async t => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_STARTER_CLAIM_SECRET: randomUUID() });
    const domain = randomUUID() + ".com";
    const accounts = [await account(newEmail("first", domain)), await account(newEmail("second", "mail." + domain))];
    for (const a of accounts) assert.ok(await previewStarterRewards(a.id));
    const headers = { "x-vercel-forwarded-for": "192.0.2.77" };
    const ids = await Promise.all(accounts.map(async a => created(await a.create())));
    const teams = await db.query.organization.findMany({ where: { id: { in: ids } } });
    assert.deepEqual(teams.map(team => team.starterCreditsEligible).sort(), [false, true]);
    const won = ids.indexOf(teams.find(team => team.starterCreditsEligible)!.id);
    const [winner, loser] = [accounts[won]!, accounts[1 - won]!];
    assert.equal(await previewStarterRewards(loser.id), null);

    // The domain stays used after its first account is deleted and the secret changes.
    const { email } = await db.query.user.findFirst({ where: { id: winner.id } }).then(requireRow);
    await deleteUserDatabaseRecords({ userId: winner.id, email, keptMemberships: [], waUserIds: [] });
    process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET = process.env.WAKA_STARTER_CLAIM_SECRET;
    process.env.WAKA_STARTER_CLAIM_SECRET = randomUUID();
    await checkBilling(loser.cookie, await created(await loser.create(headers)), "0");
    // The refusal takes neither the address nor the loser's own claim, and other domains are not affected.
    const [refused] = await db.select().from(tables.user).where(eq(tables.user.id, loser.id));
    assert.equal(refused!.starterCreditsGrantedAt, null);
    const other = await account(newEmail("other", "x" + domain));
    await checkBilling(other.cookie, await created(await other.create(headers)), "2500000");
  });

  it("counts a starter offer from before domains were recorded and never limits public mail providers", async t => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1" });
    const domain = randomUUID() + ".com";
    const earlier = await account(newEmail("earlier", "mail." + domain));
    await db.update(tables.user).set({ starterCreditsGrantedAt: new Date() }).where(eq(tables.user.id, earlier.id));
    const later = await account(newEmail("later", domain));
    assert.equal(await previewStarterRewards(later.id), null);
    await checkBilling(later.cookie, await created(await later.create()), "0");
    for (const label of ["one", "two"]) {
      const person = await account(newEmail(label, "gmail.com"));
      await checkBilling(person.cookie, await created(await person.create()), "2500000");
    }
  });

  it("serializes simultaneous first-team requests so only one team claims starter credits", async () => {
    const { create } = await account();
    const attempts = await Promise.all([create(), create(), create(), create()]);
    assert.deepEqual(attempts.map(r => r.status).sort(), [200, 200, 200, 403]);
    const ids = await Promise.all(attempts.filter(r => r.ok).map(created));
    const teams = await db.query.organization.findMany({ where: { id: { in: ids } }, columns: { starterCreditsEligible: true } });
    assert.deepEqual(teams.map(team => team.starterCreditsEligible).sort(), [false, false, true]);
  });

  it("blocks starter credit re-claim after account deletion across verified email, OAuth identity, and secret rotation while ignoring unverified/placeholder accounts", async (t) => {
    const prevBilling = process.env.WAKA_BILLING;
    const prevClaimSecret = process.env.WAKA_STARTER_CLAIM_SECRET;
    const prevClaimPrev = process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET;
    const claimHashesToClean: string[] = [];
    const extraUsersToClean: string[] = [];
    t.after(async () => {
      if (prevBilling === undefined) delete process.env.WAKA_BILLING;
      else process.env.WAKA_BILLING = prevBilling;
      if (prevClaimSecret === undefined) delete process.env.WAKA_STARTER_CLAIM_SECRET;
      else process.env.WAKA_STARTER_CLAIM_SECRET = prevClaimSecret;
      if (prevClaimPrev === undefined) delete process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET;
      else process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET = prevClaimPrev;
      if (claimHashesToClean.length > 0) {
        await db.delete(tables.starterCreditClaim).where(inArray(tables.starterCreditClaim.identityHash, claimHashesToClean));
      }
      if (extraUsersToClean.length > 0) {
        await db.delete(tables.user).where(inArray(tables.user.id, extraUsersToClean));
      }
    });
    process.env.WAKA_BILLING = "1";
    process.env.WAKA_STARTER_CLAIM_SECRET = "starter-claim-key-v1-for-test-only";
    delete process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET;

    // 1. Verified email user claims the signup stage on first team, deletes account, re-registers with same email -> $0.
    const verifiedEmail = newEmail("reclaim-email");
    const firstSignIn = await post("/sign-in/email-otp", { email: verifiedEmail, otp: await mintSignInCode(verifiedEmail) });
    assert.equal(firstSignIn.status, 200);
    const cookie1 = cookieHeader(firstSignIn);
    const user1 = await db.query.user.findFirst({ where: { email: verifiedEmail } }).then(requireRow);
    const oauthSub = `google-reclaim-${randomUUID()}`;
    await db.insert(tables.account).values({ id: randomUUID(), userId: user1.id, providerId: "google", accountId: oauthSub });

    const team1 = await created(await post("/organization/create", { name: "First Claim", slug: randomUUID() }, { cookie: cookie1 }));
    await checkBilling(cookie1, team1, "2500000");
    claimHashesToClean.push(...starterClaimHashes({
      email: verifiedEmail,
      emailVerified: true,
      accounts: [{ providerId: "google", accountId: oauthSub }],
    }).primaryHashes);

    await deleteUserDatabaseRecords({ userId: user1.id, email: verifiedEmail, keptMemberships: [], waUserIds: [] });

    // Rotate secret: old key in WAKA_STARTER_CLAIM_PREVIOUS_SECRET still blocks repeat claims!
    process.env.WAKA_STARTER_CLAIM_PREVIOUS_SECRET = "starter-claim-key-v1-for-test-only";
    process.env.WAKA_STARTER_CLAIM_SECRET = "starter-claim-key-v2-rotated-test";

    const secondSignIn = await post("/sign-in/email-otp", { email: verifiedEmail, otp: await mintSignInCode(verifiedEmail) });
    assert.equal(secondSignIn.status, 200);
    const cookie2 = cookieHeader(secondSignIn);
    const team2 = await created(await post("/organization/create", { name: "Second After Delete", slug: randomUUID() }, { cookie: cookie2 }));
    await checkBilling(cookie2, team2, "0");

    // 2. Different email, SAME OAuth (providerId, accountId) -> still blocked!
    const otherEmail = newEmail("reclaim-oauth");
    const thirdSignIn = await post("/sign-in/email-otp", { email: otherEmail, otp: await mintSignInCode(otherEmail) });
    assert.equal(thirdSignIn.status, 200);
    const cookie3 = cookieHeader(thirdSignIn);
    const user3 = await db.query.user.findFirst({ where: { email: otherEmail } }).then(requireRow);
    await db.insert(tables.account).values({ id: randomUUID(), userId: user3.id, providerId: "google", accountId: oauthSub });
    const team3 = await created(await post("/organization/create", { name: "OAuth Reclaim", slug: randomUUID() }, { cookie: cookie3 }));
    await checkBilling(cookie3, team3, "0");

    // 3. Unverified email and placeholder email do NOT pollute starter_credit_claim.
    const unverifiedEmail = newEmail("unverified-no-poison");
    const unverifiedId = randomUUID();
    const placeholderEmail = `wa-${randomUUID().slice(0, 8)}@whatsapp.invalid`;
    const placeholderId = randomUUID();
    extraUsersToClean.push(unverifiedId, placeholderId);
    await db.insert(tables.user).values([
      { id: unverifiedId, name: "Unverified", email: unverifiedEmail, emailVerified: false },
      { id: placeholderId, name: "Placeholder", email: placeholderEmail, emailVerified: true },
    ]);
    assert.deepEqual(starterClaimHashes({ email: unverifiedEmail, emailVerified: false }).primaryHashes, []);
    assert.deepEqual(starterClaimHashes({ email: placeholderEmail, emailVerified: true }).primaryHashes, []);
  });

  it("blocks Gmail dot, plus and googlemail aliases from claiming starter credits twice", async (t) => {
    t.mock.property(process, "env", { ...process.env, WAKA_BILLING: "1", WAKA_STARTER_CLAIM_SECRET: randomUUID() });
    const base = `wakaalias${randomUUID().replaceAll("-", "").slice(0, 12)}`;
    const primary = `${base.slice(0, 6)}.${base.slice(6)}@gmail.com`;
    const plusAlias = `${base}+promo@gmail.com`;
    const googlemailAlias = `${base.slice(0, 4)}.${base.slice(4)}@googlemail.com`;
    const first = await account(primary);
    await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, first.id));
    await checkBilling(first.cookie, await created(await first.create()), "2500000");

    for (const aliasEmail of [plusAlias, googlemailAlias]) {
      const alias = await account(aliasEmail);
      await db.update(tables.user).set({ emailVerified: true }).where(eq(tables.user.id, alias.id));
      assert.equal(await previewStarterRewards(alias.id), null, aliasEmail);
      await checkBilling(alias.cookie, await created(await alias.create()), "0");
    }
  });

  it("pauses starter eligibility when the rolling hourly cap is reached without burning the user claim or IP slot", async (t) => {
    const [baseline] = await db.execute<{ total: string }>(sql`
      SELECT COALESCE(SUM("amountMicros"), 0)::bigint AS total
      FROM credit_grant
      WHERE source IN ('starter', 'starter_slack', 'starter_chat_app', 'starter_team')
        AND "createdAt" >= now() - interval '1 hour'
    `, "objects");
    const [eligibleBaseline] = await db.execute<{ count: string }>(sql`
      SELECT COUNT(*)::bigint AS count
      FROM organization
      WHERE "starterCreditsEligible" = true AND "createdAt" >= now() - interval '1 hour'
    `, "objects");
    const signupMicros = BigInt(2_500_000);
    const baselineCommitted = BigInt(eligibleBaseline.count) * signupMicros;
    const baseMicros = BigInt(baseline.total) > baselineCommitted ? BigInt(baseline.total) : baselineCommitted;
    const oneUsd = BigInt(1_000_000);
    const capUsd = ((baseMicros + signupMicros) / oneUsd).toString();
    const headroomUsd = ((baseMicros + signupMicros + BigInt(999_999)) / oneUsd).toString();
    t.mock.property(process, "env", {
      ...process.env,
      WAKA_BILLING: "1",
      WAKA_STARTER_USD: "2.5",
      WAKA_STARTER_HOURLY_CAP_USD: BigInt(headroomUsd) * oneUsd - baseMicros >= BigInt(5_000_000) ? capUsd : headroomUsd,
    });

    const winner = await account();
    const paused = await account();
    await db.update(tables.user).set({ emailVerified: true }).where(inArray(tables.user.id, [winner.id, paused.id]));
    const ipHeaders = { "x-vercel-forwarded-for": "198.51.100.77" };

    // First team consumes the remaining hourly headroom.
    await checkBilling(winner.cookie, await created(await winner.create()), "2500000");

    // Second team is created cleanly but without starter eligibility, and preserves both user claim and IP slot.
    assert.equal(await previewStarterRewards(paused.id, new Headers(ipHeaders)), null);
    await checkBilling(paused.cookie, await created(await paused.create(ipHeaders)), "0");
    const [pausedUser] = await db.select().from(tables.user).where(eq(tables.user.id, paused.id));
    assert.equal(pausedUser!.starterCreditsGrantedAt, null);

    // Lifting the cap lets the same user claim on a new team from the same IP (IP slot was not consumed).
    process.env.WAKA_STARTER_HOURLY_CAP_USD = "0";
    assert.ok(await previewStarterRewards(paused.id, new Headers(ipHeaders)));
    await checkBilling(paused.cookie, await created(await paused.create(ipHeaders)), "2500000");
  });
});

describe("Dub partner referrals", () => {
  type Lead = { clickId: string; customerExternalId: string; eventName: string; mode?: string };
  const lead = (clickId: string, customerExternalId: string, mode?: string): Lead =>
    ({ clickId, customerExternalId, eventName: "Sign Up", ...(mode && { mode }) });
  const flagSet = (response: Response) => response.headers.getSetCookie().some((line) => /^waka_dub_signup=1;.*HttpOnly/i.test(line));
  const flagCleared = (response: Response) => response.headers.getSetCookie().some((line) => /^waka_dub_signup=;.*Max-Age=0/i.test(line));

  it("defers the lead at a public sign-up and qualifies it on the creator's first eligible team", async (t) => {
    const previous = process.env.DUB_API_KEY;
    process.env.DUB_API_KEY = "dub_test_fixture";
    resetAuthForTests();
    t.after(() => {
      if (previous === undefined) delete process.env.DUB_API_KEY;
      else process.env.DUB_API_KEY = previous;
      resetAuthForTests();
    });
    let fail = false;
    const leads: Lead[] = [];
    t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(input, init);
      assert.equal(`${req.method} ${req.url}`, "POST https://api.dub.co/track/lead");
      assert.equal(req.headers.get("authorization"), "Bearer dub_test_fixture");
      const body = await req.json();
      // No name, email or avatar leaves Waka.
      assert.equal(body.customerName ?? body.customerEmail ?? body.customerAvatar ?? null, null);
      leads.push(lead(body.clickId, body.customerExternalId, body.mode === "deferred" ? body.mode : undefined));
      if (fail) return Response.json({ error: "test outage" }, { status: 503 });
      return Response.json({
        click: { id: body.clickId }, link: null,
        customer: { externalId: body.customerExternalId, name: null, email: null, avatar: null },
      });
    });
    async function leadCount(count: number) {
      // Qualification runs after the response; outside Next.js it runs in the background right away.
      for (let i = 0; i < 100 && leads.length < count; i++) await new Promise((resolve) => setTimeout(resolve, 20));
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(leads.length, count);
    }
    async function register(email: string, clickId: string, path = "/login") {
      const response = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }, {
        referer: BASE + path, cookie: `dub_id=${clickId}`,
      });
      assert.equal(response.status, 200);
      const user = await db.query.user.findFirst({ where: { email }, columns: { id: true } }).then(requireRow);
      return { response, userId: user.id };
    }
    async function createTeam(cookie: string) {
      const response = await post("/organization/create", { name: "Referred", slug: randomUUID() }, { cookie });
      assert.equal(response.status, 200, await response.clone().text());
      organizationIds.push((await response.clone().json()).id);
      return response;
    }

    const email = newEmail("partner");
    const signup = await register(email, "firstClick");
    assert.ok(signup.response.headers.getSetCookie().some((line) => /^dub_id=;/.test(line) && /Path=\//.test(line) && /Max-Age=0/i.test(line)),
      "the landing page's Path=/ click cookie is expired");
    assert.ok(flagSet(signup.response));
    assert.deepEqual(leads, [lead("firstClick", signup.userId, "deferred")]);
    // Signing in again records nothing.
    await register(email, "differentClick");
    assert.equal(leads.length, 1);
    const browser = cookieHeader(signup.response);
    assert.ok(flagCleared(await createTeam(browser)), "the first team decides the lead");
    await leadCount(2);
    assert.deepEqual(leads[1], lead("", signup.userId));
    // A later team of the same user qualifies nothing, even if the browser still sends the flag.
    await createTeam(browser);
    await leadCount(2);

    // Private invitation sign-ups and invalid clicks never reach Dub.
    const invited = await register(newEmail("dub-invited"), "privateClick", "/login?next=%2Finvite%2Fprivate");
    assert.ok(!flagSet(invited.response));
    await createTeam(cookieHeader(invited.response));
    await register(newEmail("dub-invalid"), "invalid!");
    await leadCount(2);
    // Partner parameters on the page that starts a sign-up do not hide it.
    const fromLanding = await register(newEmail("dub-landing"), "landingClick", "/pricing?dub_id=landingClick");
    await leadCount(3);
    // A first team created without the flag, e.g. from another browser, qualifies nothing.
    const otherBrowser = cookieHeader(fromLanding.response).split("; ").filter((cookie) => !cookie.startsWith("waka_dub_signup=")).join("; ");
    await createTeam(otherBrowser);
    await leadCount(3);
    assert.equal((await post("/dub/link", { callbackURL: BASE }, { cookie: browser })).status, 404);

    fail = true;
    const outage = await register(newEmail("dub-outage"), "outageClick");
    assert.ok(!flagSet(outage.response), "a failed deferred lead leaves no flag");
    await leadCount(4);
    fail = false;
    const later = await register(newEmail("dub-later"), "laterClick");
    fail = true;
    await createTeam(cookieHeader(later.response));
    await leadCount(6);
    assert.deepEqual(leads[5], lead("", later.userId), "a Dub outage does not fail team creation and is not replayed");

    delete process.env.DUB_API_KEY;
    resetAuthForTests();
    const disabled = await register(newEmail("dub-off"), "disabledClick");
    await createTeam(cookieHeader(disabled.response));
    await leadCount(6);
  });

  it("records and qualifies a real lead in Dub staging", { skip: process.env.WAKA_REAL_DUB !== "1" }, async () => {
    assert.ok(process.env.DUB_API_KEY?.trim().startsWith("dub_test_"), "Use a Dub staging key");
    const clickId = process.env.DUB_TEST_CLICK_ID;
    assert.ok(validDubClick(clickId), "Use a fresh staging partner click");
    const dub = createDubClient();
    assert.ok(dub);
    const email = newEmail("dub-staging");
    const signup = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }, { cookie: `dub_id=${clickId}` });
    assert.equal(signup.status, 200);
    const { id: userId } = await db.query.user.findFirst({ where: { email }, columns: { id: true } }).then(requireRow);
    const customer = await dub.customers.get({ id: `ext_${userId}` });
    assert.equal(customer.externalId, userId);
    const team = await post("/organization/create", { name: "Staging", slug: randomUUID() }, { cookie: cookieHeader(signup) });
    assert.equal(team.status, 200);
    organizationIds.push((await team.json()).id);
  });
});

describe("account language (user.locale)", () => {
  it("is stored on sign-up, accepts only supported locales, and can be changed or cleared", async () => {
    const email = newEmail("locale");
    const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email), locale: "zh" });
    assert.equal(signedIn.status, 200);
    const cookie = cookieHeader(signedIn);
    assert.equal((await db.query.user.findFirst({ where: { email } }).then(requireRow)).locale, "zh");

    const bad = await post("/update-user", { locale: "fr" }, { cookie });
    assert.equal(bad.status, 400);
    assert.equal((await db.query.user.findFirst({ where: { email } }).then(requireRow)).locale, "zh");

    assert.equal((await post("/update-user", { locale: "en" }, { cookie })).status, 200);
    assert.equal((await db.query.user.findFirst({ where: { email } }).then(requireRow)).locale, "en");
    assert.equal((await post("/update-user", { locale: "pt-BR" }, { cookie })).status, 200);
    assert.equal((await db.query.user.findFirst({ where: { email } }).then(requireRow)).locale, "pt-BR");
    assert.equal((await post("/update-user", { locale: null }, { cookie })).status, 200);
    assert.equal((await db.query.user.findFirst({ where: { email } }).then(requireRow)).locale, null);
  });

  it("writes the sign-in code in the language of the page that asked for it", async () => {
    const email = newEmail("code-lang");
    // The account uses English, but this code request came from a Chinese page. Use the page language.
    await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email), locale: "en" });
    const fromChinesePage = await captureEmails(async () => {
      assert.equal((await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, { cookie: "waka_locale=zh", "accept-language": "en" })).status, 200);
    });
    const fromBrowserLanguage = await captureEmails(async () => {
      assert.equal((await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, { "accept-language": "zh-CN,zh;q=0.9" })).status, 200);
    });
    const fromEnglishPage = await captureEmails(async () => {
      assert.equal((await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, { cookie: "waka_locale=en" })).status, 200);
    });
    assert.equal(fromChinesePage.length, 1);
    assert.match(fromChinesePage[0]!.subject, /^\d{6} 是你的 Waka 验证码$/);
    assert.match(fromBrowserLanguage[0]!.subject, /^\d{6} 是你的 Waka 验证码$/);
    assert.match(fromEnglishPage[0]!.subject, /^\d{6} is your Waka sign-in code$/);
    assert.ok(!hasChinese(fromEnglishPage[0]!.text));
  });

  it("falls back to the account's language when the request names none", async () => {
    const email = newEmail("code-fallback");
    await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email), locale: "zh" });
    const sent = await captureEmails(async () => {
      assert.equal((await post("/email-otp/send-verification-otp", { email, type: "sign-in" }, { "accept-language": "ja" })).status, 200);
    });
    assert.match(sent[0]!.subject, /是你的 Waka 验证码$/);
    const newcomer = newEmail("code-new");
    const english = await captureEmails(async () => {
      assert.equal((await post("/email-otp/send-verification-otp", { email: newcomer, type: "sign-in" })).status, 200);
    });
    assert.match(english[0]!.subject, /is your Waka sign-in code$/);
  });

  it("keeps BIGINT billing settings private in organization endpoints", async () => {
    const email = newEmail("org-billing");
    const cookie = cookieHeader(await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email) }));
    const created = await post("/organization/create", { name: "Billing team", slug: "org-" + randomUUID() }, { cookie });
    assert.equal(created.status, 200, await created.clone().text());
    const { id } = await created.json();
    organizationIds.push(id);
    const settings = {
      autoTopUpAmountMicros: BigInt(10_000_001),
      autoTopUpThresholdMicros: BigInt(2_500_001),
      autoTopUpMonthlyLimitMicros: BigInt(10_000_000_000),
    };
    await db.update(tables.organization).set(settings).where(eq(tables.organization.id, id)).returning().then(([row]) => requireRow(row));
    const updated = await post("/organization/update", { organizationId: id, data: { name: "Updated team" } }, { cookie });
    assert.equal(updated.status, 200, await updated.clone().text());
    const full = await (await getAuth()).handler(new Request(`${BASE}/api/auth/organization/get-full-organization?organizationId=${id}`, { headers: { cookie } }));
    const list = await (await getAuth()).handler(new Request(`${BASE}/api/auth/organization/list`, { headers: { cookie } }));
    for (const response of [updated, full, list]) {
      assert.equal(response.status, 200, await response.clone().text());
      const body = await response.json();
      const org = Array.isArray(body) ? body.find((row) => row.id === id) : body;
      assert.equal(org.name, "Updated team");
      for (const key of Object.keys(settings)) assert.ok(!Object.hasOwn(org, key), key);
    }
    const org = await db.query.organization.findFirst({ where: { id } }).then(requireRow);
    for (const [key, value] of Object.entries(settings)) assert.equal(org[key as keyof typeof settings], value);
  });

  it("writes the invitation in the inviter's language, whatever page the invite came from", async () => {
    const email = newEmail("inviter");
    const signedIn = await post("/sign-in/email-otp", { email, otp: await mintSignInCode(email), locale: "zh" });
    const cookie = cookieHeader(signedIn);
    const slug = `org-${randomUUID().slice(0, 8)}`;
    const created = await post("/organization/create", { name: "Tea <Co>", slug }, { cookie });
    const org = (await created.json()) as { id: string };
    organizationIds.push(org.id);

    const invite = (target: string, headers: Record<string, string>) =>
      captureEmails(async () => {
        const res = await post("/organization/invite-member", { email: target, role: "member", organizationId: org.id }, { cookie, ...headers });
        assert.equal(res.status, 200, await res.clone().text());
      });
    const zh = await invite(`zh-${randomUUID()}@example.com`, { "accept-language": "en" });
    assert.equal(zh.length, 1);
    assert.match(zh[0]!.subject, /邀请你加入 Waka 上的团队「Tea <Co>」$/);
    assert.ok(!/invited/.test(zh[0]!.text));

    await post("/update-user", { locale: "en" }, { cookie });
    const en = await invite(`en-${randomUUID()}@example.com`, { cookie: `${cookie}; waka_locale=zh` });
    assert.match(en[0]!.subject, /invited you to join Tea <Co> on Waka$/);
    assert.ok(!hasChinese(en[0]!.text));

    // The inviter has no account language. Use the language of the page that sent the invitation request.
    await post("/update-user", { locale: null }, { cookie });
    const fallback = await invite(`fb-${randomUUID()}@example.com`, { cookie: `${cookie}; waka_locale=zh` });
    assert.match(fallback[0]!.subject, /邀请你加入/);
  });

  it("sets waka_meta_reg only on new public sign-ups when Meta Pixel is enabled", async () => {
    const previousPixel = process.env.NEXT_PUBLIC_META_PIXEL_ID;
    const hasMetaRegCookie = (res: Response) =>
      res.headers.getSetCookie().some((cookie) => /^waka_meta_reg=1(?:;|$)/.test(cookie));
    try {
      delete process.env.NEXT_PUBLIC_META_PIXEL_ID;
      const offEmail = newEmail("meta-off");
      const offRes = await post("/sign-in/email-otp", { email: offEmail, otp: await mintSignInCode(offEmail) }, { referer: `${BASE}/login` });
      assert.equal(offRes.status, 200);
      assert.equal(hasMetaRegCookie(offRes), false, "must not set cookie when NEXT_PUBLIC_META_PIXEL_ID is unset");

      process.env.NEXT_PUBLIC_META_PIXEL_ID = "123456789012345";
      const pubEmail = newEmail("meta-pub");
      const pubRes = await post("/sign-in/email-otp", { email: pubEmail, otp: await mintSignInCode(pubEmail) }, { referer: `${BASE}/login` });
      assert.equal(pubRes.status, 200);
      assert.equal(hasMetaRegCookie(pubRes), true, "new public sign-up must set waka_meta_reg=1");
      assert.ok(
        pubRes.headers.getSetCookie().some((cookie) => cookie.startsWith("waka_meta_reg=1;") && !/HttpOnly/i.test(cookie)),
        "waka_meta_reg must be readable by browser JS to fire and clear",
      );

      // Returning sign-in for the same account must not re-set the registration cookie.
      const returnRes = await post("/sign-in/email-otp", { email: pubEmail, otp: await mintSignInCode(pubEmail) }, { referer: `${BASE}/login` });
      assert.equal(returnRes.status, 200);
      assert.equal(hasMetaRegCookie(returnRes), false, "returning sign-in must not set waka_meta_reg");

      // Private invite sign-up must not set the registration cookie.
      const privEmail = newEmail("meta-invite");
      const privRes = await post("/sign-in/email-otp", { email: privEmail, otp: await mintSignInCode(privEmail) }, { referer: `${BASE}/invite/inv_secret_123` });
      assert.equal(privRes.status, 200);
      assert.equal(hasMetaRegCookie(privRes), false, "private invite sign-up must not set waka_meta_reg");
    } finally {
      if (previousPixel === undefined) delete process.env.NEXT_PUBLIC_META_PIXEL_ID;
      else process.env.NEXT_PUBLIC_META_PIXEL_ID = previousPixel;
    }
  });
});
