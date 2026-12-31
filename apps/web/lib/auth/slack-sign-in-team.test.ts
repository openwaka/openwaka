import { db, ensureChat, publishDoc, requireRow, reserveSiteDoc, sealChannelSecret, tables } from "@waka/db";
import { MemoryBlobStore } from "@waka/db/testing";
import { eq, inArray } from "drizzle-orm";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, before, test, type TestContext } from "node:test";

import { placeholderEmail, scheduledSlackMember } from "../../agent/lib/slack-member";
import { GET as readDoc } from "../../app/api/docs/[docId]/route";
import { GET as readSlackWorkspace } from "../../app/api/docs/[docId]/slack-workspace/route";
import { captureProductEvents, ownProperties } from "../analytics/capture-fixture";
import { workspaceBlobStore } from "../api/blob-runtime";
import { invalidateSlackConnections } from "../slack-connection";
import { getAuth, resetAuthForTests } from "./auth";
import { mintSignInCode } from "./sign-in-code";

const base = "https://app.example.test";
const saved = { ...process.env };
const slackTeamId = "TSIGNIN";
const slackUserId = "UMEMBER";
const userIds = new Set<string>();
const emails = new Set<string>();
const teamIds = new Set<string>();
let blobs: string;

function newEmail(label: string) {
  const email = `${label}-${randomUUID()}@example.test`;
  emails.add(email);
  return email;
}

async function addUser(email = newEmail("user")) {
  const id = randomUUID();
  await db.insert(tables.user).values({ id, name: "Existing", email, emailVerified: true });
  userIds.add(id);
  return id;
}

async function addMember(organizationId: string, userId: string, role = "member") {
  await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role });
}

/** A team with one admin. Its Slack workspace is connected unless `connected` is false. */
async function addTeam({ connected = true } = {}) {
  const adminEmail = newEmail("admin");
  const adminId = await addUser(adminEmail);
  const id = randomUUID();
  await db.insert(tables.organization).values({ id, name: "Connected team", slug: id });
  teamIds.add(id);
  await addMember(id, adminId, "admin");
  if (connected) await connect(id, adminId);
  return { id, adminId, adminEmail };
}

/** Someone who has only used Waka in Slack, with a weekly task and a file. */
async function addSlackOnly(organizationId: string) {
  const userId = randomUUID();
  userIds.add(userId);
  await db.insert(tables.user).values({ id: userId, name: "Mia Member", email: placeholderEmail(slackTeamId, slackUserId), emailVerified: false });
  const [{ id: memberId }] = await db.insert(tables.member).values({ id: randomUUID(), organizationId, userId, role: "member" }).returning();
  const chat = await ensureChat({ organizationId, platform: "slack", chatType: "p2p", channelId: "DMIA", threadRootId: memberId });
  const reminderId = randomUUID();
  await db.insert(tables.reminder).values({ id: reminderId, organizationId, createdByUserId: userId, chatId: chat.id, title: "Weekly report",
    instruction: "Send it", kind: "weekly", weekdays: [1], minuteOfDay: 540, timeZone: "UTC", visibility: "personal" });
  await workspaceBlobStore().objects().put(`${organizationId}/member/${userId}/notes.txt`, Buffer.from("Slack notes"));
  return { userId, memberId, reminderId };
}

/** The Slack-only account is gone, and its task can still find its creator in Slack, which every delivery there checks. */
async function assertMerged(team: string, from: { userId: string; reminderId: string }, to: { userId: string; memberId: string; email: string }) {
  assert.equal(await db.query.user.findFirst({ where: { id: from.userId } }), undefined);
  const reminder = await db.query.reminder.findFirst({ where: { id: from.reminderId }, with: { chat: true } }).then(requireRow);
  assert.deepEqual([reminder.createdByUserId, reminder.chat?.threadRootId], [to.userId, to.memberId]);
  assert.equal((await scheduledSlackMember("xoxb-team", slackTeamId, team, to.email))?.id, to.memberId);
}

async function assertNotMerged(from: { userId: string; memberId: string; reminderId: string }, message: string) {
  assert.equal((await db.query.member.findFirst({ where: { id: from.memberId } }))?.userId, from.userId, message);
  assert.equal((await db.query.reminder.findFirst({ where: { id: from.reminderId } }))?.createdByUserId, from.userId, message);
}

async function connect(organizationId: string, createdById: string) {
  await db.insert(tables.slackConnection).values({
    organizationId, slackTeamId, slackTeamName: "Acme", botUserId: "UBOT", appId: "ASIGNIN", createdById, botTokenSealed: sealChannelSecret("xoxb-team"),
  });
}

type SlackAnswers = {
  /** Fields of the OpenID Connect profile to replace. */
  openid?: Record<string, unknown>;
  /** Fields of the `users.info` user to replace. */
  user?: Record<string, unknown>;
  /** Replaces the whole `users.info` answer. */
  usersInfo?: () => Response | Promise<Response>;
};

/** Slack's sign-in and Web API answers for one person. Returns the `users.info` calls Waka made. */
function slackApi(t: TestContext, email: string, { openid, user, usersInfo }: SlackAnswers = {}) {
  const lookups: string[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    assert.equal(url.origin, "https://slack.com");
    if (url.pathname === "/api/openid.connect.token") return Response.json({ ok: true, access_token: "xoxp-person", token_type: "Bearer" });
    if (url.pathname === "/api/openid.connect.userInfo") {
      assert.equal(request.headers.get("authorization"), "Bearer xoxp-person");
      return Response.json({
        ok: true, sub: slackUserId, "https://slack.com/user_id": slackUserId, "https://slack.com/team_id": slackTeamId,
        email, email_verified: true, name: "Mia Member", ...openid,
      });
    }
    assert.ok(["/api/users.info", "/api/users.lookupByEmail"].includes(url.pathname), url.pathname);
    assert.equal(request.headers.get("authorization"), "Bearer xoxb-team");
    lookups.push(await request.text());
    return usersInfo ? usersInfo() : Response.json({ ok: true, user: {
      id: slackUserId, team_id: slackTeamId, deleted: false, is_bot: false, is_app_user: false, is_restricted: false, is_ultra_restricted: false,
      is_email_confirmed: true, profile: { email, real_name: "Mia Member" }, ...user,
    } });
  });
  return lookups;
}

const cookies = (response: Response) => response.headers.getSetCookie().map((line) => line.split(";")[0]!).join("; ");

/** Press Continue with Slack and come back approved. Every sign-in in this file must succeed, whatever happens to the team. */
async function signInWithSlack(email: string) {
  const auth = await getAuth();
  const started = await auth.handler(new Request(`${base}/api/auth/sign-in/social`, {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ provider: "slack", callbackURL: "/login?done=1", errorCallbackURL: "/login" }),
  }));
  assert.equal(started.status, 200, await started.clone().text());
  const state = new URL((await started.json()).url).searchParams.get("state")!;
  const finished = await auth.handler(new Request(`${base}/api/auth/callback/slack?${new URLSearchParams({ code: "code", state })}`, {
    headers: { cookie: cookies(started) },
  }));
  assert.deepEqual([finished.status, finished.headers.get("location")], [302, "/login?done=1"]);
  const cookie = cookies(finished);
  const session = await auth.api.getSession({ headers: new Headers({ cookie }) });
  assert.equal(session?.user.email, email);
  const teams = await db.query.member.findMany({ where: { userId: session.user.id }, columns: { organizationId: true, role: true } });
  return { cookie, userId: session.user.id, activeTeam: session.session.activeOrganizationId ?? null, teams };
}

/** The workspace Slack is asked to open for a sign-in that returns to `callbackURL`. */
async function requestedWorkspace(callbackURL: string, provider = "slack") {
  const started = await (await getAuth()).handler(new Request(`${base}/api/auth/sign-in/social`, {
    method: "POST", headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ provider, callbackURL, errorCallbackURL: "/login" }),
  }));
  assert.equal(started.status, 200, await started.clone().text());
  return new URL((await started.json()).url).searchParams.get("team");
}

async function assertStaysOut(email: string, message = "joins no team") {
  const { activeTeam, teams } = await signInWithSlack(email);
  assert.deepEqual({ activeTeam, teams }, { activeTeam: null, teams: [] }, message);
}

before(async () => {
  blobs = await mkdtemp(join(tmpdir(), "slack-sign-in-"));
  Object.assign(process.env, {
    CHANNEL_SECRET_KEY: "slack-sign-in-team-test-key", BETTER_AUTH_URL: base, BETTER_AUTH_SECRET: "local-test-secret-at-least-32-chars",
    SLACK_CLIENT_ID: "local-client", SLACK_CLIENT_SECRET: "local-secret", WAKA_MULTI_TEAM: "1", WAKA_LOCAL_BLOB_DIR: blobs,
  });
  delete process.env.DUB_API_KEY;
  resetAuthForTests();
});

afterEach(async () => {
  if (teamIds.size) await db.delete(tables.organization).where(inArray(tables.organization.id, [...teamIds]));
  if (userIds.size) await db.delete(tables.user).where(inArray(tables.user.id, [...userIds]));
  if (emails.size) await db.delete(tables.user).where(inArray(tables.user.email, [...emails]));
  for (const created of [teamIds, userIds, emails]) created.clear();
  invalidateSlackConnections();
});

after(async () => {
  for (const name of Object.keys(process.env)) if (!(name in saved)) delete process.env[name];
  Object.assign(process.env, saved);
  resetAuthForTests();
  await rm(blobs, { recursive: true, force: true });
  await db.$client.end();
});

test("a full workspace member's first Slack sign-in joins the connected team and opens its Docs", async (t) => {
  const team = await addTeam();
  const { doc } = await publishDoc({
    actor: { organizationId: team.id, userId: team.adminId }, blobs: new MemoryBlobStore(), title: "Launch plan",
    source: Buffer.from("Plan"), assets: [], attachments: [], bytes: Buffer.from('<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Plan</title></head><body>Plan</body></html>'),
  });
  const open = (cookie = "") => readDoc(new Request(`${base}/api/docs/${doc.id}`, { headers: { cookie } }), { params: Promise.resolve({ docId: doc.id }) });
  assert.equal((await open()).status, 404);

  const email = newEmail("first");
  const lookups = slackApi(t, email, { user: { profile: { email: ` ${email.toUpperCase()} ` } } });
  const events = captureProductEvents(t);
  const { cookie, userId, activeTeam, teams } = await signInWithSlack(email);
  assert.deepEqual(teams, [{ organizationId: team.id, role: "member" }]);
  assert.equal(activeTeam, team.id);
  assert.equal(lookups.length, 1);
  assert.match(lookups[0], new RegExp(slackUserId));

  const opened = await open(cookie);
  assert.equal(opened.status, 200);
  const { title, visibility, member } = await opened.json();
  assert.deepEqual({ title, visibility, member }, { title: "Launch plan", visibility: "team", member: true });

  const sent = [await events.next(), await events.next(), await events.next()];
  const joined = requireRow(sent.find(({ event }) => event === "waka_channel_member_joined"));
  assert.equal(joined.distinct_id, userId);
  assert.deepEqual(ownProperties(joined), { product: "waka", source: "slack", org_id: team.id, channel: "slack", account_kind: "account" });

  // Signing in again finds the membership without asking Slack, and counts nobody twice.
  const again = await signInWithSlack(email);
  assert.deepEqual([again.userId, again.activeTeam, again.teams], [userId, team.id, teams]);
  assert.equal(lookups.length, 1);
  assert.equal((await events.next()).event, "waka_signed_in");
  await events.none();
});

test("a returning Slack account joins once its workspace is connected, and keeps its other team", async (t) => {
  const team = await addTeam({ connected: false });
  const email = newEmail("returning");
  const lookups = slackApi(t, email);
  await assertStaysOut(email, "an unconnected workspace joins no team");
  assert.deepEqual(lookups, []);

  const { id: userId } = await db.query.user.findFirst({ where: { email } }).then(requireRow);
  const own = await addTeam({ connected: false });
  await addMember(own.id, userId, "admin");
  await connect(team.id, team.adminId);
  const { activeTeam, teams } = await signInWithSlack(email);
  assert.equal(activeTeam, team.id);
  assert.deepEqual(new Map(teams.map(({ organizationId, role }) => [organizationId, role])), new Map([[own.id, "admin"], [team.id, "member"]]));
});

test("a sign-in that returns to a Doc opens the Slack workspace of the Doc's team", async () => {
  const team = await addTeam();
  const unconnected = await addTeam({ connected: false });
  const doc = async (organizationId: string) => {
    const id = randomUUID();
    await db.insert(tables.doc).values({ id, organizationId, title: "Plan" });
    return id;
  };
  const id = await doc(team.id);
  for (const path of [`/p/${id}`, `/p/${id}?version=2`]) {
    assert.equal(await requestedWorkspace(path), slackTeamId, path);
    assert.equal(await requestedWorkspace(`/login?next=${encodeURIComponent(path)}`), slackTeamId, path);
  }
  for (const path of ["/login", "/login?next=%2Fchat", `/p/${await doc(unconnected.id)}`, `/p/${randomUUID()}`, "/p/"]) {
    assert.equal(await requestedWorkspace(path), null, path);
  }
});

test("only someone Slack confirms as a full member is told which workspace opens a Doc", async (t) => {
  const team = await addTeam();
  const email = newEmail("reader");
  let answer: SlackAnswers = {};
  const user = { id: slackUserId, team_id: slackTeamId, deleted: false, is_bot: false, is_app_user: false, is_restricted: false, is_ultra_restricted: false, is_email_confirmed: true, profile: { email } };
  const lookups = slackApi(t, email, { openid: { "https://slack.com/team_id": "TOTHER" }, usersInfo: () => answer.usersInfo?.() ?? Response.json({ ok: true, user: { ...user, ...answer.user } }) });
  // Slack signed them in to another workspace that no team is connected to, as happens with one email in two workspaces.
  const { cookie, userId, teams } = await signInWithSlack(email);
  assert.deepEqual(teams, []);
  const doc = async (visibility: "team" | "specific" = "team") => {
    const id = randomUUID();
    await db.insert(tables.doc).values({ id, organizationId: team.id, title: "Plan", visibility });
    return id;
  };
  const workspace = async (docId: string, headers: HeadersInit = { cookie }) => {
    const response = await readSlackWorkspace(new Request(`${base}/api/docs/${docId}/slack-workspace`, { headers }), { params: Promise.resolve({ docId }) });
    assert.equal(response.status, 200);
    return (await response.json()).name;
  };
  const id = await doc();
  assert.equal(await workspace(id), "Acme");
  assert.equal(new URLSearchParams(lookups.at(-1)).get("email"), email);

  const asked = lookups.length;
  assert.equal(await workspace(id, {}), null, "signed out");
  assert.equal(await workspace(randomUUID()), null, "no such Doc");
  assert.equal(await workspace(await doc("specific")), null, "a Doc shared with specific people");
  assert.equal(lookups.length, asked, "Slack is not asked");

  for (const [label, next] of Object.entries<SlackAnswers>({
    guest: { user: { is_restricted: true } },
    "unconfirmed email": { user: { is_email_confirmed: false } },
    "another workspace": { user: { team_id: "TOTHER" } },
    "not in Slack": { usersInfo: () => Response.json({ ok: false, error: "users_not_found" }) },
    "Slack error": { usersInfo: () => Response.json({ ok: false, error: "internal_error" }) },
  })) {
    answer = next;
    assert.equal(await workspace(id), null, label);
  }
  answer = {};

  const blocked = { organizationId: team.id, email: placeholderEmail(slackTeamId, slackUserId) };
  await db.insert(tables.slackAutoJoinBlock).values(blocked);
  assert.equal(await workspace(id), null, "removed from the team");
  await db.delete(tables.slackAutoJoinBlock).where(eq(tables.slackAutoJoinBlock.organizationId, team.id));
  assert.equal(await workspace(id), "Acme");
  await addMember(team.id, userId);
  assert.equal(await workspace(id), null, "already on the team");
});

test("an existing admin keeps the admin role", async (t) => {
  const team = await addTeam();
  const lookups = slackApi(t, team.adminEmail);
  const events = captureProductEvents(t);
  const { userId, activeTeam, teams } = await signInWithSlack(team.adminEmail);
  assert.equal(userId, team.adminId);
  assert.equal(activeTeam, team.id);
  assert.deepEqual(teams, [{ organizationId: team.id, role: "admin" }]);
  assert.deepEqual(lookups, []);
  assert.equal((await events.next()).event, "waka_signed_in");
  await events.none();
});

test("signing in with Slack merges what the person did in Slack before they had an account", async (t) => {
  for (const alreadyMember of [false, true]) {
    const team = await addTeam();
    const from = await addSlackOnly(team.id);
    const email = newEmail("merged");
    const userId = await addUser(email);
    if (alreadyMember) await addMember(team.id, userId, "admin");
    const own = await db.query.member.findFirst({ where: { organizationId: team.id, userId } });
    const objects = workspaceBlobStore().objects();
    const file = (path: string) => `${team.id}/member/${userId}/${path}`;
    await objects.put(file("notes.txt"), Buffer.from("web notes"));

    slackApi(t, email);
    const signedIn = await signInWithSlack(email);
    assert.deepEqual([signedIn.userId, signedIn.activeTeam], [userId, team.id]);
    assert.deepEqual(signedIn.teams, [{ organizationId: team.id, role: alreadyMember ? "admin" : "member" }]);
    await assertMerged(team.id, from, { userId, memberId: own?.id ?? from.memberId, email });
    assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, team.id)), 2);
    const text = async (path: string) => Buffer.from((await objects.get(file(path)))!.bytes).toString();
    assert.deepEqual([await text("notes.txt"), await text("from-slack/notes.txt")], ["web notes", "Slack notes"]);
    for await (const left of objects.list(`${team.id}/member/${from.userId}/`)) assert.fail(left.key);
    await db.delete(tables.organization).where(eq(tables.organization.id, team.id));
    // The Slack login stays with the account it opened, so the next round needs a new one.
    await db.delete(tables.user).where(eq(tables.user.id, userId));
    invalidateSlackConnections();
  }
});

test("joining by invitation or link merges the Slack-only account without a Slack sign-in", async (t) => {
  const auth = await getAuth();
  for (const way of ["invitation", "link"]) {
    const team = await addTeam();
    const from = await addSlackOnly(team.id);
    const email = newEmail(way);
    slackApi(t, email);
    const response = await auth.api.signInEmailOTP({ body: { email, otp: await mintSignInCode(email), name: "Mia" }, asResponse: true });
    const userId = (await db.query.user.findFirst({ where: { email } }).then(requireRow)).id;
    if (way === "link") await auth.api.addMember({ body: { organizationId: team.id, userId, role: "member" } });
    else {
      const invitationId = randomUUID();
      await db.insert(tables.invitation).values({ id: invitationId, organizationId: team.id, email, role: "member", status: "pending",
        inviterId: team.adminId, expiresAt: new Date(Date.now() + 60_000) });
      await auth.api.acceptInvitation({ body: { invitationId }, headers: new Headers({ cookie: cookies(response) }) });
    }
    const member = await db.query.member.findFirst({ where: { organizationId: team.id, userId } }).then(requireRow);
    await assertMerged(team.id, from, { userId, memberId: member.id, email });
    await db.delete(tables.organization).where(eq(tables.organization.id, team.id));
    invalidateSlackConnections();
  }
});

test("a Slack-only account stays apart until Slack confirms the same person, and the team still opens", async (t) => {
  const team = await addTeam();
  const from = await addSlackOnly(team.id);
  const email = newEmail("apart");
  const userId = await addUser(email);
  await addMember(team.id, userId);
  const logged = t.mock.method(console, "error", () => {});
  for (const [reason, answers] of Object.entries({
    "different email": { user: { profile: { email: "someone-else@example.test" } } },
    "unconfirmed email": { user: { is_email_confirmed: false } },
    "guest": { user: { is_restricted: true } },
    "Slack failure": { usersInfo: () => Response.json({ ok: false, error: "internal_error" }) },
  } satisfies Record<string, SlackAnswers>)) {
    slackApi(t, email, answers);
    const signedIn = await signInWithSlack(email);
    assert.deepEqual([signedIn.userId, signedIn.activeTeam], [userId, team.id], reason);
    await assertNotMerged(from, reason);
  }
  assert.deepEqual(logged.mock.calls.map(({ arguments: [line] }) => JSON.parse(String(line)).event), ["waka.slack_merge.failed"]);
});

test("someone who may not join keeps their Slack-only account as it is", async (t) => {
  const team = await addTeam();
  const from = await addSlackOnly(team.id);
  const email = newEmail("removed-with-slack-only");
  await db.insert(tables.slackAutoJoinBlock).values({ organizationId: team.id, email });
  slackApi(t, email);
  await assertStaysOut(email);
  await assertNotMerged(from, "removed");

  await db.delete(tables.slackAutoJoinBlock).where(eq(tables.slackAutoJoinBlock.organizationId, team.id));
  const users = Array.from({ length: 99 }, () => { const id = randomUUID(); return { id, name: id, email: `${id}@example.test`, emailVerified: true }; });
  for (const { id } of users) userIds.add(id);
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(({ id: userId }) => ({ id: randomUUID(), organizationId: team.id, userId, role: "member" })));
  await assertStaysOut(email);
  await assertNotMerged(from, "no free seat");
});

test("only a full member of the workspace with the same confirmed email joins", async (t) => {
  await addTeam();
  for (const [reason, answers] of Object.entries({
    "multi-channel guest": { user: { is_restricted: true } },
    "single-channel guest": { user: { is_restricted: true, is_ultra_restricted: true } },
    "guest flag missing": { user: { is_restricted: undefined } },
    "external Slack Connect user": { user: { is_external: true } },
    "stranger": { user: { is_stranger: true } },
    "deactivated user": { user: { deleted: true } },
    "bot": { user: { is_bot: true } },
    "another workspace": { user: { team_id: "TOTHER" } },
    "another user": { user: { id: "UOTHER" } },
    "unconfirmed email": { user: { is_email_confirmed: false } },
    "confirmation missing": { user: { is_email_confirmed: undefined } },
    "different email": { user: { profile: { email: "someone-else@example.test" } } },
    "hidden email": { user: { profile: {} } },
  } satisfies Record<string, SlackAnswers>)) {
    const email = newEmail("refused");
    const lookups = slackApi(t, email, answers);
    await assertStaysOut(email, reason);
    assert.equal(lookups.length, 1, reason);
    await db.delete(tables.user).where(eq(tables.user.email, email));
  }

  // Slack did not verify the address it signed this person in with, whether the account is new or already verified.
  for (const existing of [false, true]) {
    const email = newEmail("unverified");
    if (existing) {
      await db.insert(tables.account).values({ id: randomUUID(), providerId: "slack", accountId: slackUserId, userId: await addUser(email), updatedAt: new Date() });
    }
    const lookups = slackApi(t, email, { openid: { email_verified: false } });
    await assertStaysOut(email);
    assert.deepEqual(lookups, []);
    await db.delete(tables.user).where(eq(tables.user.email, email));
  }
});

test("someone an admin removed does not come back by signing in with Slack", async (t) => {
  const team = await addTeam();
  for (const blocked of [(email: string) => email, () => placeholderEmail(slackTeamId, slackUserId)]) {
    const email = newEmail("removed");
    await db.insert(tables.slackAutoJoinBlock).values({ organizationId: team.id, email: blocked(email) });
    const lookups = slackApi(t, email);
    await assertStaysOut(email);
    assert.deepEqual(lookups, []);
    await db.delete(tables.slackAutoJoinBlock).where(eq(tables.slackAutoJoinBlock.organizationId, team.id));
    await db.delete(tables.user).where(eq(tables.user.email, email));
  }

  // The removal commits while Slack is still answering.
  const email = newEmail("removed-meanwhile");
  const profile = { id: slackUserId, team_id: slackTeamId, is_restricted: false, is_email_confirmed: true, profile: { email } };
  slackApi(t, email, { usersInfo: async () => {
    await db.insert(tables.slackAutoJoinBlock).values({ organizationId: team.id, email });
    return Response.json({ ok: true, user: profile });
  } });
  await assertStaysOut(email);
});

test("a full team admits nobody else, and Slack-only and Teams-only members do not use its seats", async (t) => {
  const team = await addTeam();
  const users = Array.from({ length: 100 }, (_, index) => {
    const id = randomUUID();
    return { id, name: id, email: index < 98 ? `${id}@example.test` : index === 98 ? placeholderEmail(slackTeamId, "USLACKONLY") : `${id}@teams.invalid`, emailVerified: index < 98 };
  });
  for (const { id } of users) userIds.add(id);
  await db.insert(tables.user).values(users);
  await db.insert(tables.member).values(users.map(({ id: userId }) => ({ id: randomUUID(), organizationId: team.id, userId, role: "member" })));

  // 99 members with an account and two channel-only members leave one seat.
  const last = newEmail("last-seat");
  slackApi(t, last);
  assert.deepEqual((await signInWithSlack(last)).teams, [{ organizationId: team.id, role: "member" }]);
  const email = newEmail("no-seat");
  slackApi(t, email, { openid: { "https://slack.com/user_id": "UNOSEAT" }, user: { id: "UNOSEAT" } });
  await assertStaysOut(email);
  assert.equal(await db.$count(tables.member, eq(tables.member.organizationId, team.id)), 102);
});

test("a Slack failure never blocks the sign-in", async (t) => {
  await addTeam();
  const logged = t.mock.method(console, "error", () => {});
  const failures = [
    () => Response.json({ ok: false, error: "token_revoked" }),
    () => Response.json({ ok: false, error: "ratelimited" }, { status: 429, headers: { "retry-after": "30" } }),
    () => { throw new TypeError("fetch failed"); },
  ];
  for (const usersInfo of failures) {
    const email = newEmail("slack-down");
    slackApi(t, email, { usersInfo });
    await assertStaysOut(email);
    await db.delete(tables.user).where(eq(tables.user.email, email));
  }
  const events = logged.mock.calls.map(({ arguments: [line] }) => JSON.parse(String(line)).event);
  assert.deepEqual(events, failures.map(() => "waka.slack_sign_in_team.failed"));
});

test("joining through Slack updates the team's Sites without waiting for hosting", { timeout: 20_000 }, async t => {
  const team = await addTeam();
  const site = await reserveSiteDoc({ organizationId: team.id, userId: team.adminId }, "Portal");
  t.mock.property(process, "env", { ...process.env, WAKA_SITES_NEON_ORG_ID: "org", WAKA_SITES_NEON_API_KEY: "fake",
    WAKA_SITES_VERCEL_TOKEN: "fake", WAKA_SITES_VERCEL_TEAM_ID: "team" });
  const email = newEmail("site-reader");
  slackApi(t, email);
  const slack = globalThis.fetch, synced = Promise.withResolvers<string>();
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname !== "console.neon.tech") return slack(input, init);
    synced.resolve(url.searchParams.get("search")!);
    return new Response(null, { status: 503 });
  });
  assert.equal((await signInWithSlack(email)).activeTeam, team.id);
  assert.equal(await synced.promise, "waka-site-" + site.id);
});

test("sign-in keeps the callback address registered in Slack after a domain change", async (t) => {
  t.mock.property(process, "env", { ...process.env, WAKA_SLACK_CALLBACK_ORIGIN: "https://old.example.org" });
  resetAuthForTests();
  t.after(resetAuthForTests);
  const email = `moved-${randomUUID()}@example.test`;
  emails.add(email);
  slackApi(t, email);
  const answer = globalThis.fetch;
  const sent: (string | null)[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init);
    if (request.url.endsWith("/openid.connect.token")) sent.push(new URLSearchParams(await request.clone().text()).get("redirect_uri"));
    return answer(request);
  });
  const auth = await getAuth();
  const started = await auth.handler(new Request(`${base}/api/auth/sign-in/social`, {
    method: "POST", headers: { "content-type": "application/json", origin: base }, body: JSON.stringify({ provider: "slack", callbackURL: "/login" }),
  }));
  sent.push(new URL((await started.json()).url).searchParams.get("redirect_uri"));
  await signInWithSlack(email);
  assert.deepEqual(sent, Array(2).fill("https://old.example.org/api/auth/callback/slack"));
});
