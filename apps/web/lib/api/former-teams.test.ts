import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, describe, it } from "node:test";
import {
  CHARGE_ROW_ID_PREFIX, conversationFilePrefix, db, DOC_REQUEST_PREFIX, ensureChat, eveMemoryObjectKey, formerTeamIds, GOAL_PLAN_PREFIX, privateChatPrefix, requireRow,
  retryPrivateStorageCleanup, sealChannelSecret, tables, transaction, UNATTRIBUTED_CHARGE_CHANNEL, webConversationThreadId, webThreadId,
} from "@waka/db";
import { dropTestOrgs, MemoryBlobStore, seedWebConversation, webConversation } from "@waka/db/testing";
import { and, eq, inArray, like, or, sql } from "drizzle-orm";

import { DELETE as deleteMe } from "../../app/api/me/route";
import { DELETE as deleteOrg } from "../../app/api/orgs/[orgId]/route";
import { getAuth, resetAuthForTests } from "../auth/auth";
import { mergeChannelMember } from "../auth/channel-member-merge";
import { mintSignInCode } from "../auth/sign-in-code";
import { saveStoppedRequest } from "../stopped-requests";
import { saveWaitingApproval } from "../waiting-approvals";
import { setDeletionDepsForTests } from "./deletion";

process.env.BETTER_AUTH_SECRET ||= "local-test-secret-at-least-32-chars";
process.env.BETTER_AUTH_URL ||= "http://localhost:3000";
process.env.WAKA_MULTI_TEAM = "1";
resetAuthForTests();

const emails: string[] = [], orgs: string[] = [];
let store = new MemoryBlobStore();

afterEach(() => {
  setDeletionDepsForTests(null);
  store = new MemoryBlobStore();
});
after(async () => {
  await dropTestOrgs(orgs);
  await db.delete(tables.user).where(inArray(tables.user.email, emails));
  await db.$client.end();
});

type Person = { userId: string; email: string; headers: Headers };

async function signUp(name: string): Promise<Person> {
  const email = `waka.${name}.${randomUUID()}@example.com`;
  emails.push(email);
  const response = await (await getAuth()).api.signInEmailOTP({ body: { email, otp: await mintSignInCode(email), name }, asResponse: true });
  assert.equal(response.status, 200);
  const { id: userId } = await db.query.user.findFirst({ where: { email } }).then(requireRow);
  return { email, userId, headers: new Headers({ cookie: response.headers.getSetCookie().map((value) => value.split(";")[0]).join("; ") }) };
}

async function createTeam(admin: Person): Promise<string> {
  const { id } = await (await getAuth()).api.createOrganization({ body: { name: "Team", slug: `t-${randomUUID()}` }, headers: admin.headers }).then((org) => org!);
  orgs.push(id);
  return id;
}

const join = async (organizationId: string, { userId }: Person) =>
  (await (await getAuth()).api.addMember({ body: { organizationId, userId, role: "member" } }))!.id;
const leave = async (organizationId: string, person: Person) =>
  (await getAuth()).api.leaveOrganization({ body: { organizationId }, headers: person.headers });
const remove = async (organizationId: string, memberIdOrEmail: string, admin: Person) =>
  (await getAuth()).api.removeMember({ body: { organizationId, memberIdOrEmail }, headers: admin.headers });

/** `blobStore: null` is a deletion whose storage cleanup never ran. */
async function deleteAccount(person: Person, blobStore: MemoryBlobStore | null = store) {
  const disconnected: string[] = [];
  setDeletionDepsForTests({
    blobStore, emailConfigured: false,
    projectClient: { projectId: "proj_test", disconnect: async (input) => { disconnected.push(input.connectedAccountId); } },
  });
  const headers = new Headers(person.headers);
  headers.set("content-type", "application/json");
  const response = await deleteMe(new Request("http://localhost/api/me", {
    method: "DELETE", headers, body: JSON.stringify({ confirmText: "DELETE", acknowledgeOrgsToDelete: [] }),
  }));
  assert.equal(response.status, 200, await response.clone().text());
  const cookies = response.headers.getSetCookie().map(cookie => cookie.split("=")[0]);
  assert.deepEqual(cookies, ["better-auth.session_token", "better-auth.session_data", "better-auth.dont_remember"]);
  assert.equal(await db.$count(tables.user, eq(tables.user.id, person.userId)), 0);
  return disconnected;
}

async function deleteTeam(organizationId: string, admin: Person) {
  setDeletionDepsForTests({
    blobStore: store, emailConfigured: false, projectClient: { projectId: "proj_test", disconnect: async () => {} },
  });
  const headers = new Headers(admin.headers);
  headers.set("content-type", "application/json");
  const response = await deleteOrg(new Request(`http://localhost/api/orgs/${organizationId}`, {
    method: "DELETE", headers, body: JSON.stringify({ confirmName: "Team" }),
  }), { params: Promise.resolve({ orgId: organizationId }) });
  assert.equal(response.status, 200, await response.clone().text());
}

async function storageKeys(): Promise<string[]> {
  const keys: string[] = [];
  for await (const { key } of store.objects().list("")) keys.push(key);
  return keys.sort();
}

/** What the scheduled worker does with the targets of these teams. One run takes a few of them. */
async function finishCleanup(...names: string[]) {
  const cache = tables.chatStateCache;
  for (;;) {
    const queued = await db.select({ id: cache.cacheKey }).from(cache).where(and(eq(cache.keyPrefix, "openwaka:private-storage-cleanup"),
      or(...names.map((name) => like(cache.value, `%${name}%`))))).limit(10);
    if (!queued.length) return;
    await retryPrivateStorageCleanup(() => store.objects(), { ids: queued.map(({ id }) => id), now: new Date(Date.now() + 3_600_000) });
  }
}

/** Every row of every table that names one of these IDs, as text. */
async function rowsNaming(...ids: string[]): Promise<string[]> {
  const names = await db.execute<{ name: string }>(sql`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public'`, "objects");
  const found = await Promise.all(names.map(async ({ name }) => (await db.execute<{ row: string }>(sql`
    SELECT row FROM (SELECT to_jsonb(t)::text AS row FROM ${sql.identifier(name)} t) r
    WHERE row LIKE ANY (ARRAY[${sql.join(ids.map((id) => sql`${`%${id}%`}`), sql`, `)}])
  `, "objects")).map(({ row }) => `${name} ${row}`)));
  return found.flat().sort();
}

const once = { kind: "once", localStart: new Date("2027-06-01T10:00:00Z"), timeZone: "UTC" } as const;

/** What one membership holds in a team: everything private, and what the member shared. */
async function seedMembership(organizationId: string, memberId: string, { userId }: Pick<Person, "userId">) {
  const put = (key: string) => store.objects().put(key, Buffer.from("text"), { contentType: "text/plain" });
  const say = async (chatId: string, parts: unknown[] = [{ type: "text", text: "Mine" }], prefix = "") => {
    const id = prefix + randomUUID();
    await db.insert(tables.message).values({ id, turnId: id, organizationId, chatId, role: "user", parts, createdByUserId: userId });
    return id;
  };
  const main = await seedWebConversation(organizationId, memberId);
  await say(main.id);
  const anchor = await say(main.id, [], CHARGE_ROW_ID_PREFIX), charge = randomUUID();
  await db.insert(tables.message).values({ id: charge, turnId: anchor, organizationId, chatId: main.id, role: "assistant", status: "done", parts: [], costMicrosUsd: 70 });
  // In another chat app. Its only sign of the member is what they wrote.
  const direct = await ensureChat({ organizationId, platform: "telegram", channelId: "telegram:" + randomUUID(), threadRootId: memberId, chatType: "p2p" });
  await say(direct.id);
  // A goal nobody was charged for. Its only sign of the member is that they started it.
  const goalThread = webConversationThreadId(memberId, "goal-" + randomUUID());
  const goalChat = await ensureChat({ organizationId, platform: "web", channelId: goalThread, threadRootId: memberId, chatType: "p2p" });
  await db.insert(tables.chatStateLists).values({ keyPrefix: "web", listKey: "msg-history:" + goalThread, value: "{}" });
  const [task, goal] = await db.insert(tables.reminder).values([
    { ...once, organizationId, createdByUserId: userId, title: "My task", instruction: "Check my mail", visibility: "personal", chatId: main.id },
    { ...once, organizationId, createdByUserId: userId, title: "My goal", instruction: "Watch", visibility: "org", chatId: goalChat.id, capMicros: BigInt(1_000_000), contextMode: "conversation" },
  ]).returning();
  await db.insert(tables.chatStateCache).values({ keyPrefix: GOAL_PLAN_PREFIX, cacheKey: goal!.id, value: "[]" });
  const account = "ca_" + randomUUID();
  await db.insert(tables.connection).values({
    organizationId, provider: "linear", accountLabel: account, status: "active", connectedByUserId: userId, ownerMemberId: memberId,
    connectedAccountId: account, remoteProjectId: "proj_test", providerConfigId: "pc_test", remoteUserId: memberId,
  });

  const files = [
    `${organizationId}/member/${userId}/notes.md`, `${organizationId}/uploads/${userId}/${randomUUID()}/0`,
    ...[main.id, goalChat.id].map((id) => `${conversationFilePrefix(organizationId, id)}hash/report.txt`),
    eveMemoryObjectKey("personal", [organizationId, memberId]),
    eveMemoryObjectKey("task", [organizationId, task!.id, "personal", "web", "direct", main.id]),
  ];

  const room = await ensureChat({ organizationId, platform: "slack", channelId: `C${randomUUID()}:1.1`, threadRootId: memberId, chatType: "group" });
  const shared = {
    message: await say(room.id),
    task: (await db.insert(tables.reminder).values({ ...once, organizationId, createdByUserId: userId, title: "Standup", instruction: "Ask", visibility: "org", chatId: room.id }).returning())[0]!.id,
    doc: (await db.insert(tables.doc).values({ organizationId, createdByUserId: userId, title: "Plan", visibility: "specific" }).returning())[0]!.id,
    files: [`${organizationId}/team/workspace/shared.md`, `${organizationId}/team/skills/report/SKILL.md`, eveMemoryObjectKey("organization", [organizationId])],
  };
  await db.insert(tables.docVersion).values({ docId: shared.doc, number: 1, size: 4, sha256: "a", sourceSha256: "a", createdByUserId: userId });
  for (const key of [...files, ...shared.files]) await put(key);

  const chats = [main.id, direct.id, goalChat.id], tasks = [task!.id, goal!.id];
  /** Where private rows are still found. */
  const privateRows = async () => [
    ...(await db.query.chat.findMany({ where: { id: { in: chats } } })).map(({ id }) => id),
    ...(await db.query.reminder.findMany({ where: { id: { in: tasks } } })).map(({ id }) => id),
    ...await webConversation(memberId),
    ...(await db.query.chatStateLists.findMany({ where: { listKey: { like: `%${goalThread}` } } })).map(({ listKey }) => listKey),
    ...(await db.query.chatStateCache.findMany({ where: { cacheKey: goal!.id } })).map(({ keyPrefix }) => keyPrefix),
  ].sort();
  const seeded = await privateRows();
  assert.ok(seeded.length > 15);
  return {
    account, files,
    async assertKept() {
      assert.deepEqual(await privateRows(), seeded, "leaving a team erases nothing");
      const keys = await storageKeys();
      assert.deepEqual(files.filter((key) => !keys.includes(key)), []);
    },
    async assertErased() {
      assert.deepEqual(await privateRows(), []);
      const keys = await storageKeys();
      assert.deepEqual(files.filter((key) => keys.includes(key)), []);
      assert.equal(await db.$count(tables.connection, eq(tables.connection.ownerMemberId, memberId)), 0);
      assert.equal(await db.$count(tables.connectorRevocation, eq(tables.connectorRevocation.connectedAccountId, account)), 0);
      // The team keeps what the chat cost, not what was said.
      const kept = await db.query.message.findMany({ where: { id: { in: [anchor, charge] } }, with: { chat: true } });
      assert.deepEqual(kept.map(({ chat, parts, createdByUserId }) => [chat.channelId, parts, createdByUserId]),
        Array.from({ length: 2 }, () => [UNATTRIBUTED_CHARGE_CHANNEL, [], null]));
    },
    async assertSharedAnonymous() {
      const said = await db.query.message.findFirst({ where: { id: shared.message } });
      assert.deepEqual([said?.parts, said?.createdByUserId], [[{ type: "text", text: "Mine" }], null]);
      const team = await db.query.reminder.findFirst({ where: { id: shared.task } });
      assert.deepEqual([team?.instruction, team?.createdByUserId], ["Ask", null]);
      const doc = await db.query.doc.findFirst({ where: { id: shared.doc }, with: { versions: true } });
      assert.deepEqual([doc?.createdByUserId, doc?.versions.map((version) => version.createdByUserId)], [null, [null]]);
      const keys = await storageKeys();
      assert.deepEqual(shared.files.filter((key) => !keys.includes(key)), []);
    },
  };
}

describe("deleting an account that has left teams", () => {
  for (const how of ["leaves", "is removed"] as const) {
    it(`erases what was private in a team the person ${how}, and keeps what was shared`, async () => {
      const admin = await signUp("admin"), person = await signUp("person");
      const team = await createTeam(admin);
      const memberId = await join(team, person);
      const data = await seedMembership(team, memberId, person);
      if (how === "leaves") await leave(team, person);
      else await remove(team, memberId, admin);
      await data.assertKept();
      assert.deepEqual(await formerTeamIds(person.userId, person.email), [team]);

      const blocked = await db.query.slackAutoJoinBlock.findFirst({ where: { organizationId: team, email: person.email } });
      await db.update(tables.organization).set({ inviteToken: "link-" + team }).where(eq(tables.organization.id, team));
      assert.deepEqual(await deleteAccount(person), [data.account], "the account connected there is revoked");
      await data.assertErased();
      await data.assertSharedAnonymous();
      // Leaving did its part for the team already.
      assert.equal((await db.query.organization.findFirst({ where: { id: team } }))?.inviteToken, "link-" + team);
      assert.deepEqual(await db.query.slackAutoJoinBlock.findFirst({ where: { organizationId: team, email: person.email } }), blocked);
    });
  }

  it("covers two teams the person left, one they came back to, and the one they are still in", async () => {
    const admin = await signUp("admin"), person = await signUp("person");
    const [left, removed, back, current] = [await createTeam(admin), await createTeam(admin), await createTeam(admin), await createTeam(await signUp("other"))];
    const seeds = [];
    for (const team of [left, removed, back, current]) seeds.push(await seedMembership(team, await join(team, person), person));
    await leave(left, person);
    await remove(removed, person.email, admin);
    await leave(back, person);
    const again = await join(back, person);
    seeds.push(await seedMembership(back, again, person));
    assert.deepEqual((await formerTeamIds(person.userId, person.email)).sort(), [left, removed].sort());

    const disconnected = await deleteAccount(person);
    assert.deepEqual(disconnected.sort(), seeds.map(({ account }) => account).sort());
    await finishCleanup(left, removed, back, current, ...seeds.flatMap(({ files }) => files.filter((key) => key.startsWith("_eve-memory/"))));
    for (const data of seeds) {
      await data.assertErased();
      await data.assertSharedAnonymous();
    }
  });

  it("leaves everything of a colleague who left the same team", async () => {
    const admin = await signUp("admin"), person = await signUp("person"), colleague = await signUp("colleague");
    const team = await createTeam(admin);
    const [mine, theirs, adminId] = [await join(team, person), await join(team, colleague), (await db.query.member.findFirst({ where: { userId: admin.userId } }).then(requireRow)).id];
    const data = await seedMembership(team, mine, person);
    // Both only ever wrote or shared under their own name, so each row names at most one of them.
    const others = [await seedMembership(team, theirs, colleague), await seedMembership(team, adminId, admin)];
    await leave(team, person);
    await leave(team, colleague);
    // The person's address was someone else's when that one left a team the person never was in.
    const stranger = await signUp("stranger"), elsewhere = await createTeam(await signUp("other"));
    const strangerId = await join(elsewhere, stranger);
    others.push(await seedMembership(elsewhere, strangerId, stranger));
    await leave(elsewhere, stranger);
    await db.update(tables.slackAutoJoinBlock).set({ email: person.email }).where(eq(tables.slackAutoJoinBlock.organizationId, elsewhere));
    assert.deepEqual((await formerTeamIds(person.userId, person.email)).sort(), [team, elsewhere].sort());

    const chats = await db.query.chat.findMany({ where: { threadRootId: { in: [theirs, adminId, strangerId] } } });
    const names = [colleague.userId, colleague.email, theirs, admin.userId, adminId, elsewhere, stranger.userId, strangerId, ...chats.map(({ id }) => id)];
    const [rows, keys] = [await rowsNaming(...names), await storageKeys()];
    assert.ok(rows.length > 60);
    await deleteAccount(person);
    await data.assertErased();
    assert.deepEqual(await rowsNaming(...names), rows);
    assert.deepEqual(await storageKeys(), keys.filter((key) => !data.files.includes(key)));
    for (const other of others) assert.deepEqual(other.files.filter((key) => !keys.includes(key)), []);
  });

  it("leaves a past membership that cannot be tied to the person with certainty", async () => {
    const admin = await signUp("admin"), person = await signUp("person");
    const team = await createTeam(admin);
    const memberId = await join(team, person);
    await leave(team, person);
    const chat = async (threadRootId: string, authors: (string | null)[], about?: string) => {
      const { id } = await ensureChat({ organizationId: team, platform: "web", channelId: webThreadId(threadRootId, about), threadRootId, chatType: "p2p" });
      for (const createdByUserId of authors) {
        const message = randomUUID();
        await db.insert(tables.message).values({ id: message, turnId: message, organizationId: team, chatId: id, role: "user", parts: [], createdByUserId });
      }
      return id;
    };
    const own = await chat(memberId, [null, person.userId]);
    const mixed = randomUUID(), current = await db.query.member.findFirst({ where: { organizationId: team, userId: admin.userId } }).then(requireRow);
    const kept = [
      await chat(randomUUID(), [person.userId, admin.userId]), await chat(randomUUID(), [null]), await chat(randomUUID(), []),
      await chat(mixed, [person.userId]), await chat(mixed, [admin.userId], "other"),
      await chat(current.id, [person.userId]),
    ];
    await deleteAccount(person);
    assert.deepEqual((await db.query.chat.findMany({ where: { id: { in: [own, ...kept] } } })).map(({ id }) => id).sort(), kept.sort());
  });

  it("has the person's private chats ended in current and former teams, and nobody else's", async () => {
    const admin = await signUp("admin"), person = await signUp("person"), colleague = await signUp("colleague");
    const left = await createTeam(admin), current = await createTeam(await signUp("other"));
    const own: string[] = [], others: string[] = [], session = (mine = true) => {
      const id = `session_${randomUUID()}`;
      (mine ? own : others).push(id);
      return id;
    };
    /** A web chat where Waka wrote in this session, and one in another chat app. */
    const chat = async (organizationId: string, memberId: string, { userId }: Person, [web, app]: string[]) => {
      await seedMembership(organizationId, memberId, { userId });
      const said = (id: string, isMe: boolean) => ({ keyPrefix: "web", listKey: "msg-history:" + webThreadId(memberId), value: JSON.stringify({ id, text: "Which one?", author: { isMe } }) });
      await db.insert(tables.chatStateLists).values([said(`reply:m%3A1:${web}:ask-1`, true), said(`reply:m2:${session(false)}:1`, false), said(`doc-access:${session(false)}`, true)]);
      await db.insert(tables.chatStateCache).values([
        { keyPrefix: privateChatPrefix(memberId), cacheKey: "telegram:" + app, value: sealChannelSecret(JSON.stringify({ sessionId: app })) },
        { keyPrefix: privateChatPrefix(memberId), cacheKey: "slack:unreadable", value: "v1:AAAA" },
      ]);
    };
    await chat(left, await join(left, person), person, [session(), session()]);
    await chat(left, await join(left, colleague), colleague, [session(false), session(false)]);
    await leave(left, person);
    await leave(left, colleague);
    await chat(current, await join(current, person), person, [session(), session()]);
    // Cards that wait: in two direct chats, in a room, in a colleague's goal, and of a scheduled run, which expires by itself.
    const card = { orgId: current, userId: person.userId, channel: "telegram" as const, title: "Send it?", at: new Date().toISOString(), direct: true, room: null, url: null };
    for (const about of [
      { sessionId: session() }, { sessionId: session(), channel: "web" as const, url: "/chat" },
      { sessionId: session(false), direct: false }, { sessionId: session(false), channel: "web" as const, url: "/goals/" + randomUUID() },
      { sessionId: session(false), run: randomUUID() }, { sessionId: session(false), userId: colleague.userId },
    ]) await saveWaitingApproval({ ...card, interactionId: randomUUID(), ...about });

    await deleteAccount(person);
    const queued = await db.query.chatStateCache.findMany({ where: { keyPrefix: "openwaka:session-to-end", cacheKey: { in: [...own, ...others] } } });
    assert.deepEqual(queued.map(({ cacheKey }) => cacheKey).sort(), own.sort());
  });

  it("finishes an interrupted storage cleanup of a former team later", async () => {
    const admin = await signUp("admin"), person = await signUp("person");
    const team = await createTeam(admin);
    const memberId = await join(team, person);
    const data = await seedMembership(team, memberId, person);
    await leave(team, person);
    const keys = await storageKeys();
    await deleteAccount(person, null);
    assert.deepEqual(await storageKeys(), keys, "nothing in storage was reached");

    await finishCleanup(team, eveMemoryObjectKey("personal", [team, memberId]));
    await data.assertErased();
    await data.assertSharedAnonymous();
    assert.deepEqual(await storageKeys(), keys.filter((key) => !data.files.includes(key)));
  });

  it("finds a former team by its invitation, a Doc, an edit of a Doc or a task when nothing else names it", async () => {
    const admin = await signUp("admin"), person = await signUp("person");
    const [invited, wrote, edited, planned, never] = [await createTeam(admin), await createTeam(admin), await createTeam(admin), await createTeam(await signUp("other")), await createTeam(await signUp("another"))];
    await db.insert(tables.invitation).values({ id: randomUUID(), organizationId: invited, email: person.email, status: "accepted", expiresAt: new Date(), inviterId: admin.userId });
    await db.insert(tables.doc).values({ organizationId: wrote, createdByUserId: person.userId, title: "Mine" });
    const [doc] = await db.insert(tables.doc).values({ organizationId: edited, createdByUserId: admin.userId, title: "Theirs" }).returning();
    await db.insert(tables.docVersion).values({ docId: doc!.id, number: 2, size: 1, sha256: "b", sourceSha256: "b", createdByUserId: person.userId });
    await db.insert(tables.reminder).values({ ...once, organizationId: planned, createdByUserId: person.userId, title: "Task", instruction: "Do", visibility: "personal" });
    const found = await formerTeamIds(person.userId, person.email.toUpperCase());
    assert.deepEqual(found.sort(), [invited, wrote, edited, planned].sort());
    assert.ok(!found.includes(never));
  });
});

describe("deleting a team that people have left", () => {
  /** What else can name a membership: a job, a card that waits, one that was answered, a stopped request, a private chat elsewhere and a Doc request. */
  async function seedMore(organizationId: string, memberId: string, { userId }: Pick<Person, "userId">) {
    const session = `session_${randomUUID()}`, jobId = randomUUID().replaceAll("-", "");
    await seedWebConversation(organizationId, memberId, jobId, "about a job");
    const card = { orgId: organizationId, userId, sessionId: session, channel: "web" as const, title: "Send it?", at: new Date().toISOString(), direct: true, room: null };
    await saveWaitingApproval({ ...card, interactionId: randomUUID(), url: "/chat" });
    await db.insert(tables.activityItem).values({ id: randomUUID(), organizationId, userId, kind: "approval", title: "Sent?", channel: "web", outcome: "approved", at: new Date() });
    await saveStoppedRequest({
      orgId: organizationId, userId, sessionId: session, turnId: "turn", channel: "web", audience: "private", url: "/chat",
      auth: { authenticator: "waka-web", principalId: userId, principalType: "user", attributes: { memberId, orgId: organizationId } },
      requests: [{ turnId: "turn", title: "Report", text: "Write the report" }],
    }, new AbortController().signal, 5_000);
    await db.insert(tables.chatStateCache).values([
      { keyPrefix: privateChatPrefix(memberId), cacheKey: "telegram:" + session, value: sealChannelSecret(JSON.stringify({ sessionId: session })) },
      { keyPrefix: DOC_REQUEST_PREFIX + memberId, cacheKey: randomUUID(), value: "open" },
    ]);
  }

  /** What Waka remembers about one person in the team is stored outside the team's folder. */
  const memoryOf = (organizationId: string, memberId: string) => eveMemoryObjectKey("personal", [organizationId, memberId]);

  for (const how of ["leaves", "is removed"] as const) {
    it(`erases what a member who ${how} left there, and nothing in another team`, async () => {
      const admin = await signUp("admin"), person = await signUp("person");
      const team = await createTeam(admin), other = await createTeam(await signUp("other"));
      const [memberId, elsewhere] = [await join(team, person), await join(other, person)];
      await seedMembership(team, memberId, person);
      await seedMore(team, memberId, person);
      await seedMembership(other, elsewhere, person);
      await seedMore(other, elsewhere, person);
      if (how === "leaves") await leave(team, person);
      else await remove(team, memberId, admin);
      assert.ok((await webConversation(memberId)).includes("history hello"), "leaving a team keeps the main chat");
      const kept = await rowsNaming(elsewhere, other);
      assert.ok(kept.length > 20);

      await deleteTeam(team, admin);
      assert.deepEqual(await rowsNaming(memberId, team), []);
      assert.deepEqual((await storageKeys()).filter((key) => key.startsWith(team) || key === memoryOf(team, memberId)), []);
      assert.deepEqual(await rowsNaming(elsewhere, other), kept);
      assert.ok((await storageKeys()).includes(memoryOf(other, elsewhere)));
    });
  }

  it("erases a main chat that no charge or task ever gave a chat row", async () => {
    const admin = await signUp("admin"), person = await signUp("person");
    const team = await createTeam(admin), memberId = await join(team, person);
    // Without billing, and for Waka's own notices, only the history exists.
    await db.delete(tables.chat).where(eq(tables.chat.id, (await seedWebConversation(team, memberId)).id));
    await leave(team, person);
    assert.ok((await webConversation(memberId)).includes("history hello"));
    await deleteTeam(team, admin);
    assert.deepEqual(await rowsNaming(memberId, team), []);
  });

  for (const both of [true, false]) {
    it(`erases the main chat of a merged membership when the kept one had ${both ? "its own" : "none"}`, async () => {
      const admin = await signUp("admin"), person = await signUp("person");
      const team = await createTeam(admin), memberId = await join(team, person);
      const email = `${randomUUID()}@teams.invalid`, teamsOnly = { id: randomUUID(), userId: randomUUID() };
      emails.push(email);
      await db.insert(tables.user).values({ id: teamsOnly.userId, name: "Person", email });
      await db.insert(tables.member).values({ id: teamsOnly.id, organizationId: team, userId: teamsOnly.userId, role: "member" });
      await seedWebConversation(team, teamsOnly.id, undefined, "from Teams");
      await seedMore(team, teamsOnly.id, teamsOnly);
      if (both) await seedWebConversation(team, memberId, undefined, "from the web");
      await store.objects().put(memoryOf(team, teamsOnly.id), Buffer.from("Prefers short answers"));
      await transaction((tx) => mergeChannelMember(tx, team, teamsOnly, { userId: person.userId, memberId }));

      await deleteTeam(team, admin);
      assert.deepEqual(await rowsNaming(teamsOnly.id, memberId, team), []);
      assert.deepEqual(await storageKeys(), []);
    });
  }
});
